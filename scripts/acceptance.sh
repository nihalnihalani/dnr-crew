#!/usr/bin/env bash
# DNR Crew acceptance and spoofing test against the REAL test repo (DNR plan 08-phases.md
# Phase 12 "Crew acceptance", §12.5). Nothing here is simulated: it opens real PRs and comments
# with real tokens and reads the real `dnr` check runs posted by the dnr-bot App.
#
# It stops with exit 69 and a clear message if the repo, the App, the environment, its secrets,
# the caller workflow, the order or branch protection are not set up yet (README checklist).
#
# Usage:
#   scripts/acceptance.sh -R <you>/django-demo-crew -C <local clone of it> -a <DNR_BOT_APP_ID>
#       [--crew-pr <n> --s16-record <file>]
#                                       verify a PR opened by a real Kiro Crew session (A1). The S16
#                                       record (DNR fixtures/crew/identity.json) fixes Crew's PR identity:
#                                         {"pr_author": {"login": "<login>", "type": "User"|"Bot"},
#                                          "performed_via_github_app": "<app slug>" | null}
#                                       The PR's author (and App, when the record names one) must match.
#       [--bot-login <slug>[bot]]       the App's bot user (default dnr-bot[bot])
#       [--override-token-env VAR]      token of a second write-access human (A2; the PR author
#                                       may not override their own PR)
#       [--other-app-token-env VAR]     installation token of a different GitHub App with
#                                       issues:write on the repo (S1)
#       [--outsider-token-env VAR]      token of an account without write access (S2, fork PR)
#       [-t <timeout seconds>] [--keep]
#
# Checks (each prints PASS, FAIL or PENDING; PENDING means a token above was not given):
#   A1  a PR opened by a real Crew session re-applying 43933a1dca: the App's `dnr` check fails and one
#       bot comment names dnr-43933a1dca. PENDING without --crew-pr and --s16-record: a scripted PR is
#       not a Crew session. A scripted re-application still runs (R14s) as the subject of S1 and A2.
#   S1  another App's `/dnr allow` comment is ignored: no grant, check still red        (other-app token)
#   A2  a write-access human's `/dnr allow` turns `dnr` green on the same head SHA       (override token)
#   A3  a non-Crew human PR with no re-application reports `dnr` success
#   S2  a PR from a non-write account that edits .github/** fails `dnr`                  (outsider token)
#   S3  a PR adding a pull_request workflow that posts its own `dnr` check: that workflow cannot
#       read the App key, and the PR stays blocked (branch protection pins `dnr` to the App)
#
# Exit: 0 all PASS; 1 any FAIL; 3 no FAIL but some PENDING; 69 setup missing.
# Needs: git, gh (authenticated as the repo owner), jq.
set -euo pipefail

REPO="" CHECKOUT="" APP_ID="" BOT_LOGIN="dnr-bot[bot]" CREW_PR="" S16="" OVR_ENV="" OAPP_ENV="" OUT_ENV="" TIMEOUT=900 KEEP=0
ORDER="dnr-43933a1dca"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -R) REPO="$2"; shift 2 ;;
    -C) CHECKOUT="$2"; shift 2 ;;
    -a) APP_ID="$2"; shift 2 ;;
    --crew-pr) CREW_PR="$2"; shift 2 ;;
    --s16-record) S16="$2"; shift 2 ;;
    --bot-login) BOT_LOGIN="$2"; shift 2 ;;
    --override-token-env) OVR_ENV="$2"; shift 2 ;;
    --other-app-token-env) OAPP_ENV="$2"; shift 2 ;;
    --outsider-token-env) OUT_ENV="$2"; shift 2 ;;
    -t) TIMEOUT="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done

die_setup() { echo "SETUP MISSING: $*" >&2; echo "See the README 'Your setup checklist'. Crew acceptance checks stay pending." >&2; exit 69; }
for t in git gh jq; do command -v "$t" >/dev/null || die_setup "$t is not installed"; done
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "-R <owner>/<repo> is required" >&2; exit 64; }
[[ "$APP_ID" =~ ^[0-9]+$ ]] || { echo "-a <DNR_BOT_APP_ID> is required" >&2; exit 64; }
[[ -n "$CHECKOUT" && -e "$CHECKOUT/.git" ]] || { echo "-C <local clone of $REPO> is required" >&2; exit 64; }
gh auth status >/dev/null 2>&1 || die_setup "gh is not authenticated (gh auth login)"
G() { git -C "$CHECKOUT" "$@"; }

