/** Reading the base ref's DNR config and orders (plan §12.5 Mode, Orders). */

export type Mode = 'enforce' | 'warn-only' | 'commit-enforce';

export const ORDERS_DIR = '.dnr/orders';
export const CONFIG_FILE = '.dnr/config.json';

/**
 * The mode from the base ref's `.dnr/config.json`. Missing, unreadable or `record` (which only
 * `DNR_MODE` may set, never a file) all mean `enforce`, as in the dnr CLI's trusted loader.
 */
export function modeFromConfig(text: string | null): Mode {
  if (text === null) return 'enforce';
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'enforce';
    const m = raw.mode;
    if (m === 'warn-only' || m === 'commit-enforce' || m === 'enforce') return m;
    return 'enforce';
  } catch {
    return 'enforce';
  }
}

/** The order fields the comment and the grant use (`Order`, plan §7). */
export interface OrderInfo {
  id: string;
  reason: string;
  original_sha: string;
  revert_sha: string | null;
  links: Array<{ rel: string; url: string }>;
  tickets: Array<{ system: string; id: string; url: string }>;
  files: string[];
}

export function parseOrder(id: string, text: string | null): OrderInfo | null {
  if (text === null) return null;
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (o.id !== id) return null;
    const units = Array.isArray(o.units) ? (o.units as Array<{ file?: unknown }>) : [];
    const files = [...new Set(units.map((u) => u.file).filter((f): f is string => typeof f === 'string'))].sort();
    if (files.length === 0) return null;
    return {
      id,
      reason: typeof o.reason === 'string' ? o.reason : '',
      original_sha: typeof o.original_sha === 'string' ? o.original_sha : '',
      revert_sha: typeof o.revert_sha === 'string' ? o.revert_sha : null,
      links: Array.isArray(o.links) ? (o.links as OrderInfo['links']).filter((l) => isHttps(l?.url)) : [],
      tickets: Array.isArray(o.tickets) ? (o.tickets as OrderInfo['tickets']).filter((t) => isHttps(t?.url)) : [],
      files,
    };
  } catch {
    return null;
  }
}

function isHttps(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}
