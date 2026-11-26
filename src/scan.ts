/**
 * The range scan (plan §12.5 Check): real git and the real `dnr check --commit`, no GitHub.
 * `dnr check --commit` runs on every commit in `merge-base..head` and on one synthetic commit
 * (head's tree, merge base as parent) for the whole range. Orders and mode come from the base.
 */
import type { CrossingFinding, DnrRunner } from './dnr';
import type { GitOps } from './git';
import type { GrantBlob } from './grant';
import { CONFIG_FILE, type Mode, modeFromConfig, ORDERS_DIR, type OrderInfo, parseOrder } from './orders';

export interface Crossing {
  order_id: string;
  /** Short SHAs of the crossing commits, plus `range` for the whole-range check. */
  where: string[];
  edit: number;
  qualnames: string[];
  /** The order as committed at the base (null when the file is missing or unreadable). */
  order: OrderInfo | null;
  /** sha256 of each of the order's files at head (what a grant binds to). */
  headBlobs: GrantBlob[];
}

export interface RangeScan {
  baseSha: string;
  headSha: string;
  mergeBase: string;
  mode: Mode;
  commitsTotal: number;
  commitsChecked: number;
  crossings: Crossing[];
  /** Orders already matched before the PR (re-landed): warn only (§5.9). */
  relanded: string[];
  /** Every path changed by the net diff or by any commit in the range. */
  changedPaths: string[];
  /** Set when the scan could not complete; the check then never passes. */
  error: string | null;
}

export async function scanRange(
  git: GitOps,
  dnr: DnrRunner,
  input: { baseSha: string; headSha: string; prNumber: number; maxCommits: number },
): Promise<RangeScan> {
  const res: RangeScan = {
    baseSha: input.baseSha,
    headSha: input.headSha,
    mergeBase: input.baseSha,
    mode: 'enforce',
    commitsTotal: 0,
    commitsChecked: 0,
    crossings: [],
    relanded: [],
    changedPaths: [],
    error: null,
  };
  try {
    const { baseSha: base, headSha: head } = input;
    await git.prepare(base, head, input.prNumber);
    res.mode = modeFromConfig(await git.show(base, CONFIG_FILE));
    const mb = await git.mergeBase(base, head);
    res.mergeBase = mb;
    res.changedPaths = await git.changedPaths(mb, head);

    const commits = await git.revList(mb, head);
    res.commitsTotal = commits.length;
    const checked = commits.length > input.maxCommits ? commits.slice(-input.maxCommits) : commits;
    res.commitsChecked = checked.length;

    const by = new Map<string, Crossing>();
    const relanded = new Set<string>();
    const add = (f: CrossingFinding, where: string) => {
      if (f.relanded) relanded.add(f.order_id);
      if (!f.crossing) return;
      const c = by.get(f.order_id) ?? {
        order_id: f.order_id,
        where: [],
        edit: 0,
        qualnames: [],
        order: null,
        headBlobs: [],
      };
      c.where.push(where);
      c.edit = Math.max(c.edit, f.edit);
      c.qualnames = [...new Set([...c.qualnames, ...f.qualnames])];
      by.set(f.order_id, c);
    };
    for (const c of checked) for (const f of await dnr.checkCommit(c)) add(f, c.slice(0, 10));
    if (commits.length > 0) {
      const range = await git.rangeCommit(mb, head);
      for (const f of await dnr.checkCommit(range)) add(f, 'range');
    }
    for (const c of by.values()) {
      c.order = parseOrder(c.order_id, await git.show(base, `${ORDERS_DIR}/${c.order_id}.json`));
      if (c.order)
        for (const f of c.order.files) c.headBlobs.push({ file: f, sha256: await git.blobSha256(head, f) });
    }
    res.crossings = [...by.values()].sort((a, b) => a.order_id.localeCompare(b.order_id));
    res.relanded = [...relanded].filter((id) => !by.has(id)).sort();
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
  }
  return res;
}