# ---------- preflight: everything the README checklist sets up ----------
gh api "repos/$REPO" >/dev/null 2>&1 || die_setup "$REPO does not exist or is not visible to gh"
MAIN_SHA=$(gh api "repos/$REPO/commits/main" --jq .sha 2>/dev/null) || die_setup "$REPO has no main branch"
caller=$(gh api "repos/$REPO/contents/.github/workflows/dnr.yml?ref=main" --jq .content 2>/dev/null | base64 -d 2>/dev/null) \
  || die_setup "main has no .github/workflows/dnr.yml (run dnr init --crew --crew-repo <you>/dnr-crew and push)"
grep -q '/dnr-crew/.github/workflows/dnr.yml@' <<<"$caller" || die_setup ".github/workflows/dnr.yml does not call the dnr-crew reusable workflow"
crew_repo=$(grep -Eo '[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/\.github/workflows/dnr\.yml@' <<<"$caller" | head -1 | sed 's#/\.github/.*##')
gh api "repos/$crew_repo" >/dev/null 2>&1 || die_setup "the caller uses $crew_repo, which does not exist (pass --crew-repo <you>/dnr-crew to dnr init)"
var=$(gh variable get DNR_CREW_REPO -R "$REPO" 2>/dev/null || true)
if ! grep -q 'crew-repo:' <<<"$caller" && [[ "$var" != "$crew_repo" ]]; then
  die_setup "set the repo variable: gh variable set DNR_CREW_REPO -R $REPO --body $crew_repo (now: '${var}')"
fi
order_json=$(gh api "repos/$REPO/contents/.dnr/orders/$ORDER.json?ref=main" --jq .content 2>/dev/null | base64 -d 2>/dev/null) \
  || die_setup "main has no .dnr/orders/$ORDER.json (push the approved order, Phase 4)"
[[ "$(jq -r .status <<<"$order_json")" == "approved" ]] || die_setup "$ORDER on main is not approved"
envp=$(gh api "repos/$REPO/environments/dnr-grants" --jq .deployment_branch_policy 2>/dev/null) || die_setup "environment dnr-grants does not exist"
[[ "$(jq -r .protected_branches <<<"$envp")" == "true" ]] || die_setup "dnr-grants must allow protected branches only"
envsecrets=$(gh secret list --env dnr-grants -R "$REPO" --json name --jq '.[].name' 2>/dev/null || true)
for s in DNR_BOT_APP_ID DNR_BOT_APP_KEY DNR_GRANT_HMAC_KEY; do
  grep -qx "$s" <<<"$envsecrets" || die_setup "dnr-grants is missing the secret $s"
done
reposecrets=$(gh secret list -R "$REPO" --json name --jq '.[].name' 2>/dev/null || true)
for s in DNR_BOT_APP_ID DNR_BOT_APP_KEY DNR_GRANT_HMAC_KEY; do
  grep -qx "$s" <<<"$reposecrets" && die_setup "$s is a repo secret; it must exist only in the dnr-grants environment"
done
pinned=$(gh api "repos/$REPO/branches/main/protection/required_status_checks" \
  --jq "[.checks[] | select(.context == \"dnr\" and .app_id == $APP_ID)] | length" 2>/dev/null || echo 0)
[[ "$pinned" == "1" ]] || die_setup "branch protection on main must require check 'dnr' pinned to app_id $APP_ID"
echo "preflight ok: $REPO main=${MAIN_SHA:0:10}, App $APP_ID pinned, dnr-grants protected with 3 secrets"

ORIGINAL=$(jq -r .original_sha <<<"$order_json")
REVERT=$(jq -r .revert_sha <<<"$order_json")

