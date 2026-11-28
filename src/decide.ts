/**
 * Pure decision logic (plan §12.5): grants, the protected-path rule, the conclusion, and the
 * override gate. No I/O: the orchestrator (bot.ts) fetches the GitHub objects and passes them in.
 */
import type { AuditRecord } from './audit';
import type { Conclusion } from './github';
import { grantCovers, parseGrantComment, type SignedGrant, signGrant, verifyGrant } from './grant';
import {
  commentSkipReason,
  type GhComment,
  type GhUser,
  type IdentityPolicy,
  isWriteOrAbove,
  notHumanReason,
  overrideRejection,
  type Permission,
  parseAllow,
  protectedPathRejection,
  protectedPaths,
  sameLogin,
} from './rules';
import type { Crossing, RangeScan } from './scan';

export interface BotConfig {
  repo: string;
  botLogin: string;
  automationLogins: string[];
  allowAuthorOverride: boolean;
  hmacKey: string;
  playgroundUrl: string;
  serverUrl: string;
  runUrl?: string;
  maxCommits: number;
  now: () => Date;
}

export function policyOf(cfg: BotConfig): IdentityPolicy {
  return { botLogin: cfg.botLogin, automationLogins: cfg.automationLogins };
}

/** The bot's own comments: authored by `<slug>[bot]`, a Bot account nobody else can post as. */
export function isOwnComment(c: GhComment, cfg: BotConfig): boolean {
  return sameLogin(c.user.login, cfg.botLogin) && c.user.type === 'Bot';
}

export interface VerifiedGrant {
  grant: SignedGrant;
  commentId: number;
}

/** Verified grants from the bot's own comments only (§12.5 Grant persistence). */
export function readGrants(
  comments: GhComment[],
  cfg: BotConfig,
  pr: number,
): { grants: VerifiedGrant[]; ignored: Array<{ commentId: number; reason: string }> } {
  const grants: VerifiedGrant[] = [];
  const ignored: Array<{ commentId: number; reason: string }> = [];
  for (const c of comments) {
    if (!isOwnComment(c, cfg)) continue;
    for (const cand of parseGrantComment(c.body)) {
      const v = verifyGrant(cfg.hmacKey, cand, { repo: cfg.repo, pr });
      if (v.ok) grants.push({ grant: v.grant, commentId: c.id });
      else ignored.push({ commentId: c.id, reason: v.reason });
    }
  }
  return { grants, ignored };
}

export interface Match extends Crossing {
  grant: SignedGrant | null;
  grantCommentId: number | null;
}

export interface Evaluation {
  scan: RangeScan;
  prNumber: number;
  matches: Match[];
  protectedChanged: string[];
  protectedRejection: string | null;
  conclusion: Conclusion;
  audit: AuditRecord[];
}

export interface PullFacts {
  number: number;
  author: GhUser;
  /** `performed_via_github_app` of the PR's issue (an App opened the PR, maybe as a user). */
  creatorApp: { id: number; slug?: string } | null;
  /** `permission` of the author from the collaborator-permission endpoint. */
  authorPermission: Permission | string;
  comments: GhComment[];
  /** Current `permission` of each grant approver (re-checked on every run). */
  approverPermissions: Record<string, Permission | string>;
}

export function conclusionOf(e: {
  mode: RangeScan['mode'];
  error: string | null;
  protectedChanged: string[];
  protectedRejection: string | null;
  matches: Array<{ grant: unknown }>;
}): Conclusion {
  if (e.protectedChanged.length && e.protectedRejection) return 'failure'; // every mode
  const blocking = e.error !== null || e.matches.some((m) => m.grant === null);
  if (!blocking) return 'success';
  return e.mode === 'warn-only' ? 'neutral' : 'failure';
}

export function evaluate(scan: RangeScan, pr: PullFacts, cfg: BotConfig): Evaluation {
  const now = cfg.now().toISOString();
  const audit: AuditRecord[] = [];
  const protectedChanged = protectedPaths(scan.changedPaths);
  let protectedRejection: string | null = null;
  if (protectedChanged.length)
    protectedRejection = pr.creatorApp
      ? `the pull request was opened via the GitHub App ${pr.creatorApp.slug ?? pr.creatorApp.id}`
      : protectedPathRejection({ author: pr.author, permission: pr.authorPermission, policy: policyOf(cfg) });

  const { grants, ignored } = readGrants(pr.comments, cfg, pr.number);
  for (const i of ignored)
    audit.push({ at: now, kind: 'grant_ignored', repo: cfg.repo, pr: pr.number, comment_id: i.commentId, reason: i.reason });

  const matches: Match[] = scan.crossings.map((c) => {
    const m: Match = { ...c, grant: null, grantCommentId: null };
    if (!c.order) return m;
    for (const { grant, commentId } of grants) {
      if (!grantCovers(grant, c.order_id, c.headBlobs)) continue;
      if (!cfg.allowAuthorOverride && grant.approver_id === pr.author.id) continue;
      if (!isWriteOrAbove(pr.approverPermissions[grant.approver])) continue;
      m.grant = grant;
      m.grantCommentId = commentId;
      audit.push({
        at: now,
        kind: 'grant_applied',
        repo: cfg.repo,
        pr: pr.number,
        order_id: c.order_id,
        actor: grant.approver,
        comment_id: commentId,
        head_sha: scan.headSha,
      });
      break;
    }
    return m;
  });
  return {
    scan,
    prNumber: pr.number,
    matches,
    protectedChanged,
    protectedRejection,
    conclusion: conclusionOf({ mode: scan.mode, error: scan.error, protectedChanged, protectedRejection, matches }),
    audit,
  };
}

