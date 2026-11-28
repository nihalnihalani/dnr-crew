/** Check-run output and the status comment (plan §12.5 Output). */
import type { BotConfig, Evaluation, Match } from './decide';
import { ORDERS_DIR } from './orders';

export const STATUS_MARKER = '<!-- dnr:status -->';

/** Orders whose Playground case ships in the demo bundle (`/play/<sha10>`). */
export const DEMO_CASES = new Set(['43933a1dca', 'afc44f0957', 'd0e4dd5cdd']);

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

/** Escape untrusted text for safe placement inside a GFM table cell. */
function inertCell(s: string): string {
  return inert(s).replace(/\|/g, '\\|');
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

function referenceLinksOf(m: Match, r: Evaluation, cfg: BotConfig): string[] {
  const o = m.order;
  const out: string[] = [];
  if (o) {
    const original =
      o.links.find((l) => l.rel === 'original')?.url ??
      (o.original_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.original_sha}` : null);
    const revert =
      o.links.find((l) => l.rel === 'revert')?.url ??
      (o.revert_sha ? `${cfg.serverUrl}/${cfg.repo}/commit/${o.revert_sha}` : null);
    if (original) out.push(`[View original commit](${original})`);
    if (revert) out.push(`[View revert commit](${revert})`);
    for (const t of o.tickets) out.push(`[Open ticket ${inert(t.id)}](${t.url})`);
  }
  out.push(`[Read order file at ${r.scan.baseSha.slice(0, 10)}](${orderFileUrl(cfg, r.scan.baseSha, m.order_id)})`);
  return out;
}

function formatWhere(where: string[]): string {
  return where.map((w) => (w === 'range' ? 'whole range' : `\`${inertCell(w)}\``)).join(', ');
}

