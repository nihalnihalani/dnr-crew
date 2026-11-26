/** R14: the range scan against real git repositories and the real `dnr check --commit`. */
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CliDnr } from '../src/dnr';
import { CliGit } from '../src/git';
import { scanRange } from '../src/scan';
import { commitOnOrigin, dnrBin, git, makeOrigin, makeWorkspace, SHOP, tempRoot } from './repo';

const BIN = dnrBin();
let root: string;
let origin: string;

beforeAll(() => {
  root = tempRoot();
  origin = makeOrigin(root, { 7: SHOP.M2, 8: SHOP.T1, 9: SHOP.K1 });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function scan(baseSha: string, headSha: string, prNumber: number, bin = BIN, maxCommits = 250) {
  const ws = makeWorkspace(root, origin);
  const r = await scanRange(new CliGit(ws), new CliDnr(bin, ws), { baseSha, headSha, prNumber, maxCommits });
  return { r, ws };
}

describe('scanRange (real git, real dnr)', () => {
  it('R14: a re-application is found in its crossing commit and by the whole-range check', async () => {
    const { r } = await scan(SHOP.BASE, SHOP.M2, 7);
    expect(r.error).toBeNull();
    expect(r.mode).toBe('enforce');
    expect(r.commitsTotal).toBe(2);
    expect(r.crossings.map((c) => c.order_id)).toEqual([SHOP.order_id]);
    expect(r.crossings[0]?.where).toEqual([SHOP.M2.slice(0, 10), 'range']);
    expect(r.crossings[0]?.order?.files).toEqual([SHOP.file]);
    expect(r.crossings[0]?.order?.reason).toBe('Totals ignored inactive items and broke refunds.');
    expect(r.crossings[0]?.headBlobs.map((b) => b.file)).toEqual([SHOP.file]);
  });

  it('R14: head commits are fetched from refs/pull/<n>/head but never checked out', async () => {
    const { r, ws } = await scan(SHOP.BASE, SHOP.M2, 7);
    expect(r.error).toBeNull();
    expect(git(ws, 'rev-parse', 'HEAD')).toBe(SHOP.BASE);
    expect(readFileSync(join(ws, SHOP.file), 'utf8')).not.toContain('item.active');
  });

  it('R14: a clean PR has no crossing', async () => {
    const { r } = await scan(SHOP.BASE, SHOP.K1, 9);
    expect(r.error).toBeNull();
    expect(r.crossings).toEqual([]);
    expect(r.changedPaths).toEqual(['notes.txt']);
  });

  it('R14: orders come from the base, so deleting the order on the head does not help', async () => {
    const { r } = await scan(SHOP.BASE, SHOP.T1, 8);
    expect(r.crossings.map((c) => c.order_id)).toEqual([SHOP.order_id]);
    expect(r.changedPaths).toContain(`.dnr/orders/${SHOP.order_id}.json`);
  });

  it('R14: the mode comes from the base config (warn-only)', async () => {
    const W = commitOnOrigin(root, origin, SHOP.BASE, { '.dnr/config.json': '{"mode":"warn-only"}\n' }, 'warn-only');
    const { r } = await scan(W, SHOP.M2, 7);
    expect(r.mode).toBe('warn-only');
    expect(r.crossings.map((c) => c.order_id)).toEqual([SHOP.order_id]);
  });

  it('R14: a base config saying record means enforce, and dnr still finds the crossing', async () => {
    const X = commitOnOrigin(root, origin, SHOP.BASE, { '.dnr/config.json': '{"mode":"record"}\n' }, 'record');
    const { r } = await scan(X, SHOP.M2, 7);
    expect(r.mode).toBe('enforce');
    expect(r.crossings).toHaveLength(1);
  });

  it('R14: DNR_* variables in the job environment cannot change what dnr enforces', async () => {
    process.env.DNR_THRESHOLD = '1';
    process.env.DNR_ORDERS = '/nonexistent';
    try {
      const { r } = await scan(SHOP.BASE, SHOP.M2, 7);
      expect(r.crossings).toHaveLength(1);
    } finally {
      delete process.env.DNR_THRESHOLD;
      delete process.env.DNR_ORDERS;
    }
  });

  it('R14: per-commit checks are capped on huge PRs but the whole range is always checked', async () => {
    const { r } = await scan(SHOP.BASE, SHOP.M2, 7, BIN, 1);
    expect(r.commitsChecked).toBe(1);
    expect(r.crossings[0]?.where).toEqual([SHOP.M2.slice(0, 10), 'range']);
  });

  it('R14: a missing dnr binary is a scan error, never an empty result', async () => {
    const { r } = await scan(SHOP.BASE, SHOP.M2, 7, join(root, 'no-such-dnr'));
    expect(r.error).toMatch(/dnr check --commit/);
    expect(r.crossings).toEqual([]);
  });

  it('R14: an unreachable head is a scan error', async () => {
    const { r } = await scan(SHOP.BASE, 'f'.repeat(40), 99);
    expect(r.error).not.toBeNull();
  });
});
