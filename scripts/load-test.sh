#!/usr/bin/env bash
# DNR Crew load test (DNR plan 08-phases.md Phase 12, §12.5 Load test).
#
# Replays the false-alarm commit corpus as pull requests on the Crew test repo. For each commit X:
#   base/<sha10>  = X^  plus the overlay (main's .github/workflows/dnr.yml and .dnr/)
#   head/<sha10>  = X   plus the same overlay, with base/<sha10> as its only parent
# so the PR's diff is exactly X's diff, while the base branch carries the caller workflow and the
# approved orders (pull_request_target runs the base branch's workflow and DNR reads base orders).
# It opens the PR head/<sha10> → base/<sha10>, waits for the `dnr` check run posted by the dnr-bot
# App (filtered by app_id), and records latency and outcome in reports/crew-load.md.
#
# The dnr-grants environment only deploys to protected branches, so each base/<sha10> branch is
# given a minimal branch protection rule (an admin token is needed). --cleanup removes everything.
#
# Usage:
#   scripts/load-test.sh -R <owner>/django-demo-crew -C <local checkout> -f <corpus> -a <APP_ID>
#                        [-n <max PRs>] [-t <timeout s>] [-o reports/crew-load.md]
#                        [--override-token-env VAR] [--cleanup] [--dry-run]
#
#   <corpus>   one commit SHA per line, or the dnr `reports/false-alarms.json` (every commit in it).
#   --override-token-env VAR   also time one /dnr allow round-trip per failed PR, posted with the
#              token in $VAR (a second maintainer: the PR author's own override is rejected).
#
# Needs: git, gh (authenticated as a repo admin), jq.
set -euo pipefail

REPO="" CHECKOUT="" CORPUS="" APP_ID="" MAX=1000000 TIMEOUT=900 OUT="reports/crew-load.md"
OVERRIDE_ENV="" CLEANUP=0 DRY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -R) REPO="$2"; shift 2 ;;
    -C) CHECKOUT="$2"; shift 2 ;;
    -f) CORPUS="$2"; shift 2 ;;
    -a) APP_ID="$2"; shift 2 ;;
    -n) MAX="$2"; shift 2 ;;
    -t) TIMEOUT="$2"; shift 2 ;;
    -o) OUT="$2"; shift 2 ;;
    --override-token-env) OVERRIDE_ENV="$2"; shift 2 ;;
    --cleanup) CLEANUP=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "-R owner/repo is required" >&2; exit 64; }
[[ -d "$CHECKOUT/.git" || -f "$CHECKOUT/.git" ]] || { echo "-C must be a git checkout of $REPO" >&2; exit 64; }
for t in git gh jq; do command -v "$t" >/dev/null || { echo "missing $t" >&2; exit 69; }; done
G() { git -C "$CHECKOUT" "$@"; }
REMOTE_URL="https://github.com/$REPO.git"

