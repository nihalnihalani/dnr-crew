/**
 * Orchestration only (plan §12.5): fetch the GitHub facts, run the real range scan, apply the
 * pure decision, post the `dnr` check run and one status comment as the dnr-bot App.
 * Decisions live in decide.ts, scan.ts and render.ts; this file is exercised against real GitHub
 * by scripts/acceptance.sh, never against a mock.
 */
import type { AuditLog } from './audit';
import {
  approversToCheck,
  type BotConfig,
  type Evaluation,
  evaluate,
  grantFor,
  isOwnComment,
  notHumanFor,
  overrideGate,
  rejectionReply,
} from './decide';
import type { DnrRunner } from './dnr';
import type { GitOps } from './git';
import type { GitHubApi } from './github';
import { grantCommentBody } from './grant';
import { renderCheck, renderStatusComment, STATUS_MARKER } from './render';
import type { GhComment, Permission } from './rules';
import { scanRange } from './scan';

export interface Deps {
  gh: GitHubApi;
  git: GitOps;
  dnr: DnrRunner;
  audit: AuditLog;
  log: (line: string) => void;
}

async function evaluatePull(n: number, deps: Deps, cfg: BotConfig): Promise<Evaluation> {
  const pr = await deps.gh.getPull(n);
  const scan = await scanRange(deps.git, deps.dnr, {
    baseSha: pr.base.sha,
    headSha: pr.head.sha,
    prNumber: n,
    maxCommits: cfg.maxCommits,
  });
  if (scan.error) deps.log(`scan error: ${scan.error}`);
  const comments = await deps.gh.listComments(n);
  const approverPermissions: Record<string, Permission> = {};
  for (const login of approversToCheck(comments, cfg, n))
    approverPermissions[login] = await deps.gh.getPermission(login);
  const ev = evaluate(
    scan,
    {
      number: n,
      author: pr.user,
      creatorApp: await deps.gh.getPullCreatorApp(n),
      authorPermission: notHumanFor(pr.user, cfg) ? 'none' : await deps.gh.getPermission(pr.user.login),
      comments,
      approverPermissions,
    },
    cfg,
  );
  for (const a of ev.audit) deps.audit.append(a);
  return ev;
}

async function publish(ev: Evaluation, deps: Deps, cfg: BotConfig): Promise<void> {
  const check = renderCheck(ev, cfg);
  await deps.gh.createCheckRun({
    head_sha: ev.scan.headSha,
    conclusion: ev.conclusion,
    title: check.title,
    summary: check.summary,
    ...(cfg.runUrl ? { details_url: cfg.runUrl } : {}),
  });
  const comments = await deps.gh.listComments(ev.prNumber);
  const mine = comments.find((c) => isOwnComment(c, cfg) && c.body.startsWith(STATUS_MARKER));
  const noisy =
    ev.matches.length > 0 || ev.scan.error !== null || (ev.protectedChanged.length > 0 && ev.protectedRejection);
  if (!mine && !noisy) return; // a clean PR gets no comment
  const body = renderStatusComment(ev, cfg);
  if (mine) {
    if (mine.body !== body) await deps.gh.updateComment(mine.id, body);
  } else await deps.gh.createComment(ev.prNumber, body);
}

export async function handlePullRequest(n: number, deps: Deps, cfg: BotConfig): Promise<Evaluation> {
  const ev = await evaluatePull(n, deps, cfg);
  await publish(ev, deps, cfg);
  return ev;
}

export type OverrideOutcome =
  | { kind: 'skipped'; reason: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'granted'; evaluation: Evaluation };

export async function handleComment(
  event: { issue?: { number?: number; pull_request?: unknown }; comment?: GhComment },
  deps: Deps,
  cfg: BotConfig,
): Promise<OverrideOutcome> {
  const pre = overrideGate(event, null, cfg);
  if (pre.kind === 'skip') {
    deps.log(`skipping comment: ${pre.reason}`);
    return { kind: 'skipped', reason: pre.reason };
  }
  const comment = event.comment as GhComment;
  const n = event.issue?.number as number;
  const reject = async (reason: string, orderId?: string): Promise<OverrideOutcome> => {
    deps.audit.append({
      at: cfg.now().toISOString(),
      kind: 'override_rejected',
      repo: cfg.repo,
      pr: n,
      actor: comment.user.login,
      comment_id: comment.id,
      ...(orderId ? { order_id: orderId } : {}),
      reason,
    });
    await deps.gh.createComment(n, rejectionReply(comment.id, reason));
    return { kind: 'rejected', reason };
  };
  if (pre.kind === 'reject') return reject(pre.reason, pre.orderId);

  const pr = await deps.gh.getPull(n);
  const gate = overrideGate(
    event,
    {
      prState: pr.state,
      prAuthor: pr.user,
      commenterPermission: notHumanFor(comment.user, cfg) ? 'none' : await deps.gh.getPermission(comment.user.login),
    },
    cfg,
  );
  if (gate.kind === 'skip') return { kind: 'skipped', reason: gate.reason };
  if (gate.kind === 'reject') return reject(gate.reason, gate.orderId);

  const ev = await evaluatePull(n, deps, cfg);
  const g = grantFor(ev, gate.orderId, comment, cfg);
  if (g.kind === 'reject') {
    await publish(ev, deps, cfg);
    return reject(g.reason, gate.orderId);
  }
  if (g.kind === 'grant') {
    await deps.gh.createComment(n, grantCommentBody(g.grant));
    deps.audit.append({
      at: cfg.now().toISOString(),
      kind: 'grant_created',
      repo: cfg.repo,
      pr: n,
      order_id: gate.orderId,
      actor: comment.user.login,
      comment_id: comment.id,
      head_sha: ev.scan.headSha,
    });
  }
  // Re-read everything, so the new grant goes through the same verification as any other.
  const after = await evaluatePull(n, deps, cfg);
  await publish(after, deps, cfg);
  return { kind: 'granted', evaluation: after };
}
