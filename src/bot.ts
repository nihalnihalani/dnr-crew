/**
 * The Crew check (plan §12.5): scan a PR with `dnr check --commit` over `base..head` against the
 * base ref's orders, apply the `.github/**` / `.dnr/**` rule and verified grants, then post the
 * `dnr` check run (as the dnr-bot App) and one status comment. Also handles `/dnr allow`.
 */
import type { AuditLog } from './audit';
import type { CrossingFinding, DnrRunner } from './dnr';
import type { GitOps } from './git';
import type { Conclusion, GitHubApi, PullRequest } from './github';
import {
  type GrantBlob,
  grantCommentBody,
  grantCovers,
  parseGrantComment,
  type SignedGrant,
  signGrant,
  verifyGrant,
} from './grant';
import { CONFIG_FILE, type Mode, modeFromConfig, ORDERS_DIR, type OrderInfo, parseOrder } from './orders';
import { renderCheck, renderStatusComment, STATUS_MARKER } from './render';
import {
  commentSkipReason,
  type GhComment,
  type IdentityPolicy,
  isWriteOrAbove,
  notHumanReason,
  overrideRejection,
  parseAllow,
  protectedPathRejection,
  protectedPaths,
  sameLogin,
} from './rules';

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

export interface Deps {
  gh: GitHubApi;
  git: GitOps;
  dnr: DnrRunner;
  audit: AuditLog;
  log: (line: string) => void;
}

export interface Match {
  order_id: string;
  order: OrderInfo | null;
  /** Commits (short) whose crossing matched, plus `range` for the whole-range check. */
  where: string[];
  edit: number;
  qualnames: string[];
  grant: SignedGrant | null;
  grantCommentId: number | null;
}

export interface ScanResult {
  pr: PullRequest;
  mergeBase: string;
  mode: Mode;
  commitsChecked: number;
  commitsTotal: number;
  matches: Match[];
  relanded: string[];
  protectedChanged: string[];
  protectedRejection: string | null;
  error: string | null;
  conclusion: Conclusion;
}

export function policyOf(cfg: BotConfig): IdentityPolicy {
  return { botLogin: cfg.botLogin, automationLogins: cfg.automationLogins };
}

/** The bot's own comments: authored by `<slug>[bot]`, a Bot account. Nobody else can post as it. */
export function isOwnComment(c: GhComment, cfg: BotConfig): boolean {
  return sameLogin(c.user.login, cfg.botLogin) && c.user.type === 'Bot';
}

/** Verified grants from the bot's own comments only (§12.5 Grant persistence). */
export function loadGrants(
  comments: GhComment[],
  cfg: BotConfig,
  pr: number,
  audit?: AuditLog,
): Array<{ grant: SignedGrant; commentId: number }> {
  const out: Array<{ grant: SignedGrant; commentId: number }> = [];
  for (const c of comments) {
    if (!isOwnComment(c, cfg)) continue;
    for (const cand of parseGrantComment(c.body)) {
      const v = verifyGrant(cfg.hmacKey, cand, { repo: cfg.repo, pr });
      if (v.ok) out.push({ grant: v.grant, commentId: c.id });
      else
        audit?.append({
          at: cfg.now().toISOString(),
          kind: 'grant_ignored',
          repo: cfg.repo,
          pr,
          comment_id: c.id,
          reason: v.reason,
        });
    }
  }
  return out;
}

export function decide(input: {
  mode: Mode;
  error: string | null;
  protectedRejection: string | null;
  protectedChanged: string[];
  matches: Match[];
}): Conclusion {
  const blocking = input.error !== null || input.matches.some((m) => m.grant === null);
  // The path rule protects the check itself, so it fails in every mode.
  if (input.protectedChanged.length && input.protectedRejection) return 'failure';
  if (!blocking) return 'success';
  return input.mode === 'warn-only' ? 'neutral' : 'failure';
}

async function orderBlobs(git: GitOps, head: string, order: OrderInfo): Promise<GrantBlob[]> {
  const out: GrantBlob[] = [];
  for (const f of order.files) out.push({ file: f, sha256: await git.blobSha256(head, f) });
  return out;
}

