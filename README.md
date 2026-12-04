<div align="center">

# dnr-crew

**Do Not Resurrect at GitHub Pull Request merge time — the Kiro Crew companion to DNR.**

<p>
  <a href="https://github.com/nihalnihalani/dnr-crew"><img src="https://img.shields.io/badge/Kiroween%202026-Best%20Kiro%20Crew%20App-9046FF?style=flat-square&labelColor=18181B" alt="Kiroween 2026 — Best Kiro Crew App"></a>
  <a href="https://github.com/nihalnihalani/dnr"><img src="https://img.shields.io/badge/Companion%20to-DNR%20(Frankenstein)-9046FF?style=flat-square&labelColor=18181B" alt="Companion to DNR — Frankenstein"></a>
  <a href="#verification--honest-status"><img src="https://img.shields.io/badge/Local%20Tests-102%2F102%20Passing-16A34A?style=flat-square&labelColor=18181B" alt="Local Tests — 102/102 Passing"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Runtime%20Deps-0%20(Node%20%3E%3D24)-18181B?style=flat-square&labelColor=27272A" alt="Zero Runtime Dependencies — Node >=24"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-18181B?style=flat-square&labelColor=27272A" alt="License: MIT"></a>
</p>

<p>
  <a href="https://nihalnihalani.github.io/dnr/play/43933a1dca"><strong>Try Live DNR Playground</strong></a> &nbsp;·&nbsp;
  <a href="https://youtu.be/qJ8sICdQxvY"><strong>Watch 2:54 Demo</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/nihalnihalani/dnr"><strong>Main DNR Repo</strong></a> &nbsp;·&nbsp;
  <a href="#how-it-works"><strong>How It Works</strong></a> &nbsp;·&nbsp;
  <a href="#quick-setup"><strong>Quick Setup</strong></a> &nbsp;·&nbsp;
  <a href="#verification--honest-status"><strong>Honest Status</strong></a>
</p>

</div>

---

### 15-Second Judge Glance

