# Requirements Document: crew-check

## Introduction

`crew-check` is the Kiro Crew bot for DNR (Do Not Resurrect). On every pull request (Crew's and everyone else's) it runs DNR's crossing check against the base ref's approved orders, posts a required `dnr` check run as the `dnr-bot` GitHub App, explains any match in one comment, and lets a human maintainer approve a deliberate re-land with `/dnr allow <order_id>`. The normative source is DNR plan §12.5 (and Phase 0 / Phase 12 of the phases file). Requirement IDs R14 and R15 are the plan's own and must not be renumbered; requirements derived from other plan text use the prefix **CC**.

## Glossary

- **Order**: an approved do-not-resurrect record in `.dnr/orders/<id>.json`, ID `dnr-<sha10>` (plan §7).
- **Crossing**: `dnr check --commit X` reports that X matches an order and X's first parent does not (plan §5.5).
- **Base ref / head**: the PR's base commit (trusted) and head commit (untrusted data, never checked out).
- **dnr-bot**: the GitHub App whose installation token posts every check run and comment; its bot user is `<slug>[bot]`.
- **dnr-grants**: the environment holding `DNR_BOT_APP_ID`, `DNR_BOT_APP_KEY` and `DNR_GRANT_HMAC_KEY`, deployable to protected branches only.
- **Grant**: a dnr-bot comment holding a JSON block signed with `DNR_GRANT_HMAC_KEY`.
- **Human maintainer**: a `User` account with `admin` or `write` permission (`maintain` reads as `write`) that is not the dnr-bot, not any `[bot]`, and not a configured Crew identity.

## Requirements

### Requirement R14: check status and comment

**User Story:** As a maintainer, I want every pull request that re-applies an approved order to fail a required check with the reason and links, so that a Crew agent cannot quietly bring a reverted bug back.

#### Acceptance Criteria

1. WHEN a `pull_request_target` event (opened, synchronize, reopened) arrives THEN the bot SHALL scan the PR whatever its author, with no identity-based skip.
2. WHEN the bot scans THEN it SHALL run `dnr check --commit` on every commit in `merge-base(base, head)..head` and on one synthetic commit holding head's tree with the merge base as parent (the whole-range check).
3. WHEN the bot scans THEN orders and `.dnr/config.json` SHALL come from the base commit only, and the workspace SHALL stay checked out at the base commit.
4. WHEN any check reports a crossing that no valid grant covers AND the base mode is `enforce` or `commit-enforce` THEN the `dnr` check run SHALL conclude `failure`; under `warn-only` it SHALL conclude `neutral`.
5. WHEN the base config is missing, invalid, or says `record` THEN the mode SHALL be `enforce`.
6. WHEN nothing crosses THEN the `dnr` check run SHALL conclude `success`, including for non-Crew human PRs.
7. WHEN the scan cannot complete (git or dnr error) THEN the check SHALL conclude `failure` (`neutral` under `warn-only`) and say so; it SHALL NOT pass.
8. WHEN the bot posts a check run THEN it SHALL be named `dnr`, on the PR's head SHA, created with the dnr-bot installation token; the Actions job SHALL be named `dnr-scan`.
9. WHEN a PR matches orders THEN the bot SHALL create or update exactly one status comment naming each order, its reason, and links to the original commit, the revert, each ticket, the order file at the base SHA on GitHub, and the hosted Playground (`/play/<sha10>` for demo-bundle orders, `/orders/view?src=<raw.githubusercontent URL at the base SHA>` otherwise). No localhost link SHALL appear.
10. WHEN order text is rendered THEN it SHALL be inert (no HTML, no code fences, no mentions).
11. WHEN a PR is clean and has never had a status comment THEN the bot SHALL post no comment.

### Requirement R15: override and audit

**User Story:** As a maintainer, I want to approve a deliberate re-land with one comment that an agent or another App cannot forge, and keep a record of every override.

#### Acceptance Criteria

