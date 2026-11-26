/**
 * Git plumbing for the scan. The working tree is always the PR's **base** commit (trusted); the
 * head commits are fetched as objects only and never checked out, so no head code ever runs.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';

export const SHA40 = /^[0-9a-f]{40}$/;

export interface GitOps {
  /** Fetch base and head objects and check out the base commit (detached). */
  prepare(baseSha: string, headSha: string, prNumber: number): Promise<void>;
  mergeBase(a: string, b: string): Promise<string>;
  /** Commits in `base..head`, oldest first. */
  revList(base: string, head: string): Promise<string[]>;
  /** Every path changed by the net diff `base..head` or by any single commit in the range. */
  changedPaths(base: string, head: string): Promise<string[]>;
  /** File text at a commit, or null when the path does not exist there. */
  show(rev: string, path: string): Promise<string | null>;
  /** sha256 of the file's bytes at `rev` (of the empty string when absent). */
  blobSha256(rev: string, path: string): Promise<string>;
  /** A synthetic commit with head's tree and `base` as its only parent (the whole-range check). */
  rangeCommit(base: string, head: string): Promise<string>;
}

function sha(s: string, what: string): string {
  if (!SHA40.test(s)) throw new Error(`${what} is not a 40-hex commit id: ${JSON.stringify(s).slice(0, 60)}`);
  return s;
}

const FIXED_IDENT = {
  GIT_AUTHOR_NAME: 'dnr-crew',
  GIT_AUTHOR_EMAIL: 'dnr-crew@invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'dnr-crew',
  GIT_COMMITTER_EMAIL: 'dnr-crew@invalid',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
};

export class CliGit implements GitOps {
  /**
   * `fetchToken` (the job's read-only GITHUB_TOKEN) is given to `git fetch` only, through
   * GIT_CONFIG_* environment variables: never written to .git/config, never on a command line.
   */
  constructor(
    private readonly dir: string,
    private readonly remote = 'origin',
    private readonly fetchToken = '',
  ) {}

  private fetchEnv(): Record<string, string> {
    if (!this.fetchToken) return {};
    const basic = Buffer.from(`x-access-token:${this.fetchToken}`).toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    };
  }

  private fetch(args: string[]) {
    return this.run(['fetch', '--no-tags', this.remote, ...args], { env: this.fetchEnv() });
  }

  private run(args: string[], opts: { okCodes?: number[]; env?: Record<string, string> } = {}) {
    return new Promise<{ code: number; stdout: Buffer; stderr: string }>((resolve, reject) => {
      execFile(
        'git',
        ['-c', 'core.hooksPath=/dev/null', '-c', 'advice.detachedHead=false', ...args],
        {
          cwd: this.dir,
          encoding: 'buffer',
          maxBuffer: 256 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts.env },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
          const r = { code, stdout, stderr: stderr.toString('utf8') };
          if (code !== 0 && !(opts.okCodes ?? []).includes(code))
            reject(new Error(`git ${args.join(' ')} failed (${code}): ${r.stderr.slice(0, 400)}`));
          else resolve(r);
        },
      );
    });
  }

  private async has(rev: string): Promise<boolean> {
    return (await this.run(['cat-file', '-e', `${rev}^{commit}`], { okCodes: [1, 128] })).code === 0;
  }

  async prepare(baseSha: string, headSha: string, prNumber: number): Promise<void> {
    sha(baseSha, 'base');
    sha(headSha, 'head');
    if (!Number.isInteger(prNumber) || prNumber <= 0) throw new Error('bad PR number');
    if (!(await this.has(baseSha))) await this.fetch([baseSha]);
    if (!(await this.has(headSha)))
      await this.fetch([`+refs/pull/${prNumber}/head:refs/dnr/pr-head`]);
    if (!(await this.has(headSha))) await this.fetch([headSha]);
    if (!(await this.has(headSha))) throw new Error(`head ${headSha} is not reachable from the remote`);
    await this.run(['checkout', '--force', '--detach', baseSha]);
    await this.run(['clean', '-ffdqx']);
  }

  async mergeBase(a: string, b: string): Promise<string> {
    const r = await this.run(['merge-base', sha(a, 'base'), sha(b, 'head')]);
    return sha(r.stdout.toString('utf8').trim(), 'merge-base');
  }

  async revList(base: string, head: string): Promise<string[]> {
    const r = await this.run(['rev-list', '--reverse', `${sha(base, 'base')}..${sha(head, 'head')}`]);
    return r.stdout
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((s) => sha(s, 'rev-list entry'));
  }

  async changedPaths(base: string, head: string): Promise<string[]> {
    sha(base, 'base');
    sha(head, 'head');
    const net = await this.run(['diff', '--name-only', '--no-renames', '-z', base, head]);
    // -m: also list paths changed by merge commits against each parent.
    const each = await this.run([
      'log',
      '-m',
      '--name-only',
      '--no-renames',
      '--format=',
      '-z',
      `${base}..${head}`,
    ]);
    const paths = new Set<string>();
    for (const buf of [net.stdout, each.stdout])
      for (const p of buf.toString('utf8').split('\0')) {
        const t = p.replace(/^\n+/, '');
        if (t) paths.add(t);
      }
    return [...paths].sort();
  }

  private async blob(rev: string, path: string): Promise<Buffer | null> {
    const r = await this.run(['cat-file', 'blob', `${sha(rev, 'rev')}:${path}`], { okCodes: [128] });
    return r.code === 0 ? r.stdout : null;
  }

  async show(rev: string, path: string): Promise<string | null> {
    const b = await this.blob(rev, path);
    return b ? b.toString('utf8') : null;
  }

  async blobSha256(rev: string, path: string): Promise<string> {
    const b = (await this.blob(rev, path)) ?? Buffer.alloc(0);
    return createHash('sha256').update(b).digest('hex');
  }

  async rangeCommit(base: string, head: string): Promise<string> {
    const r = await this.run(
      ['commit-tree', `${sha(head, 'head')}^{tree}`, '-p', sha(base, 'base'), '-m', 'dnr-crew whole-range check'],
      { env: FIXED_IDENT },
    );
    return sha(r.stdout.toString('utf8').trim(), 'range commit');
  }
}
