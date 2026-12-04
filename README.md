# dnr-crew — Do Not Resurrect for GitHub Pull Requests

<p align="left">
  <a href="https://github.com/nihalnihalani/dnr-crew"><img src="https://img.shields.io/badge/Kiroween%202026-Best%20Kiro%20Crew%20App-9046FF?style=for-the-badge" alt="Kiroween 2026 — Best Kiro Crew App"></a>
  <a href=".kiro/specs/crew-check/"><img src="https://img.shields.io/badge/Built%20with-Kiro%20Crew-9046FF?style=for-the-badge" alt="Built with Kiro Crew"></a>
  <a href="https://github.com/nihalnihalani/dnr"><img src="https://img.shields.io/badge/Companion%20to%20DNR-Frankenstein-9046FF?style=for-the-badge" alt="Companion to DNR — Frankenstein"></a>
  <a href="https://nihalnihalani.github.io/dnr/"><img src="https://img.shields.io/badge/Live-DNR%20Playground-111827?style=for-the-badge" alt="Live DNR Playground"></a>
  <a href="#testing-verification--honest-status"><img src="https://img.shields.io/badge/Local%20Tests-102%2F102%20Passing-16A34A?style=for-the-badge" alt="Local Tests — 102/102 Passing"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-%3E%3D24-339933?style=for-the-badge" alt="Node >=24"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563EB?style=for-the-badge" alt="License: MIT"></a>
</p>

