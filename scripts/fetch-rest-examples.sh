#!/usr/bin/env bash
# Extracts GitHub's own REST response examples (github/rest-api-description, the source of
# docs.github.com/rest) into test/fixtures/github-rest/. The tests build every GitHub-shaped input
# from these documented objects instead of inventing payloads. Pinned to one commit.
set -euo pipefail
REV=36dd877176930e2f62cba7f678b818a7af1dad65
URL="https://raw.githubusercontent.com/github/rest-api-description/$REV/descriptions/api.github.com/api.github.com.json"
out="$(cd "$(dirname "$0")/.." && pwd)/test/fixtures/github-rest"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
curl -fsSL -o "$tmp" "$URL"
mkdir -p "$out"
# example name in components.examples → file
while read -r name file; do
  jq --arg n "$name" '.components.examples[$n].value' "$tmp" > "$out/$file.json"
done <<'LIST'
issue-comment issue-comment
issue issue
pull-request pull-request
repository-collaborator-permission-response-if-user-has-admin-permissions collaborator-permission
integration integration
check-run check-run
LIST
printf '{"source":"%s","rev":"%s"}\n' "https://github.com/github/rest-api-description" "$REV" > "$out/SOURCE.json"
echo "wrote $(ls "$out" | wc -l | tr -d ' ') files to $out"
