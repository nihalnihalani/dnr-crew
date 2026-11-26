/**
 * GitHub-shaped inputs built from GitHub's documented REST examples (test/fixtures/github-rest,
 * extracted by scripts/fetch-rest-examples.sh from github/rest-api-description at the commit in
 * SOURCE.json). Each helper starts from a documented object and changes only the named fields.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GhComment, GhUser } from '../src/rules';

const load = (n: string) => JSON.parse(readFileSync(resolve(__dirname, 'fixtures/github-rest', `${n}.json`), 'utf8'));

/** GET /repos/{o}/{r}/issues/comments/{id} example ("Me too" by octocat, performed_via_github_app: null). */
export const DOC_COMMENT = load('issue-comment');
/** GET /repos/{o}/{r}/issues/{n} example (has `pull_request`, so it is a PR's issue). */
export const DOC_ISSUE = load('issue');
/** GET /repos/{o}/{r}/pulls/{n} example. */
export const DOC_PULL = load('pull-request');
/** GET /repos/{o}/{r}/collaborators/{u}/permission example (admin). */
export const DOC_PERMISSION = load('collaborator-permission');
/** GET /app example (`octoapp`, id 1): the shape of `performed_via_github_app`. */
export const DOC_APP = load('integration');

/** The documented `simple-user`, with login/id/type replaced. */
export function user(login: string, id: number, type: 'User' | 'Bot' = 'User'): GhUser {
  return { ...structuredClone(DOC_COMMENT.user), login, id, type };
}

let nextId = 5000;
/** The documented issue comment, with body, user and performed_via_github_app replaced. */
export function comment(u: GhUser, body: string, viaApp: { id: number; slug: string } | null = null): GhComment {
  return {
    ...structuredClone(DOC_COMMENT),
    id: nextId++,
    body,
    user: u,
    performed_via_github_app: viaApp ? { ...structuredClone(DOC_APP), id: viaApp.id, slug: viaApp.slug } : null,
  };
}

/** The `issue_comment` event fields the bot reads: `issue` (a PR's issue) and `comment`. */
export function commentEvent(c: GhComment, opts: { onPull?: boolean; number?: number } = {}) {
  const issue = { ...structuredClone(DOC_ISSUE), number: opts.number ?? 7 };
  if (opts.onPull === false) delete issue.pull_request;
  return { action: 'created', issue, comment: c };
}

export const BOT = user('dnr-bot[bot]', 900, 'Bot');
export const ADMIN = user('alice', 1);
export const WRITER = user('bob', 2);
export const READER = user('rita', 3);
export const OUTSIDER = user('mallory', 4);
export const CREW_BOT = user('kiro-crew[bot]', 800, 'Bot');
export const CREW_USER = user('crew-runner', 801);
export const OTHER_APP_BOT = user('evil-app[bot]', 700, 'Bot');
export const OTHER_APP = { id: 700, slug: 'evil-app' };
