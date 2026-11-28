/** Static checks on the reusable workflow, the install action and the `dnr init --crew` caller. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const reusable: any = parse(read('.github/workflows/dnr.yml'));
/**
 * The caller is whatever `dnr init --crew` writes: rendered here from the real template in the DNR
 * monorepo source (`crewWorkflow()` in packages/cli/src/hooks.ts), never from a copy.
 */
function dnrSrc(): string {
  const bin = process.env.DNR_CREW_TEST_DNR_BIN;
  const candidates = [
    process.env.DNR_CREW_TEST_DNR_SRC,
    bin ? resolve(dirname(bin), '../../..') : undefined,
    resolve(root, '../dnr'),
  ];
  const found = candidates.find((p) => p && existsSync(join(p, 'packages/cli/src/hooks.ts')));
  if (!found)
    throw new Error('The DNR monorepo source is required: set DNR_CREW_TEST_DNR_SRC to a dnr checkout');
  return found;
}
/** A syntactically valid repo name for rendering the template in a test; never committed config. */
const TEST_CREW_REPO = 'test-owner/dnr-crew';
function callerText(): string {
  const src = readFileSync(join(dnrSrc(), 'packages/cli/src/hooks.ts'), 'utf8');
  const m = /export function crewWorkflow\(crewRepo: string\): string \{\n {2}return `([\s\S]*?)`;\n\}/.exec(src);
  if (!m) throw new Error('crewWorkflow() template not found in hooks.ts');
  return (m[1] as string)
    .replaceAll('${crewRepo}', TEST_CREW_REPO)
    .replaceAll('\\${{', '${{')
    .replaceAll('\\`', '`');
}
const callerYml = callerText();
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const caller: any = parse(callerYml);
// biome-ignore lint/suspicious/noExplicitAny: YAML documents
const action: any = parse(read('action.yml'));

