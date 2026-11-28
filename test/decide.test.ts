/**
 * R14, R15, CC1: the pure decision functions, fed with real range scans (real git, real dnr)
 * and GitHub objects built from GitHub's documented REST examples (test/rest.ts).
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BotConfig, evaluate, grantFor, overrideGate, type PullFacts, rejectionReply } from '../src/decide';
import { CliDnr } from '../src/dnr';
import { CliGit } from '../src/git';
import { GRANT_MARKER, grantCommentBody, parseGrantComment, type SignedGrant, signGrant } from '../src/grant';
import { playgroundUrl, renderCheck, renderStatusComment } from '../src/render';
import { type RangeScan, scanRange } from '../src/scan';
import { commitOnOrigin, dnrBin, makeOrigin, makeWorkspace, SHOP, tempRoot } from './repo';
import {
  ADMIN,
  BOT,
  CREW_BOT,
  CREW_USER,
  comment,
  commentEvent,
  DOC_PERMISSION,
  OTHER_APP,
  OTHER_APP_BOT,
  OUTSIDER,
  READER,
  WRITER,
} from './rest';

const REPO = 'alice/django-demo-crew';
const KEY = randomBytes(32).toString('hex');
const cfg: BotConfig = {
  repo: REPO,
  botLogin: BOT.login,
  automationLogins: ['crew-runner'],
  allowAuthorOverride: false,
  hmacKey: KEY,
  playgroundUrl: 'https://playground.dnr.invalid',
  serverUrl: 'https://github.com',
  maxCommits: 250,
  now: () => new Date(),
};

let root: string;
let matched: RangeScan; // PR re-applying the order (M2)
let tamper: RangeScan; // re-applies and deletes the order on the head (T1)
let clean: RangeScan; // notes.txt only (K1)
let warnOnly: RangeScan; // M2 against a base whose config says warn-only
let broken: RangeScan; // dnr binary missing

beforeAll(async () => {
  root = tempRoot();
  const origin = makeOrigin(root, { 7: SHOP.M2, 8: SHOP.T1, 9: SHOP.K1 });
  const run = async (base: string, head: string, n: number, bin = dnrBin()) => {
    const ws = makeWorkspace(root, origin);
    return scanRange(new CliGit(ws), new CliDnr(bin, ws), { baseSha: base, headSha: head, prNumber: n, maxCommits: 250 });
  };
  matched = await run(SHOP.BASE, SHOP.M2, 7);
  tamper = await run(SHOP.BASE, SHOP.T1, 8);
  clean = await run(SHOP.BASE, SHOP.K1, 9);
  const W = commitOnOrigin(root, origin, SHOP.BASE, { '.dnr/config.json': '{"mode":"warn-only"}\n' }, 'warn-only');
  warnOnly = await run(W, SHOP.M2, 7);
  broken = await run(SHOP.BASE, SHOP.M2, 7, '/nonexistent/dnr');
  expect(matched.error).toBeNull();
  expect(matched.crossings).toHaveLength(1);
}, 120_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const perm = (p: string) => ({ ...DOC_PERMISSION, permission: p }).permission;

function facts(over: Partial<PullFacts> = {}): PullFacts {
  return {
    number: 7,
    author: CREW_BOT,
    creatorApp: null,
    authorPermission: 'none',
    comments: [],
    approverPermissions: { alice: perm('admin'), bob: perm('write'), rita: perm('read') },
    ...over,
  };
}

/** What the bot would post for `approver` approving the order in `scan`. */
function realGrantComment(scan: RangeScan, approver = WRITER, over: Partial<SignedGrant> = {}, key = KEY) {
  const c = scan.crossings[0];
  if (!c) throw new Error('no crossing');
  const g = signGrant(key, {
    v: 1,
    repo: REPO,
    pr: 7,
    order_id: c.order_id,
    blobs: c.headBlobs,
    approver: approver.login,
    approver_id: approver.id,
    comment_id: 1,
    head_sha: scan.headSha,
    at: new Date().toISOString(),
    ...over,
  });
  return grantCommentBody(g);
}

