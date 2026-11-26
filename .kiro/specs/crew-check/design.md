# Design Document: crew-check

## Overview

The Crew check is a GitHub Actions reusable workflow plus a small TypeScript bot. It runs DNR's own CLI (`dnr check --commit`) as the decision engine and adds what a hosted check needs: identity and permission rules, a signed override, and output through a GitHub App. This design follows DNR plan §12.5; where they disagree, the plan wins and this document is fixed.

## Architecture

```mermaid
flowchart LR
  subgraph target["Target repo (e.g. django-demo-crew)"]
    CALLER[".github/workflows/dnr.yml<br/>(written by dnr init --crew)<br/>pull_request_target + issue_comment"]
  end
  CALLER -->|uses ...dnr-crew/.github/workflows/dnr.yml@v1<br/>environment: dnr-grants| JOB
  subgraph job["job dnr-scan (environment dnr-grants, GITHUB_TOKEN contents:read)"]
    TOK[create-github-app-token<br/>DNR_BOT_APP_ID / KEY] --> CO[checkout base SHA<br/>fetch-depth 0]
    CO --> INST[dnr-crew action:<br/>build dnr-guard @ pinned SHA]
    INST --> BOT[node dist/bot.js]
  end
  BOT -->|git fetch head objects, never checkout| GIT[(git)]
  BOT -->|dnr check --commit X --json<br/>per commit + whole range| DNR[dnr-guard CLI]
  DNR -->|orders + config from HEAD = base| GIT
  BOT -->|installation token| API[GitHub REST:<br/>check-runs, comments, permission]
  BOT --> AUDIT[audit.jsonl → artifact]
```

## Components

| Module | Responsibility |
|---|---|
| `src/main.ts` | Reads `GITHUB_EVENT_NAME` / `GITHUB_EVENT_PATH` and env, wires real deps, dispatches. |
| `src/bot.ts` | `scanPull` (range, crossing, protected paths, grants, decision), `publish` (check run + one comment), `handlePullRequest`, `handleComment`. |
| `src/rules.ts` | Pure identity, permission, path and command-parsing rules. |
| `src/grant.ts` | Canonical JSON, HMAC-SHA256 sign/verify with domain separation, repo/PR binding, blob coverage. |
| `src/git.ts` | `GitOps` over the git CLI: fetch base and `refs/pull/N/head`, check out base, merge base, rev-list, changed paths (net + per commit, `-m` for merges), blobs, synthetic range commit. |
| `src/dnr.ts` | Runs `dnr check --commit <sha> --json`; strips every `DNR_*` variable from its environment; exit codes other than 0/1 are errors. |
| `src/render.ts` | Check output and status comment; inert order text; links. |
| `src/github.ts` | `GitHubApi` interface and a `fetch` implementation (no SDK, no runtime dependencies). |

## Decision

```
error                      → failure (neutral in warn-only)
protected path & !human    → failure (every mode; not overridable)
ungranted crossing         → failure (neutral in warn-only)
otherwise                  → success
```

## Key decisions

- **Whole-range check without a new CLI flag.** `dnr check --commit` compares X with X^. The bot creates a synthetic commit (`git commit-tree head^{tree} -p merge-base`) so the same command scores the whole range. No change to `dnr-guard` is needed.
- **Fail closed in CI.** The local hooks fail open (a DNR bug must never stop an agent). The Crew check is the last gate before merge, so an incomplete scan never passes; the maintainer re-runs the job.
- **Trust comes from authorship, integrity from the HMAC.** Only comments by `<slug>[bot]` (a `Bot` account no one else can post as) are read; the HMAC then guards against the bot ever being induced to echo a grant-shaped block, and the repo/PR fields stop a grant applying elsewhere.
- **App-opened PRs.** A PR whose issue carries `performed_via_github_app` counts as automation for the path rule, which covers Crew acting through a user-to-server token.
- **Mode parsing** mirrors the CLI's trusted loader: missing, invalid or `record` means `enforce`.

## Testing

No mocks and no seeded data (project rule, `dnr/AGENTS.md`).

- **Real scans.** `test/scan.test.ts` runs `scanRange` with real git and the built `dnr` CLI on temp repositories cloned from `test/fixtures/shop.bundle`: a real repo with a real `git revert` and the order the monorepo's real `buildOrder` produced (`scripts/gen-shop-fixture.ts` regenerates it). PR heads are served from `refs/pull/<n>/head` of a bare origin, as on GitHub.
- **Pure decisions on real inputs.** `test/decide.test.ts` feeds those real scan results, together with GitHub objects built from GitHub's documented REST examples (`test/fixtures/github-rest/`, extracted by `scripts/fetch-rest-examples.sh` from `github/rest-api-description` at a pinned commit), into `evaluate`, `overrideGate`, `grantFor` and the renderers. It covers every rule and the spoofing cases.
- `test/rules.test.ts` and `test/grant.test.ts` test the identity rules and HMAC signing directly.
- `test/workflow.test.ts` checks the workflow shape against the `dnr init --crew` caller and runs `actionlint`.
- **GitHub I/O is only tested for real.** `src/bot.ts` and `src/github.ts` (check runs, comments, permissions) run only against the real test repo, through `scripts/acceptance.sh` (Phase 12 acceptance and spoofing). Until the user creates the repo, the App and the environment, those checks are **pending** and the script exits 69 saying what is missing.
