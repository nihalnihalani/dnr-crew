// Regenerates test/fixtures/shop.bundle and shop.json. Run inside a DNR monorepo checkout:
//   cp scripts/gen-shop-fixture.ts <dnr>/packages/hook/test/ && cd <dnr> && npx tsx packages/hook/test/gen-shop-fixture.ts <dnr-crew>/test/fixtures
// It uses the monorepo's revertFixture: a real repo, a real git revert, and the order the real buildOrder makes.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { AFTER, revertFixture } from './helpers';

const out = process.argv[2] as string;
const fx = await revertFixture();
const { repo } = fx;
repo.write('.dnr/config.json', '{\n  "mode": "enforce",\n  "decision_format": "deny"\n}\n');
const BASE = repo.commit('Add the approved DNR order');
// PR that re-applies the reverted change in its second commit.
repo.git('checkout', '-q', '-b', 'pr-match');
repo.write('notes.txt', 'hello\nmore\n');
const M1 = repo.commit('notes');
repo.write('shop.py', AFTER);
const M2 = repo.commit('Re-apply totals');
// PR that also deletes the order on its head: orders still come from the base.
repo.git('checkout', '-q', '-b', 'pr-tamper', BASE);
repo.git('rm', '-q', `.dnr/orders/${fx.order.id}.json`);
repo.write('shop.py', AFTER);
const T1 = repo.commit('Re-apply and drop the order');
// Clean PR.
repo.git('checkout', '-q', '-b', 'pr-clean', BASE);
repo.write('notes.txt', 'hello\nclean\n');
const K1 = repo.commit('clean change');
repo.git('checkout', '-q', 'main');
execFileSync('git', ['-C', repo.dir, 'bundle', 'create', `${out}/shop.bundle`, '--all'], { stdio: 'ignore' });
writeFileSync(
  `${out}/shop.json`,
  `${JSON.stringify({ order_id: fx.order.id, C: fx.C, R: fx.R, BASE, M1, M2, T1, K1, file: 'shop.py' }, null, 2)}\n`,
);
console.log(fx.order.id, BASE, M2);
