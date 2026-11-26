---
inclusion: always
---
# Tech: how dnr-crew is built

- TypeScript (ESM, strict), Node 24+. No runtime dependencies: GitHub REST through `fetch`, git through the git CLI, the decision engine through the `dnr` CLI (`dnr check --commit <sha> --json`).
- `dist/bot.js` is bundled with tsup and committed; CI fails if it is stale.
- Pins: typescript 5.9.3, vitest 5.1.2, tsup 9.0.0, @types/node 24.19.4, yaml 2.8.1 (tests only). Every third-party action is pinned to a full commit SHA with the tag in a comment.
- Layout: `src/scan.ts` (real git + dnr), `src/decide.ts` and `src/render.ts` (pure), `src/bot.ts` and `src/github.ts` (GitHub I/O only), `src/main.ts` (entry).

## Rules

- **No mocks, no seeded data.** Pure logic is tested on real scan results and on GitHub's documented REST examples. Code that talks to GitHub is tested only against the real test repo with `scripts/acceptance.sh`; when the setup is missing it exits 69 and the checks stay pending. Never simulate success.
- **Never run PR head code.** The workspace stays at the base commit; head commits are git objects read by `dnr` as data.
- **Fail closed.** Any scan error makes the `dnr` check fail (neutral under warn-only). Missing, invalid or `record` config means `enforce`.
- **Identity.** Only comments authored by the dnr-bot are read for grants. `performed_via_github_app` non-null, `Bot` accounts, configured Crew identities and the PR author never count as an approving human.
- **Secrets.** `DNR_BOT_APP_ID`, `DNR_BOT_APP_KEY` and `DNR_GRANT_HMAC_KEY` live only in the `dnr-grants` environment (protected branches). `GITHUB_TOKEN` stays at `contents: read`.
- **Workflows.** No `${{ }}` inside `run:` scripts (pass through `env:`). `actionlint` must pass.
- Commands: `pnpm install`, `pnpm typecheck`, `pnpm test` (needs a built dnr CLI: `DNR_CREW_TEST_DNR_BIN`), `pnpm build`, `pnpm lint:workflows`.
