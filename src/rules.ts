/**
 * Identity, permission and path rules (DNR plan §12.5). Pure functions: every input comes from
 * the GitHub API or the event payload, so the tests can drive each rule directly.
 */

export const ORDER_ID = /^dnr-[0-9a-f]{10}$/;

/** A GitHub user as the REST API returns it (the fields the rules read). */
export interface GhUser {
  login: string;
  id: number;
  type: string; // 'User' | 'Bot' | 'Organization' | 'Mannequin'
}

/** `GET /repos/{o}/{r}/collaborators/{u}/permission` → `permission` (maintain reads as write). */
export type Permission = 'admin' | 'write' | 'read' | 'none';

export interface IdentityPolicy {
  /** The dnr-bot App's bot user, `<app-slug>[bot]`. */
  botLogin: string;
  /** Logins (case-insensitive) that are Crew or other automation and never count as a human. */
  automationLogins: string[];
}

/** Paths a PR may only change when its author is a write-or-above human (§12.5 Orders). */
export function isProtectedPath(path: string): boolean {
  // Case-folded on purpose: stricter than GitHub, which only reads `.github/` exactly.
  const p = path.replace(/^\.\/+/, '').toLowerCase();
  return p === '.github' || p === '.dnr' || p.startsWith('.github/') || p.startsWith('.dnr/');
}

export function protectedPaths(paths: Iterable<string>): string[] {
  return [...new Set([...paths].filter(isProtectedPath))].sort();
}

export function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Why `user` is not a human for DNR purposes, or null when it is one. Bots, Apps acting as a
 * user, the dnr-bot itself and the configured Crew identities never count.
 */
export function notHumanReason(user: GhUser, policy: IdentityPolicy): string | null {
  if (sameLogin(user.login, policy.botLogin)) return 'it is the dnr-bot itself';
  if (user.type !== 'User') return `it is a ${user.type} account`;
  if (/\[bot\]$/i.test(user.login)) return 'it is a bot account';
  if (policy.automationLogins.some((l) => sameLogin(l, user.login)))
    return 'it is a Crew automation identity';
  return null;
}

export function isWriteOrAbove(p: Permission | string | null | undefined): boolean {
  return p === 'admin' || p === 'write' || p === 'maintain';
}

/** The minimal comment shape the override rules read (REST `issue_comment`). */
export interface GhComment {
  id: number;
  body: string;
  user: GhUser;
  performed_via_github_app: { id: number; slug?: string } | null;
  created_at?: string;
}

/** Parse `/dnr allow <order_id>` from the first line of a comment. */
export function parseAllow(body: string): { orderId: string } | { error: string } | null {
  const first = (body.split(/\r?\n/, 1)[0] ?? '').trim();
  if (!/^\/dnr\s+allow(\s|$)/.test(first)) return null;
  const parts = first.split(/\s+/);
  if (parts.length !== 3) return { error: 'usage: `/dnr allow <order_id>` with exactly one order id' };
  const id = parts[2] as string;
  if (!ORDER_ID.test(id)) return { error: 'the order id must look like `dnr-` followed by 10 hex digits' };
  return { orderId: id };
}

/**
 * The cheap pre-filter of the issue_comment job (§12.5 Overrides), mirrored from the workflow
 * `if:` so the bot never relies on it: a PR comment, starting with `/dnr allow`, not from the
 * bot, and not performed via any GitHub App. Returns the reason to skip silently, or null.
 */
export function commentSkipReason(
  event: { issue?: { pull_request?: unknown }; comment?: GhComment },
  policy: IdentityPolicy,
): string | null {
  if (!event.issue?.pull_request) return 'not a pull request comment';
  const c = event.comment;
  if (!c) return 'no comment in the event';
  if (!c.body.startsWith('/dnr allow')) return 'not a /dnr allow comment';
  if (sameLogin(c.user.login, policy.botLogin)) return "the bot's own comment";
  if (c.performed_via_github_app !== null && c.performed_via_github_app !== undefined)
    return `posted via the GitHub App ${c.performed_via_github_app.slug ?? c.performed_via_github_app.id}`;
  if (c.user.type !== 'User') return `posted by a ${c.user.type} account`;
  return null;
}

/** Who may override (§12.5 Override → Who counts). Returns the rejection reason or null. */
export function overrideRejection(input: {
  commenter: GhUser;
  permission: Permission | string;
  prAuthor: GhUser;
  policy: IdentityPolicy;
  allowAuthorOverride: boolean;
}): string | null {
  const nh = notHumanReason(input.commenter, input.policy);
  if (nh) return `@${input.commenter.login} cannot override: ${nh}`;
  if (!input.allowAuthorOverride && input.commenter.id === input.prAuthor.id)
    return `@${input.commenter.login} cannot override: the pull request author cannot approve their own re-application`;
  if (!isWriteOrAbove(input.permission))
    return `@${input.commenter.login} cannot override: write access or above is required (has ${input.permission})`;
  return null;
}

/** May this PR change `.github/**` or `.dnr/**`? (§12.5 Orders). Returns the rejection or null. */
export function protectedPathRejection(input: {
  author: GhUser;
  permission: Permission | string;
  policy: IdentityPolicy;
}): string | null {
  const nh = notHumanReason(input.author, input.policy);
  if (nh) return `the author @${input.author.login} is not a human maintainer (${nh})`;
  if (!isWriteOrAbove(input.permission))
    return `the author @${input.author.login} has ${input.permission} access; write or above is required`;
  return null;
}