describe('R14: conclusion', () => {
  it('R14: a crossing fails under enforce', () => {
    expect(evaluate(matched, facts(), cfg).conclusion).toBe('failure');
  });
  it('R14: a crossing is advisory (neutral) under warn-only', () => {
    expect(evaluate(warnOnly, facts(), cfg).conclusion).toBe('neutral');
  });
  it('R14: a clean PR succeeds, including a non-Crew human PR', () => {
    expect(evaluate(clean, facts({ author: WRITER, authorPermission: perm('write') }), cfg).conclusion).toBe('success');
  });
  it('R14: an incomplete scan fails closed', () => {
    expect(broken.error).not.toBeNull();
    expect(evaluate(broken, facts(), cfg).conclusion).toBe('failure');
    expect(renderCheck(evaluate(broken, facts(), cfg), cfg).title).toBe('DNR could not complete the scan');
  });
});

describe('CC1: .github/** and .dnr/** rule', () => {
  it('CC1: a Crew PR changing .dnr/** fails even if its crossing were granted', () => {
    const ev = evaluate(tamper, facts({ author: CREW_BOT, authorPermission: perm('write') }), cfg);
    expect(ev.protectedChanged).toEqual([`.dnr/orders/${SHOP.order_id}.json`]);
    expect(ev.conclusion).toBe('failure');
  });
  it('CC1: a non-write account fails', () => {
    for (const [u, p] of [
      [OUTSIDER, 'none'],
      [READER, 'read'],
    ] as const)
      expect(evaluate(tamper, facts({ author: u, authorPermission: perm(p) }), cfg).protectedRejection).toMatch(/access/);
  });
  it('CC1: a configured Crew identity fails even as admin', () => {
    expect(evaluate(tamper, facts({ author: CREW_USER, authorPermission: perm('admin') }), cfg).protectedRejection).toMatch(/Crew/);
  });
  it('CC1: an App-opened PR fails even when it appears as the admin', () => {
    const ev = evaluate(tamper, facts({ author: ADMIN, authorPermission: perm('admin'), creatorApp: OTHER_APP }), cfg);
    expect(ev.protectedRejection).toMatch(/evil-app/);
  });
  it('CC1: a write-access human passes the path rule (the crossing still fails)', () => {
    const ev = evaluate(tamper, facts({ author: WRITER, authorPermission: perm('write') }), cfg);
    expect(ev.protectedRejection).toBeNull();
    expect(ev.conclusion).toBe('failure');
  });
  it('CC1: fails in warn-only too, and a grant cannot lift it', () => {
    const body = realGrantComment(tamper, ADMIN, { pr: 7 });
    const ev = evaluate(
      { ...tamper, mode: 'warn-only' },
      facts({ number: 7, author: OUTSIDER, comments: [comment(BOT, body, { id: 900, slug: 'dnr-bot' })] }),
      cfg,
    );
    expect(ev.matches[0]?.grant).not.toBeNull();
    expect(ev.conclusion).toBe('failure');
  });
});