> **Kiroween 2026 Official Hackathon Submission — Bonus Track: Best Kiro Crew App**
>
> **`dnr-crew`** is the GitHub Pull Request enforcement companion to [**DNR (Do Not Resurrect)**](https://github.com/nihalnihalani/dnr) (our main **Frankenstein** category entry).
>
> Inside Kiro CLI/IDE, DNR's PreToolUse hooks stop an agent from re-applying a reverted change before a file changes locally. **`dnr-crew`** enforces the exact same deterministic guard at **merge time on GitHub Pull Requests**—so a Kiro Crew session, another coding agent, or a human contributor cannot silently resurrect reverted code without an explicit, cryptographically verified human maintainer override.
>
> - **Main Frankenstein repository:** [github.com/nihalnihalani/dnr](https://github.com/nihalnihalani/dnr)
> - **Live DNR Playground:** [nihalnihalani.github.io/dnr](https://nihalnihalani.github.io/dnr/)
> - **Kiro specs & steering in this repo:** [`.kiro/specs/crew-check/`](.kiro/specs/crew-check/) · [`.kiro/steering/`](.kiro/steering/)
> - **Normative specification:** DNR plan §12.5

---

## Table of Contents

- [Why DNR Crew](#why-dnr-crew)
- [How DNR Crew Works](#how-dnr-crew-works)
  - [Architecture](#architecture)
  - [End-to-End PR Lifecycle](#end-to-end-pr-lifecycle)
  - [Check Run Verdict Matrix](#check-run-verdict-matrix)
- [Walkthrough: Real Order `dnr-43933a1dca` (Django `#26434`)](#walkthrough-real-order-dnr-43933a1dca-django-26434)
- [Installation, Configuration & Usage Guide](#installation-configuration--usage-guide)
  - [Prerequisites](#prerequisites)
  - [Local Development Commands](#local-development-commands)
  - [Caller Workflow (`dnr init --crew`)](#caller-workflow-dnr-init---crew)
  - [Target Repository Setup Checklist (GitHub App & Secrets)](#target-repository-setup-checklist-github-app--secrets)
  - [Reusable Workflow Inputs & Secrets (`.github/workflows/dnr.yml`)](#reusable-workflow-inputs--secrets-githubworkflowsdnryml)
  - [Composite Install Action (`action.yml`)](#composite-install-action-actionyml)
  - [Bot Runtime Environment Variables (`src/main.ts`)](#bot-runtime-environment-variables-srcmaints)
  - [Who May Override Their Own PR (Decided by Spike S16)](#who-may-override-their-own-pr-decided-by-spike-s16)
- [Security Model & Design Guarantees](#security-model--design-guarantees)
- [Repository Structure & `.kiro/` Artifacts](#repository-structure--kiro-artifacts)
- [Testing, Verification & Honest Status](#testing-verification--honest-status)
  - [Zero-Mocks Test Suite](#zero-mocks-test-suite)
  - [Verified Local Results](#verified-local-results)
  - [Honest Acceptance Status (Aligned with `dnr`)](#honest-acceptance-status-aligned-with-dnr)
- [Related Links & License](#related-links--license)

---

## Why DNR Crew

A reverted commit looks like a clean, obvious refactor to any agent that never read the incident or bug tracker. DNR turns a repository's reverts into maintainer-approved **do-not-resurrect orders** (`.dnr/orders/dnr-<sha10>.json`) backed by deterministic tree-sitter AST token matching.

Local Kiro hooks protect a developer's workstation, but autonomous PR agents—including **Kiro Crew**—open pull requests directly on GitHub. `dnr-crew` closes that gap with zero runtime npm dependencies:

- Runs the **exact same deterministic `dnr-guard` CLI** (`dnr check --commit <sha> --json`, powered by `@dnr/core`) on every PR commit and on the whole PR diff.
- Posts a required GitHub Check Run named **`dnr`** as a dedicated **`dnr-bot` GitHub App** (pinned by `app_id` in branch protection).
- Explains every match in **one concise status comment** citing the order ID, edit score, matched symbols, reason, original commit, revert commit, tickets, order file at base SHA, and hosted Playground link.
- Supports deliberate re-lands via a human-only **`/dnr allow <order_id>`** comment, backed by **HMAC-SHA256 signed, file-content-bound grants** and a downloadable JSONL audit trail.

---

## How DNR Crew Works

### Architecture

```mermaid
flowchart LR
  subgraph target["Target Repository (e.g., django-demo-crew)"]
    CALLER[".github/workflows/dnr.yml<br/>(installed by dnr init --crew)<br/>pull_request_target + issue_comment"]
  end

  CALLER -->|"workflow_call (.github/workflows/dnr.yml@v1)<br/>environment: dnr-grants"| TOK

  subgraph job["Job: dnr-scan (environment: dnr-grants · GITHUB_TOKEN: contents:read)"]
    TOK["actions/create-github-app-token<br/>(DNR_BOT_APP_ID + DNR_BOT_APP_KEY)"]
    CO["Checkout PR base commit ONLY<br/>(fetch-depth: 0 · persist-credentials: false)"]
    INST["dnr-crew composite action (action.yml)<br/>builds/installs dnr-guard + stages dist/bot.js"]
    BOT["node bot.mjs (bundled from src/main.ts)"]
    TOK --> CO --> INST --> BOT
  end

  BOT -->|"git fetch refs/pull/N/head<br/>(objects only, never checked out)"| GIT[("git CLI<br/>workspace = base SHA")]
  BOT -->|"dnr check --commit <sha> --json<br/>(per commit + synthetic whole-range commit)<br/>DNR_* env vars stripped"| DNR["dnr-guard CLI<br/>(@dnr/core AST engine)"]
  DNR -->|"reads .dnr/orders/*.json + .dnr/config.json<br/>from HEAD = base commit"| GIT
  BOT -->|"dnr-bot App installation token<br/>check-runs · comments · collaborator permissions"| GH["GitHub REST API"]
  BOT -->|"grant_created · grant_applied<br/>override_rejected · grant_ignored"| AUDIT["audit.jsonl<br/>(90-day Actions artifact)"]
```

### End-to-End PR Lifecycle

1. **Two-trigger caller workflow:** The target repository runs the caller workflow written by `dnr init --crew`, subscribed to `pull_request_target` (`opened`, `synchronize`, `reopened`, `edited`) and `issue_comment` (`created`). It delegates to [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml) in this repository.
2. **Isolated `dnr-scan` job:** Runs in the protected `dnr-grants` environment with `GITHUB_TOKEN` restricted to `contents: read`. It mints a short-lived `dnr-bot` GitHub App installation token, checks out the **PR base commit only** (never PR head), and uses [`action.yml`](action.yml) to build/install `dnr-guard` and stage [`dist/bot.js`](dist/bot.js) outside the workspace (`$RUNNER_TEMP/dnr-crew-bot/bot.mjs`).
3. **Deterministic range scan ([`src/scan.ts`](src/scan.ts), [`src/git.ts`](src/git.ts), [`src/dnr.ts`](src/dnr.ts)):**
   - Fetches the PR head commit objects via `refs/pull/<n>/head` without checking them out.
   - Reads `.dnr/config.json` and `.dnr/orders/<id>.json` exclusively from the **base commit**.
   - Runs `dnr check --commit <sha> --json` on every commit in `merge-base(base, head)..head` (up to `max-commits`, default `250`, newest first) **plus** one synthetic whole-range commit created via `git commit-tree head^{tree} -p merge-base`. That catches re-applications split across multiple commits or buried in huge PRs.
   - Records the SHA-256 of each matched order's files at PR head (`headBlobs`) for grant verification.
4. **Pure decision & check publication ([`src/decide.ts`](src/decide.ts), [`src/render.ts`](src/render.ts), [`src/bot.ts`](src/bot.ts)):**
   - Checks whether the net diff or any commit in the range (including merge commits via `git log -m`) modifies `.github/**` or `.dnr/**`.
   - Verifies any existing `<!-- dnr:grant v1 -->` comments authored by `<app-slug>[bot]` against `DNR_GRANT_HMAC_KEY`, repo/PR binding, current approver write permission, and exact `headBlobs` SHA-256s.
   - Posts the **`dnr` GitHub Check Run** on `head_sha` using the `dnr-bot` App installation token.
   - Creates or updates **one** status comment tagged `<!-- dnr:status -->` whenever there is a match, a protected-path violation, or a scan error (clean PRs that never had a status comment receive no comment).
5. **Human maintainer override (`/dnr allow <order_id>`):**
   - A human collaborator with `admin`, `write`, or `maintain` permission—who is **not the PR author** (unless `allow-author-override: true`), not a bot, not posting via any GitHub App (`performed_via_github_app == null`), and not listed in `crew-identities`—comments `/dnr allow <order_id>` on the PR.
   - The bot re-scans PR head, verifies the order is matched, posts a signed `<!-- dnr:grant v1 -->` comment, re-runs full evaluation so the new grant passes through the exact same verification path, and updates the `dnr` check run and status comment.
   - Every override decision (`grant_created`, `grant_applied`, `override_rejected`, `grant_ignored`) is written to `audit.jsonl` and uploaded as the workflow artifact `dnr-audit-<run_id>-<run_attempt>` (90-day retention).

### Check Run Verdict Matrix

Evaluated in [`src/decide.ts`](src/decide.ts) (`conclusionOf()`):

| Condition | `enforce` / `commit-enforce` (and missing/invalid/`record` config) | `warn-only` | Overridable with `/dnr allow`? |
|---|---|---|---|
| Protected path (`.github/**` or `.dnr/**`) modified by non-human, App-opened PR, or non-write author | `failure` | `failure` | **No** (fails in every mode) |
| Scan could not complete (git/dnr error, missing binary, bad output) | `failure` (fail closed) | `neutral` | **No** (re-run workflow job) |
| One or more matched orders without a valid grant | `failure` | `neutral` (advisory) | **Yes** (human maintainer with write+) |
| All matched orders covered by valid HMAC grants (and no protected-path violation or scan error) | `success` | `success` | — |
| Clean PR (no crossings, no protected-path violation, no scan error) | `success` | `success` | — |

---

## Walkthrough: Real Order `dnr-43933a1dca` (Django `#26434`)

To illustrate what `dnr-crew` produces on a real revert order, consider Django's real order [`dnr-43933a1dca`](https://github.com/nihalnihalani/dnr/blob/main/reports/orders/dnr-43933a1dca.json) (built from real Django git history in the companion `dnr` repository):

- **Order ID:** `dnr-43933a1dca`
- **Original commit:** `ea3a71c2d09f8281d8a50ed20e40e1fb13db5cd9` (`ea3a71c2d0`)
- **Revert commit:** `43933a1dca07047e95ec990d9289d0212668009e` (`43933a1dca`)
- **Protected symbol:** `django/db/models/sql/query.py` → `Query.clear_ordering`
- **Ticket:** [Django Trac `#26434`](https://code.djangoproject.com/ticket/26434)
- **Interactive Playground case:** [nihalnihalani.github.io/dnr/play/43933a1dca](https://nihalnihalani.github.io/dnr/play/43933a1dca) (bundled demo cases `43933a1dca`, `afc44f0957`, and `d0e4dd5cdd` link to `/play/<sha10>`; all other repo orders link to `/orders/view?src=<raw.githubusercontent URL at base SHA>`).

### 1. When a PR re-applies `ea3a71c2d0`

> **Note:** The Markdown below shows the exact status comment format rendered by [`src/render.ts`](src/render.ts) (`renderStatusComment`) and the signed grant format rendered by [`src/grant.ts`](src/grant.ts) (`grantCommentBody`) for the real `dnr-43933a1dca` order. Live GitHub PR acceptance against `django-demo-crew` is still pending user setup (see [Honest Acceptance Status](#honest-acceptance-status-aligned-with-dnr)).

```markdown
<!-- dnr:status -->
### DNR blocked merge: 1 reverted change re-applied

| Order | Status | Matched in | Edit score |
| :--- | :--- | :--- | ---: |
| `dnr-43933a1dca` | Blocked | `<commit_sha10>`, whole range | `1.00` |

#### `dnr-43933a1dca` (Blocked)

> Reverted "Fixed #26434 -- Removed faulty clearing of ordering field when missing from explicit grouping."

- **Symbols:** `Query.clear_ordering`
- **References:** [View original commit](https://github.com/django/django/commit/ea3a71c2d09f8281d8a50ed20e40e1fb13db5cd9), [View revert commit](https://github.com/django/django/commit/43933a1dca07047e95ec990d9289d0212668009e), [Open ticket 26434](https://code.djangoproject.com/ticket/26434), [Read order file at <base_sha10>](https://github.com/<you>/django-demo-crew/blob/<base_sha>/.dnr/orders/dnr-43933a1dca.json)
- **Interactive view:** [Inspect in DNR Playground](https://nihalnihalani.github.io/dnr/play/43933a1dca)

> [!NOTE]
> **Approve a deliberate re-land:** A write-access human maintainer who is not the pull request author can comment `/dnr allow dnr-43933a1dca` (one order per comment). Comments from bots, GitHub Apps, or Crew are ignored.
```

At the same time, the `dnr-bot` App posts a `failure` check run named **`dnr`** with title:
`Re-applies a reverted change: dnr-43933a1dca`.

### 2. When a human maintainer approves a safe re-land

A write-access human maintainer (not the PR author) comments on the PR:

```text
/dnr allow dnr-43933a1dca
Fixed root cause: group_by now converts Cols before subset comparison.
```

Only the first line is parsed (`/dnr allow <order_id>` with exactly one `dnr-[0-9a-f]{10}` ID); additional lines document human rationale in the PR thread. `dnr-bot` verifies identity and permissions, signs the grant with `DNR_GRANT_HMAC_KEY`, posts a `<!-- dnr:grant v1 -->` comment containing the table and collapsible signed JSON payload (`v`, `repo`, `pr`, `order_id`, `blobs`, `approver`, `approver_id`, `comment_id`, `head_sha`, `at`, `sig`), updates the status comment to `Allowed by @<maintainer>`, and posts a `success` **`dnr`** check run on `head_sha`.

If a later push edits `django/db/models/sql/query.py`, its SHA-256 no longer matches `blobs`, the grant stops applying automatically, and the `dnr` check returns to `failure` until a maintainer explicitly reviews and re-approves.

---

## Installation, Configuration & Usage Guide

### Prerequisites

| Requirement | Version / Details | Used For |
|---|---|---|
| **Node.js** | `>=24` (declared in [`package.json`](package.json)) | Building, testing, and running `dist/bot.js` |
| **pnpm** | `10.23.0` (`packageManager` in [`package.json`](package.json)) | Dependency installation & workspace scripts |
| **git** | Any modern Git CLI | Local integration tests & runtime git plumbing |
| **Built `dnr-guard` CLI** | `packages/cli/dist/cli.js` from [`nihalnihalani/dnr`](https://github.com/nihalnihalani/dnr) | Real `scan.test.ts` and `decide.test.ts` runs (auto-detected at `../dnr/packages/cli/dist/cli.js` or via `DNR_CREW_TEST_DNR_BIN`) |
| **`actionlint`** *(optional locally, required in CI)* | `v1.7.12+` | `pnpm lint:workflows` and the workflow lint test in [`test/workflow.test.ts`](test/workflow.test.ts) |
| **`gh` & `jq`** *(for live acceptance/load scripts)* | Authenticated GitHub CLI + `jq` | [`scripts/acceptance.sh`](scripts/acceptance.sh) and [`scripts/load-test.sh`](scripts/load-test.sh) |

### Local Development Commands

All scripts defined in [`package.json`](package.json):

```bash
# 1. Install dev dependencies (dnr-crew has zero runtime dependencies)
pnpm install --frozen-lockfile

# 2. Strict TypeScript type-check (tsc -p tsconfig.json)
pnpm typecheck

# 3. Run the full Vitest suite (real git + real built dnr CLI — fails loudly if CLI is missing)
#    Auto-discovers ../dnr/packages/cli/dist/cli.js, or pass explicit paths:
DNR_CREW_TEST_DNR_BIN=../dnr/packages/cli/dist/cli.js \
DNR_CREW_TEST_DNR_SRC=../dnr \
  pnpm test

# 4. Rebuild the committed ESM bundle dist/bot.js (CI fails if dist/bot.js is stale)
pnpm build

# 5. Lint GitHub Actions workflows with actionlint
pnpm lint:workflows
```

### Caller Workflow (`dnr init --crew`)

Running `dnr init --crew --crew-repo <you>/dnr-crew` in a target repository generates `.github/workflows/dnr.yml`:

```yaml
# Installed by `dnr init --crew` (DNR §12.5): runs the DNR check on every pull request and
# handles `/dnr allow <order_id>` override comments. The reusable workflow never executes PR head code.
name: dnr
on:
  pull_request_target:
    types: [opened, synchronize, reopened, edited]
  issue_comment:
    types: [created]
# The dnr-bot App posts every check and comment; the caller's GITHUB_TOKEN only reads.
permissions:
  contents: read
jobs:
  dnr-scan:
    uses: <you>/dnr-crew/.github/workflows/dnr.yml@v1
    with:
      environment: dnr-grants
    secrets:
      DNR_BOT_APP_ID: ${{ secrets.DNR_BOT_APP_ID }}
      DNR_BOT_APP_KEY: ${{ secrets.DNR_BOT_APP_KEY }}
```

### Target Repository Setup Checklist (GitHub App & Secrets)

These steps require your GitHub account. Replace `<you>` with your GitHub account (e.g., `nihalnihalani`) and `<APP_ID>` with your GitHub App's numeric ID.

1. **Publish the DNR monorepo** as `<you>/dnr` (public). [`action.yml`](action.yml) builds `dnr-guard` from the pinned commit `100ea937efe90c3a45deac7c2808ed383036376c` (which includes the wave-3 security fixes, production audit fixes, and Phase A updates). Once a release tag is published, pin it with the `dnr-ref` input (e.g., `v1.0.0`).
2. **No hardcoded owner:** Nothing in `dnr-crew` hardcodes a GitHub account. The target repository sets the `DNR_CREW_REPO` repository variable (step 9) or passes the `crew-repo` input; `dnr-repo` defaults to `<crew-owner>/dnr`. Runs without `crew-repo` or `DNR_CREW_REPO` exit `64` with an explicit error.
3. **Publish `dnr-crew` and tag `v1`:**
   ```bash
   gh repo create <you>/dnr-crew --public --source . --push
   git tag v1 && git push origin v1
   ```
   Move `v1` (`git tag -f v1 && git push -f origin v1`) whenever updating the workflow/bot before running live acceptance.
4. **Create the test repository** and push the Django `43933a1dca` checkout:
   ```bash
   gh repo create <you>/django-demo-crew --public
   git push <remote> HEAD:refs/heads/main
   ```
5. **Create the GitHub App `dnr-bot`** (GitHub Settings → Developer settings → GitHub Apps → New GitHub App):
   - Repository permissions: **Checks** (Read & write), **Pull requests** (Read & write), **Issues** (Read & write), **Contents** (Read-only; Metadata read-only is automatic).
   - Uncheck **Webhook → Active** and subscribe to no events.
   - Note the numeric App ID, generate a private key (`.pem`), and install the App on `<you>/dnr-crew` and `<you>/django-demo-crew` only.
   - If your App slug is not `dnr-bot`, pass `--bot-login <slug>[bot]` to `scripts/acceptance.sh`.
6. **Create the `dnr-grants` environment** restricted to protected branches only:
   ```bash
   gh api -X PUT repos/<you>/django-demo-crew/environments/dnr-grants --input - \
     <<<'{"deployment_branch_policy":{"protected_branches":true,"custom_branch_policies":false}}'
   ```
7. **Store all three secrets in the `dnr-grants` environment only** (never as repository secrets):
   ```bash
   gh secret set DNR_BOT_APP_ID --env dnr-grants -R <you>/django-demo-crew --body <APP_ID>
   gh secret set DNR_BOT_APP_KEY --env dnr-grants -R <you>/django-demo-crew < dnr-bot.pem
   openssl rand -hex 32 | gh secret set DNR_GRANT_HMAC_KEY --env dnr-grants -R <you>/django-demo-crew
   ```
   Verify with `gh secret list --env dnr-grants -R <you>/django-demo-crew` (3 secrets) and `gh secret list -R <you>/django-demo-crew` (none of those 3). Delete the local `.pem` once safely backed up.
8. **Protect `main` with the `dnr` check pinned to the App ID:**
   ```bash
   gh api -X PUT repos/<you>/django-demo-crew/branches/main/protection --input - \
     <<<'{"required_status_checks":{"strict":true,"checks":[{"context":"dnr","app_id":<APP_ID>}]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}'
   ```
9. **Commit the approved order & caller workflow** in `django-demo-crew`, push, and set `DNR_CREW_REPO`:
   ```bash
   # Place approved .dnr/orders/dnr-43933a1dca.json on main, then:
   dnr init --crew --crew-repo <you>/dnr-crew
   # Commit .github/workflows/dnr.yml and .dnr/config.json, push to main, then:
   gh variable set DNR_CREW_REPO -R <you>/django-demo-crew --body <you>/dnr-crew
   ```
10. **Optional — link PR comments to the hosted Playground:**
    ```bash
    gh variable set DNR_PLAYGROUND_URL -R <you>/django-demo-crew --body https://nihalnihalani.github.io/dnr
    ```
    If omitted, the status comment cleanly leaves out the Playground link.
11. **Connect the repo in Kiro Crew & run Spike S16:**
    Record Crew's observed PR identity in `<dnr>/fixtures/crew/identity.json`. If Crew opens PRs under a `User` account rather than a `[bot]` account, add `crew-identities: <login>` to the caller workflow's `with:` block.
12. **Run live acceptance and spoofing checks ([`scripts/acceptance.sh`](scripts/acceptance.sh)):**
    Requires real tokens: a second write-access human (`MAINTAINER2_TOKEN`), a second GitHub App's installation token (`OTHER_APP_TOKEN`), an outsider without write access (`OUTSIDER_TOKEN`), plus a real Kiro Crew PR (`--crew-pr`) verified against the S16 record (`--s16-record`). A scripted PR never satisfies `A1`. Missing setup exits `69`; omitted optional inputs keep those checks `PENDING` (exit `3`).
    ```bash
    scripts/acceptance.sh -R <you>/django-demo-crew -C ../django-demo-crew -a <APP_ID> \
      --crew-pr <n> --s16-record ../dnr/fixtures/crew/identity.json \
      --override-token-env MAINTAINER2_TOKEN \
      --other-app-token-env OTHER_APP_TOKEN \
      --outsider-token-env OUTSIDER_TOKEN
    ```
13. **Run the live load test ([`scripts/load-test.sh`](scripts/load-test.sh))** and commit `reports/crew-load.md`:
    ```bash
    scripts/load-test.sh -R <you>/django-demo-crew -C ../django-demo-crew \
      -f ../dnr/reports/false-alarms.json -a <APP_ID>
    scripts/load-test.sh -R <you>/django-demo-crew -C ../django-demo-crew --cleanup
    ```

### Reusable Workflow Inputs & Secrets (`.github/workflows/dnr.yml`)

| Input | Type | Default | Description |
|---|---|---|---|
| `environment` | `string` | `dnr-grants` | Protected GitHub Actions environment holding the three secrets |
| `crew-repo` | `string` | `""` (falls back to `vars.DNR_CREW_REPO`) | `owner/dnr-crew` repository; fails with exit `64` if neither is set |
| `crew-ref` | `string` | `v1` | Tag (`vN[.M[.P]]`) or 40-hex SHA of `dnr-crew` to check out; keep aligned with the caller's `uses:` ref |
| `dnr-repo` | `string` | `""` (defaults to `<crew-owner>/dnr`) | DNR monorepo (`owner/name`) used when `dnr-source` is `git` |
| `dnr-ref` | `string` | `""` (pinned SHA `100ea93` in `action.yml`) | DNR release tag (`vX.Y.Z`) or full 40-hex SHA to build |
| `dnr-source` | `string` | `git` | Install mode for `dnr-guard`: `git` (pinned SHA/tag) or `npm` |
| `dnr-version` | `string` | `""` | Exact `dnr-guard` npm version (required when `dnr-source: npm`) |
| `crew-identities` | `string` | `""` | Comma- or whitespace-separated GitHub logins treated as automation (never count as a human) |
| `allow-author-override` | `boolean` | `false` | Allow a PR author to approve their own PR (default `false`; decided by Spike S16) |
| `playground-url` | `string` | `""` (falls back to `vars.DNR_PLAYGROUND_URL`) | Hosted DNR Playground base URL for PR comment links |
| `max-commits` | `number` | `250` | Maximum newest commits checked individually; the synthetic whole-range check always runs |

**Secrets (stored in the `dnr-grants` environment, never as repo secrets):**

| Secret | Required | Purpose |
|---|---|---|
| `DNR_BOT_APP_ID` | Yes (via `dnr-grants`) | Numeric App ID of `dnr-bot` |
| `DNR_BOT_APP_KEY` | Yes (via `dnr-grants`) | PEM private key of `dnr-bot` |
| `DNR_GRANT_HMAC_KEY` | Yes (via `dnr-grants`) | 256-bit HMAC-SHA256 secret signing and verifying `/dnr allow` grants |

### Composite Install Action (`action.yml`)

[`action.yml`](action.yml) installs `dnr-guard` and stages `dist/bot.js` into `$RUNNER_TEMP/dnr-crew-bot/bot.mjs` so resetting the workspace to the base commit never removes the bot.

| Input | Default | Meaning |
|---|---|---|
| `source` | `git` | `git` (build from `dnr-ref` / `dnr-sha`) or `npm` (`npm-package@npm-version`) |
| `dnr-repo` | `""` | Required for `source: git` (`owner/name`; exits `64` if empty) |
| `dnr-sha` | `100ea937efe90c3a45deac7c2808ed383036376c` | Pinned 40-hex DNR commit built when `dnr-ref` is empty |
| `dnr-ref` | `""` | Release tag (`vX.Y.Z`) or full 40-hex SHA overriding `dnr-sha` |
| `npm-package` | `dnr-guard` | Package name when `source: npm` |
| `npm-version` | `""` | Exact semver required when `source: npm` |
| `node-version` | `"24"` | Node.js version passed to `actions/setup-node` |

**Outputs:** `dnr-bin` (path to `cli.js` or npm binary), `dnr-src` (checkout path when `source: git`), `bot` (staged `bot.mjs` path in `$RUNNER_TEMP`).

### Bot Runtime Environment Variables (`src/main.ts`)

Wired automatically by [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml):

| Variable | Required | Default | Description |
|---|---|---|---|
| `GITHUB_REPOSITORY` | Yes | — | Target repository (`owner/name`) |
| `GITHUB_EVENT_NAME` | Yes | — | `pull_request_target` or `issue_comment` (other events exit `0` cleanly) |
| `GITHUB_EVENT_PATH` | Yes | — | Path to GitHub's event payload JSON |
| `DNR_CREW_TOKEN` | Yes | — | `dnr-bot` GitHub App installation token (used for all REST API calls) |
| `DNR_CREW_BOT_LOGIN` | Yes | — | `<app-slug>[bot]` identity of `dnr-bot` |
| `DNR_CREW_FETCH_TOKEN` | No | `""` | Read-only `GITHUB_TOKEN`, passed only to `git fetch` via `GIT_CONFIG_*` |
| `DNR_GRANT_HMAC_KEY` | No* | `""` | HMAC-SHA256 key (*required to create or verify grants; empty rejects all grants) |
| `DNR_CREW_DNR_BIN` | No | `dnr` | Path to `dnr` binary or `packages/cli/dist/cli.js` |
| `DNR_CREW_AUTOMATION` | No | `""` | Comma/whitespace-separated automation logins (`crew-identities`) |
| `DNR_CREW_ALLOW_AUTHOR_OVERRIDE` | No | `false` | Set to `"true"` to allow a PR author to override their own PR |
| `DNR_CREW_PLAYGROUND_URL` | No | `""` | Hosted Playground base URL |
| `DNR_CREW_MAX_COMMITS` | No | `250` | Max individual commits checked before relying on the whole-range commit |
| `DNR_CREW_AUDIT_PATH` | No | `$RUNNER_TEMP/audit.jsonl` | Destination JSONL file for override audit records |
| `GITHUB_SERVER_URL` | No | `https://github.com` | GitHub web base URL for commit and order links |
| `GITHUB_API_URL` | No | `https://api.github.com` | GitHub REST API base URL |
| `GITHUB_WORKSPACE` | No | `process.cwd()` | Repository checkout directory (always kept at base commit) |
| `GITHUB_RUN_ID` | No | — | Used to build the `details_url` and footer link to the workflow run |

### Who May Override Their Own PR (Decided by Spike S16)

The default is `allow-author-override: false`: the PR author cannot approve their own re-application, even with `admin` access. DNR plan §12.5 allows "a human who started the Crew session" to override so a solo maintainer is never deadlocked. Spike **S16** decides which case applies once a live Crew PR is inspected:

- **If Kiro Crew authors PRs as its own `[bot]` or App identity:** the human maintainer is not the PR author, so they can override under the default (`false`). Keep `false`.
- **If Kiro Crew authors PRs as the human user:** a solo maintainer would be blocked from overriding unless a second maintainer approves or the caller explicitly sets `allow-author-override: true`.

Until Spike S16 runs and records `fixtures/crew/identity.json`, the default remains `false` (the stricter setting).

---

## Security Model & Design Guarantees

Every guarantee below is implemented in `src/` and `.github/workflows/dnr.yml` and covered by unit/integration tests in `test/`:

1. **PR head code is never checked out or executed ([`src/git.ts`](src/git.ts), [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml)):**
   - The workspace checks out `pull_request.base.sha` with `persist-credentials: false`, `git -c core.hooksPath=/dev/null`, and `git clean -ffdqx`.
   - Head commits are fetched as git objects (`refs/pull/<n>/head`) and passed by SHA to `dnr check --commit` as read-only data.
   - `GITHUB_TOKEN` is downgraded to `contents: read`, never written to `.git/config`, and passed exclusively to `git fetch` via `GIT_CONFIG_*` environment variables.
2. **Base-ref policy & `DNR_*` environment isolation ([`src/orders.ts`](src/orders.ts), [`src/dnr.ts`](src/dnr.ts)):**
   - Orders (`.dnr/orders/*.json`) and `.dnr/config.json` are read from the base commit only—deleting an order or switching config to `warn-only` inside a PR has no effect.
   - Missing, unreadable, invalid, or `record` mode in `.dnr/config.json` defaults to `enforce`.
   - Every `DNR_*` environment variable is stripped before spawning `dnr check --commit`, preventing job environment injection from weakening thresholds (`DNR_THRESHOLD`) or redirecting `DNR_ORDERS`.
3. **Fail-closed CI gate ([`src/decide.ts`](src/decide.ts), [`src/scan.ts`](src/scan.ts)):**
   - Unlike local hooks (which fail open so a local bug never blocks an editor), CI is the merge gate: any git error, missing `dnr` binary, non-`0`/`1` exit code, or malformed JSON output sets `scan.error` and concludes `failure` (`neutral` in `warn-only`). It never passes silently.
4. **App-pinned check identity & secret isolation ([`.github/workflows/dnr.yml`](.github/workflows/dnr.yml)):**
   - The Actions job is named `dnr-scan` (never `dnr`). Only the `dnr-bot` GitHub App posts the required **`dnr`** check run, and branch protection pins `context: "dnr"` to the App's numeric `app_id`.
   - `DNR_BOT_APP_ID`, `DNR_BOT_APP_KEY`, and `DNR_GRANT_HMAC_KEY` live exclusively in the `dnr-grants` environment restricted to protected branches, so a workflow added on a PR branch cannot read them.
   - All third-party GitHub Actions are pinned to full 40-hex commit SHAs, and no `run:` block interpolates `${{ }}` directly.
5. **Protected paths cannot be modified by agents or outsiders ([`src/rules.ts`](src/rules.ts), [`src/decide.ts`](src/decide.ts)):**
   - Any PR whose net diff or any commit in the range (including merges via `git log -m`) touches `.github/**` or `.dnr/**` (case-insensitive) concludes `failure` unless authored by a human with `admin`/`write`/`maintain` access and `performed_via_github_app == null`.
   - This applies in **every** mode (including `warn-only`) and **cannot** be lifted by `/dnr allow`.
6. **Human-only, cryptographically signed, content-bound overrides ([`src/grant.ts`](src/grant.ts), [`src/rules.ts`](src/rules.ts), [`src/decide.ts`](src/decide.ts)):**
   - `/dnr allow <order_id>` ignores comments from non-PR issues, `Bot` accounts, `[bot]` logins, any comment with `performed_via_github_app != null` (including user-to-server App tokens), configured `crew-identities`, `dnr-bot` itself, accounts below `write` permission, and the PR author (by default).
   - Grants are signed with HMAC-SHA256 using domain separation (`dnr-grant/v1\n`) over canonical sorted-key JSON, verified with `crypto.timingSafeEqual`, and bound to `{repo, pr, order_id, blobs}`.
   - `readGrants()` only inspects comments authored by `<app-slug>[bot]` (`type === 'Bot'`), strips any extra unsigned fields, and re-verifies the approver's current write permission on every run.
7. **Inert Markdown & non-echoing replies ([`src/render.ts`](src/render.ts), [`src/decide.ts`](src/decide.ts)):**
   - All order text rendered into checks and comments passes through `inert()` (strips newlines, escapes `<`, `>`, `&`, replaces backticks, neutralizes `@` mentions, caps length at 400 chars).
   - Override rejection replies quote nothing from the comment except a regex-validated `dnr-[0-9a-f]{10}` order ID, preventing prompt/grant injection into bot comments.

---

## Repository Structure & `.kiro/` Artifacts

### `.kiro/` Spec & Steering Files

| Path | Purpose |
|---|---|
| [`.kiro/specs/crew-check/requirements.md`](.kiro/specs/crew-check/requirements.md) | EARS requirements for `R14`, `R15`, `CC1`, `CC2`, and `CC3` |
| [`.kiro/specs/crew-check/design.md`](.kiro/specs/crew-check/design.md) | Architecture, module boundaries, decision rules, and no-mocks testing design |
| [`.kiro/specs/crew-check/tasks.md`](.kiro/specs/crew-check/tasks.md) | Implementation plan with completed tasks (`1`–`7`) mapped to commit SHAs and open user tasks (`8`–`12`) |
| [`.kiro/steering/product.md`](.kiro/steering/product.md) | Always-included product context and audience |
| [`.kiro/steering/tech.md`](.kiro/steering/tech.md) | Always-included technical pins, security invariants, and zero-mocks rules |

### Workflows, Action & Bundled Entry Point

| Path | Purpose |
|---|---|
| [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml) | Reusable `workflow_call` workflow invoked by target repositories |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | CI for `dnr-crew` itself (installs pinned `dnr-guard`, typecheck, bundle freshness check, `pnpm test`, `actionlint`) |
| [`action.yml`](action.yml) | Composite action installing `dnr-guard` (from pinned SHA/tag or npm) and staging `dist/bot.js` |
| [`dist/bot.js`](dist/bot.js) | Committed tsup ESM bundle of `src/main.ts` (zero runtime dependencies; CI fails if stale) |

### Source Modules (`src/`)

| Module | Responsibility |
|---|---|
| [`src/main.ts`](src/main.ts) | CLI entry point (`node dist/bot.js`); parses GitHub Actions env vars and dispatches `pull_request_target` / `issue_comment` |
| [`src/bot.ts`](src/bot.ts) | Orchestration (`handlePullRequest`, `handleComment`, `evaluatePull`, `publish`) |
| [`src/scan.ts`](src/scan.ts) | Real range scan (`scanRange`): base orders/config, per-commit + whole-range checks, `headBlobs` |
| [`src/decide.ts`](src/decide.ts) | Pure decision engine (`evaluate`, `conclusionOf`, `overrideGate`, `grantFor`, `readGrants`, `rejectionReply`) |
| [`src/rules.ts`](src/rules.ts) | Pure identity, collaborator permission, protected-path, and `/dnr allow` command parsing rules |
| [`src/grant.ts`](src/grant.ts) | Canonical JSON, domain-separated HMAC-SHA256 `signGrant` / `verifyGrant`, `grantCovers`, `grantCommentBody` |
| [`src/render.ts`](src/render.ts) | Check run and `<!-- dnr:status -->` Markdown renderers, `inert()` sanitizer, Playground URL builder |
| [`src/orders.ts`](src/orders.ts) | Base-ref `.dnr/config.json` mode parser (`modeFromConfig`) and `.dnr/orders/<id>.json` parser (`parseOrder`) |
| [`src/git.ts`](src/git.ts) | Safe Git CLI plumbing (`CliGit`: fetch objects, detached base checkout, merge-base, rev-list, changed paths, `commit-tree`) |
| [`src/dnr.ts`](src/dnr.ts) | Spawns real `dnr check --commit <sha> --json` with all `DNR_*` env vars stripped |
| [`src/github.ts`](src/github.ts) | Dependency-free GitHub REST client (`RestGitHub` over Node `fetch`) using the `dnr-bot` App token |
| [`src/audit.ts`](src/audit.ts) | Appends structured JSONL override decisions (`FileAudit`) for workflow artifact upload |

### Tests, Fixtures & Scripts (`test/`, `scripts/`)

| Path | Purpose |
|---|---|
| [`test/scan.test.ts`](test/scan.test.ts) | 10 integration tests running real `git` + real built `dnr` CLI on temp clones of `shop.bundle` |
| [`test/decide.test.ts`](test/decide.test.ts) | 38 tests feeding real range scans and GitHub REST examples into `evaluate`, `overrideGate`, `grantFor`, and renderers |
| [`test/rules.test.ts`](test/rules.test.ts) | 26 tests covering protected paths, `/dnr allow` syntax, identity rules, comment pre-filter, and override permissions |
| [`test/workflow.test.ts`](test/workflow.test.ts) | 19 static & `actionlint` tests validating `.github/workflows/dnr.yml`, `action.yml`, `ci.yml`, and live `dnr init --crew` caller compatibility |
| [`test/grant.test.ts`](test/grant.test.ts) | 9 tests covering canonical JSON, HMAC signing/verification, repo/PR binding, tamper resistance, and blob coverage |
| [`test/repo.ts`](test/repo.ts) & [`test/rest.ts`](test/rest.ts) | Real temp-repo builders and GitHub REST example loaders |
| [`test/fixtures/shop.bundle`](test/fixtures/shop.bundle) & [`shop.json`](test/fixtures/shop.json) | Real git bundle with a real revert and real `buildOrder` output (`dnr-c46e131bf9`) |
| [`test/fixtures/github-rest/`](test/fixtures/github-rest/) | GitHub's official REST API example objects extracted from `github/rest-api-description` at pinned commit `36dd877176` ([`SOURCE.json`](test/fixtures/github-rest/SOURCE.json)) |
| [`scripts/acceptance.sh`](scripts/acceptance.sh) | Live Phase 12 acceptance & spoofing suite (`A1`, `A2`, `A3`, `S1`, `S2`, `S3`) against a real GitHub repo |
| [`scripts/load-test.sh`](scripts/load-test.sh) | Live PR load test replaying a false-alarm commit corpus and writing measured latencies to `reports/crew-load.md` |
| [`scripts/gen-shop-fixture.ts`](scripts/gen-shop-fixture.ts) | Regenerates `test/fixtures/shop.bundle` and `shop.json` inside a `dnr` monorepo checkout |
| [`scripts/fetch-rest-examples.sh`](scripts/fetch-rest-examples.sh) | Re-fetches `test/fixtures/github-rest/` from `github/rest-api-description` at the pinned SHA |

---

## Testing, Verification & Honest Status

### Zero-Mocks Test Suite

Following DNR's strict `AGENTS.md` policy (**no mocks, no seeded data, no fabricated results**):

- **Real git + real `dnr-guard` CLI:** [`test/scan.test.ts`](test/scan.test.ts) and [`test/decide.test.ts`](test/decide.test.ts) clone [`test/fixtures/shop.bundle`](test/fixtures/shop.bundle) into a bare origin with `refs/pull/<n>/head` and run the real built `dnr check --commit` binary against real commits. If the built `dnr` CLI is missing, the suite fails loudly.
- **Documented GitHub REST payloads:** Pure decision tests construct inputs from GitHub's own OpenAPI examples in [`test/fixtures/github-rest/`](test/fixtures/github-rest/) (pinned to `github/rest-api-description@36dd877176930e2f62cba7f678b818a7af1dad65`).
- **Live GitHub I/O is never faked:** [`src/bot.ts`](src/bot.ts) and [`src/github.ts`](src/github.ts) are verified only against a real GitHub repository using [`scripts/acceptance.sh`](scripts/acceptance.sh), which exits `69` with the exact missing prerequisite until the GitHub App, `dnr-grants` environment, and `django-demo-crew` repo are provisioned.

### Verified Local Results

Verified locally at commit `0874f846507a56d72c39b52b47822e2b37360dab` against the built `dnr` CLI:

| Command | Result | Details |
|---|---|---|
| `pnpm test` | **PASS — 5 files / 102 tests** | `grant.test.ts` (9), `rules.test.ts` (26), `workflow.test.ts` (19), `decide.test.ts` (38), `scan.test.ts` (10) |
| `pnpm typecheck` | **PASS — 0 errors** | Strict TypeScript (`tsc -p tsconfig.json`) |
| `pnpm lint:workflows` | **PASS — 0 errors** | `actionlint .github/workflows/*.yml` |
| `pnpm build` | **PASS** | Bundles `src/main.ts` → `dist/bot.js` (ESM, Node 24+) |

### Honest Acceptance Status (Aligned with `dnr`)

Aligned with [`dnr/docs/acceptance-matrix.md`](https://github.com/nihalnihalani/dnr/blob/main/docs/acceptance-matrix.md) and [`dnr/docs/kiro-usage.md`](https://github.com/nihalnihalani/dnr/blob/main/docs/kiro-usage.md):

| Area | Matrix IDs | Status | Notes |
|---|---|---|---|
| Bot core, range scan, HMAC grants, protected paths, rendering, reusable workflow, install action, CI, zero-mocks tests | `KIRO-12`, tasks `1`–`7` | **Verified locally** | 5 files / 102 Vitest tests, `typecheck`, `actionlint`, and `dist/bot.js` bundle all passing |
| Live GitHub App `dnr-bot`, `dnr-grants` environment, secrets, branch protection & `django-demo-crew` repo | `P0-31`–`P0-36`, `P12-13`, tasks `8`–`9` | **Pending (user GitHub setup)** | Requires creating `dnr-bot`, `django-demo-crew`, `dnr-grants` secrets, and refreshing the `v1` tag |
| Spike `S16` (live Kiro Crew session PR identity & `allow-author-override` decision) | `S16`, task `10` | **Pending (user Kiro Crew session)** | `fixtures/crew/identity.json` not yet recorded; `allow-author-override` stays at stricter default `false` |
| Live Phase 12 PR acceptance & spoofing checks (`A1`, `A2`, `A3`, `S1`, `S2`, `S3`) | `P12-14`–`P12-17`, `REQ-R14`, `REQ-R15`, task `11` | **Pending (live GitHub run)** | `scripts/acceptance.sh` exits `69` until setup completes and `3` until all tokens + real Crew PR are supplied |
| Live Crew load test (`reports/crew-load.md`) | `P12-18`, `CC3`, task `12` | **Pending (live GitHub run)** | No scale or latency claims are made until `scripts/load-test.sh` runs and commits `reports/crew-load.md` |

---

## Related Links & License

- **Main DNR Repository (Kiroween 2026 — Frankenstein):** [https://github.com/nihalnihalani/dnr](https://github.com/nihalnihalani/dnr)
- **Live Hosted DNR Playground:** [https://nihalnihalani.github.io/dnr/](https://nihalnihalani.github.io/dnr/)
- **How Kiro Built DNR (Write-Up):** [dnr/docs/kiro-usage.md](https://github.com/nihalnihalani/dnr/blob/main/docs/kiro-usage.md)
- **DNR Acceptance Matrix:** [dnr/docs/acceptance-matrix.md](https://github.com/nihalnihalani/dnr/blob/main/docs/acceptance-matrix.md)
- **License:** MIT — see [`LICENSE`](LICENSE).