/** Approver logins whose permission `evaluate` needs (from verified grants only). */
export function approversToCheck(comments: GhComment[], cfg: BotConfig, pr: number): string[] {
  return [...new Set(readGrants(comments, cfg, pr).grants.map((g) => g.grant.approver))];
}

export type Gate =
  | { kind: 'skip'; reason: string }
  | { kind: 'reject'; reason: string; orderId?: string }
  | { kind: 'proceed'; orderId: string; comment: GhComment };

/** First half of `/dnr allow`: the event filter and who may override (§12.5 Override). */
export function overrideGate(
  event: { issue?: { number?: number; pull_request?: unknown }; comment?: GhComment },
  facts: { prState: string; prAuthor: GhUser; commenterPermission: Permission | string } | null,
  cfg: BotConfig,
): Gate {
  const policy = policyOf(cfg);
  const skip = commentSkipReason(event, policy);
  if (skip) return { kind: 'skip', reason: skip };
  const comment = event.comment as GhComment;
  const parsed = parseAllow(comment.body);
  if (!parsed) return { kind: 'skip', reason: 'not a /dnr allow command' };
  if ('error' in parsed) return { kind: 'reject', reason: parsed.error };
  if (!facts) return { kind: 'proceed', orderId: parsed.orderId, comment };
  if (facts.prState !== 'open') return { kind: 'reject', reason: 'the pull request is not open', orderId: parsed.orderId };
  const who = overrideRejection({
    commenter: comment.user,
    permission: notHumanReason(comment.user, policy) ? 'none' : facts.commenterPermission,
    prAuthor: facts.prAuthor,
    policy,
    allowAuthorOverride: cfg.allowAuthorOverride,
  });
  if (who) return { kind: 'reject', reason: who, orderId: parsed.orderId };
  if (!cfg.hmacKey)
    return {
      kind: 'reject',
      reason: 'this run has no grant key (DNR_GRANT_HMAC_KEY in the dnr-grants environment)',
      orderId: parsed.orderId,
    };
  return { kind: 'proceed', orderId: parsed.orderId, comment };
}

/** Second half: given a completed evaluation at head, the grant to post (or why not). */
export function grantFor(
  ev: Evaluation,
  orderId: string,
  comment: GhComment,
  cfg: BotConfig,
): { kind: 'grant'; grant: SignedGrant } | { kind: 'already'; grant: SignedGrant } | { kind: 'reject'; reason: string } {
  if (ev.scan.error) return { kind: 'reject', reason: `the scan failed, so nothing was granted: ${ev.scan.error.slice(0, 200)}` };
  const m = ev.matches.find((x) => x.order_id === orderId);
  if (!m || !m.order)
    return {
      kind: 'reject',
      reason: `\`${orderId}\` is not matched by this pull request at ${ev.scan.headSha.slice(0, 10)}; nothing to allow`,
    };
  if (m.grant) return { kind: 'already', grant: m.grant };
  return {
    kind: 'grant',
    grant: signGrant(cfg.hmacKey, {
      v: 1,
      repo: cfg.repo,
      pr: ev.prNumber,
      order_id: orderId,
      blobs: m.headBlobs,
      approver: comment.user.login,
      approver_id: comment.user.id,
      comment_id: comment.id,
      head_sha: ev.scan.headSha,
      at: cfg.now().toISOString(),
    }),
  };
}

/** The reply to a rejected override. It quotes nothing from the comment but a validated id. */
export function rejectionReply(commentId: number, reason: string): string {
  const clean = reason.replace(/[\r\n]+/g, ' ').trim();
  return [
    '> [!WARNING]',
    `> **DNR override not applied** (comment \`${commentId}\`)`,
    '>',
    `> ${clean}`,
  ].join('\n');
}

/** Shortcut used before asking GitHub for a permission: non-humans never count. */
export function notHumanFor(user: GhUser, cfg: BotConfig): boolean {
  return notHumanReason(user, policyOf(cfg)) !== null;
}
