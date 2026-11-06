#!/usr/bin/env bash
# Puts colour-coded labels on a pull request so it can be recognised at a glance in the PR list:
#   into: <branch>        where it lands            (red = main, green = anything else)
#   area: ...             which part of the repo    (blue web, purple api, teal agents, ...)
#   deploys: nonprod on merge | manual: VM deploy | touches: prod setup | no deploy: docs/CI only     what merging does
#   review: waiting | approved | changes requested
# Only labels in these families are touched; labels people add by hand are left alone. Safe to repeat.
#   .github/scripts/pr-labels.sh <pr number>          (needs gh, GH_TOKEN, REPO=owner/name)
#   DRY_RUN=1 .github/scripts/pr-labels.sh <pr number>   prints the labels it would set and changes nothing
set -euo pipefail
PR="${1:?give the PR number}"; REPO="${REPO:?set REPO=owner/name}"; DRY="${DRY_RUN:-}"

# name|colour|description (every label this script may set)
DEFS='into: main|d73a4a|Merges into main: nonprod deploys from it
into: other branch|2da44e|Merges into a branch other than main
area: web|0969da|Web app (apps/web)
area: mobile|1f6feb|Mobile app (apps/mobile)
area: api|8250df|API (services/api)
area: agents|1b7c83|Agents and chat (services/agents)
area: ocr-viewer|9a6700|OCR service or document viewer (services/ocr, services/office-viewer)
area: infra|bc4c00|Infrastructure and VM (infra)
area: ci|6e7781|GitHub workflows and scripts (.github)
area: docs|0075ca|Documentation only
deploys: nonprod on merge|2da44e|Merging this deploys to nonprod automatically
manual: VM deploy|fb8500|Changes the shared VM (OCR, viewer): needs a manual infra/vm/deploy.sh run
touches: prod setup|b60205|Changes prod infrastructure or prod workflows: review with extra care
no deploy: docs/CI only|8b949e|Merging deploys nothing
review: waiting|e3b341|Waiting for a review
review: approved|2da44e|Approved
review: changes requested|d73a4a|Changes requested'
FAMILIES='^(into|area|deploys|manual|touches|no deploy|review): '

info=$(gh api "repos/$REPO/pulls/$PR" --jq '{base: .base.ref, draft: .draft, labels: [.labels[].name]}')
base=$(jq -r .base <<<"$info")
files=$(gh api --paginate "repos/$REPO/pulls/$PR/files" --jq '.[].filename')
has() { grep -E -q "$1" <<<"$files"; }

want=()
[ "$base" = "main" ] && want+=("into: main") || want+=("into: other branch")
has '^apps/web/'            && want+=("area: web")
has '^apps/mobile/'         && want+=("area: mobile")
has '^services/api/'        && want+=("area: api")
has '^services/agents/'     && want+=("area: agents")
has '^services/(ocr|office-viewer)/' && want+=("area: ocr-viewer")
has '^infra/'               && want+=("area: infra")
has '^\.github/'            && want+=("area: ci")
only_docs=1; while IFS= read -r f; do case "$f" in docs/*|*.md) ;; *) only_docs=0;; esac; done <<<"$files"
[ "$only_docs" = 1 ] && want+=("area: docs")

# What merging does. Nonprod deploys on a merge to main when these paths change (same list as deploy-nonprod.yml).
deploy=0
[ "$base" = "main" ] && has '^(apps/web/|services/api/|services/agents/|infra/azure/nonprod/|\.github/workflows/(deploy|build-images)-nonprod\.yml)' && deploy=1
[ "$deploy" = 1 ] && want+=("deploys: nonprod on merge")
has '^(infra/vm/|services/(ocr|office-viewer)/)' && want+=("manual: VM deploy")
has '^(infra/azure/(prod|lean)/|\.github/workflows/[a-z-]*prod[a-z-]*\.yml)' && want+=("touches: prod setup")
[ "$deploy" = 0 ] && ! has '^(infra/vm/|services/(ocr|office-viewer)/)' && ! has '^(infra/azure/(prod|lean)/|\.github/workflows/[a-z-]*prod[a-z-]*\.yml)' && want+=("no deploy: docs/CI only")

# Review state: the latest verdict of each reviewer; any "changes requested" wins, then any approval.
verdicts=$(gh api --paginate "repos/$REPO/pulls/$PR/reviews" --jq '.[] | select(.state=="APPROVED" or .state=="CHANGES_REQUESTED" or .state=="DISMISSED") | "\(.user.login) \(.state)"' | awk '{last[$1]=$2} END{for(u in last) print last[u]}')
if   grep -q CHANGES_REQUESTED <<<"$verdicts"; then want+=("review: changes requested")
elif grep -q APPROVED <<<"$verdicts";          then want+=("review: approved")
else want+=("review: waiting"); fi

have=$(jq -r '.labels[]' <<<"$info" | grep -E "$FAMILIES" || true)
echo "PR $PR (into $base): $(printf '%s, ' "${want[@]}" | sed 's/, $//')"
if [ -n "$DRY" ]; then exit 0; fi

# Make sure every label exists with the right colour, then add the wanted ones and remove stale ones of these families.
while IFS='|' read -r name color desc; do
  gh label create "$name" --repo "$REPO" --color "$color" --description "$desc" --force >/dev/null
done <<<"$DEFS"
for l in "${want[@]}"; do grep -qxF "$l" <<<"$have" || gh pr edit "$PR" --repo "$REPO" --add-label "$l" >/dev/null; done
while IFS= read -r l; do
  [ -z "$l" ] && continue
  printf '%s\n' "${want[@]}" | grep -qxF "$l" || gh pr edit "$PR" --repo "$REPO" --remove-label "$l" >/dev/null
done <<<"$have"