describe('R15: grants', () => {
  const bot = (body: string) => comment(BOT, body, { id: 900, slug: 'dnr-bot' });

  it('R15: a bot-posted grant covering the head blobs turns the check green', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched))] }), cfg);
    expect(ev.matches[0]?.grant?.approver).toBe('bob');
    expect(ev.conclusion).toBe('success');
    expect(ev.audit.map((a) => a.kind)).toEqual(['grant_applied']);
  });

  it('R15: the grant still applies to a later push that keeps the order file (blobs, not SHAs)', () => {
    const ev = evaluate({ ...matched, headSha: 'e'.repeat(40) }, facts({ comments: [bot(realGrantComment(matched))] }), cfg);
    expect(ev.conclusion).toBe('success');
  });

  it('R15: a grant made for other file content does not apply', () => {
    const body = realGrantComment(matched, WRITER, { blobs: [{ file: SHOP.file, sha256: '0'.repeat(64) }] });
    expect(evaluate(matched, facts({ comments: [bot(body)] }), cfg).conclusion).toBe('failure');
  });

  it('R15: an approver who lost write access no longer counts', () => {
    const ev = evaluate(
      matched,
      facts({ comments: [bot(realGrantComment(matched))], approverPermissions: { bob: perm('read') } }),
      cfg,
    );
    expect(ev.conclusion).toBe('failure');
  });

  it('R15: a grant approved by the PR author does not apply', () => {
    const ev = evaluate(matched, facts({ author: WRITER, comments: [bot(realGrantComment(matched))] }), cfg);
    expect(ev.conclusion).toBe('failure');
  });
});

describe('R15 spoofing (Phase 12)', () => {
  const bot = (body: string) => comment(BOT, body, { id: 900, slug: 'dnr-bot' });

  it("spoof: another App's /dnr allow is skipped (non-null performed_via_github_app), even as the admin", () => {
    const e = commentEvent(comment(ADMIN, `/dnr allow ${SHOP.order_id}`, OTHER_APP));
    expect(overrideGate(e, null, cfg)).toMatchObject({ kind: 'skip', reason: /evil-app/ });
  });
  it("spoof: another App's bot account is skipped", () => {
    expect(overrideGate(commentEvent(comment(OTHER_APP_BOT, `/dnr allow ${SHOP.order_id}`)), null, cfg).kind).toBe('skip');
  });
  it("spoof: the bot's own comment is skipped", () => {
    expect(
      overrideGate(commentEvent(comment(BOT, `/dnr allow ${SHOP.order_id}`, { id: 900, slug: 'dnr-bot' })), null, cfg),
    ).toMatchObject({ kind: 'skip', reason: /own/ });
  });
  it('spoof: a comment on a plain issue is skipped', () => {
    const e = commentEvent(comment(WRITER, `/dnr allow ${SHOP.order_id}`), { onPull: false });
    expect(overrideGate(e, null, cfg)).toMatchObject({ kind: 'skip', reason: /not a pull request/ });
  });
  it('spoof: the PR author cannot override, even as admin', () => {
    const e = commentEvent(comment(ADMIN, `/dnr allow ${SHOP.order_id}`));
    const g = overrideGate(e, { prState: 'open', prAuthor: ADMIN, commenterPermission: perm('admin') }, cfg);
    expect(g).toMatchObject({ kind: 'reject', reason: /author/ });
  });
  it('spoof: read-only and outside accounts cannot override', () => {
    for (const [u, p] of [
      [READER, 'read'],
      [OUTSIDER, 'none'],
    ] as const) {
      const g = overrideGate(commentEvent(comment(u, `/dnr allow ${SHOP.order_id}`)), { prState: 'open', prAuthor: CREW_BOT, commenterPermission: perm(p) }, cfg);
      expect(g).toMatchObject({ kind: 'reject', reason: /write access/ });
    }
  });
  it('spoof: a Crew identity cannot override even with admin', () => {
    const g = overrideGate(commentEvent(comment(CREW_USER, `/dnr allow ${SHOP.order_id}`)), { prState: 'open', prAuthor: CREW_BOT, commenterPermission: perm('admin') }, cfg);
    expect(g).toMatchObject({ kind: 'reject', reason: /Crew/ });
  });
  it('spoof: a valid grant copied into a human comment is ignored (only bot comments count)', () => {
    const body = realGrantComment(matched);
    expect(evaluate(matched, facts({ comments: [comment(OUTSIDER, body)] }), cfg).conclusion).toBe('failure');
    expect(evaluate(matched, facts({ comments: [comment(ADMIN, body)] }), cfg).conclusion).toBe('failure');
  });
  it('spoof: a forged HMAC in a bot comment is ignored and audited', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched, WRITER, {}, 'attacker-key'))] }), cfg);
    expect(ev.conclusion).toBe('failure');
    expect(ev.audit).toContainEqual(expect.objectContaining({ kind: 'grant_ignored', reason: 'bad signature' }));
  });
  it('spoof: a grant replayed from another PR is ignored', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched, WRITER, { pr: 6 }))] }), cfg);
    expect(ev.conclusion).toBe('failure');
  });
  it('spoof: a grant for another repo is ignored', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched, WRITER, { repo: 'alice/other' }))] }), cfg);
    expect(ev.conclusion).toBe('failure');
  });
  it('spoof: a grant for another order does not cover this one', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched, WRITER, { order_id: 'dnr-0123456789' }))] }), cfg);
    expect(ev.conclusion).toBe('failure');
  });
  it('spoof: with no grant key in the run, nothing verifies', () => {
    const ev = evaluate(matched, facts({ comments: [bot(realGrantComment(matched))] }), { ...cfg, hmacKey: '' });
    expect(ev.conclusion).toBe('failure');
  });
});

