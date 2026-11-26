# dnr-crew

The Kiro Crew bot for [DNR (Do Not Resurrect)](https://github.com/OWNER/dnr). It runs DNR's check on every pull request, so a Kiro Crew agent (or anyone) cannot merge a change that brings back something the project already reverted.

DNR turns a repository's reverts into do-not-resurrect **orders** that a maintainer approves. Inside Kiro, a PreToolUse hook stops an agent's write before the file changes. dnr-crew is the same guard at merge time: it posts a required `dnr` check and one comment that says which order matched, why it was reverted, and where to read more.

Built for the Kiroween 2026 **Best Kiro Crew App** bonus. Its spec is in [`.kiro/specs/crew-check/`](.kiro/specs/crew-check/) and its steering in [`.kiro/steering/`](.kiro/steering/). The normative design is DNR plan §12.5.

## How it works

1. The target repo has the two-trigger caller workflow that `dnr init --crew` writes (`pull_request_target` and `issue_comment`). It calls [`.github/workflows/dnr.yml`](.github/workflows/dnr.yml) here.
2. One job, `dnr-scan`, runs in the `dnr-grants` environment. It mints a `dnr-bot` App token, checks out the **base** commit (never the PR head), and installs `dnr-guard` with [`action.yml`](action.yml), from a pinned dnr commit or an exact npm version.
3. The bot ([`src/`](src/), bundled in `dist/bot.js`) fetches the head commits as git objects and runs `dnr check --commit` on every commit in `merge-base..head`, plus one synthetic commit for the whole range. Orders and the mode come from the base commit's `.dnr/`.
4. It posts the `dnr` check run **as the App** on the head SHA: `failure` on a match under `enforce` or `commit-enforce`, `neutral` under `warn-only`, `success` otherwise. A scan that cannot finish never passes.
5. It creates or updates one comment naming each matched order with its reason and links: the original commit, the revert, the ticket, the order file at the base SHA, and the hosted Playground view.
6. A PR that changes `.github/**` or `.dnr/**` fails unless its author is a human with write access or above. That holds in every mode, and an override cannot lift it.
7. To approve a deliberate re-land, a maintainer with write access who is **not the PR author** comments `/dnr allow <order_id>`. The bot ignores comments from bots, from any GitHub App (`performed_via_github_app` set, even when the comment appears as a user), from configured Crew identities, and from itself. It replies with a grant: a JSON block signed with HMAC-SHA256 and bound to this repo, this PR and the current content of the order's files. Every run re-reads only the bot's own comments and verifies them. A grant survives new pushes while those files keep that content. Each override decision is written to `audit.jsonl` and uploaded as a workflow artifact.

## Status

Tested without mocks: 99 Vitest tests run real git and the built `dnr` CLI on temp repos, and feed the real scan results and GitHub's documented REST example objects into the pure decision functions. `actionlint` passes on the workflows.

**Pending: the live GitHub checks.** The Phase 12 acceptance and spoofing test ([`scripts/acceptance.sh`](scripts/acceptance.sh)) and the load test ([`scripts/load-test.sh`](scripts/load-test.sh)) need the real test repo, the App and its secrets. Until you complete the checklist below, `acceptance.sh` exits 69 and names the missing piece. No Crew claim about scale is made until `reports/crew-load.md` exists.

## Your setup checklist

These are your steps: they need your GitHub account. Replace `<you>` with the account you use on Devpost, and `<APP_ID>` with the App's ID.

1. **Push the DNR monorepo** as `<you>/dnr` (public). The install action builds it from the pinned commit `292e43b9b1ade63f61fd9b26528f67eedfd22a37`. Bump `dnr-sha` in `action.yml` when you want a newer build.
2. **Fill in the owner** in this repo, then commit:
   ```
   sed -i '' 's#OWNER/#<you>/#g' .github/workflows/dnr.yml action.yml README.md
   ```
3. **Publish dnr-crew and tag v1:**
   ```
   gh repo create <you>/dnr-crew --public --source . --push
   git tag v1 && git push origin v1
   ```
   Move the tag with `git tag -f v1 && git push -f origin v1` before each acceptance run.
4. **Create the test repo** and push the Django `43933a1dca` checkout:
   ```
   gh repo create <you>/django-demo-crew --public
   git push <remote> HEAD:refs/heads/main
   ```
5. **Create the GitHub App `dnr-bot`** in the web UI (Settings → Developer settings → GitHub Apps → New):
   - Repository permissions: **Checks** read and write, **Pull requests** read and write, **Issues** read and write, **Contents** read-only (Metadata read-only is automatic).
   - Untick **Webhook → Active**. Subscribe to no events.
   - Note the App ID, generate a private key and save the `.pem`.
   - Install the App on `<you>/dnr-crew` and `<you>/django-demo-crew` only.
   - If the slug is not `dnr-bot`, pass `--bot-login <slug>[bot]` to `acceptance.sh`.
6. **Create the `dnr-grants` environment**, limited to protected branches:
   ```
   gh api -X PUT repos/<you>/django-demo-crew/environments/dnr-grants --input - <<<'{"deployment_branch_policy":{"protected_branches":true,"custom_branch_policies":false}}'
   ```
7. **Store the three secrets in the environment only**, never as repo secrets:
   ```
   gh secret set DNR_BOT_APP_ID --env dnr-grants -R <you>/django-demo-crew --body <APP_ID>
   gh secret set DNR_BOT_APP_KEY --env dnr-grants -R <you>/django-demo-crew < dnr-bot.pem
   openssl rand -hex 32 | gh secret set DNR_GRANT_HMAC_KEY --env dnr-grants -R <you>/django-demo-crew
   ```
   Check with `gh secret list --env dnr-grants -R <you>/django-demo-crew` (three names) and `gh secret list -R <you>/django-demo-crew` (none of them). Then delete the local `.pem` once it is backed up in your password manager.
8. **Protect main with the check pinned to the App:**
   ```
   gh api -X PUT repos/<you>/django-demo-crew/branches/main/protection --input - <<<'{"required_status_checks":{"strict":true,"checks":[{"context":"dnr","app_id":<APP_ID>}]},"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}'
   ```
9. **Push the approved order** `.dnr/orders/dnr-43933a1dca.json` to main (Phase 4). Then, in the `django-demo-crew` checkout, run:
   ```
   dnr init --crew --crew-repo <you>/dnr-crew
   ```
   Commit `.github/workflows/dnr.yml` and `.dnr/config.json`, and push.
10. **Optional: the Playground link.** Set `gh variable set DNR_PLAYGROUND_URL -R <you>/django-demo-crew --body https://<playground host>`. Without it, the comment leaves out the Playground link.
11. **Connect the repo in Kiro Crew** and run spike S16. If Crew acts through a user account rather than a `[bot]` account, add `with: crew-identities: <login>` to the caller workflow.
12. **Run the acceptance and spoofing test.** Give it real tokens: a second write-access human (needed because the PR author may not override), another App's installation token, and an account without write access. Any check whose token is missing stays PENDING (exit 3).
    ```
    scripts/acceptance.sh -R <you>/django-demo-crew -C ../django-demo-crew -a <APP_ID> \
      --override-token-env MAINTAINER2_TOKEN --other-app-token-env OTHER_APP_TOKEN \
      --outsider-token-env OUTSIDER_TOKEN [--crew-pr <n>]
    ```
13. **Run the load test** and commit `reports/crew-load.md`:
    ```
    scripts/load-test.sh -R <you>/django-demo-crew -C ../django-demo-crew -f <dnr>/reports/false-alarms.json -a <APP_ID>
    scripts/load-test.sh -R <you>/django-demo-crew -C ../django-demo-crew --cleanup
    ```

## Caller workflow inputs

| Input | Default | Meaning |
|---|---|---|
| `environment` | `dnr-grants` | Environment holding the three secrets |
| `crew-identities` | empty | Comma-separated logins that are automation and never count as a human |
| `allow-author-override` | `false` | Let a PR's author override their own PR (for solo maintainers; off by default) |
| `playground-url` | `vars.DNR_PLAYGROUND_URL` | Hosted Playground base URL |
| `max-commits` | `250` | How many of the newest commits are checked one by one; the whole-range check always runs |
| `dnr-source` / `dnr-version` | `git` / empty | Install from the pinned SHA, or `npm` with an exact version (Phase 13) |

## Development

```
pnpm install
pnpm typecheck
DNR_CREW_TEST_DNR_BIN=<dnr>/packages/cli/dist/cli.js pnpm test   # needs a built dnr CLI; fails loudly without one
pnpm build                                                       # rebuild dist/bot.js and commit it
pnpm lint:workflows                                              # actionlint
```

- `test/fixtures/shop.bundle` is a real repo with a real revert and the order that DNR's real `buildOrder` made from it. `scripts/gen-shop-fixture.ts` regenerates it inside a DNR checkout.
- `test/fixtures/github-rest/` holds GitHub's own REST examples, extracted by `scripts/fetch-rest-examples.sh` from `github/rest-api-description` at a pinned commit.

## License

MIT, see [LICENSE](LICENSE).
