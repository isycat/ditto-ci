#!/usr/bin/env bash
# Writes run=<id> to GITHUB_OUTPUT if a push to main built ARTIFACT from GITHUB_SHA in WORKFLOW and it is still held.
# Runs of pull requests, forks, other branches and other events never count, whatever they are called.
set -euo pipefail

runs=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$WORKFLOW/runs?head_sha=$GITHUB_SHA&event=push&branch=main&per_page=100" |
  jq -r --arg sha "$GITHUB_SHA" --arg path ".github/workflows/$WORKFLOW" '
    .workflow_runs[]
    | select(.event == "push" and .head_branch == "main" and .head_sha == $sha)
    | select(.head_repository.id == .repository.id and (.path | split("@")[0]) == $path)
    | .id')
for run in $runs; do
  held=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?per_page=100" |
    jq -r --arg name "$ARTIFACT" '[.artifacts[] | select(.name == $name and (.expired | not))] | length')
  if [ "$held" -gt 0 ]; then
    echo "Main's build of ${GITHUB_SHA::7} is used again: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run"
    echo "run=$run" >> "$GITHUB_OUTPUT"
    exit 0
  fi
done
echo "Main has no build of ${GITHUB_SHA::7} to use again, so it is built here."