if [[ $CLEANUP -eq 1 ]]; then
  for n in $(gh pr list -R "$REPO" --state open --limit 1000 --json number,headRefName \
      --jq '.[] | select(.headRefName | startswith("head/")) | .number'); do
    gh pr close -R "$REPO" "$n" --delete-branch=false >/dev/null && echo "closed #$n"
  done
  for b in $(gh api --paginate "repos/$REPO/branches?per_page=100" --jq '.[].name | select(startswith("base/") or startswith("head/"))'); do
    if [[ "$b" == base/* ]]; then gh api -X DELETE "repos/$REPO/branches/$b/protection" >/dev/null 2>&1 || true; fi
    gh api -X DELETE "repos/$REPO/git/refs/heads/$b" >/dev/null && echo "deleted $b"
  done
  exit 0
fi

[[ -f "$CORPUS" ]] || { echo "-f corpus file is required" >&2; exit 64; }
[[ "$APP_ID" =~ ^[0-9]+$ ]] || { echo "-a APP_ID (numeric) is required" >&2; exit 64; }

# Corpus → SHAs.
# (No mapfile: macOS ships bash 3.2.)
SHAS=()
if jq -e . "$CORPUS" >/dev/null 2>&1; then
  while IFS= read -r s; do SHAS+=("$s"); done < <(jq -r '[.. | strings | select(test("^[0-9a-f]{40}$"))] | unique | .[]' "$CORPUS")
else
  while IFS= read -r s; do SHAS+=("$s"); done < <(grep -Eo '^[0-9a-f]{40}' "$CORPUS" | awk '!seen[$0]++')
fi
[[ ${#SHAS[@]} -gt 0 ]] || { echo "no commits in $CORPUS" >&2; exit 65; }

G fetch -q origin main
MAIN=$(G rev-parse origin/main)
G cat-file -e "$MAIN:.github/workflows/dnr.yml" || { echo "main has no .github/workflows/dnr.yml (run dnr init --crew and push)" >&2; exit 65; }
G cat-file -e "$MAIN:.dnr" || { echo "main has no .dnr/ (push the approved orders first)" >&2; exit 65; }

# overlay <commit> → tree id: the commit's tree with main's .github/workflows/dnr.yml and .dnr/.
overlay_tree() {
  local commit="$1" idx
  idx=$(mktemp)
  GIT_INDEX_FILE="$idx" G read-tree "$commit^{tree}"
  GIT_INDEX_FILE="$idx" G rm -r -q --cached --ignore-unmatch .dnr .github/workflows/dnr.yml >/dev/null
  GIT_INDEX_FILE="$idx" G read-tree --prefix=.dnr/ "$MAIN:.dnr"
  GIT_INDEX_FILE="$idx" G update-index --add --cacheinfo \
    "100644,$(G rev-parse "$MAIN:.github/workflows/dnr.yml"),.github/workflows/dnr.yml"
  GIT_INDEX_FILE="$idx" G write-tree
  rm -f "$idx"
}

export GIT_AUTHOR_NAME="dnr load test" GIT_AUTHOR_EMAIL="dnr-load@invalid"
export GIT_COMMITTER_NAME="dnr load test" GIT_COMMITTER_EMAIL="dnr-load@invalid"

mkdir -p "$(dirname "$OUT")"
ROWS=$(mktemp)
count=0
for X in "${SHAS[@]}"; do
  [[ $count -lt $MAX ]] || break
  if ! G cat-file -e "$X^{commit}" 2>/dev/null; then echo "skip $X: not in the checkout" >&2; continue; fi
  P=$(G rev-parse "$X^1" 2>/dev/null) || { echo "skip $X: root commit" >&2; continue; }
  S=${X:0:10}
  BASE=$(G commit-tree "$(overlay_tree "$P")" -p "$P" -m "dnr load test base for $S")
  HEAD=$(G commit-tree "$(overlay_tree "$X")" -p "$BASE" -m "$(G log -1 --format=%s "$X") [replay of $S]")
  count=$((count + 1))
  if [[ $DRY -eq 1 ]]; then echo "would push base/$S=$BASE head/$S=$HEAD"; continue; fi

  G push -q --force "$REMOTE_URL" "$BASE:refs/heads/base/$S" "$HEAD:refs/heads/head/$S"
  # Minimal protection so the dnr-grants environment (protected branches only) deploys here.
  gh api -X PUT "repos/$REPO/branches/base/$S/protection" --input - >/dev/null <<<'{"required_status_checks":null,"enforce_admins":false,"required_pull_request_reviews":null,"restrictions":null}'

  T0=$(date +%s)
  PR=$(gh pr create -R "$REPO" --base "base/$S" --head "head/$S" \
        --title "dnr load test: replay $S" --body "Replays $X for the DNR Crew load test." | grep -Eo '[0-9]+$')
  outcome="timeout" latency="" title=""
  while (( $(date +%s) - T0 < TIMEOUT )); do
    run=$(gh api "repos/$REPO/commits/$HEAD/check-runs?check_name=dnr&app_id=$APP_ID&filter=latest" \
          --jq '.check_runs[0] // empty | [.conclusion, .output.title] | @tsv' 2>/dev/null || true)
    if [[ -n "$run" ]]; then
      outcome=${run%%$'\t'*}; title=${run#*$'\t'}; latency=$(( $(date +%s) - T0 )); break
    fi
    sleep 10
  done

  override=""
  if [[ "$outcome" == "failure" && -n "$OVERRIDE_ENV" ]]; then
    order=$(grep -Eo 'dnr-[0-9a-f]{10}' <<<"$title" | head -1 || true)
    if [[ -n "$order" ]]; then
      T1=$(date +%s)
      GH_TOKEN="${!OVERRIDE_ENV}" gh pr comment -R "$REPO" "$PR" --body "/dnr allow $order" >/dev/null
      override="timeout"
      while (( $(date +%s) - T1 < TIMEOUT )); do
        c=$(gh api "repos/$REPO/commits/$HEAD/check-runs?check_name=dnr&app_id=$APP_ID&filter=latest" \
            --jq '[.check_runs[] | select(.conclusion == "success")] | length' 2>/dev/null || echo 0)
        if [[ "$c" != "0" ]]; then override="$(( $(date +%s) - T1 ))s"; break; fi
        sleep 10
      done
    fi
  fi
  printf '| %s | #%s | %s | %s | %s | %s |\n' "$S" "$PR" "$outcome" "${latency:-}" "${override:-}" \
    "$(tr '|' '/' <<<"$title")" | tee -a "$ROWS"
done

[[ $DRY -eq 1 ]] && exit 0
total=$(wc -l <"$ROWS" | tr -d ' ')
fails=$(grep -c '| failure |' "$ROWS" || true)
timeouts=$(grep -c '| timeout |' "$ROWS" || true)
lat=$(awk -F'|' '$5 ~ /[0-9]/ {print $5+0}' "$ROWS" | sort -n)
p50=$(awk '{a[NR]=$1} END {if (NR) print a[int((NR+1)/2)]; else print "-"}' <<<"$lat")
p95=$(awk '{a[NR]=$1} END {if (NR) {i=int(NR*0.95); if (i<1) i=1; print a[i]} else print "-"}' <<<"$lat")
{
  echo "# DNR Crew load test"
  echo
  echo "Generated by \`scripts/load-test.sh\` on $(date -u +%Y-%m-%dT%H:%M:%SZ) against \`$REPO\` (main $MAIN, App $APP_ID)."
  echo "This file is the only source for any Crew claim about scale (plan §12.5)."
  echo
  echo "- PRs replayed: $total"
  echo "- \`dnr\` failures (false failures, since every corpus commit is a false-alarm candidate): $fails"
  echo "- Timeouts (no \`dnr\` check from the App within ${TIMEOUT}s): $timeouts"
  echo "- Check latency from PR open: p50 ${p50}s, p95 ${p95}s"
  echo
  echo "| commit | PR | outcome | latency (s) | override round-trip | check title |"
  echo "|---|---|---|---|---|---|"
  cat "$ROWS"
} >"$OUT"
rm -f "$ROWS"
echo "wrote $OUT"
