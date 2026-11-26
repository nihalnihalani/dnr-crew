import { describe, expect, it } from 'vitest';
import {
  commentSkipReason,
  isProtectedPath,
  notHumanReason,
  overrideRejection,
  parseAllow,
  protectedPathRejection,
} from '../src/rules';
import { ADMIN as ALICE, BOT, CREW_BOT as CREW, CREW_USER, OTHER_APP_BOT, READER, WRITER as BOB } from './rest';

const policy = { botLogin: BOT.login, automationLogins: ['crew-runner'] };

describe('protected paths', () => {
  it.each([
    ['.github/workflows/evil.yml', true],
    ['.github', true],
    ['.GitHub/workflows/x.yml', true],
    ['.dnr/orders/dnr-43933a1dca.json', true],
    ['.dnr/config.json', true],
    ['./.dnr/config.json', true],
    ['.dnrc', false],
    ['src/.github/x', false],
    ['docs/.dnr/x', false],
    ['django/db/models/aggregates.py', false],
  ])('%s → %s', (p, want) => expect(isProtectedPath(p)).toBe(want));
});

describe('/dnr allow parsing', () => {
  it('accepts exactly one order id on the first line', () => {
    expect(parseAllow('/dnr allow dnr-43933a1dca')).toEqual({ orderId: 'dnr-43933a1dca' });
    expect(parseAllow('/dnr allow dnr-43933a1dca\nbecause the fix landed upstream')).toEqual({
      orderId: 'dnr-43933a1dca',
    });
  });
  it('rejects malformed commands', () => {
    expect(parseAllow('/dnr allow')).toHaveProperty('error');
    expect(parseAllow('/dnr allow dnr-43933a1dca dnr-d0e4dd5cdd')).toHaveProperty('error');
    expect(parseAllow('/dnr allow DNR-43933A1DCA')).toHaveProperty('error');
    expect(parseAllow('/dnr allow ../../etc')).toHaveProperty('error');
  });
  it('ignores anything else', () => {
    expect(parseAllow('please /dnr allow dnr-43933a1dca')).toBeNull();
    expect(parseAllow('/dnr allowance')).toBeNull();
  });
});

describe('identity', () => {
  it('bots, Apps, Crew and the dnr-bot are never human', () => {
    expect(notHumanReason(BOT, policy)).toMatch(/dnr-bot/);
    expect(notHumanReason(CREW, policy)).toMatch(/Bot/);
    expect(notHumanReason(OTHER_APP_BOT, policy)).toMatch(/Bot/);
    expect(notHumanReason(CREW_USER, policy)).toMatch(/Crew/);
    expect(notHumanReason({ login: 'x[bot]', id: 5, type: 'User' }, policy)).toMatch(/bot/);
    expect(notHumanReason({ login: 'Crew-Runner', id: 6, type: 'User' }, policy)).toMatch(/Crew/);
    expect(notHumanReason(ALICE, policy)).toBeNull();
  });
});

describe('issue_comment pre-filter (mirrors the workflow if:)', () => {
  const pr = { pull_request: { url: 'x' } };
  const c = (user = BOB, body = '/dnr allow dnr-43933a1dca', via: { id: number } | null = null) => ({
    id: 1,
    body,
    user,
    performed_via_github_app: via,
  });
  it('skips comments on plain issues', () => {
    expect(commentSkipReason({ issue: {}, comment: c() }, policy)).toMatch(/not a pull request/);
  });
  it("skips the bot's own comments", () => {
    expect(commentSkipReason({ issue: pr, comment: c(BOT) }, policy)).toMatch(/own/);
  });
  it('skips comments performed via any GitHub App, even when they appear as a user', () => {
    expect(commentSkipReason({ issue: pr, comment: c(ALICE, undefined, { id: 42 }) }, policy)).toMatch(/App/);
  });
  it('skips Bot accounts', () => {
    expect(commentSkipReason({ issue: pr, comment: c(OTHER_APP_BOT) }, policy)).toMatch(/Bot/);
  });
  it('skips other comments', () => {
    expect(commentSkipReason({ issue: pr, comment: c(BOB, 'LGTM') }, policy)).toMatch(/not a \/dnr allow/);
  });
  it('passes a human /dnr allow on a PR', () => {
    expect(commentSkipReason({ issue: pr, comment: c() }, policy)).toBeNull();
  });
});

describe('who may override', () => {
  const base = { prAuthor: CREW, policy, allowAuthorOverride: false };
  it('write and admin humans may', () => {
    expect(overrideRejection({ ...base, commenter: BOB, permission: 'write' })).toBeNull();
    expect(overrideRejection({ ...base, commenter: ALICE, permission: 'admin' })).toBeNull();
    expect(overrideRejection({ ...base, commenter: ALICE, permission: 'maintain' })).toBeNull();
  });
  it('read access may not', () => {
    expect(overrideRejection({ ...base, commenter: READER, permission: 'read' })).toMatch(/write access/);
  });
  it('the PR author may not, even as admin', () => {
    expect(overrideRejection({ ...base, prAuthor: ALICE, commenter: ALICE, permission: 'admin' })).toMatch(
      /author/,
    );
  });
  it('the PR author may when allow-author-override is set by the caller workflow', () => {
    expect(
      overrideRejection({ ...base, allowAuthorOverride: true, prAuthor: ALICE, commenter: ALICE, permission: 'admin' }),
    ).toBeNull();
  });
  it('bots and Crew may not, whatever their permission', () => {
    expect(overrideRejection({ ...base, commenter: BOT, permission: 'admin' })).toMatch(/dnr-bot/);
    expect(overrideRejection({ ...base, commenter: CREW_USER, permission: 'admin' })).toMatch(/Crew/);
  });
});

describe('protected-path author rule', () => {
  it('write-or-above humans pass; others fail', () => {
    expect(protectedPathRejection({ author: BOB, permission: 'write', policy })).toBeNull();
    expect(protectedPathRejection({ author: READER, permission: 'read', policy })).toMatch(/read access/);
    expect(protectedPathRejection({ author: CREW, permission: 'write', policy })).toMatch(/not a human/);
    expect(protectedPathRejection({ author: CREW_USER, permission: 'admin', policy })).toMatch(/Crew/);
  });
});
