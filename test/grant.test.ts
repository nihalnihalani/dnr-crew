import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  GRANT_MARKER,
  type GrantPayload,
  grantCommentBody,
  grantCovers,
  parseGrantComment,
  signGrant,
  verifyGrant,
} from '../src/grant';
import { randomBytes } from 'node:crypto';

const HMAC = randomBytes(32).toString('hex');
const REPO = 'alice/django-demo-crew';

const payload = (over: Partial<GrantPayload> = {}): GrantPayload => ({
  v: 1,
  repo: REPO,
  pr: 7,
  order_id: 'dnr-43933a1dca',
  blobs: [{ file: 'a.py', sha256: 'e'.repeat(64) }],
  approver: 'bob',
  approver_id: 2,
  comment_id: 55,
  head_sha: 'c'.repeat(40),
  at: '2026-11-26T12:00:00.000Z',
  ...over,
});

describe('grant signing', () => {
  it('canonical JSON sorts keys at every level', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });

  it('round-trips through the comment body', () => {
    const g = signGrant(HMAC, payload());
    const [parsed] = parseGrantComment(grantCommentBody(g));
    const v = verifyGrant(HMAC, parsed, { repo: REPO, pr: 7 });
    expect(v.ok).toBe(true);
  });

  it('rejects a forged signature', () => {
    const g = signGrant('another-key', payload());
    expect(verifyGrant(HMAC, g, { repo: REPO, pr: 7 })).toEqual({ ok: false, reason: 'bad signature' });
  });

  it('rejects any field edited after signing', () => {
    const g = signGrant(HMAC, payload());
    for (const edit of [
      { order_id: 'dnr-d0e4dd5cdd' },
      { pr: 8 },
      { repo: 'mallory/fork' },
      { approver: 'mallory' },
      { blobs: [{ file: 'a.py', sha256: 'f'.repeat(64) }] },
    ])
      expect(verifyGrant(HMAC, { ...g, ...edit }, { repo: REPO, pr: 7 })).toMatchObject({ ok: false });
  });

  it('binds the repo and the PR: a replayed grant for another PR or repo is refused', () => {
    const g = signGrant(HMAC, payload());
    expect(verifyGrant(HMAC, g, { repo: REPO, pr: 8 })).toMatchObject({ ok: false, reason: /PR #7/ });
    expect(verifyGrant(HMAC, g, { repo: 'alice/other', pr: 7 })).toMatchObject({ ok: false, reason: /alice\/django/ });
    // Repo comparison ignores case, as GitHub does.
    expect(verifyGrant(HMAC, g, { repo: REPO.toUpperCase(), pr: 7 }).ok).toBe(true);
  });

  it('refuses everything when the run has no key', () => {
    const g = signGrant(HMAC, payload());
    expect(verifyGrant('', g, { repo: REPO, pr: 7 }).ok).toBe(false);
    expect(() => signGrant('', payload())).toThrow();
  });

  it('extra unsigned keys do not ride along', () => {
    const g = signGrant(HMAC, payload());
    const v = verifyGrant(HMAC, { ...g, scope: 'all-orders' }, { repo: REPO, pr: 7 });
    expect(v.ok).toBe(true);
    expect(v.ok && 'scope' in v.grant).toBe(false);
  });

  it('only parses blocks in a comment that starts with the grant marker', () => {
    const g = signGrant(HMAC, payload());
    expect(parseGrantComment(`hello\n${grantCommentBody(g)}`)).toEqual([]);
    expect(parseGrantComment(`${GRANT_MARKER}\n\`\`\`json\nnot json\n\`\`\``)).toEqual([]);
  });

  it('covers only the same order with exactly the same blobs', () => {
    const g = signGrant(HMAC, payload());
    expect(grantCovers(g, 'dnr-43933a1dca', [{ file: 'a.py', sha256: 'e'.repeat(64) }])).toBe(true);
    expect(grantCovers(g, 'dnr-43933a1dca', [{ file: 'a.py', sha256: 'f'.repeat(64) }])).toBe(false);
    expect(grantCovers(g, 'dnr-d0e4dd5cdd', [{ file: 'a.py', sha256: 'e'.repeat(64) }])).toBe(false);
    expect(
      grantCovers(g, 'dnr-43933a1dca', [
        { file: 'a.py', sha256: 'e'.repeat(64) },
        { file: 'b.py', sha256: 'e'.repeat(64) },
      ]),
    ).toBe(false);
  });
});
