/** Check-run output and the status comment (plan §12.5 Output). */
import type { BotConfig, Evaluation, Match } from './decide';
import { ORDERS_DIR } from './orders';

export const STATUS_MARKER = '<!-- dnr:status -->';

/** Orders whose Playground case ships in the demo bundle (`/play/<sha10>`). */
export const DEMO_CASES = new Set(['43933a1dca', 'd0e4dd5cdd']);

/** Make order text inert in Markdown: no HTML, no code fences, no mentions, one line. */
export function inert(s: string): string {
  return s
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, "'")
    .replace(/@/g, '@​')
    .slice(0, 400);
}

export function orderFileUrl(cfg: BotConfig, baseSha: string, id: string): string {
  return `${cfg.serverUrl}/${cfg.repo}/blob/${baseSha}/${ORDERS_DIR}/${id}.json`;
}

export function rawOrderUrl(cfg: BotConfig, baseSha: string, id: string): string {
  return `https://raw.githubusercontent.com/${cfg.repo}/${baseSha}/${ORDERS_DIR}/${id}.json`;
}

export function playgroundUrl(cfg: BotConfig, baseSha: string, id: string): string | null {
  if (!cfg.playgroundUrl) return null;
  const pg = cfg.playgroundUrl.replace(/\/+$/, '');
  const sha10 = id.replace(/^dnr-/, '');
  if (DEMO_CASES.has(sha10)) return `${pg}/play/${sha10}`;
  return `${pg}/orders/view?src=${encodeURIComponent(rawOrderUrl(cfg, baseSha, id))}`;
}

function linksOf(m: Match, r: Evaluation, cfg: BotConfig): string[] {
  const o = m.order;
  const out: string[] = [];
  if (o) {
    const original =
      o.links.find((l) => l.rel === 'original')?.url ??
      (o.original_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.original_sha}` : null);
    const revert =
      o.links.find((l) => l.rel === 'revert')?.url ??
      (o.revert_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.revert_sha}` : null);
    if (original) out.push(`[original commit](${original})`);
    if (revert) out.push(`[revert](${revert})`);
    for (const t of o.tickets) out.push(`[ticket ${inert(t.id)}](${t.url})`);
  }
  out.push(`[order file at ${r.scan.baseSha.slice(0, 10)}](${orderFileUrl(cfg, r.scan.baseSha, m.order_id)})`);
  const pg = playgroundUrl(cfg, r.scan.baseSha, m.order_id);
  if (pg) out.push(`[view in the DNR Playground](${pg})`);
  return out;
}

export function renderCheck(r: Evaluation, cfg: BotConfig): { title: string; summary: string; text?: string } {
  const blocked = r.matches.filter((m) => !m.grant);
  const allowed = r.matches.filter((m) => m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  let title: string;
  if (r.scan.error) title = 'DNR could not complete the scan';
  else if (pathFail) title = 'Changes .github/** or .dnr/** without a write-access human author';
  else if (blocked.length)
    title = `${r.scan.mode === 'warn-only' ? 'Advisory: re-applies' : 'Re-applies'} ${blocked.length === 1 ? 'a reverted change' : `${blocked.length} reverted changes`}: ${blocked.map((m) => m.order_id).join(', ')}`;
  else if (allowed.length) title = `Allowed by override: ${allowed.map((m) => m.order_id).join(', ')}`;
  else title = 'No reverted change re-applied';

  const lines: string[] = [];
  lines.push(
    `Mode \`${r.scan.mode}\` (from \`.dnr/config.json\` at base ${r.scan.baseSha.slice(0, 10)}). Orders from the base ref. Checked ${r.scan.commitsChecked} of ${r.scan.commitsTotal} commit(s) in \`${r.scan.mergeBase.slice(0, 10)}..${r.scan.headSha.slice(0, 10)}\` plus the whole range.`,
  );
  if (r.scan.commitsChecked < r.scan.commitsTotal)
    lines.push(`Only the newest ${r.scan.commitsChecked} commits were checked one by one; the whole-range check covers the rest.`);
  if (r.scan.error) lines.push('', `Error: ${inert(r.scan.error)}`, '', 'Re-run the job; the check stays failed until a scan completes.');
  if (pathFail)
    lines.push(
      '',
      `This pull request changes ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(', ')}: ${inert(r.protectedRejection as string)}. Only a write-access human maintainer may change these paths. An override cannot lift this rule.`,
    );
  for (const m of r.matches) {
    lines.push(
      '',
      `- \`${m.order_id}\` ${m.grant ? `allowed by @${m.grant.approver}` : 'matched'} (edit ${m.edit.toFixed(2)}; in ${m.where.join(', ')})${m.order ? `: ${inert(m.order.reason)}` : ' (order file not found at base)'}`,
    );
  }
  if (r.scan.relanded.length)
    lines.push('', `Re-landed (already in history before this PR, warn only): ${r.scan.relanded.join(', ')}`);
  return { title, summary: lines.join('\n') };
}

export function renderStatusComment(r: Evaluation, cfg: BotConfig): string {
  const out: string[] = [STATUS_MARKER];
  const head = r.scan.headSha.slice(0, 10);
  const blocked = r.matches.filter((m) => !m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;
  if (r.scan.error) {
    out.push(`### DNR: the scan did not complete at ${head}`, '', `Error: ${inert(r.scan.error)}`);
  } else if (!r.matches.length && !pathFail) {
    out.push(`### DNR: no reverted change re-applied at ${head}`);
  } else {
    const advisory = r.scan.mode === 'warn-only' ? ' (advisory, warn-only mode)' : '';
    out.push(
      blocked.length
        ? `### DNR: this pull request re-applies ${blocked.length === 1 ? 'a reverted change' : `${blocked.length} reverted changes`}${advisory}`
        : pathFail
          ? '### DNR: protected paths changed'
          : `### DNR: matched orders are allowed by override at ${head}`,
    );
  }
  if (pathFail)
    out.push(
      '',
      `**Protected paths.** This pull request changes ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(', ')}, and ${inert(r.protectedRejection as string)}. Only a human maintainer with write access may change \`.github/**\` or \`.dnr/**\`, so the \`dnr\` check fails whatever the mode. \`/dnr allow\` does not lift this rule.`,
    );
  for (const m of r.matches) {
    out.push('', `#### \`${m.order_id}\` ${m.grant ? '(allowed)' : '(blocked)'}`);
    if (m.order) out.push('', `> ${inert(m.order.reason)}`);
    else out.push('', '> The order file was not found at the base ref.');
    out.push(
      '',
      `Matched in ${m.where.map((w) => (w === 'range' ? 'the whole range' : `\`${w}\``)).join(', ')} (edit score ${m.edit.toFixed(2)}${m.qualnames.length ? `; ${m.qualnames.map((q) => `\`${inert(q)}\``).join(', ')}` : ''}).`,
      '',
      linksOf(m, r, cfg).join(' · '),
    );
    if (m.grant)
      out.push('', `Allowed by @${m.grant.approver} while the order's files keep the approved content.`);
  }
  if (blocked.length)
    out.push(
      '',
      `To approve a deliberate re-land, a maintainer with write access who is not the pull request author comments \`/dnr allow ${blocked[0]?.order_id}\` (one order per comment). Comments by bots, GitHub Apps or Crew are ignored.`,
    );
  if (r.scan.relanded.length)
    out.push('', `Already re-landed before this pull request (warn only): ${r.scan.relanded.map((x) => `\`${x}\``).join(', ')}.`);
  if (cfg.runUrl) out.push('', `<sub>[Workflow run](${cfg.runUrl})</sub>`);
  return out.join('\n');
}
