/**
 * Override grants (DNR plan §12.5 Override → Grant persistence).
 *
 * A grant is a comment by the dnr-bot holding a JSON block `{repo, pr, order_id, blobs, approver,
 * at}` and an HMAC-SHA256 signature keyed by `DNR_GRANT_HMAC_KEY` (an environment secret of the
 * protected `dnr-grants` environment). Every run re-reads only the bot's own comments, verifies the
 * signature, and binds the grant to this repo and this PR, so a copied or forged block is ignored.
 * A grant applies while every file of the order still has the recorded content.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ORDER_ID } from './rules';

export const GRANT_MARKER = '<!-- dnr:grant v1 -->';
const DOMAIN = 'dnr-grant/v1\n';

export interface GrantBlob {
  file: string;
  sha256: string;
}

export interface GrantPayload {
  v: 1;
  repo: string; // owner/name, lower-cased
  pr: number;
  order_id: string;
  blobs: GrantBlob[];
  approver: string;
  approver_id: number;
  comment_id: number; // the /dnr allow comment
  head_sha: string; // head when granted (audit only; blobs decide)
  at: string;
}

export interface SignedGrant extends GrantPayload {
  sig: string;
}

/** Deterministic JSON: object keys sorted at every level. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

function mac(key: string, payload: GrantPayload): string {
  return createHmac('sha256', key)
    .update(DOMAIN + canonicalJson(payload))
    .digest('hex');
}

export function normalizeBlobs(blobs: GrantBlob[]): GrantBlob[] {
  return [...blobs].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function signGrant(key: string, payload: GrantPayload): SignedGrant {
  if (!key) throw new Error('DNR_GRANT_HMAC_KEY is empty');
  const p = { ...payload, repo: payload.repo.toLowerCase(), blobs: normalizeBlobs(payload.blobs) };
  return { ...p, sig: mac(key, p) };
}

function isPayload(x: unknown): x is SignedGrant {
  if (!x || typeof x !== 'object') return false;
  const g = x as Record<string, unknown>;
  return (
    g.v === 1 &&
    typeof g.repo === 'string' &&
    typeof g.pr === 'number' &&
    Number.isInteger(g.pr) &&
    typeof g.order_id === 'string' &&
    ORDER_ID.test(g.order_id) &&
    Array.isArray(g.blobs) &&
    g.blobs.every(
      (b) =>
        b &&
        typeof b === 'object' &&
        typeof (b as GrantBlob).file === 'string' &&
        typeof (b as GrantBlob).sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test((b as GrantBlob).sha256),
    ) &&
    typeof g.approver === 'string' &&
    typeof g.approver_id === 'number' &&
    typeof g.comment_id === 'number' &&
    typeof g.head_sha === 'string' &&
    typeof g.at === 'string' &&
    typeof g.sig === 'string' &&
    /^[0-9a-f]{64}$/.test(g.sig)
  );
}

export type VerifyResult = { ok: true; grant: SignedGrant } | { ok: false; reason: string };

/** Verify a parsed grant against the key and the repo and PR this run is checking. */
export function verifyGrant(
  key: string,
  candidate: unknown,
  expect: { repo: string; pr: number },
): VerifyResult {
  if (!key) return { ok: false, reason: 'no grant key in this run' };
  if (!isPayload(candidate)) return { ok: false, reason: 'malformed grant' };
  const { sig, ...rest } = candidate;
  // Re-derive over exactly the known fields, so extra keys cannot ride along unsigned.
  const payload: GrantPayload = {
    v: 1,
    repo: rest.repo,
    pr: rest.pr,
    order_id: rest.order_id,
    blobs: rest.blobs.map((b) => ({ file: b.file, sha256: b.sha256 })),
    approver: rest.approver,
    approver_id: rest.approver_id,
    comment_id: rest.comment_id,
    head_sha: rest.head_sha,
    at: rest.at,
  };
  const want = Buffer.from(mac(key, payload), 'hex');
  const got = Buffer.from(sig, 'hex');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'bad signature' };
  if (payload.repo !== expect.repo.toLowerCase())
    return { ok: false, reason: `grant is for ${payload.repo}, not ${expect.repo.toLowerCase()}` };
  if (payload.pr !== expect.pr) return { ok: false, reason: `grant is for PR #${payload.pr}, not #${expect.pr}` };
  return { ok: true, grant: { ...payload, sig } };
}

/** Escape a value for display inside a Markdown table cell. */
function safeCell(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").replace(/\|/g, '\\|');
}

/** The comment body the bot posts for a new grant. */
export function grantCommentBody(g: SignedGrant): string {
  const files = g.blobs.map((b) => `\`${safeCell(b.file)}\``).join(', ');
  const single = g.blobs.length === 1;
  return [
    GRANT_MARKER,
    `### DNR override recorded for \`${g.order_id}\``,
    '',
    '| Field | Value |',
    '| :--- | :--- |',
    `| Order | \`${g.order_id}\` |`,
    `| Approved by | @${safeCell(g.approver)} (comment \`${g.comment_id}\`) |`,
    `| Bound ${single ? 'file' : 'files'} | ${files} |`,
    `| Head commit | \`${safeCell(g.head_sha.slice(0, 10))}\` |`,
    '',
    `The \`dnr\` check passes for this order while ${single ? 'the bound file keeps its' : 'the bound files keep their'} approved content. Any further change requires a new \`/dnr allow ${g.order_id}\`.`,
    '',
    '<details>',
    '<summary>Inspect signed grant payload</summary>',
    '',
    '```json',
    JSON.stringify(g, null, 2),
    '```',
    '',
    '</details>',
  ].join('\n');
}

/** Extract every JSON code block that follows the grant marker in a comment body. */
export function parseGrantComment(body: string): unknown[] {
  if (!body.startsWith(GRANT_MARKER)) return [];
  const out: unknown[] = [];
  for (const m of body.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    try {
      out.push(JSON.parse(m[1] as string));
    } catch {}
  }
  return out;
}

/** Does `g` cover the order's files with exactly these head contents? */
export function grantCovers(g: GrantPayload, orderId: string, headBlobs: GrantBlob[]): boolean {
  if (g.order_id !== orderId) return false;
  const want = normalizeBlobs(headBlobs);
  const have = normalizeBlobs(g.blobs);
  if (want.length === 0 || want.length !== have.length) return false;
  return want.every((b, i) => have[i]?.file === b.file && have[i]?.sha256 === b.sha256);
}
