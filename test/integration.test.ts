/**
 * End-to-end against the real `dnr` CLI and real git (GitHub stays mocked). The fixture bundle
 * was generated from the DNR monorepo's own `revertFixture` (test/fixtures/shop.json lists its
 * commits). Skipped when no built dnr CLI is found: set DNR_CREW_TEST_DNR_BIN to its cli.js.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryAudit } from '../src/audit';
import { type BotConfig, type Deps, handleComment, handlePullRequest } from '../src/bot';
import { CliDnr } from '../src/dnr';
import { CliGit } from '../src/git';
import { GRANT_MARKER } from '../src/grant';
import { BOB, BOT, CREW, FakeGitHub, HMAC, REPO } from './fakes';

const FIX = resolve(__dirname, 'fixtures');
const meta = JSON.parse(readFileSync(join(FIX, 'shop.json'), 'utf8')) as Record<string, string>;
const candidates = [
  process.env.DNR_CREW_TEST_DNR_BIN,
  resolve(__dirname, '../../dnr/packages/cli/dist/cli.js'),
].filter((p): p is string => !!p && existsSync(p));
const DNR_BIN = candidates[0];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim();

describe.skipIf(!DNR_BIN)('integration: real git and the real dnr CLI', () => {
  let root: string;
  let origin: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'dnr-crew-it-'));
    origin = join(root, 'origin.git');
    git(root, 'clone', '-q', '--bare', join(FIX, 'shop.bundle'), origin);
    // GitHub exposes PR heads as refs/pull/<n>/head on the base repo.
    git(origin, 'update-ref', 'refs/pull/7/head', meta.M2 as string);
    git(origin, 'update-ref', 'refs/pull/8/head', meta.T1 as string);
    git(origin, 'update-ref', 'refs/pull/9/head', meta.K1 as string);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function workspace(): string {
    // Like actions/checkout: main only, full history, no PR refs.
    const ws = mkdtempSync(join(root, 'ws-'));
    git(ws, 'clone', '-q', '--single-branch', '--branch', 'main', origin, '.');
    return ws;
  }

  function wire(prNumber: number, head: string, author = CREW) {
    const ws = workspace();
    const gh = new FakeGitHub(author);
    gh.pr.number = prNumber;
    gh.pr.base.sha = meta.BASE as string;
    gh.pr.head.sha = head;
    const deps: Deps = {
      gh,
      git: new CliGit(ws),
      dnr: new CliDnr(DNR_BIN as string, ws),
      audit: new MemoryAudit(),
      log: () => {},
    };
    const cfg: BotConfig = {
      repo: REPO,
      botLogin: BOT.login,
      automationLogins: [],
      allowAuthorOverride: false,
      hmacKey: HMAC,
      playgroundUrl: '',
      serverUrl: 'https://github.com',
      maxCommits: 250,
      now: () => new Date('2026-11-26T12:00:00.000Z'),
    };
    return { ws, gh, deps, cfg };
  }

  it('a PR that re-applies the reverted change fails, naming the order and the crossing commit', async () => {
    const w = wire(7, meta.M2 as string);
    const r = await handlePullRequest(7, w.deps, w.cfg);
    expect(r.error).toBeNull();
    expect(r.conclusion).toBe('failure');
    expect(r.matches.map((m) => m.order_id)).toEqual([meta.order_id]);
    expect(r.matches[0]?.where).toEqual([(meta.M2 as string).slice(0, 10), 'range']);
    expect(r.matches[0]?.order?.files).toEqual(['shop.py']);
    expect(w.gh.comments[0]?.body).toContain(meta.order_id);
    // The workspace stayed on the base commit: head code was never checked out.
    expect(git(w.ws, 'rev-parse', 'HEAD')).toBe(meta.BASE);
    expect(readFileSync(join(w.ws, 'shop.py'), 'utf8')).not.toContain('item.active');
  }, 120_000);

  it('a write-access override turns it green and the grant is verified from the bot comment', async () => {
    const w = wire(7, meta.M2 as string);
    await handlePullRequest(7, w.deps, w.cfg);
    const c = w.gh.post(BOB, `/dnr allow ${meta.order_id}`);
    const o = await handleComment({ issue: { number: 7, pull_request: {} }, comment: c }, w.deps, w.cfg);
    expect(o.kind).toBe('granted');
    expect(w.gh.lastCheck).toMatchObject({ head_sha: meta.M2, conclusion: 'success' });
    expect(w.gh.botComments(GRANT_MARKER)).toHaveLength(1);
  }, 120_000);

  it('deleting the order on the PR head does not help: orders come from the base, and .dnr/** fails', async () => {
    const w = wire(8, meta.T1 as string);
    const r = await handlePullRequest(8, w.deps, w.cfg);
    expect(r.matches.map((m) => m.order_id)).toEqual([meta.order_id]);
    expect(r.protectedChanged).toEqual([`.dnr/orders/${meta.order_id}.json`]);
    expect(r.conclusion).toBe('failure');
  }, 120_000);

  it('a clean PR passes', async () => {
    const w = wire(9, meta.K1 as string, BOB);
    const r = await handlePullRequest(9, w.deps, w.cfg);
    expect(r.error).toBeNull();
    expect(r.conclusion).toBe('success');
    expect(w.gh.comments).toHaveLength(0);
  }, 120_000);

  it('DNR_* variables in the environment cannot switch enforcement off', async () => {
    const w = wire(7, meta.M2 as string);
    process.env.DNR_MODE = 'record';
    process.env.DNR_THRESHOLD = '1';
    try {
      expect((await handlePullRequest(7, w.deps, w.cfg)).conclusion).toBe('failure');
    } finally {
      delete process.env.DNR_MODE;
      delete process.env.DNR_THRESHOLD;
    }
  }, 120_000);
});