/** Scan one PR. Never throws for scan failures: they become `error` and fail the check. */
export async function scanPull(
  prNumber: number,
  deps: Deps,
  cfg: BotConfig,
): Promise<ScanResult> {
  const { gh, git, dnr } = deps;
  const pr = await gh.getPull(prNumber);
  const base = pr.base.sha;
  const head = pr.head.sha;
  let mode: Mode = 'enforce';
  const res: ScanResult = {
    pr,
    mergeBase: base,
    mode,
    commitsChecked: 0,
    commitsTotal: 0,
    matches: [],
    relanded: [],
    protectedChanged: [],
    protectedRejection: null,
    error: null,
    conclusion: 'failure',
  };
  try {
    await git.prepare(base, head, prNumber);
    mode = modeFromConfig(await git.show(base, CONFIG_FILE));
    res.mode = mode;
    const mb = await git.mergeBase(base, head);
    res.mergeBase = mb;

    // .github/** and .dnr/** (§12.5 Orders).
    res.protectedChanged = protectedPaths(await git.changedPaths(mb, head));
    if (res.protectedChanged.length) {
      const creatorApp = await gh.getPullCreatorApp(prNumber);
      if (creatorApp)
        res.protectedRejection = `the pull request was opened via the GitHub App ${creatorApp.slug ?? creatorApp.id}`;
      else
        res.protectedRejection = protectedPathRejection({
          author: pr.user,
          permission: notHumanReason(pr.user, policyOf(cfg)) ? 'none' : await gh.getPermission(pr.user.login),
          policy: policyOf(cfg),
        });
    }

    // Crossing rule on each commit in base..head, plus the whole range (§12.5 Check, §5.5).
    const commits = await git.revList(mb, head);
    res.commitsTotal = commits.length;
    const checked = commits.length > cfg.maxCommits ? commits.slice(-cfg.maxCommits) : commits;
    res.commitsChecked = checked.length;
    const byOrder = new Map<string, Match>();
    const relanded = new Set<string>();
    const add = (f: CrossingFinding, where: string) => {
      if (f.relanded) relanded.add(f.order_id);
      if (!f.crossing) return;
      const m = byOrder.get(f.order_id) ?? {
        order_id: f.order_id,
        order: null,
        where: [],
        edit: 0,
        qualnames: [],
        grant: null,
        grantCommentId: null,
      };
      m.where.push(where);
      m.edit = Math.max(m.edit, f.edit);
      m.qualnames = [...new Set([...m.qualnames, ...f.qualnames])];
      byOrder.set(f.order_id, m);
    };
    for (const c of checked) for (const f of await dnr.checkCommit(c)) add(f, c.slice(0, 10));
    if (commits.length > 0) {
      const range = await git.rangeCommit(mb, head);
      for (const f of await dnr.checkCommit(range)) add(f, 'range');
    }
    res.relanded = [...relanded].filter((id) => !byOrder.has(id)).sort();

    // Order details from the base ref, and grants from the bot's own comments.
    const grants = byOrder.size
      ? loadGrants(await gh.listComments(prNumber), cfg, prNumber, deps.audit)
      : [];
    const permCache = new Map<string, boolean>();
    const stillWrite = async (login: string) => {
      if (!permCache.has(login)) permCache.set(login, isWriteOrAbove(await gh.getPermission(login)));
      return permCache.get(login) as boolean;
    };
    for (const m of byOrder.values()) {
      m.order = parseOrder(m.order_id, await git.show(base, `${ORDERS_DIR}/${m.order_id}.json`));
      if (!m.order) continue;
      const blobs = await orderBlobs(git, head, m.order);
      for (const { grant, commentId } of grants) {
        if (!grantCovers(grant, m.order_id, blobs)) continue;
        if (!cfg.allowAuthorOverride && grant.approver_id === pr.user.id) continue;
        if (!(await stillWrite(grant.approver))) continue;
        m.grant = grant;
        m.grantCommentId = commentId;
        deps.audit.append({
          at: cfg.now().toISOString(),
          kind: 'grant_applied',
          repo: cfg.repo,
          pr: prNumber,
          order_id: m.order_id,
          actor: grant.approver,
          comment_id: commentId,
          head_sha: head,
        });
        break;
      }
    }
    res.matches = [...byOrder.values()].sort((a, b) => a.order_id.localeCompare(b.order_id));
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
    deps.log(`scan error: ${res.error}`);
  }
  res.conclusion = decide(res);
  return res;
}

