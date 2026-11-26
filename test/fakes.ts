/** In-memory GitHub, git and dnr for the bot tests (no network, no processes). */
import { createHash } from 'node:crypto';
import { MemoryAudit } from '../src/audit';
import type { BotConfig, Deps } from '../src/bot';
import type { CrossingFinding, DnrRunner } from '../src/dnr';
import type { GitOps } from '../src/git';
import type { CheckRunInput, GitHubApi, PullRequest } from '../src/github';
import type { GhComment, GhUser, Permission } from '../src/rules';

export const sha = (c: string) => c.repeat(40).slice(0, 40);
export const BASE = sha('b');
export const HEAD = sha('c');
export const C1 = sha('1');
export const C2 = sha('2');
export const RANGE = sha('9');
export const ORDER_ID = 'dnr-43933a1dca';
export const OTHER_ORDER = 'dnr-0123456789';
export const REPO = 'alice/django-demo-crew';
export const HMAC = 'k'.repeat(64);

export const BOT: GhUser = { login: 'dnr-bot[bot]', id: 900, type: 'Bot' };
export const ALICE: GhUser = { login: 'alice', id: 1, type: 'User' }; // admin, repo owner
export const BOB: GhUser = { login: 'bob', id: 2, type: 'User' }; // write
export const READER: GhUser = { login: 'rita', id: 3, type: 'User' }; // read
export const STRANGER: GhUser = { login: 'mallory', id: 4, type: 'User' }; // none
export const CREW: GhUser = { login: 'kiro-crew[bot]', id: 800, type: 'Bot' };
export const CREW_USER: GhUser = { login: 'crew-runner', id: 801, type: 'User' }; // configured automation
export const OTHER_APP_BOT: GhUser = { login: 'evil-app[bot]', id: 700, type: 'Bot' };

export function order(id = ORDER_ID, files = ['django/db/models/aggregates.py']) {
  return JSON.stringify({
    schema: 'dnr.order/v1',
    id,
    status: 'approved',
    source: 'revert',
    original_sha: sha('a'),
    revert_sha: sha('d'),
    snapshot_sha: sha('d'),
    tickets: [{ system: 'trac', id: '35336', url: 'https://code.djangoproject.com/ticket/35336' }],
    links: [
      { rel: 'original', url: `https://github.com/django/django/commit/${sha('a')}` },
      { rel: 'revert', url: `https://github.com/django/django/commit/${sha('d')}` },
    ],
    reason: 'Aggregate default broke <script>@everyone</script> filtered sums.',
    reason_source: 'drafter',
    units: files.map((f) => ({ file: f, qualname: 'Aggregate.resolve_expression' })),
    history: [],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  });
}

export class FakeGitHub implements GitHubApi {
  pr: PullRequest;
  creatorApp: { id: number; slug?: string } | null = null;
  comments: GhComment[] = [];
  checks: CheckRunInput[] = [];
  perms: Record<string, Permission> = { alice: 'admin', bob: 'write', rita: 'read' };
  private nextId = 1000;
  calls: string[] = [];

  constructor(author: GhUser = CREW) {
    this.pr = {
      number: 7,
      state: 'open',
      user: author,
      base: { sha: BASE, ref: 'main', repo: { full_name: REPO } },
      head: { sha: HEAD, ref: 'crew/fix', repo: { full_name: REPO } },
    };
  }
  async getPull(n: number) {
    this.calls.push(`getPull ${n}`);
    return structuredClone(this.pr);
  }
  async getPullCreatorApp() {
    return this.creatorApp;
  }
  async listComments() {
    return structuredClone(this.comments);
  }
  /** Post as `user` (tests use this for humans, other Apps and the bot alike). */
  post(user: GhUser, body: string, via: { id: number; slug?: string } | null = null): GhComment {
    const c: GhComment = { id: this.nextId++, body, user, performed_via_github_app: via };
    this.comments.push(c);
    return c;
  }
  async createComment(_n: number, body: string) {
    // The App installation token posts as the bot, via the App.
    return this.post(BOT, body, { id: 900, slug: 'dnr-bot' });
  }
  async updateComment(id: number, body: string) {
    const c = this.comments.find((x) => x.id === id);
    if (!c) throw new Error('no such comment');
    c.body = body;
  }
  async getPermission(login: string) {
    return this.perms[login] ?? 'none';
  }
  async createCheckRun(i: CheckRunInput) {
    this.checks.push(i);
    return { id: this.checks.length };
  }
  get lastCheck() {
    return this.checks.at(-1);
  }
  botComments(prefix = '') {
    return this.comments.filter((c) => c.user.login === BOT.login && c.body.startsWith(prefix));
  }
}

