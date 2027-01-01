#!/usr/bin/env bash
# Persist daily sync data through a pull request because main rejects direct pushes.
set -euo pipefail

if [ "${GITHUB_REF:-}" != "refs/heads/main" ]; then
  echo "::error::Daily data can only be saved by a run on main."
  exit 1
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

files=(site/data/states-summary.json data/public-summary.json data/seen-ids.json)
git add "${files[@]}"
if git diff --cached --quiet; then
  echo "No data changes."
  exit 0
fi

title="Daily multi-state sync: refresh redacted public summaries [skip ci]"
branch="automation/daily-sync-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}"
git commit -m "$title"

pr=""
for i in 1 2 3; do
  if git fetch origin main && git rebase origin/main; then
    break
  fi
  git rebase --abort >/dev/null 2>&1 || true
  if [ "$i" -eq 3 ]; then
    echo "::error::Could not rebase daily data onto main."
    exit 1
  fi
  sleep 5
done

git push origin "HEAD:refs/heads/$branch"
head_sha="$(git rev-parse HEAD)"

pr="$(gh api -X POST "repos/$GITHUB_REPOSITORY/pulls" \
  -f title="$title" \
  -f head="$branch" \
  -f base=main \
  -f body="Automated daily data refresh. Updates only site/data/states-summary.json, data/public-summary.json, and data/seen-ids.json." \
  --jq '.number')"
echo "Opened data pull request #$pr."

changed="$(gh api "repos/$GITHUB_REPOSITORY/pulls/$pr/files?per_page=100" --jq '.[].filename')"
while IFS= read -r f; do
  case "$f" in
    site/data/states-summary.json|data/public-summary.json|data/seen-ids.json) ;;
    *) echo "::error::Unexpected file in data pull request: $f"; exit 1 ;;
  esac
done <<< "$changed"

merged=false
for i in 1 2 3 4 5 6; do
  if gh api -X PUT "repos/$GITHUB_REPOSITORY/pulls/$pr/merge" \
      -f merge_method=merge \
      -f sha="$head_sha" \
      -f commit_title="Merge daily data pull request #$pr [skip ci]"; then
    merged=true
    break
  fi
  if [ "$(gh api "repos/$GITHUB_REPOSITORY/pulls/$pr" --jq '.merged' || true)" = "true" ]; then
    merged=true
    break
  fi
  if [ "$i" -lt 6 ]; then sleep 5; fi
done

if [ "$merged" != true ]; then
  echo "::error::Could not merge daily data pull request #$pr."
  exit 1
fi

git fetch origin main
git merge-base --is-ancestor HEAD origin/main
echo "Daily data pull request #$pr merged."
git push origin --delete "$branch" || echo "::warning::Could not delete temporary branch $branch."