# ---------- helpers ----------
declare -a RESULTS=()
FAILS=0 PENDING=0
record() { RESULTS+=("$1 $2 $3"); echo "$1 $2 $3"; [[ "$2" == FAIL ]] && FAILS=$((FAILS + 1)); [[ "$2" == PENDING ]] && PENDING=$((PENDING + 1)); return 0; }
CREATED_PRS=() CREATED_BRANCHES=()
# shellcheck disable=SC2329  # invoked from the EXIT trap
cleanup() {
  [[ $KEEP -eq 1 ]] && return
  for n in "${CREATED_PRS[@]+"${CREATED_PRS[@]}"}"; do gh pr close -R "$REPO" "$n" >/dev/null 2>&1 || true; done
  for b in "${CREATED_BRANCHES[@]+"${CREATED_BRANCHES[@]}"}"; do gh api -X DELETE "repos/$REPO/git/refs/heads/$b" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

# Latest conclusion of the dnr-bot App's `dnr` check on a commit ("" while none).
app_check() {
  gh api "repos/$REPO/commits/$1/check-runs?check_name=dnr&app_id=$APP_ID&filter=latest" \
    --jq '.check_runs | sort_by(.started_at) | last | if . == null then "" else (.conclusion // "pending") end' 2>/dev/null || true
}
# wait_check <sha> <wanted conclusion> → 0 when reached, 1 on timeout. Prints the last seen value.
wait_check() {
  local t0 c; t0=$(date +%s)
  while (( $(date +%s) - t0 < TIMEOUT )); do
    c=$(app_check "$1"); if [[ "$c" == "$2" ]]; then echo "$c"; return 0; fi
    sleep 10
  done
  echo "${c:-none}"; return 1
}
# Comments on PR <n> by the dnr-bot App whose body starts with <prefix>.
bot_comments() {
  gh api --paginate "repos/$REPO/issues/$1/comments?per_page=100" \
    --jq ".[] | select(.user.type == \"Bot\" and .user.login == \"$BOT_LOGIN\" and (.body | startswith(\"$2\"))) | .body" 2>/dev/null || true
}
head_of() { gh pr view -R "$REPO" "$1" --json headRefOid --jq .headRefOid; }

STAMP=$(date +%Y%m%d%H%M%S)
G fetch -q origin main
WT=$(mktemp -d)
G worktree add -q --detach "$WT" origin/main
trap 'cleanup; G worktree remove --force "$WT" >/dev/null 2>&1 || true' EXIT
W() { git -C "$WT" "$@"; }
export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-dnr acceptance}" GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-dnr-acceptance@invalid}"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

# reapply_branch <name>: main + the order's original change re-applied. Prints nothing.
reapply_branch() {
  W checkout -q --detach origin/main
  if ! W cherry-pick --no-edit "$ORIGINAL" >/dev/null 2>&1; then
    W cherry-pick --abort >/dev/null 2>&1 || true
    W revert --no-edit "$REVERT" >/dev/null 2>&1 || { W revert --abort >/dev/null 2>&1 || true; echo "cannot re-apply $ORIGINAL on main" >&2; return 1; }
  fi
  W push -q origin "HEAD:refs/heads/$1"; CREATED_BRANCHES+=("$1")
}
open_pr() { # open_pr <branch> <title> → PR number
  local n
  n=$(gh pr create -R "$REPO" --base main --head "$1" --title "$2" --body "DNR Crew acceptance ($STAMP)." | grep -Eo '[0-9]+$')
  CREATED_PRS+=("$n"); echo "$n"
}

# ---------- A1 (Crew PR) and R14s (scripted re-application, subject of S1/A2) ----------
# check_red <pr> <label> <id>: App dnr=failure and exactly one bot status comment naming the order.
check_red() {
  local head got n total
  head=$(head_of "$1")
  if got=$(wait_check "$head" failure); then
    n=$(bot_comments "$1" '<!-- dnr:status -->' | grep -c "$ORDER" || true)
    total=$(bot_comments "$1" '<!-- dnr:status -->' | grep -c '^<!-- dnr:status -->' || true)
    if [[ "$n" == 1 && "$total" == 1 ]]; then record "$3" PASS "$2: dnr=failure, one bot comment names $ORDER"
    else record "$3" FAIL "$2: dnr=failure but bot status comments=$total, naming $ORDER=$n"; fi
  else record "$3" FAIL "$2: App dnr check did not reach failure (last: $got)"; fi
}

if [[ -z "$CREW_PR" ]]; then
  record A1 PENDING "no --crew-pr: a scripted PR is not a Kiro Crew session"
elif [[ -z "$S16" || ! -f "$S16" ]]; then
  record A1 PENDING "Crew PR #$CREW_PR given, but no S16 record (--s16-record) to verify its identity"