export class FakeGit implements GitOps {
  commits = [C1, C2];
  changed: string[] = ['django/db/models/aggregates.py'];
  /** files[rev][path] */
  files: Record<string, Record<string, string>> = {
    [BASE]: { '.dnr/config.json': '{"mode":"enforce"}', [`.dnr/orders/${ORDER_ID}.json`]: order() },
    [HEAD]: { 'django/db/models/aggregates.py': 'def resolve_expression(): re-applied\n' },
  };
  shows: string[] = [];
  prepared: Array<[string, string, number]> = [];
  fail: string | null = null;

  async prepare(b: string, h: string, n: number) {
    if (this.fail) throw new Error(this.fail);
    this.prepared.push([b, h, n]);
  }
  async mergeBase() {
    return BASE;
  }
  async revList() {
    return [...this.commits];
  }
  async changedPaths() {
    return [...this.changed];
  }
  async show(rev: string, path: string) {
    this.shows.push(`${rev.slice(0, 1)}:${path}`);
    return this.files[rev]?.[path] ?? null;
  }
  async blobSha256(rev: string, path: string) {
    return createHash('sha256')
      .update(this.files[rev]?.[path] ?? '')
      .digest('hex');
  }
  async rangeCommit() {
    return RANGE;
  }
}

export function finding(order_id: string, crossing: boolean, extra: Partial<CrossingFinding> = {}): CrossingFinding {
  return {
    order_id,
    crossing,
    relanded: false,
    stale: false,
    edit: crossing ? 0.82 : 0.1,
    parent_edit: 0.1,
    qualnames: crossing ? ['Aggregate.resolve_expression'] : [],
    granted: false,
    ...extra,
  };
}

export class FakeDnr implements DnrRunner {
  /** findings by commit sha; default: none crossing. */
  byCommit: Record<string, CrossingFinding[]> = {};
  calls: string[] = [];
  fail: string | null = null;
  async checkCommit(s: string) {
    this.calls.push(s);
    if (this.fail) throw new Error(this.fail);
    return this.byCommit[s] ?? [];
  }
}

export function setup(opts: { author?: GhUser; cfg?: Partial<BotConfig> } = {}) {
  const gh = new FakeGitHub(opts.author);
  const git = new FakeGit();
  const dnr = new FakeDnr();
  const audit = new MemoryAudit();
  const logs: string[] = [];
  const deps: Deps = { gh, git, dnr, audit, log: (l) => logs.push(l) };
  const cfg: BotConfig = {
    repo: REPO,
    botLogin: BOT.login,
    automationLogins: ['crew-runner'],
    allowAuthorOverride: false,
    hmacKey: HMAC,
    playgroundUrl: 'https://dnr-playground.example',
    serverUrl: 'https://github.com',
    runUrl: 'https://github.com/alice/django-demo-crew/actions/runs/1',
    maxCommits: 250,
    now: () => new Date('2026-11-26T12:00:00.000Z'),
    ...opts.cfg,
  };
  return { gh, git, dnr, audit, logs, deps, cfg };
}

/** A matched PR: commit C2 re-applies ORDER_ID. */
export function matched(s: ReturnType<typeof setup>) {
  s.dnr.byCommit[C1] = [finding(ORDER_ID, false)];
  s.dnr.byCommit[C2] = [finding(ORDER_ID, true)];
  s.dnr.byCommit[RANGE] = [finding(ORDER_ID, true)];
  return s;
}

export function allowEvent(user: GhUser, body: string, via: { id: number; slug?: string } | null = null, gh?: FakeGitHub) {
  const comment = gh ? gh.post(user, body, via) : { id: 1, body, user, performed_via_github_app: via };
  return { issue: { number: 7, pull_request: { url: 'x' } }, comment };
}
