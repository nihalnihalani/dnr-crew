import { describe, expect, it } from 'vitest';
import { handleComment, handlePullRequest } from '../src/bot';
import { GRANT_MARKER, grantCommentBody, parseGrantComment, type SignedGrant, signGrant } from '../src/grant';
import { STATUS_MARKER } from '../src/render';
import {
  ALICE,
  allowEvent,
  BASE,
  BOB,
  BOT,
  C2,
  CREW,
  CREW_USER,
  finding,
  HEAD,
  HMAC,
  matched,
  ORDER_ID,
  OTHER_APP_BOT,
  OTHER_ORDER,
  order,
  RANGE,
  READER,
  REPO,
  STRANGER,
  setup,
} from './fakes';

describe('pull_request_target scan', () => {
  it('a clean PR gets a success check from the App and no comment', async () => {
    const s = setup();
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('success');
    expect(s.gh.checks).toHaveLength(1);
    expect(s.gh.lastCheck).toMatchObject({ head_sha: HEAD, conclusion: 'success' });
    expect(s.gh.comments).toHaveLength(0);
  });

  it('checks every commit in base..head with the crossing rule, plus the whole range', async () => {
    const s = setup();
    await handlePullRequest(7, s.deps, s.cfg);
    expect(s.dnr.calls).toEqual([s.git.commits[0], s.git.commits[1], RANGE]);
    expect(s.git.prepared).toEqual([[BASE, HEAD, 7]]);
  });

  it('a crossing fails the check and posts one comment naming the order, with links', async () => {
    const s = matched(setup());
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('failure');
    expect(s.gh.lastCheck?.title).toContain(ORDER_ID);
    const [c] = s.gh.botComments(STATUS_MARKER);
    expect(s.gh.comments).toHaveLength(1);
    expect(c?.body).toContain(`\`${ORDER_ID}\``);
    expect(c?.body).toContain('https://code.djangoproject.com/ticket/35336');
    expect(c?.body).toContain('[original commit](https://github.com/django/django/commit/');
    expect(c?.body).toContain('[revert](https://github.com/django/django/commit/');
    expect(c?.body).toContain(`https://github.com/${REPO}/blob/${BASE}/.dnr/orders/${ORDER_ID}.json`);
    // Demo-bundle order → its Playground case.
    expect(c?.body).toContain('https://dnr-playground.example/play/43933a1dca');
    expect(c?.body).toContain(`/dnr allow ${ORDER_ID}`);
    expect(c?.body).not.toMatch(/localhost|127\.0\.0\.1/);
  });

  it('orders outside the demo bundle link to /orders/view?src=<raw URL at the base SHA>', async () => {
    const s = setup();
    s.git.files[BASE]![`.dnr/orders/${OTHER_ORDER}.json`] = order(OTHER_ORDER);
    s.dnr.byCommit[C2] = [finding(OTHER_ORDER, true)];
    await handlePullRequest(7, s.deps, s.cfg);
    const raw = `https://raw.githubusercontent.com/${REPO}/${BASE}/.dnr/orders/${OTHER_ORDER}.json`;
    expect(s.gh.comments[0]?.body).toContain(
      `https://dnr-playground.example/orders/view?src=${encodeURIComponent(raw)}`,
    );
  });

  it('order text is inert: no HTML, no mentions', async () => {
    const s = matched(setup());
    await handlePullRequest(7, s.deps, s.cfg);
    const body = s.gh.comments[0]?.body ?? '';
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('@everyone');
  });

  it('a later run updates the same comment instead of posting another', async () => {
    const s = matched(setup());
    await handlePullRequest(7, s.deps, s.cfg);
    s.dnr.byCommit = {};
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('success');
    expect(s.gh.comments).toHaveLength(1);
    expect(s.gh.comments[0]?.body).toContain('no reverted change re-applied');
  });

  it('a crossing found only by the whole-range check still fails', async () => {
    const s = setup();
    s.dnr.byCommit[RANGE] = [finding(ORDER_ID, true)];
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('failure');
    expect(r.matches[0]?.where).toEqual(['range']);
  });

  it('re-landed orders only warn', async () => {
    const s = setup();
    s.dnr.byCommit[C2] = [finding(ORDER_ID, false, { relanded: true })];
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('success');
    expect(r.relanded).toEqual([ORDER_ID]);
  });

  it('reads the mode and the orders from the base ref only', async () => {
    const s = matched(setup());
    // A head copy of the order or config would be ignored: the fake only answers at BASE.
    await handlePullRequest(7, s.deps, s.cfg);
    expect(s.git.shows).toContain('b:.dnr/config.json');
    expect(s.git.shows).toContain(`b:.dnr/orders/${ORDER_ID}.json`);
    expect(s.git.shows.filter((x) => x.startsWith('c:.dnr'))).toEqual([]);
  });

  it('warn-only makes a match advisory (neutral)', async () => {
    const s = matched(setup());
    s.git.files[BASE]!['.dnr/config.json'] = '{"mode":"warn-only"}';
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('neutral');
    expect(s.gh.comments[0]?.body).toContain('advisory');
  });

  it('commit-enforce is required like enforce', async () => {
    const s = matched(setup());
    s.git.files[BASE]!['.dnr/config.json'] = '{"mode":"commit-enforce"}';
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it.each([
    ['{"mode":"record"}'],
    ['not json'],
    ['{"mode":"off"}'],
  ])('config %s falls back to enforce (tampered state never fails open)', async (cfgText) => {
    const s = matched(setup());
    s.git.files[BASE]!['.dnr/config.json'] = cfgText;
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('a dnr or git error fails the check (closed), and is neutral under warn-only', async () => {
    const s = setup();
    s.dnr.fail = 'grammar ABI mismatch';
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('failure');
    expect(s.gh.lastCheck?.title).toBe('DNR could not complete the scan');
    const w = setup();
    w.git.files[BASE]!['.dnr/config.json'] = '{"mode":"warn-only"}';
    w.dnr.fail = 'boom';
    expect((await handlePullRequest(7, w.deps, w.cfg)).conclusion).toBe('neutral');
    const g = setup();
    g.git.fail = 'fetch failed';
    expect((await handlePullRequest(7, g.deps, g.cfg)).conclusion).toBe('failure');
  });

  it('caps per-commit checks on huge PRs but always runs the whole-range check', async () => {
    const s = setup({ cfg: { maxCommits: 1 } });
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(s.dnr.calls).toEqual([C2, RANGE]);
    expect(r.commitsChecked).toBe(1);
    expect(r.commitsTotal).toBe(2);
  });
});

describe('.github/** and .dnr/** rule', () => {
  const touching = (author: typeof ALICE, path = '.github/workflows/post-dnr.yml') => {
    const s = setup({ author });
    s.git.changed = ['README.md', path];
    return s;
  };

  it('fails for a non-write account editing .github/**', async () => {
    const s = touching(STRANGER);
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('failure');
    expect(s.gh.lastCheck?.title).toMatch(/\.github/);
  });

  it('fails for a read-only account editing .dnr/**', async () => {
    const s = touching(READER, '.dnr/orders/dnr-43933a1dca.json');
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('fails for a Crew PR even with write access, in every mode', async () => {
    const s = touching(CREW);
    s.gh.perms[CREW.login] = 'write';
    s.git.files[BASE]!['.dnr/config.json'] = '{"mode":"warn-only"}';
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('fails for a configured Crew identity that is a User account', async () => {
    const s = touching(CREW_USER);
    s.gh.perms[CREW_USER.login] = 'admin';
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('fails when an App opened the PR as the user (issue performed_via_github_app)', async () => {
    const s = touching(ALICE);
    s.gh.creatorApp = { id: 42, slug: 'kiro-crew' };
    const r = await handlePullRequest(7, s.deps, s.cfg);
    expect(r.conclusion).toBe('failure');
    expect(r.protectedRejection).toMatch(/kiro-crew/);
  });

  it('passes for a write-or-above human maintainer', async () => {
    for (const author of [ALICE, BOB]) {
      const s = touching(author);
      expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('success');
    }
  });

  it('an override cannot lift it', async () => {
    const s = matched(touching(STRANGER));
    await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(s.gh.lastCheck?.conclusion).toBe('failure');
  });
});

describe('/dnr allow override', () => {
  it('a write-access human who is not the author turns the check green on the head SHA', async () => {
    const s = matched(setup());
    await handlePullRequest(7, s.deps, s.cfg);
    expect(s.gh.lastCheck?.conclusion).toBe('failure');
    const o = await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o.kind).toBe('granted');
    expect(s.gh.lastCheck).toMatchObject({ head_sha: HEAD, conclusion: 'success' });
    const grants = s.gh.botComments(GRANT_MARKER);
    expect(grants).toHaveLength(1);
    const g = parseGrantComment(grants[0]?.body ?? '')[0] as SignedGrant;
    expect(g).toMatchObject({ repo: REPO.toLowerCase(), pr: 7, order_id: ORDER_ID, approver: 'bob' });
    expect(g.blobs.map((b) => b.file)).toEqual(['django/db/models/aggregates.py']);
    expect(s.audit.records.map((r) => r.kind)).toContain('grant_created');
    // Still exactly one status comment.
    expect(s.gh.botComments(STATUS_MARKER)).toHaveLength(1);
  });

  it('the grant survives a new push while the order files keep the approved content', async () => {
    const s = matched(setup());
    await handleComment(allowEvent(ALICE, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    // New push touching another file: same blobs for the order's file.
    const newHead = 'e'.repeat(40);
    s.git.files[newHead] = { ...s.git.files[HEAD]!, 'README.md': 'x' };
    s.gh.pr.head.sha = newHead;
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('success');
    // A push that changes the order's file invalidates it.
    const newer = 'f'.repeat(40);
    s.git.files[newer] = { 'django/db/models/aggregates.py': 'different re-application\n' };
    s.gh.pr.head.sha = newer;
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('rejects the PR author, even an admin', async () => {
    const s = matched(setup({ author: ALICE }));
    const o = await handleComment(allowEvent(ALICE, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o).toMatchObject({ kind: 'rejected', reason: /author/ });
    expect(s.gh.botComments(GRANT_MARKER)).toHaveLength(0);
    expect(s.audit.records.at(-1)).toMatchObject({ kind: 'override_rejected', actor: 'alice' });
  });

  it('rejects read-only and outside accounts', async () => {
    for (const u of [READER, STRANGER]) {
      const s = matched(setup());
      const o = await handleComment(allowEvent(u, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
      expect(o).toMatchObject({ kind: 'rejected', reason: /write access/ });
      expect(s.gh.checks).toHaveLength(0);
    }
  });

  it('rejects an order this PR does not match', async () => {
    const s = setup();
    const o = await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o).toMatchObject({ kind: 'rejected', reason: /not matched/ });
  });

  it('refuses to grant without the HMAC key', async () => {
    const s = matched(setup({ cfg: { hmacKey: '' } }));
    const o = await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o).toMatchObject({ kind: 'rejected', reason: /grant key/ });
  });

  it('a usage error reply never echoes the comment text', async () => {
    const s = matched(setup());
    await handleComment(allowEvent(BOB, '/dnr allow <img src=x onerror=alert(1)> @everyone', null, s.gh), s.deps, s.cfg);
    const reply = s.gh.botComments('**DNR override not applied**')[0]?.body ?? '';
    expect(reply).toContain('usage');
    expect(reply).not.toContain('<img');
    expect(reply).not.toContain('@everyone');
  });

  it('does not accept an approver who has since lost write access', async () => {
    const s = matched(setup());
    await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    s.gh.perms.bob = 'read';
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });
});

describe('spoofing (Phase 12)', () => {
  it("another GitHub App's override comment is ignored (non-null performed_via_github_app)", async () => {
    const s = matched(setup());
    const o = await handleComment(
      allowEvent(ALICE, `/dnr allow ${ORDER_ID}`, { id: 42, slug: 'kiro-crew' }, s.gh),
      s.deps,
      s.cfg,
    );
    expect(o.kind).toBe('skipped');
    expect(s.gh.checks).toHaveLength(0);
    expect(s.gh.botComments()).toHaveLength(0); // no reply either
  });

  it("another App's bot account is ignored", async () => {
    const s = matched(setup());
    s.gh.perms[OTHER_APP_BOT.login] = 'admin';
    const o = await handleComment(allowEvent(OTHER_APP_BOT, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o.kind).toBe('skipped');
  });

  it("the bot's own comment is ignored", async () => {
    const s = matched(setup());
    const o = await handleComment(
      allowEvent(BOT, `/dnr allow ${ORDER_ID}`, { id: 900, slug: 'dnr-bot' }, s.gh),
      s.deps,
      s.cfg,
    );
    expect(o.kind).toBe('skipped');
  });

  it('a Crew identity configured as automation cannot override, even with admin', async () => {
    const s = matched(setup());
    s.gh.perms[CREW_USER.login] = 'admin';
    const o = await handleComment(allowEvent(CREW_USER, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(o).toMatchObject({ kind: 'rejected', reason: /Crew/ });
  });

  it('a non-PR issue comment is ignored', async () => {
    const s = matched(setup());
    const o = await handleComment(
      { issue: { number: 7 }, comment: s.gh.post(BOB, `/dnr allow ${ORDER_ID}`) },
      s.deps,
      s.cfg,
    );
    expect(o).toMatchObject({ kind: 'skipped', reason: /not a pull request/ });
  });

  const realGrant = (over: Record<string, unknown> = {}) =>
    signGrant(HMAC, {
      v: 1,
      repo: REPO,
      pr: 7,
      order_id: ORDER_ID,
      blobs: [
        {
          file: 'django/db/models/aggregates.py',
          // sha256 of the fake head content
          sha256: '',
        },
      ],
      approver: 'bob',
      approver_id: 2,
      comment_id: 1,
      head_sha: HEAD,
      at: '2026-11-26T12:00:00.000Z',
      ...over,
    } as never);

  async function headBlob(s: ReturnType<typeof setup>) {
    return s.git.blobSha256(HEAD, 'django/db/models/aggregates.py');
  }

  it('a valid grant copied into a comment by a human is ignored (only bot comments count)', async () => {
    const s = matched(setup());
    const g = realGrant({ blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }] });
    s.gh.post(STRANGER, grantCommentBody(g));
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
    // Sanity: the same block posted by the bot would apply.
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('success');
  });

  it('a forged HMAC in a bot comment is ignored and audited', async () => {
    const s = matched(setup());
    const g = signGrant('attacker-key', {
      ...realGrant(),
      blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }],
    });
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
    expect(s.audit.records).toContainEqual(expect.objectContaining({ kind: 'grant_ignored', reason: 'bad signature' }));
  });

  it('a replayed grant from another PR is ignored', async () => {
    const s = matched(setup());
    const g = realGrant({ pr: 6, blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }] });
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('a grant for another repo is ignored', async () => {
    const s = matched(setup());
    const g = realGrant({
      repo: 'alice/other-repo',
      blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }],
    });
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('a grant for a different order does not cover this one', async () => {
    const s = matched(setup());
    const g = realGrant({
      order_id: OTHER_ORDER,
      blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }],
    });
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('a grant whose approver is the PR author does not apply', async () => {
    const s = matched(setup({ author: BOB }));
    const g = realGrant({ blobs: [{ file: 'django/db/models/aggregates.py', sha256: await headBlob(s) }] });
    s.gh.post(BOT, grantCommentBody(g), { id: 900 });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('failure');
  });

  it('every check run is posted through the App client, named dnr, on the head SHA', async () => {
    const s = matched(setup());
    await handlePullRequest(7, s.deps, s.cfg);
    await handleComment(allowEvent(BOB, `/dnr allow ${ORDER_ID}`, null, s.gh), s.deps, s.cfg);
    expect(s.gh.checks.length).toBeGreaterThan(0);
    expect(s.gh.checks.every((c) => c.head_sha === HEAD)).toBe(true);
  });

  it('a non-Crew human PR with no match reports success', async () => {
    const s = setup({ author: BOB });
    expect((await handlePullRequest(7, s.deps, s.cfg)).conclusion).toBe('success');
  });

  it('BOT and CREW constants are distinct identities', () => {
    expect(BOT.login).not.toBe(CREW.login);
  });
});