| Question | Answer |
|---|---|
| **Track & Companion** | Official **Kiroween 2026 — Best Kiro Crew App** bonus submission; companion to our main **Frankenstein** entry, [**DNR (Do Not Resurrect)**](https://github.com/nihalnihalani/dnr). |
| **What It Stops** | Stops Kiro Crew sessions, coding agents, and human PRs from quietly re-applying reverted changes stored in `.dnr/orders/*.json`, using the real deterministic `dnr-guard` CLI (`@dnr/core` tree-sitter AST engine). |
| **How It Runs** | One caller workflow installed by `dnr init --crew` invokes [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml). The `dnr-bot` GitHub App posts the required **`dnr`** check run and one PR status comment with reason, commit/revert/ticket links, and Playground link. |
| **Human-Only Override** | A write-access human maintainer (never bots, Apps, Crew, or the PR author by default) approves a deliberate re-land via `/dnr allow <order_id>`, issuing an **HMAC-SHA256** grant bound to repo, PR, order ID, and head file SHA-256s. |
| **Verified & Honest** | **5 files / 102 Vitest tests** (real `git`, real built `dnr` CLI, documented GitHub REST payloads), `tsc`, and `actionlint` pass locally with zero runtime deps. Live GitHub App & Spike `S16` Crew PR checks are honestly marked **pending** (aligned with [`dnr/docs/acceptance-matrix.md`](https://github.com/nihalnihalani/dnr/blob/main/docs/acceptance-matrix.md)). |

> **Kiro artifacts in this repo:** [`.kiro/specs/crew-check/`](.kiro/specs/crew-check/) (`R14`, `R15`, `CC1`–`CC3`) · [`.kiro/steering/product.md`](.kiro/steering/product.md) · [`.kiro/steering/tech.md`](.kiro/steering/tech.md) · Normative design: DNR plan §12.5.

---

## How It Works

Local Kiro PreToolUse hooks stop an agent before a write changes a file on a developer's machine. **`dnr-crew`** enforces the exact same guard at **GitHub PR merge time** without ever checking out or executing PR head code.

```mermaid
flowchart LR
  CALLER["Target Repo Caller<br/>.github/workflows/dnr.yml<br/>pull_request_target + issue_comment"]
  JOB["dnr-scan Job<br/>env: dnr-grants<br/>GITHUB_TOKEN: contents:read"]
  GIT["git CLI<br/>Base checkout only<br/>Head fetched as objects"]
  DNR["dnr-guard CLI<br/>dnr check --commit --json<br/>DNR_* env stripped"]
  GH["GitHub REST API<br/>dnr-bot App token<br/>dnr check + 1 comment"]
  AUDIT["audit.jsonl<br/>90-day Actions artifact"]

  CALLER -->|"workflow_call @v1"| JOB
  JOB -->|"fetch refs/pull/N/head"| GIT
  JOB -->|"per commit + whole range"| DNR
  DNR -->|"base .dnr/orders + config"| GIT
  JOB -->|"check-runs & comments"| GH
  JOB -->|"override decisions"| AUDIT
```

1. **Base-only isolated scan ([`src/scan.ts`](src/scan.ts), [`src/git.ts`](src/git.ts), [`src/dnr.ts`](src/dnr.ts)):** Checks out only the trusted **PR base commit** (`persist-credentials: false`, `core.hooksPath=/dev/null`). PR head commits are fetched as read-only git objects via `refs/pull/<n>/head` and never checked out.
2. **Per-commit + whole-range AST matching:** Runs the real `dnr check --commit <sha> --json` against base `.dnr/orders/*.json` and `.dnr/config.json` for every commit in `merge-base..head` (up to `max-commits`, default `250`, newest first) **plus** a synthetic whole-range commit (`git commit-tree head^{tree} -p merge-base`).
3. **App-pinned required check & single status comment ([`src/bot.ts`](src/bot.ts), [`src/render.ts`](src/render.ts)):** Posts the **`dnr`** check run as the `dnr-bot` GitHub App (branch protection pins `context: "dnr"` to `app_id`; the Actions job is named `dnr-scan`) and creates/updates **one** `<!-- dnr:status -->` comment. Clean PRs get no comment.
4. **Protected-path enforcement ([`src/rules.ts`](src/rules.ts)):** Any PR touching `.github/**` or `.dnr/**` (case-insensitive, net diff or any commit including merges) fails in **every** mode unless authored by a write-access human with `performed_via_github_app == null`. Overrides cannot lift this rule.
5. **Signed human overrides & audit ([`src/grant.ts`](src/grant.ts), [`src/decide.ts`](src/decide.ts), [`src/audit.ts`](src/audit.ts)):** A write-access human (not the PR author by default, not a bot/App/Crew identity) comments `/dnr allow <order_id>`. The bot replies with a `<!-- dnr:grant v1 -->` HMAC-SHA256 payload bound to `{repo, pr, order_id, headBlobs}` and logs every decision (`grant_created`, `grant_applied`, `override_rejected`, `grant_ignored`) to `audit.jsonl`.

### Check Run Verdict Matrix

Evaluated in [`src/decide.ts`](src/decide.ts) (`conclusionOf()`):

| Condition | `enforce` / `commit-enforce` (and missing/invalid/`record`) | `warn-only` | Overridable via `/dnr allow`? |
|---|---|---|---|
| Protected path (`.github/**`, `.dnr/**`) edited by non-human, App-opened PR, or non-write author | `failure` | `failure` | **No** (fails in every mode) |
| Scan could not complete (git/dnr error, missing binary, bad output) | `failure` *(fail closed)* | `neutral` | **No** (re-run workflow) |
| Matched order(s) without a valid HMAC grant | `failure` | `neutral` *(advisory)* | **Yes** (write+ human maintainer) |
| All matched orders covered by valid HMAC grants | `success` | `success` | — |
| Clean PR (no crossings, no protected-path failure, no scan error) | `success` | `success` | — |

---

## Real-Order Walkthrough: Django `#26434` (`dnr-43933a1dca`)

Built from real Django git history in [`nihalnihalani/dnr`](https://github.com/nihalnihalani/dnr/blob/main/reports/orders/dnr-43933a1dca.json):

- **Original commit:** `ea3a71c2d09f8281d8a50ed20e40e1fb13db5cd9` → **Revert:** `43933a1dca07047e95ec990d9289d0212668009e`
- **Symbol:** `django/db/models/sql/query.py` → `Query.clear_ordering` · **Ticket:** [Django Trac `#26434`](https://code.djangoproject.com/ticket/26434)
- **Live Playground:** [nihalnihalani.github.io/dnr/play/43933a1dca](https://nihalnihalani.github.io/dnr/play/43933a1dca) *(demo orders `43933a1dca`, `afc44f0957`, `d0e4dd5cdd` link to `/play/<sha10>`; all other repo orders link to `/orders/view?src=<raw.githubusercontent URL at base SHA>`)*

When a PR re-applies `ea3a71c2d0`, `dnr-bot` posts a `failure` **`dnr`** check (`Re-applies a reverted change: dnr-43933a1dca`) and one status comment. To approve a fixed re-land, a write-access human maintainer (not the PR author) comments:

```text
/dnr allow dnr-43933a1dca
Fixed root cause: group_by now converts Cols before subset comparison.
```

`dnr-bot` verifies identity and permissions, posts a signed `<!-- dnr:grant v1 -->` payload bound to the head SHA-256 of `django/db/models/sql/query.py`, re-runs full evaluation, and updates **`dnr`** to `success`. Any later push that edits `query.py` invalidates the blob hash and requires a fresh approval.

<details>
<summary><strong>Inspect exact rendered PR status comment format (from <code>src/render.ts</code>)</strong></summary>

> **Note:** Exact Markdown output format produced by [`src/render.ts`](src/render.ts) (`renderStatusComment`) for the real `dnr-43933a1dca` order. Live GitHub PR acceptance against `django-demo-crew` is pending user setup (see [Honest Status](#verification--honest-status)).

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

</details>

---

## Quick Setup

### 1. Run Locally (Zero Runtime Dependencies)

Requires **Node `>=24`**, **pnpm `10.23.0`**, **`git`**, and a built `dnr-guard` CLI (`../dnr/packages/cli/dist/cli.js` is auto-discovered, or set `DNR_CREW_TEST_DNR_BIN` / `DNR_CREW_TEST_DNR_SRC`). Optional: `actionlint` for workflow linting; `gh` + `jq` for live acceptance/load scripts.

```bash
pnpm install --frozen-lockfile
pnpm typecheck          # tsc -p tsconfig.json
pnpm test               # 5 files / 102 Vitest tests (real git + real built dnr CLI)
pnpm build              # rebuilds committed dist/bot.js (CI fails if stale)
pnpm lint:workflows     # actionlint .github/workflows/*.yml
```

### 2. Enable on a Target Repository

```bash
# In your target repository (with approved orders in .dnr/orders/*.json):
dnr init --crew --crew-repo <you>/dnr-crew
# Commit .github/workflows/dnr.yml and .dnr/config.json, push to main, then set:
gh variable set DNR_CREW_REPO -R <you>/<repo> --body <you>/dnr-crew
gh variable set DNR_PLAYGROUND_URL -R <you>/<repo> --body https://nihalnihalani.github.io/dnr   # optional
```

Store `DNR_BOT_APP_ID`, `DNR_BOT_APP_KEY`, and `DNR_GRANT_HMAC_KEY` in the protected-branch `dnr-grants` environment and pin the required **`dnr`** check to your App's `app_id`. Expand the sections below for complete copy-paste commands and reference tables.

<details>
<summary><strong>Caller workflow generated by <code>dnr init --crew</code></strong></summary>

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

</details>

<details>
<summary><strong>Full 13-step GitHub App, <code>dnr-grants</code> environment & live acceptance checklist</strong></summary>

Replace `<you>` with your GitHub account (e.g., `nihalnihalani`) and `<APP_ID>` with your GitHub App's numeric ID.

1. **Publish the DNR monorepo** as `<you>/dnr` (public). [`action.yml`](action.yml) builds `dnr-guard` from the pinned commit `100ea937efe90c3a45deac7c2808ed383036376c`. Once a release tag is published, pin it with `dnr-ref` (e.g., `v1.0.0`).
2. **No hardcoded owner:** Nothing in `dnr-crew` hardcodes a GitHub account. The target repository sets `DNR_CREW_REPO` (step 9) or passes `crew-repo`; `dnr-repo` defaults to `<crew-owner>/dnr`. Runs without either exit `64`.
3. **Publish `dnr-crew` and tag `v1`:**
   ```bash
   gh repo create <you>/dnr-crew --public --source . --push
   git tag v1 && git push origin v1
   ```
   Move `v1` (`git tag -f v1 && git push -f origin v1`) before each live acceptance run.
4. **Create the test repository** and push the Django `43933a1dca` checkout:
   ```bash
   gh repo create <you>/django-demo-crew --public
   git push <remote> HEAD:refs/heads/main
   ```
5. **Create the GitHub App `dnr-bot`** (GitHub Settings → Developer settings → GitHub Apps → New GitHub App):
   - Permissions: **Checks** (Read & write), **Pull requests** (Read & write), **Issues** (Read & write), **Contents** (Read-only; Metadata read-only is automatic).
   - Uncheck **Webhook → Active**; subscribe to no events.
   - Note the numeric App ID, generate a `.pem` private key, and install the App on `<you>/dnr-crew` and `<you>/django-demo-crew` only.
   - If the slug is not `dnr-bot`, pass `--bot-login <slug>[bot]` to `scripts/acceptance.sh`.
6. **Create the `dnr-grants` environment** limited to protected branches only:
   ```bash
   gh api -X PUT repos/<you>/django-demo-crew/environments/dnr-grants --input - \
     <<<'{"deployment_branch_policy":{"protected_branches":true,"custom_branch_policies":false}}'
   ```
7. **Store all three secrets in `dnr-grants` only** (never as repository secrets):
   ```bash
   gh secret set DNR_BOT_APP_ID --env dnr-grants -R <you>/django-demo-crew --body <APP_ID>
   gh secret set DNR_BOT_APP_KEY --env dnr-grants -R <you>/django-demo-crew < dnr-bot.pem
   openssl rand -hex 32 | gh secret set DNR_GRANT_HMAC_KEY --env dnr-grants -R <you>/django-demo-crew
   ```
   Verify with `gh secret list --env dnr-grants -R <you>/django-demo-crew` (3 names) and `gh secret list -R <you>/django-demo-crew` (none of those 3), then delete the local `.pem`.
8. **Protect `main` with `dnr` pinned to `app_id`:**
   ```bash
   gh api -X PUT repos/<you>/django-demo-crew/branches/main/protection --input - \
     <<<'{"required_status_checks":{"strict":true,"checks":[{"context":"dnr","app_id":<APP_ID>}]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}'
   ```
9. **Commit the approved order & caller workflow** in `django-demo-crew`, push, and set `DNR_CREW_REPO`:
   ```bash
   dnr init --crew --crew-repo <you>/dnr-crew
   gh variable set DNR_CREW_REPO -R <you>/django-demo-crew --body <you>/dnr-crew
   ```
10. **Optional — Playground link:**
    ```bash
    gh variable set DNR_PLAYGROUND_URL -R <you>/django-demo-crew --body https://nihalnihalani.github.io/dnr
    ```
11. **Connect Kiro Crew & run Spike S16:** Record Crew's PR identity in `<dnr>/fixtures/crew/identity.json`. If Crew opens PRs as a `User` rather than a `[bot]`, add `crew-identities: <login>` to the caller workflow.
12. **Run live acceptance & spoofing checks ([`scripts/acceptance.sh`](scripts/acceptance.sh)):** Exits `69` if setup is missing; `3` if optional tokens or `--crew-pr` + `--s16-record` are omitted (`A1` never passes on a scripted PR):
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

</details>

<details>
<summary><strong>Reusable workflow inputs & secrets (<code>.github/workflows/dnr.yml</code>)</strong></summary>

| Input | Type | Default | Description |
|---|---|---|---|
| `environment` | `string` | `dnr-grants` | Protected environment holding the three secrets |
| `crew-repo` | `string` | `""` (`vars.DNR_CREW_REPO`) | `owner/dnr-crew` repository; exits `64` if neither is set |
| `crew-ref` | `string` | `v1` | Tag (`vN[.M[.P]]`) or 40-hex SHA of `dnr-crew`; match caller `uses:` ref |
| `dnr-repo` | `string` | `""` (`<crew-owner>/dnr`) | DNR monorepo (`owner/name`) for `dnr-source: git` |
| `dnr-ref` | `string` | `""` (pinned `100ea93`) | DNR release tag (`vX.Y.Z`) or full 40-hex SHA |
| `dnr-source` | `string` | `git` | Install mode for `dnr-guard`: `git` or `npm` |
| `dnr-version` | `string` | `""` | Exact `dnr-guard` npm version (required for `dnr-source: npm`) |
| `crew-identities` | `string` | `""` | Comma/whitespace-separated logins treated as automation |
| `allow-author-override` | `boolean` | `false` | Allow a PR author to override their own PR (decided by Spike S16) |
| `playground-url` | `string` | `""` (`vars.DNR_PLAYGROUND_URL`) | Hosted DNR Playground base URL |
| `max-commits` | `number` | `250` | Max newest commits checked individually (whole-range always runs) |

**Secrets (in `dnr-grants` environment only):** `DNR_BOT_APP_ID` (numeric App ID), `DNR_BOT_APP_KEY` (App PEM key), `DNR_GRANT_HMAC_KEY` (256-bit HMAC-SHA256 grant secret).

</details>

<details>
<summary><strong>Composite install action (<code>action.yml</code>) & bot runtime env vars (<code>src/main.ts</code>)</strong></summary>

**[`action.yml`](action.yml) inputs & outputs:**

| Input | Default | Meaning |
|---|---|---|
| `source` | `git` | `git` (build from `dnr-ref` / `dnr-sha`) or `npm` (`npm-package@npm-version`) |
| `dnr-repo` | `""` | Required for `source: git` (`owner/name`; exits `64` if empty) |
| `dnr-sha` | `100ea937efe90c3a45deac7c2808ed383036376c` | Pinned 40-hex DNR commit built when `dnr-ref` is empty |
| `dnr-ref` | `""` | Release tag (`vX.Y.Z`) or full 40-hex SHA overriding `dnr-sha` |
| `npm-package` | `dnr-guard` | Package name when `source: npm` |
| `npm-version` | `""` | Exact semver required when `source: npm` |
| `node-version` | `"24"` | Node.js version passed to `actions/setup-node` |

Outputs: `dnr-bin`, `dnr-src` (`git` mode), `bot` (`$RUNNER_TEMP/dnr-crew-bot/bot.mjs`).

**[`src/main.ts`](src/main.ts) runtime environment variables:**

| Variable | Req | Default | Purpose |
|---|---|---|---|
| `GITHUB_REPOSITORY` | Yes | — | Target repository (`owner/name`) |
| `GITHUB_EVENT_NAME` | Yes | — | `pull_request_target` or `issue_comment` |
| `GITHUB_EVENT_PATH` | Yes | — | Path to GitHub Actions event JSON |
| `DNR_CREW_TOKEN` | Yes | — | `dnr-bot` App installation token for GitHub REST API calls |
| `DNR_CREW_BOT_LOGIN` | Yes | — | `<app-slug>[bot]` identity of `dnr-bot` |
| `DNR_CREW_FETCH_TOKEN` | No | `""` | Read-only `GITHUB_TOKEN`, passed only to `git fetch` via `GIT_CONFIG_*` |
| `DNR_GRANT_HMAC_KEY` | No* | `""` | HMAC-SHA256 key (*required to sign/verify grants; empty refuses all grants) |
| `DNR_CREW_DNR_BIN` | No | `dnr` | Path to `dnr` binary or `packages/cli/dist/cli.js` |
| `DNR_CREW_AUTOMATION` | No | `""` | Automation logins (`crew-identities`) |
| `DNR_CREW_ALLOW_AUTHOR_OVERRIDE` | No | `false` | `"true"` allows PR author self-override |
| `DNR_CREW_PLAYGROUND_URL` | No | `""` | Hosted Playground base URL |
| `DNR_CREW_MAX_COMMITS` | No | `250` | Per-commit scan cap |
| `DNR_CREW_AUDIT_PATH` | No | `$RUNNER_TEMP/audit.jsonl` | Override audit JSONL path |
| `GITHUB_SERVER_URL` / `GITHUB_API_URL` | No | `github.com` / `api.github.com` | GitHub web & REST base URLs |
| `GITHUB_WORKSPACE` / `GITHUB_RUN_ID` | No | `process.cwd()` / — | Base checkout directory & workflow run link ID |

</details>

<details>
<summary><strong>Who may override their own PR (decided by Spike S16)</strong></summary>

Default is `allow-author-override: false`: the PR author cannot approve their own re-application, even with `admin` access. Plan §12.5 allows "a human who started the Crew session" to override so a solo maintainer is not stuck. Spike **S16** decides which applies once a live Crew PR is inspected:

- **Crew authors PRs as its own `[bot]` or App identity:** the human maintainer is not the PR author, so they can override under the default (`false`). Keep `false`.
- **Crew authors PRs as the human user:** a solo maintainer either needs a second maintainer or explicitly sets `allow-author-override: true`.

Until S16 records `fixtures/crew/identity.json`, the default stays `false`.

</details>

---

## Security Guarantees

| Threat Surface | Guarantee | Enforced In |
|---|---|---|
| **Untrusted PR head code** | PR head is never checked out or executed; workspace stays at detached base commit with `core.hooksPath=/dev/null` and `persist-credentials: false`; `GITHUB_TOKEN` is `contents: read` via `GIT_CONFIG_*` on `git fetch` only. | [`src/git.ts`](src/git.ts), [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml) |
| **Order/config tampering & env injection** | `.dnr/orders/*.json` and `.dnr/config.json` come from the **base commit** only (`record`/missing/invalid → `enforce`); all `DNR_*` env vars are stripped before spawning `dnr check --commit`. | [`src/orders.ts`](src/orders.ts), [`src/dnr.ts`](src/dnr.ts) |
| **Silent failure / bypass** | CI fails closed: any git error, missing binary, non-`0`/`1` exit code, or unreadable JSON concludes `failure` (`neutral` in `warn-only`). | [`src/scan.ts`](src/scan.ts), [`src/decide.ts`](src/decide.ts) |
| **Check-run spoofing & secret theft** | Job is named `dnr-scan` (never `dnr`); branch protection pins `dnr` to `dnr-bot` `app_id`; secrets live only in protected-branch `dnr-grants`; all third-party actions are SHA-pinned with zero `${{ }}` inside `run:`. | [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml), [`action.yml`](action.yml) |
| **Workflow or order edits in PRs** | Changes to `.github/**` or `.dnr/**` (case-insensitive, net diff or any commit including merges) fail in **every** mode unless authored by a write-access human with `performed_via_github_app == null`. Not overridable. | [`src/rules.ts`](src/rules.ts), [`src/decide.ts`](src/decide.ts) |
| **Forged or replayed overrides** | `/dnr allow` rejects bots, Apps (`performed_via_github_app != null`), `crew-identities`, non-write users, and PR authors (by default). Grants use domain-separated (`dnr-grant/v1\n`) HMAC-SHA256 over canonical JSON with `timingSafeEqual`, bound to `{repo, pr, order_id, blobs}`, read only from `dnr-bot` comments, and re-check approver permissions every run. | [`src/grant.ts`](src/grant.ts), [`src/rules.ts`](src/rules.ts), [`src/decide.ts`](src/decide.ts) |
| **Comment injection** | `inert()` strips newlines, escapes HTML, replaces backticks, and neutralizes `@` mentions; rejection replies quote nothing except a regex-validated `dnr-[0-9a-f]{10}` ID. | [`src/render.ts`](src/render.ts), [`src/decide.ts`](src/decide.ts) |

---

## Verification & Honest Status

Following DNR's `AGENTS.md` rule (**no mocks, no seeded data, no fabricated results**): [`test/scan.test.ts`](test/scan.test.ts) and [`test/decide.test.ts`](test/decide.test.ts) run real `git` and the real built `dnr` CLI on temp clones of [`test/fixtures/shop.bundle`](test/fixtures/shop.bundle) with GitHub's official OpenAPI REST examples ([`test/fixtures/github-rest/`](test/fixtures/github-rest/), pinned to `github/rest-api-description@36dd877176`). Live GitHub I/O ([`src/bot.ts`](src/bot.ts), [`src/github.ts`](src/github.ts)) is tested only against a real GitHub repository via [`scripts/acceptance.sh`](scripts/acceptance.sh).

### Verified Local Checks (at commit `0874f846507a56d72c39b52b47822e2b37360dab`)

| Check | Result | Breakdown |
|---|---|---|
| `pnpm test` | **PASS — 5 files / 102 tests** | `grant.test.ts` (9) · `rules.test.ts` (26) · `workflow.test.ts` (19) · `decide.test.ts` (38) · `scan.test.ts` (10) |
| `pnpm typecheck` | **PASS — 0 errors** | Strict TypeScript (`tsc -p tsconfig.json`) |
| `pnpm lint:workflows` | **PASS — 0 errors** | `actionlint .github/workflows/*.yml` |
| `pnpm build` | **PASS** | Bundles `src/main.ts` → `dist/bot.js` (ESM, Node 24+, matches committed bundle) |

### Local vs. Live Acceptance Status (Aligned with `dnr`)

Aligned with [`dnr/docs/acceptance-matrix.md`](https://github.com/nihalnihalani/dnr/blob/main/docs/acceptance-matrix.md) and [`dnr/docs/kiro-usage.md`](https://github.com/nihalnihalani/dnr/blob/main/docs/kiro-usage.md):

| Scope | Matrix IDs | Status | Details |
|---|---|---|---|
| Bot core, range scan, HMAC grants, protected paths, renderers, reusable workflow, install action, CI, real-CLI tests | `KIRO-12`, tasks `1`–`7` | **Verified locally** | 5 files / 102 tests, `typecheck`, `actionlint`, and `dist/bot.js` bundle all passing |
| GitHub App `dnr-bot`, `dnr-grants` env secrets, branch protection & `django-demo-crew` repo | `P0-31`–`P0-36`, `P12-13`, tasks `8`–`9` | **Pending (user GitHub setup)** | Requires provisioning `dnr-bot`, `django-demo-crew`, `dnr-grants` secrets, and refreshing `v1` |
| Spike `S16` (live Kiro Crew PR identity & `allow-author-override` choice) | `S16`, task `10` | **Pending (user Crew session)** | `fixtures/crew/identity.json` not yet recorded; `allow-author-override` stays at `false` |
| Live Phase 12 PR acceptance & spoofing (`A1`–`A3`, `S1`–`S3`) | `P12-14`–`P12-17`, `REQ-R14`, `REQ-R15`, task `11` | **Pending (live GitHub run)** | [`scripts/acceptance.sh`](scripts/acceptance.sh) exits `69` until setup completes (`3` until tokens + real Crew PR are given) |
| Live Crew load test (`reports/crew-load.md`) | `P12-18`, `CC3`, task `12` | **Pending (live GitHub run)** | No scale or latency claims are made until [`scripts/load-test.sh`](scripts/load-test.sh) runs and commits `reports/crew-load.md` |

<details>
<summary><strong>Repository structure & <code>.kiro/</code> artifacts (full file inventory)</strong></summary>

**`.kiro/` Spec & Steering:**
- [`.kiro/specs/crew-check/requirements.md`](.kiro/specs/crew-check/requirements.md) — EARS requirements (`R14`, `R15`, `CC1`, `CC2`, `CC3`)
- [`.kiro/specs/crew-check/design.md`](.kiro/specs/crew-check/design.md) — Architecture, module boundaries, decision rules, no-mocks testing design
- [`.kiro/specs/crew-check/tasks.md`](.kiro/specs/crew-check/tasks.md) — Tasks `1`–`7` ticked with commit SHAs; open user tasks `8`–`12`
- [`.kiro/steering/product.md`](.kiro/steering/product.md) & [`.kiro/steering/tech.md`](.kiro/steering/tech.md) — Always-included product and technical steering

**Workflows, Action & Bundle:**
- [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml) — Reusable `workflow_call` workflow
- [`.github/workflows/ci.yml`](.github/workflows/ci.yml) — Repo CI (installs pinned `dnr-guard`, typecheck, bundle check, `pnpm test`, `actionlint`)
- [`action.yml`](action.yml) — Composite action installing `dnr-guard` and staging `dist/bot.js`
- [`dist/bot.js`](dist/bot.js) — Committed zero-dependency tsup ESM bundle of `src/main.ts`

**Source Modules (`src/`):**

| Module | Responsibility |
|---|---|
| [`src/main.ts`](src/main.ts) | Entry point (`node dist/bot.js`); parses GitHub Actions env vars and dispatches events |
| [`src/bot.ts`](src/bot.ts) | Orchestration (`handlePullRequest`, `handleComment`, `evaluatePull`, `publish`) |
| [`src/scan.ts`](src/scan.ts) | Real range scan (`scanRange`): base orders/config, per-commit + whole-range checks, `headBlobs` |
| [`src/decide.ts`](src/decide.ts) | Pure decision engine (`evaluate`, `conclusionOf`, `overrideGate`, `grantFor`, `readGrants`, `rejectionReply`) |
| [`src/rules.ts`](src/rules.ts) | Pure identity, collaborator permission, protected-path, and `/dnr allow` parser |
| [`src/grant.ts`](src/grant.ts) | Canonical JSON, domain-separated HMAC-SHA256 `signGrant` / `verifyGrant`, `grantCovers`, `grantCommentBody` |
| [`src/render.ts`](src/render.ts) | Check run and `<!-- dnr:status -->` Markdown renderers, `inert()` sanitizer, Playground URLs |
| [`src/orders.ts`](src/orders.ts) | Base-ref `.dnr/config.json` mode parser (`modeFromConfig`) and `.dnr/orders/<id>.json` parser (`parseOrder`) |
| [`src/git.ts`](src/git.ts) | Safe Git CLI plumbing (`CliGit`: fetch objects, detached base checkout, merge-base, rev-list, changed paths, `commit-tree`) |
| [`src/dnr.ts`](src/dnr.ts) | Spawns real `dnr check --commit <sha> --json` with all `DNR_*` env vars stripped |
| [`src/github.ts`](src/github.ts) | Dependency-free GitHub REST client (`RestGitHub` over native `fetch`) using `dnr-bot` App token |
| [`src/audit.ts`](src/audit.ts) | Appends structured JSONL override decisions (`FileAudit`) for workflow artifact upload |

**Tests, Fixtures & Scripts (`test/`, `scripts/`):**
- [`test/scan.test.ts`](test/scan.test.ts) (10) · [`test/decide.test.ts`](test/decide.test.ts) (38) · [`test/rules.test.ts`](test/rules.test.ts) (26) · [`test/workflow.test.ts`](test/workflow.test.ts) (19) · [`test/grant.test.ts`](test/grant.test.ts) (9)
- [`test/repo.ts`](test/repo.ts) & [`test/rest.ts`](test/rest.ts) — Real temp-repo builders and GitHub REST example loaders
- [`test/fixtures/shop.bundle`](test/fixtures/shop.bundle) & [`test/fixtures/shop.json`](test/fixtures/shop.json) — Real git bundle with real revert & `buildOrder` output (`dnr-c46e131bf9`)
- [`test/fixtures/github-rest/`](test/fixtures/github-rest/) — Official REST examples from `github/rest-api-description@36dd877176` ([`SOURCE.json`](test/fixtures/github-rest/SOURCE.json))
- [`scripts/acceptance.sh`](scripts/acceptance.sh) · [`scripts/load-test.sh`](scripts/load-test.sh) · [`scripts/gen-shop-fixture.ts`](scripts/gen-shop-fixture.ts) · [`scripts/fetch-rest-examples.sh`](scripts/fetch-rest-examples.sh)

</details>

---

## Links & License

- **Main DNR Repo (Kiroween 2026 — Frankenstein):** [github.com/nihalnihalani/dnr](https://github.com/nihalnihalani/dnr)
- **Live Hosted DNR Playground:** [nihalnihalani.github.io/dnr](https://nihalnihalani.github.io/dnr/)
- **2:54 Demo Video:** [youtu.be/qJ8sICdQxvY](https://youtu.be/qJ8sICdQxvY)
- **How Kiro Built DNR:** [dnr/docs/kiro-usage.md](https://github.com/nihalnihalani/dnr/blob/main/docs/kiro-usage.md)
- **DNR Acceptance Matrix:** [dnr/docs/acceptance-matrix.md](https://github.com/nihalnihalani/dnr/blob/main/docs/acceptance-matrix.md)
- **License:** MIT — see [`LICENSE`](LICENSE).