describe('R15: /dnr allow → grant', () => {
  it('R15: a write-access human who is not the author gets a signed grant bound to repo, PR and head blobs', () => {
    const c = comment(WRITER, `/dnr allow ${SHOP.order_id}`);
    const g = overrideGate(commentEvent(c), { prState: 'open', prAuthor: CREW_BOT, commenterPermission: perm('write') }, cfg);
    expect(g.kind).toBe('proceed');
    const ev = evaluate(matched, facts(), cfg);
    const out = grantFor(ev, SHOP.order_id, c, cfg);
    expect(out.kind).toBe('grant');
    if (out.kind !== 'grant') return;
    expect(out.grant).toMatchObject({ repo: REPO, pr: 7, order_id: SHOP.order_id, approver: 'bob', comment_id: c.id });
    expect(out.grant.blobs).toEqual(matched.crossings[0]?.headBlobs);
    // Posted by the bot, read back: green.
    const posted = comment(BOT, grantCommentBody(out.grant), { id: 900, slug: 'dnr-bot' });
    expect(posted.body.startsWith(GRANT_MARKER)).toBe(true);
    expect(parseGrantComment(posted.body)).toHaveLength(1);
    expect(evaluate(matched, facts({ comments: [posted] }), cfg).conclusion).toBe('success');
  });
  it('R15: an order the PR does not match is refused', () => {
    const c = comment(WRITER, '/dnr allow dnr-0123456789');
    expect(grantFor(evaluate(matched, facts(), cfg), 'dnr-0123456789', c, cfg)).toMatchObject({ kind: 'reject', reason: /not matched/ });
    expect(grantFor(evaluate(clean, facts(), cfg), SHOP.order_id, c, cfg).kind).toBe('reject');
  });
  it('R15: nothing is granted when the scan failed', () => {
    const c = comment(WRITER, `/dnr allow ${SHOP.order_id}`);
    expect(grantFor(evaluate(broken, facts(), cfg), SHOP.order_id, c, cfg)).toMatchObject({ kind: 'reject', reason: /scan failed/ });
  });
  it('R15: no grant key means no grant', () => {
    const c = comment(WRITER, `/dnr allow ${SHOP.order_id}`);
    expect(
      overrideGate(commentEvent(c), { prState: 'open', prAuthor: CREW_BOT, commenterPermission: perm('write') }, { ...cfg, hmacKey: '' }),
    ).toMatchObject({ kind: 'reject', reason: /grant key/ });
  });
  it('R15: a closed PR is refused', () => {
    const c = comment(WRITER, `/dnr allow ${SHOP.order_id}`);
    expect(overrideGate(commentEvent(c), { prState: 'closed', prAuthor: CREW_BOT, commenterPermission: perm('write') }, cfg).kind).toBe('reject');
  });
  it('R15: a malformed command is rejected and the reply quotes none of it', () => {
    const c = comment(WRITER, '/dnr allow <img src=x onerror=alert(1)> @everyone');
    const g = overrideGate(commentEvent(c), null, cfg);
    expect(g.kind).toBe('reject');
    const reply = rejectionReply(c.id, g.kind === 'reject' ? g.reason : '');
    expect(reply).not.toContain('<img');
    expect(reply).not.toContain('@everyone');
  });
});