1. WHEN an `issue_comment` (created) arrives THEN the bot SHALL act only if the issue is a PR, the body starts with `/dnr allow`, the author is not the dnr-bot, the author is a `User`, and `performed_via_github_app` is null; otherwise it SHALL skip silently.
2. WHEN `/dnr allow <order_id>` comes from a human maintainer who is not the PR author THEN the bot SHALL verify the order is matched at the current head, post a grant comment `{v, repo, pr, order_id, blobs, approver, approver_id, comment_id, head_sha, at, sig}` and post a `success` check on the head SHA when no other order or rule fails.
3. WHEN the commenter is the PR author (unless the caller sets `allow-author-override`, a choice **decided by spike S16**: default `false`; `true` only if S16 shows Crew authors PRs as the human, so a solo maintainer can override as §12.5 allows), lacks write access, is a bot, an App, or a configured Crew identity THEN the bot SHALL reply with the reason and grant nothing.
4. WHEN the bot reads grants THEN it SHALL read only comments authored by the dnr-bot, SHALL verify the HMAC with `DNR_GRANT_HMAC_KEY`, and SHALL ignore grants whose `repo` or `pr` differ from this PR.
5. WHEN the order's files at head equal the grant's blobs (sha256) THEN the grant SHALL apply across new pushes; any other content SHALL need a new `/dnr allow`.
6. WHEN a grant's approver no longer has write access, or is the PR author, THEN the grant SHALL NOT apply.
7. WHEN an override is created, applied, rejected or ignored THEN the bot SHALL append a line to `audit.jsonl`, uploaded as a workflow artifact.
8. WHEN the bot replies to a comment THEN it SHALL quote nothing from it except a validated order id.

### Requirement CC1: protected paths

**User Story:** As a maintainer, I want a PR that edits the workflow or the orders to fail unless a human maintainer wrote it, so that an agent cannot disable DNR from inside its own PR.

#### Acceptance Criteria

1. WHEN the net diff or any commit in the range changes `.github/**` or `.dnr/**` (case-insensitive) AND the PR author is not a human maintainer THEN the check SHALL conclude `failure` in every mode.
2. WHEN the PR's issue has a non-null `performed_via_github_app` (an App opened it, even as a user) THEN the author SHALL NOT count as a human maintainer.
3. WHEN this rule fails THEN `/dnr allow` SHALL NOT lift it.

### Requirement CC2: delivery and secrets

**User Story:** As the entrant, I want the bot to install with one caller workflow and keep its keys out of reach of PR code.

#### Acceptance Criteria

1. The reusable workflow SHALL be `on: workflow_call` with input `environment` and secrets `DNR_BOT_APP_ID`, `DNR_BOT_APP_KEY`, `DNR_GRANT_HMAC_KEY`, and SHALL accept exactly what `dnr init --crew` passes.
2. Its job SHALL run with `environment: ${{ inputs.environment }}` and SHALL reduce `GITHUB_TOKEN` to `contents: read`.
3. The composite action SHALL install `dnr-guard` from a pinned 40-hex dnr SHA (currently `100ea93`, with the wave-3 security fixes and Phase A updates), a DNR release tag, or an exact npm version, and expose the bundled bot.
6. No committed file SHALL name an account placeholder. The dnr-crew repo SHALL come from the `crew-repo` input or the `DNR_CREW_REPO` repo variable, and a run without either SHALL fail with a clear error.
7. Every checkout SHALL set `persist-credentials: false`; the bot SHALL pass the read-only token to its own `git fetch` only, through environment config.
8. Phase 12 acceptance A1 SHALL pass only for a PR opened by a real Kiro Crew session whose author (and App) match the S16 record; a scripted PR leaves A1 pending.
4. Every third-party action SHALL be pinned to a full commit SHA, and no `run:` script SHALL interpolate `${{ }}`.
5. Workflows SHALL pass `actionlint`.

### Requirement CC3: load test

**User Story:** As the entrant, I want one measured source for every Crew claim about scale.

#### Acceptance Criteria

1. `scripts/load-test.sh` SHALL replay the false-alarm corpus as `head/<sha10>` → `base/<sha10>` PRs whose diff equals the replayed commit, wait for the App's `dnr` check, and write latency, outcome and override round-trips to `reports/crew-load.md`.