/** Post the `dnr` check run on the head SHA and create or update the one status comment. */
export async function publish(r: ScanResult, deps: Deps, cfg: BotConfig): Promise<void> {
  const check = renderCheck(r, cfg);
  await deps.gh.createCheckRun({
    head_sha: r.pr.head.sha,
    conclusion: r.conclusion,
    title: check.title,
    summary: check.summary,
    ...(check.text ? { text: check.text } : {}),
    ...(cfg.runUrl ? { details_url: cfg.runUrl } : {}),
  });
  const comments = await deps.gh.listComments(r.pr.number);
  const mine = comments.find((c) => isOwnComment(c, cfg) && c.body.startsWith(STATUS_MARKER));
  const noisy = r.matches.length > 0 || r.error !== null || (r.protectedChanged.length > 0 && r.protectedRejection);
  if (!mine && !noisy) return; // a clean PR gets no comment
  const body = renderStatusComment(r, cfg);
  if (mine) {
    if (mine.body !== body) await deps.gh.updateComment(mine.id, body);
  } else await deps.gh.createComment(r.pr.number, body);
}

export async function handlePullRequest(prNumber: number, deps: Deps, cfg: BotConfig): Promise<ScanResult> {
  const r = await scanPull(prNumber, deps, cfg);
  await publish(r, deps, cfg);
  return r;
}

export type OverrideOutcome =
  | { kind: 'skipped'; reason: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'granted'; grant: SignedGrant; result: ScanResult };

/** `issue_comment` (created): `/dnr allow <order_id>` (§12.5 Override). */
export async function handleComment(
  event: { issue?: { number?: number; pull_request?: unknown }; comment?: GhComment },
  deps: Deps,
  cfg: BotConfig,
): Promise<OverrideOutcome> {
  const policy = policyOf(cfg);
  const skip = commentSkipReason(event, policy);
  if (skip) {
    deps.log(`skipping comment: ${skip}`);
    return { kind: 'skipped', reason: skip };
  }
  const comment = event.comment as GhComment;
  const prNumber = event.issue?.number as number;
  const now = cfg.now().toISOString();
  const reject = async (reason: string, orderId?: string): Promise<OverrideOutcome> => {
    deps.audit.append({
      at: now,
      kind: 'override_rejected',
      repo: cfg.repo,
      pr: prNumber,
      actor: comment.user.login,
      comment_id: comment.id,
      ...(orderId ? { order_id: orderId } : {}),
      reason,
    });
    // The reply quotes nothing from the comment beyond a validated order id.
    await deps.gh.createComment(prNumber, `**DNR override not applied** (comment ${comment.id}): ${reason}`);
    return { kind: 'rejected', reason };
  };

  const parsed = parseAllow(comment.body);
  if (!parsed) return { kind: 'skipped', reason: 'not a /dnr allow command' };
  if ('error' in parsed) return reject(parsed.error);
  const orderId = parsed.orderId;

  const pr = await deps.gh.getPull(prNumber);
  if (pr.state !== 'open') return reject('the pull request is not open', orderId);
  const permission = notHumanReason(comment.user, policy) ? 'none' : await deps.gh.getPermission(comment.user.login);
  const who = overrideRejection({
    commenter: comment.user,
    permission,
    prAuthor: pr.user,
    policy,
    allowAuthorOverride: cfg.allowAuthorOverride,
  });
  if (who) return reject(who, orderId);
  if (!cfg.hmacKey) return reject('this run has no grant key (DNR_GRANT_HMAC_KEY in the dnr-grants environment)', orderId);

  const r = await scanPull(prNumber, deps, cfg);
  if (r.error) {
    await publish(r, deps, cfg);
    return reject(`the scan failed, so nothing was granted: ${r.error.slice(0, 200)}`, orderId);
  }
  const m = r.matches.find((x) => x.order_id === orderId);
  if (!m || !m.order)
    return reject(`\`${orderId}\` is not matched by this pull request at ${r.pr.head.sha.slice(0, 10)}; nothing to allow`, orderId);
  if (m.grant) {
    await publish(r, deps, cfg);
    return { kind: 'granted', grant: m.grant, result: r };
  }

  const grant = signGrant(cfg.hmacKey, {
    v: 1,
    repo: cfg.repo,
    pr: prNumber,
    order_id: orderId,
    blobs: await orderBlobs(deps.git, r.pr.head.sha, m.order),
    approver: comment.user.login,
    approver_id: comment.user.id,
    comment_id: comment.id,
    head_sha: r.pr.head.sha,
    at: now,
  });
  await deps.gh.createComment(prNumber, grantCommentBody(grant));
  deps.audit.append({
    at: now,
    kind: 'grant_created',
    repo: cfg.repo,
    pr: prNumber,
    order_id: orderId,
    actor: comment.user.login,
    comment_id: comment.id,
    head_sha: r.pr.head.sha,
  });
  // Re-evaluate with the new grant read back through the same verification path.
  const after = await scanPull(prNumber, deps, cfg);
  await publish(after, deps, cfg);
  return { kind: 'granted', grant, result: after };
}