function matchStatus(m: Match, mode: Evaluation['scan']['mode']): string {
  if (m.grant) return `Allowed by @${inertCell(m.grant.approver)}`;
  return mode === 'warn-only' ? 'Advisory' : 'Blocked';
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

  const summary: string[] = [
    '| Check detail | Value |',
    '| :--- | :--- |',
    `| Mode | \`${r.scan.mode}\` (from \`.dnr/config.json\` at base \`${r.scan.baseSha.slice(0, 10)}\`) |`,
    `| Commit range | \`${r.scan.mergeBase.slice(0, 10)}..${r.scan.headSha.slice(0, 10)}\` |`,
    `| Commits scanned | \`${r.scan.commitsChecked}\` of \`${r.scan.commitsTotal}\` plus whole range |`,
  ];
  if (r.scan.commitsChecked < r.scan.commitsTotal)
    summary.push(
      '',
      '> [!NOTE]',
      `> Only the newest ${r.scan.commitsChecked} commits were checked individually; the whole-range check covers the rest.`,
    );
  if (r.scan.error)
    summary.push(
      '',
      '> [!CAUTION]',
      `> **Scan failed closed:** ${inert(r.scan.error)}`,
      '>',
      '> Re-run the workflow job. The `dnr` check stays failed until a scan completes.',
    );
  if (pathFail)
    summary.push(
      '',
      '> [!CAUTION]',
      `> **Protected paths changed:** ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(', ')}`,
      '>',
      `> ${inert(r.protectedRejection as string)}. Only a write-access human maintainer may change \`.github/**\` or \`.dnr/**\`. Overrides cannot lift this rule.`,
    );
  if (r.matches.length) {
    summary.push(
      '',
      '### Matched orders',
      '',
      '| Order | Status | Edit score | Matched in | Reason |',
      '| :--- | :--- | ---: | :--- | :--- |',
    );
    for (const m of r.matches) {
      const reason = m.order ? inertCell(m.order.reason) : 'Order file not found at base';
      summary.push(
        `| \`${m.order_id}\` | ${matchStatus(m, r.scan.mode)} | \`${m.edit.toFixed(2)}\` | ${formatWhere(m.where)} | ${reason} |`,
      );
    }
  }
  if (r.scan.relanded.length)
    summary.push(
      '',
      '> [!WARNING]',
      `> Already re-landed before this pull request (warn only): ${r.scan.relanded.map((x) => `\`${x}\``).join(', ')}.`,
    );

  if (!r.matches.length) return { title, summary: summary.join('\n') };

  const text: string[] = [];
  for (const m of r.matches) {
    text.push(`#### \`${m.order_id}\` (${matchStatus(m, r.scan.mode)})`);
    text.push('', `> ${m.order ? inert(m.order.reason) : 'The order file was not found at the base ref.'}`);
    if (m.qualnames.length)
      text.push('', `- **Symbols:** ${m.qualnames.map((q) => `\`${inert(q)}\``).join(', ')}`);
    text.push(`${m.qualnames.length ? '' : '\n'}- **References:** ${referenceLinksOf(m, r, cfg).join(', ')}`);
    const pg = playgroundUrl(cfg, r.scan.baseSha, m.order_id);
    if (pg) text.push(`- **Interactive view:** [Inspect in DNR Playground](${pg})`);
    text.push('');
  }
  return { title, summary: summary.join('\n'), text: text.join('\n').trimEnd() };
}

export function renderStatusComment(r: Evaluation, cfg: BotConfig): string {
  const out: string[] = [STATUS_MARKER];
  const head = r.scan.headSha.slice(0, 10);
  const blocked = r.matches.filter((m) => !m.grant);
  const pathFail = r.protectedChanged.length > 0 && r.protectedRejection !== null;

  if (r.scan.error) {
    out.push(
      `### DNR scan incomplete at \`${head}\``,
      '',
      '> [!CAUTION]',
      `> **Scan failed closed:** ${inert(r.scan.error)}`,
      '>',
      '> Re-run the workflow job. The `dnr` check stays failed until a scan completes.',
    );
  } else if (!r.matches.length && !pathFail) {
    out.push(
      `### DNR check passed at \`${head}\``,
      '',
      `No reverted changes were re-applied across \`${r.scan.commitsChecked}\` of \`${r.scan.commitsTotal}\` commit(s) plus the whole range.`,
    );
  } else if (blocked.length) {
    const noun = blocked.length === 1 ? '1 reverted change' : `${blocked.length} reverted changes`;
    out.push(
      r.scan.mode === 'warn-only'
        ? `### DNR advisory: ${noun} re-applied (warn-only)`
        : `### DNR blocked merge: ${noun} re-applied`,
    );
  } else if (pathFail) {
    out.push('### DNR blocked merge: protected paths changed');
  } else {
    out.push(`### DNR overrides verified at \`${head}\``);
  }

  if (pathFail) {
    out.push(
      '',
      '> [!CAUTION]',
      `> **Protected paths changed:** ${r.protectedChanged.map((p) => `\`${inert(p)}\``).join(', ')}`,
      '>',
      `> ${inert(r.protectedRejection as string)}. Only a write-access human maintainer may change \`.github/**\` or \`.dnr/**\`. The \`dnr\` check fails in every mode and \`/dnr allow\` cannot lift this rule.`,
    );
  }

  if (r.matches.length) {
    out.push('', '| Order | Status | Matched in | Edit score |', '| :--- | :--- | :--- | ---: |');
    for (const m of r.matches) {
      out.push(
        `| \`${m.order_id}\` | ${matchStatus(m, r.scan.mode)} | ${formatWhere(m.where)} | \`${m.edit.toFixed(2)}\` |`,
      );
    }

    for (const m of r.matches) {
      const state = m.grant ? 'Allowed' : r.scan.mode === 'warn-only' ? 'Advisory' : 'Blocked';
      out.push('', `#### \`${m.order_id}\` (${state})`);
      out.push('', `> ${m.order ? inert(m.order.reason) : 'The order file was not found at the base ref.'}`);
      const details: string[] = [];
      if (m.qualnames.length)
        details.push(`- **Symbols:** ${m.qualnames.map((q) => `\`${inert(q)}\``).join(', ')}`);
      details.push(`- **References:** ${referenceLinksOf(m, r, cfg).join(', ')}`);
      const pg = playgroundUrl(cfg, r.scan.baseSha, m.order_id);
      if (pg) details.push(`- **Interactive view:** [Inspect in DNR Playground](${pg})`);
      if (m.grant)
        details.push(`- **Override:** Allowed by @${inert(m.grant.approver)} while the order's files keep the approved content.`);
      out.push('', ...details);
    }
  }

  if (blocked.length) {
    out.push(
      '',
      '> [!NOTE]',
      `> **Approve a deliberate re-land:** A write-access human maintainer who is not the pull request author can comment \`/dnr allow ${blocked[0]?.order_id}\` (one order per comment). Comments from bots, GitHub Apps, or Crew are ignored.`,
    );
  }

  if (r.scan.relanded.length) {
    out.push(
      '',
      '> [!WARNING]',
      `> Already re-landed before this pull request (warn only): ${r.scan.relanded.map((x) => `\`${x}\``).join(', ')}.`,
    );
  }

  const footerMeta = `Mode: \`${r.scan.mode}\` at base \`${r.scan.baseSha.slice(0, 10)}\` (${r.scan.commitsChecked}/${r.scan.commitsTotal} commits plus whole range).`;
  const runLink = cfg.runUrl ? ` [Inspect workflow run](${cfg.runUrl})` : '';
  out.push('', `<sub>${footerMeta}${runLink}</sub>`);
  return out.join('\n');
}
