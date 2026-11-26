# Implementation Plan: crew-check

Run tasks one at a time in Kiro spec mode. When a task is done, tick it and fill its `commit:` slot. Tasks marked _user_ need the entrant's GitHub account and are listed in the README checklist.

- [x] 1. Bot core: range scan with `dnr check --commit` per commit plus the whole-range commit, base-ref orders and mode, decision
  - _Requirements: R14.1–R14.7, R14.11_
  - commit: 427b7bc
- [x] 2. Output: `dnr` check run via the App client, one status comment with order links and Playground links, inert text
  - _Requirements: R14.8–R14.10_
  - commit: 427b7bc
- [x] 3. Overrides: `/dnr allow` filter and identity rules, HMAC grants bound to repo and PR, blob coverage, audit
  - _Requirements: R15.1–R15.8_
  - commit: 427b7bc
- [x] 4. Protected paths `.github/**` / `.dnr/**`, App-opened PRs
  - _Requirements: CC1_
  - commit: 427b7bc
- [x] 5. Reusable workflow, composite install action, CI, actionlint; caller matches `dnr init --crew`
  - _Requirements: CC2_
  - commit: a671c5b
- [x] 6. Tests without mocks: real scans (real git, built dnr) and pure decisions on real scan results and documented REST shapes
  - _Requirements: R14.2–R14.11, R15, CC1_
  - commit: fd60db0
- [x] 6a. `scripts/acceptance.sh`: Phase 12 acceptance and spoofing against the real repo; exits 69 when the setup is missing
  - _Requirements: R14, R15, CC1_
  - commit: fd60db0
- [x] 7. `scripts/load-test.sh`
  - _Requirements: CC3_
  - commit: 82b8d22
- [ ] 8. _user_ Phase 0: GitHub App `dnr-bot`, `dnr-grants` environment, secrets, branch protection pinned to the App (README checklist)
  - commit:
- [ ] 9. _user_ Push `dnr-crew`, tag `v1`; run `dnr init --crew --crew-repo <you>/dnr-crew` in `django-demo-crew`, push, and set the `DNR_CREW_REPO` repo variable
  - commit:
- [ ] 10. _user_ Spike S16: confirm Crew's event shape and PR identity; write `fixtures/crew/identity.json` (used by `acceptance.sh` A1); set `crew-identities`; **decide `allow-author-override`** (default `false` until then; `true` only if Crew authors PRs as the human and a solo maintainer must override, per §12.5)
  - commit:
- [ ] 11. _user_ **pending** Phase 12 acceptance on `django-demo-crew` (`scripts/acceptance.sh`, checks A1 A2 A3 S1 S2 S3; A1 only from a real Crew PR verified against the S16 record): Crew re-applies `43933a1dca` → `dnr` red with one comment; write-access `/dnr allow` → green; human PR green; spoofing (another App's comment rejected, non-write `.github/**` PR red, a `dnr` check from another App does not satisfy protection)
  - _Requirements: R14, R15, CC1_
  - commit:
- [ ] 12. _user_ Run the load test and commit `reports/crew-load.md`
  - _Requirements: CC3_
  - commit:
