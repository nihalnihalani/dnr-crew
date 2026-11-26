/**
 * Real git repositories for the tests. test/fixtures/shop.bundle was produced by
 * scripts/gen-shop-fixture.ts inside the DNR monorepo: a real repo with a real revert and the
 * order the real `buildOrder` made from it (test/fixtures/shop.json lists the commits).
 * The real dnr CLI is required: set DNR_CREW_TEST_DNR_BIN to a built packages/cli/dist/cli.js.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const FIX = resolve(__dirname, 'fixtures');
export const SHOP = JSON.parse(readFileSync(join(FIX, 'shop.json'), 'utf8')) as {
  order_id: string;
  C: string;
  R: string;
  BASE: string;
  M1: string;
  M2: string;
  T1: string;
  K1: string;
  file: string;
};

export function dnrBin(): string {
  const candidates = [process.env.DNR_CREW_TEST_DNR_BIN, resolve(__dirname, '../../dnr/packages/cli/dist/cli.js')];
  const bin = candidates.find((p) => p && existsSync(p));
  if (!bin)
    throw new Error(
      'The real dnr CLI is required: build the DNR monorepo (pnpm -F dnr-guard build) and set DNR_CREW_TEST_DNR_BIN to packages/cli/dist/cli.js',
    );
  return bin;
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@invalid',
    },
  }).trim();

/** A bare "GitHub" remote with refs/pull/<n>/head, like the base repo of a PR. */
export function makeOrigin(root: string, pulls: Record<number, string>): string {
  const origin = join(root, 'origin.git');
  git(root, 'clone', '-q', '--bare', join(FIX, 'shop.bundle'), origin);
  for (const [n, sha] of Object.entries(pulls)) git(origin, 'update-ref', `refs/pull/${n}/head`, sha);
  return origin;
}

/** Like actions/checkout with fetch-depth 0 on main: no PR refs. */
export function makeWorkspace(root: string, origin: string): string {
  const ws = mkdtempSync(join(root, 'ws-'));
  git(ws, 'clone', '-q', '--single-branch', '--branch', 'main', origin, '.');
  return ws;
}

/** Add a commit to `branch` of the bare origin (via a scratch clone); returns its SHA. */
export function commitOnOrigin(root: string, origin: string, from: string, files: Record<string, string>, msg: string): string {
  const tmp = mkdtempSync(join(root, 'edit-'));
  git(tmp, 'clone', '-q', origin, '.');
  git(tmp, 'checkout', '-q', '--detach', from);
  for (const [p, t] of Object.entries(files)) execFileSync('sh', ['-c', 'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"', 'sh', join(tmp, p), t]);
  git(tmp, 'add', '-A');
  git(tmp, 'commit', '-q', '-m', msg);
  const sha = git(tmp, 'rev-parse', 'HEAD');
  git(tmp, 'push', '-q', origin, `${sha}:refs/heads/extra-${sha.slice(0, 8)}`);
  return sha;
}

export const tempRoot = () => mkdtempSync(join(tmpdir(), 'dnr-crew-test-'));