describe('reusable workflow', () => {
  const call = reusable.on.workflow_call;
  const jobs = reusable.jobs as Record<string, any>;

  it('is workflow_call only', () => {
    expect(Object.keys(reusable.on)).toEqual(['workflow_call']);
  });

  it('declares the secrets the caller passes, plus the grant key', () => {
    expect(Object.keys(call.secrets).sort()).toEqual(['DNR_BOT_APP_ID', 'DNR_BOT_APP_KEY', 'DNR_GRANT_HMAC_KEY']);
  });

  it('accepts every input and secret the dnr init --crew caller passes', () => {
    const job = caller.jobs['dnr-scan'];
    for (const k of Object.keys(job.with ?? {})) expect(Object.keys(call.inputs)).toContain(k);
    for (const k of Object.keys(job.secrets ?? {})) expect(Object.keys(call.secrets)).toContain(k);
  });

  it('no job or job name is "dnr" (that name belongs to the App check run)', () => {
    for (const [id, j] of Object.entries(jobs)) {
      expect(id).not.toBe('dnr');
      expect(j.name).not.toBe('dnr');
    }
    expect(jobs['dnr-scan']?.name).toBe('dnr-scan');
  });

  it('GITHUB_TOKEN is reduced to contents: read', () => {
    expect(reusable.permissions).toEqual({});
    for (const j of Object.values(jobs)) expect(j.permissions).toEqual({ contents: 'read' });
  });

  it('runs in the protected environment', () => {
    for (const j of Object.values(jobs)) expect(j.environment).toBe('${{ inputs.environment }}');
  });

  it('filters issue_comment: PR, /dnr allow, no App, no bot', () => {
    const cond: string = jobs['dnr-scan'].if;
    expect(cond).toContain('github.event.issue.pull_request');
    expect(cond).toContain("startsWith(github.event.comment.body, '/dnr allow')");
    expect(cond).toContain('github.event.comment.performed_via_github_app == null');
    expect(cond).toContain("github.event.comment.user.type == 'User'");
    expect(cond).toContain("!endsWith(github.event.comment.user.login, '[bot]')");
    expect(cond).toContain("github.event_name == 'pull_request_target' ||");
  });

  it('checks out the base commit only', () => {
    const steps = jobs['dnr-scan'].steps as any[];
    const co = steps.filter((s) => String(s.uses ?? '').startsWith('actions/checkout@') && !s.with?.repository);
    expect(co).toHaveLength(1);
    expect(co[0].with.ref).toBe('${{ github.event.pull_request.base.sha || github.sha }}');
    expect(co[0].with.path).toBeUndefined();
    expect(JSON.stringify(steps)).not.toMatch(/head\.sha|head\.ref|refs\/pull/);
  });

  it('pins every third-party action to a full commit SHA', () => {
    const uses = [
      ...(jobs['dnr-scan'].steps as any[]).map((s) => s.uses),
      ...(action.runs.steps as any[]).map((s: any) => s.uses),
    ].filter(Boolean) as string[];
    for (const u of uses) {
      if (u === './.dnr-crew-action') continue; // this repo, checked out at crew-ref
      expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  });

  it('passes untrusted values to scripts through env, never inline', () => {
    for (const s of [...jobs['dnr-scan'].steps, ...action.runs.steps] as any[])
      if (s.run) expect(s.run).not.toMatch(/\$\{\{/);
  });
});

describe('install action', () => {
  it('is composite with dnr-bin, dnr-src and bot outputs', () => {
    expect(action.runs.using).toBe('composite');
    expect(Object.keys(action.outputs).sort()).toEqual(['bot', 'dnr-bin', 'dnr-src']);
  });
  it('pins dnr to a full SHA by default', () => {
    expect(action.inputs['dnr-sha'].default).toMatch(/^[0-9a-f]{40}$/);
  });
  it('ships the bundled bot', () => {
    expect(existsSync(resolve(root, 'dist/bot.js'))).toBe(true);
  });
});

describe('dnr init --crew caller', () => {
  it('calls this reusable workflow with both triggers and read-only GITHUB_TOKEN', () => {
    expect(Object.keys(caller.on).sort()).toEqual(['issue_comment', 'pull_request_target']);
    expect(caller.on.pull_request_target.types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    expect(caller.permissions).toEqual({ contents: 'read' });
    expect(caller.jobs['dnr-scan'].uses).toBe(`${TEST_CREW_REPO}/.github/workflows/dnr.yml@v1`);
  });
});

describe('C2: configuration, pins and credentials', () => {
  it('no committed file carries an OWNER/ placeholder', () => {
    const r = spawnSync('git', ['grep', '-n', 'OWNER/', '--', '.', ':!test/workflow.test.ts'], { cwd: root, encoding: 'utf8' });
    expect(r.stdout).toBe('');
  });
  it('the dnr-crew repo comes from the crew-repo input or the DNR_CREW_REPO variable, and the job fails without it', () => {
    const steps = reusable.jobs['dnr-scan'].steps as any[];
    const cfg = steps.find((s) => s.id === 'cfg');
    expect(cfg.env.CREW_REPO).toBe('${{ inputs.crew-repo || vars.DNR_CREW_REPO }}');
    expect(cfg.run).toMatch(/exit 64/);
    const co = steps.find((s) => s.with?.path === '.dnr-crew-action');
    expect(co.with.repository).toBe('${{ steps.cfg.outputs.crew-repo }}');
  });
  it('the install action has no default dnr repo and pins DNR at 100ea93 (Phase A + wave-3 fixes)', () => {
    expect(action.inputs['dnr-repo'].default).toBe('');
    expect(action.inputs['dnr-sha'].default).toBe('100ea937efe90c3a45deac7c2808ed383036376c');
  });
  it('C4: every checkout sets persist-credentials: false', () => {
    const all = [
      ...(reusable.jobs['dnr-scan'].steps as any[]),
      ...(parse(read('.github/workflows/ci.yml')).jobs.test.steps as any[]),
    ].filter((s) => String(s.uses ?? '').startsWith('actions/checkout@'));
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const s of all) expect(s.with['persist-credentials']).toBe(false);
  });
});

const hasActionlint = spawnSync('actionlint', ['--version']).status === 0;
describe.skipIf(!hasActionlint)('actionlint', () => {
  it('passes on every workflow and on the rendered dnr init --crew caller', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dnr-crew-caller-'));
    const callerFile = join(dir, 'dnr.yml');
    writeFileSync(callerFile, callerYml);
    const out = execFileSync('actionlint', ['.github/workflows/dnr.yml', '.github/workflows/ci.yml', callerFile], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(out).toBe('');
  });
});