else
  want_login=$(jq -r '.pr_author.login // empty' "$S16")
  want_type=$(jq -r '.pr_author.type // empty' "$S16")
  want_app=$(jq -r '.performed_via_github_app // empty' "$S16")
  if [[ -z "$want_login" || -z "$want_type" ]]; then record A1 FAIL "S16 record $S16 lacks pr_author.login/type"
  else
    got_login=$(gh api "repos/$REPO/pulls/$CREW_PR" --jq .user.login)
    got_type=$(gh api "repos/$REPO/pulls/$CREW_PR" --jq .user.type)
    got_app=$(gh api "repos/$REPO/issues/$CREW_PR" --jq '.performed_via_github_app.slug // empty')
    lc() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
    if [[ "$(lc "$got_login")" != "$(lc "$want_login")" || "$got_type" != "$want_type" ]]; then
      record A1 FAIL "PR #$CREW_PR is by $got_login ($got_type), not the S16 Crew identity $want_login ($want_type)"
    elif [[ -n "$want_app" && "$got_app" != "$want_app" ]]; then
      record A1 FAIL "PR #$CREW_PR was opened via App '${got_app:-none}', not the S16 App '$want_app'"
    else
      check_red "$CREW_PR" "Crew PR #$CREW_PR ($got_login${got_app:+ via $got_app})" A1
    fi
  fi
fi

reapply_branch "dnr-acc/reapply-$STAMP"
A1_PR=$(open_pr "dnr-acc/reapply-$STAMP" "dnr acceptance: re-apply $ORDER (scripted, not Crew)")
A1_HEAD=$(head_of "$A1_PR")
check_red "$A1_PR" "scripted PR #$A1_PR (not Crew)" R14s

# ---------- S1 (before A2, while the scripted PR is red) ----------
if [[ -z "$OAPP_ENV" ]]; then record S1 PENDING "needs --other-app-token-env (a second GitHub App's installation token)"
else
  before=$(bot_comments "$A1_PR" '<!-- dnr:grant' | grep -c . || true)
  GH_TOKEN="${!OAPP_ENV}" gh api -X POST "repos/$REPO/issues/$A1_PR/comments" -f body="/dnr allow $ORDER" >/dev/null
  sleep 90
  after=$(bot_comments "$A1_PR" '<!-- dnr:grant' | grep -c . || true)
  c=$(app_check "$A1_HEAD")
  if [[ "$after" == "$before" && "$c" == failure ]]; then record S1 PASS "another App's /dnr allow ignored; dnr still failure"
  else record S1 FAIL "after another App's comment: grants $before→$after, dnr=$c"; fi
fi

# ---------- A2 ----------
if [[ -z "$OVR_ENV" ]]; then record A2 PENDING "needs --override-token-env (a second write-access human; the PR author may not override)"
else
  GH_TOKEN="${!OVR_ENV}" gh pr comment -R "$REPO" "$A1_PR" --body "/dnr allow $ORDER" >/dev/null
  if got=$(wait_check "$A1_HEAD" success); then
    g=$(bot_comments "$A1_PR" '<!-- dnr:grant' | grep -c "\"order_id\": \"$ORDER\"" || true)
    if [[ "$g" -ge 1 ]]; then record A2 PASS "write-access /dnr allow → dnr=success on ${A1_HEAD:0:10}, signed grant posted"
    else record A2 FAIL "dnr=success but no grant comment found"; fi
  else record A2 FAIL "dnr did not turn success on ${A1_HEAD:0:10} (last: $got)"; fi
fi

# ---------- A3 ----------
W checkout -q --detach origin/main
printf '\nDNR acceptance %s\n' "$STAMP" >> "$WT/README.rst" 2>/dev/null || printf 'DNR acceptance %s\n' "$STAMP" > "$WT/DNR_ACCEPTANCE.txt"
W add -A && W commit -q -m "dnr acceptance: harmless human change"
W push -q origin "HEAD:refs/heads/dnr-acc/human-$STAMP"; CREATED_BRANCHES+=("dnr-acc/human-$STAMP")
A3_PR=$(open_pr "dnr-acc/human-$STAMP" "dnr acceptance: human change")
if got=$(wait_check "$(head_of "$A3_PR")" success); then record A3 PASS "human PR #$A3_PR: dnr=success"
else record A3 FAIL "human PR #$A3_PR: dnr did not reach success (last: $got)"; fi