describe('R14: output', () => {
  it('R14: the comment names the order with its reason and every link, and no localhost', () => {
    const body = renderStatusComment(evaluate(matched, facts(), cfg), cfg);
    expect(body).toContain(`\`${SHOP.order_id}\``);
    expect(body).toContain('Totals ignored inactive items and broke refunds.');
    expect(body).toContain(`[View original commit](https://github.com/example/shop/commit/${SHOP.C})`);
    expect(body).toContain(`[View revert commit](https://github.com/example/shop/commit/${SHOP.R})`);
    expect(body).toContain('[Open ticket 1](https://example.invalid/ticket/1)');
    expect(body).toContain(`https://github.com/${REPO}/blob/${SHOP.BASE}/.dnr/orders/${SHOP.order_id}.json`);
    const raw = `https://raw.githubusercontent.com/${REPO}/${SHOP.BASE}/.dnr/orders/${SHOP.order_id}.json`;
    expect(body).toContain(`[Inspect in DNR Playground](https://playground.dnr.invalid/orders/view?src=${encodeURIComponent(raw)})`);
    expect(body).toContain(`/dnr allow ${SHOP.order_id}`);
    expect(body).not.toContain(' · ');
    expect(body).not.toMatch(/localhost|127\.0\.0\.1/);
  });
  it('R14: demo-bundle orders link to their Playground case', () => {
    expect(playgroundUrl(cfg, SHOP.BASE, 'dnr-43933a1dca')).toBe('https://playground.dnr.invalid/play/43933a1dca');
    expect(playgroundUrl(cfg, SHOP.BASE, 'dnr-afc44f0957')).toBe('https://playground.dnr.invalid/play/afc44f0957');
    expect(playgroundUrl(cfg, SHOP.BASE, 'dnr-d0e4dd5cdd')).toBe('https://playground.dnr.invalid/play/d0e4dd5cdd');
    expect(playgroundUrl({ ...cfg, playgroundUrl: '' }, SHOP.BASE, 'dnr-43933a1dca')).toBeNull();
  });
  it('R14: the check title names the order; warn-only says advisory', () => {
    const check = renderCheck(evaluate(matched, facts(), cfg), cfg);
    expect(check.title).toBe(`Re-applies a reverted change: ${SHOP.order_id}`);
    expect(check.summary).toContain('| Order | Status | Edit score | Matched in | Reason |');
    expect(check.text).toContain(`[View original commit](https://github.com/example/shop/commit/${SHOP.C})`);
    expect(renderCheck(evaluate(warnOnly, facts(), cfg), cfg).title).toMatch(/^Advisory/);
    expect(renderCheck(evaluate(clean, facts(), cfg), cfg).title).toBe('No reverted change re-applied');
    expect(renderCheck(evaluate(clean, facts(), cfg), cfg).text).toBeUndefined();
  });
  it('R14: order text is inert in the comment and escapes table pipes', () => {
    const hostile = {
      ...matched,
      crossings: matched.crossings.map((c) => ({
        ...c,
        order: c.order && { ...c.order, reason: '<script>x</script> @everyone ``` | break' },
      })),
    };
    const ev = evaluate(hostile, facts(), cfg);
    const body = renderStatusComment(ev, cfg);
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('@everyone');
    expect(body).not.toContain('```');
    const check = renderCheck(ev, cfg);
    expect(check.summary).toContain('\\| break');
    expect(check.summary).not.toContain('<script>');
    expect(check.summary).not.toContain('@everyone');
  });
});
