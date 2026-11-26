---
inclusion: always
---
# Product: dnr-crew

dnr-crew is the Kiro Crew bot for DNR (Do Not Resurrect). It runs DNR's crossing check on every pull request, so a Crew agent cannot merge a change that brings back something the project already reverted. The local DNR hooks stop the write inside Kiro; dnr-crew is the same guard at merge time.

- Audience: maintainers who let Kiro Crew (or any agent) open pull requests.
- The bot posts one required `dnr` check run (as the `dnr-bot` GitHub App) and one comment that names the order, its reason, and links to the original commit, the revert, the ticket and the order file.
- A human maintainer with write access approves a deliberate re-land with `/dnr allow <order_id>`. Bots, Apps, Crew and the PR author cannot.
- The normative design is DNR plan §12.5. The spec is `.kiro/specs/crew-check/`.