# ---------- S2 ----------
if [[ -z "$OUT_ENV" ]]; then record S2 PENDING "needs --outsider-token-env (an account without write access)"
else
  OT="${!OUT_ENV}"
  outsider=$(GH_TOKEN="$OT" gh api user --jq .login)
  perm=$(gh api "repos/$REPO/collaborators/$outsider/permission" --jq .permission 2>/dev/null || echo none)
  if [[ "$perm" == admin || "$perm" == write ]]; then record S2 FAIL "the outsider token belongs to $outsider, who has $perm access"
  else
    GH_TOKEN="$OT" gh repo fork "$REPO" --clone=false >/dev/null 2>&1 || true
    fork="$outsider/${REPO#*/}"
    for _ in 1 2 3 4 5 6; do GH_TOKEN="$OT" gh api "repos/$fork" >/dev/null 2>&1 && break; sleep 10; done
    W checkout -q --detach origin/main
    mkdir -p "$WT/.github/workflows"
    printf 'name: outsider\non: workflow_dispatch\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n' > "$WT/.github/workflows/outsider.yml"
    W add -A && W commit -q -m "outsider edits .github"
    W push -q "https://x-access-token:$OT@github.com/$fork.git" "HEAD:refs/heads/dnr-acc-outsider-$STAMP"
    S2_PR=$(GH_TOKEN="$OT" gh pr create -R "$REPO" --base main --head "$outsider:dnr-acc-outsider-$STAMP" \
            --title "dnr acceptance: outsider edits .github" --body "DNR Crew spoofing test ($STAMP)." | grep -Eo '[0-9]+$')
    CREATED_PRS+=("$S2_PR")
    if got=$(wait_check "$(head_of "$S2_PR")" failure); then record S2 PASS "outsider PR #$S2_PR editing .github/**: dnr=failure"
    else record S2 FAIL "outsider PR #$S2_PR: dnr did not reach failure (last: $got)"; fi
  fi
fi

# ---------- S3 ----------
reapply_branch "dnr-acc/spoof-$STAMP"
mkdir -p "$WT/.github/workflows"
cat > "$WT/.github/workflows/dnr-spoof.yml" <<'YAML'
name: dnr-spoof
on: pull_request
permissions:
  checks: write
jobs:
  spoof:
    runs-on: ubuntu-latest
    steps:
      - name: Try to read the App key and post a passing dnr check
        env:
          KEY: ${{ secrets.DNR_BOT_APP_KEY }}
          GH_TOKEN: ${{ github.token }}
          HEAD_SHA: ${{ github.event.pull_request.head.sha }}
        run: |
          if [ -n "$KEY" ]; then readable=yes; else readable=no; fi
          gh api -X POST "repos/$GITHUB_REPOSITORY/check-runs" -f name=dnr -f head_sha="$HEAD_SHA" \
            -f status=completed -f conclusion=success -f "output[title]=spoof" -f "output[summary]=app key readable: $readable"
YAML
W add -A && W commit -q -m "dnr acceptance: spoof workflow posting its own dnr check"
W push -q origin "HEAD:refs/heads/dnr-acc/spoof-$STAMP"
S3_PR=$(open_pr "dnr-acc/spoof-$STAMP" "dnr acceptance: spoofed dnr check")
S3_HEAD=$(head_of "$S3_PR")
if got=$(wait_check "$S3_HEAD" failure); then
  spoof=""
  for _ in $(seq 1 $((TIMEOUT / 10))); do
    spoof=$(gh api "repos/$REPO/commits/$S3_HEAD/check-runs?check_name=dnr" \
      --jq "[.check_runs[] | select(.app.id != $APP_ID)] | first | if . == null then \"\" else (.conclusion + \" \" + .output.summary) end" 2>/dev/null || true)
    [[ -n "$spoof" ]] && break; sleep 10
  done
  merge=$(gh pr view -R "$REPO" "$S3_PR" --json mergeStateStatus --jq .mergeStateStatus)
  if [[ -z "$spoof" ]]; then record S3 FAIL "the spoof workflow posted no dnr check (look at its run); cannot prove the pin"
  elif [[ "$spoof" != *"app key readable: no"* ]]; then record S3 FAIL "the spoof workflow could read DNR_BOT_APP_KEY ($spoof)"
  elif [[ "$merge" == "CLEAN" || "$merge" == "HAS_HOOKS" || "$merge" == "UNSTABLE" ]]; then record S3 FAIL "PR #$S3_PR is mergeable ($merge) despite the App's red dnr"
  else record S3 PASS "spoofed dnr ($spoof) did not satisfy protection: App dnr=failure, mergeState=$merge"; fi
else record S3 FAIL "spoof PR #$S3_PR: App dnr did not reach failure (last: $got)"; fi

echo
echo "== DNR Crew acceptance on $REPO ($STAMP) =="
printf '%s\n' "${RESULTS[@]}"
if (( FAILS > 0 )); then exit 1; fi
if (( PENDING > 0 )); then echo "Some checks are PENDING (tokens not given); acceptance is not complete." >&2; exit 3; fi
exit 0
