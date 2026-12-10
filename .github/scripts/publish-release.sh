#!/usr/bin/env bash
set -euo pipefail

tag="v${VERSION:?}"
# Release name carries the KST date chosen in the validate job; the tag stays vX.Y.Z.
title="$tag (${RELEASE_DATE:?})"
[[ "$RELEASE_DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || {
  echo "Invalid RELEASE_DATE: $RELEASE_DATE" >&2
  exit 1
}
repo="repos/${GITHUB_REPOSITORY:?}"
marker="<!-- ppb-release-run:${GITHUB_RUN_ID:?} tag-object:${TAG_OBJECT:?} -->"
installers=(
  "installers/mac-arm64/PPB-$VERSION-arm64.dmg"
  "installers/windows-x64/PPB-$VERSION-setup.exe"
  "installers/linux-x64/PPB-$VERSION.AppImage"
)

verify_tag() {
  local live_object
  live_object=$(gh api "$repo/git/ref/tags/$tag" --jq .object.sha)
  if [[ "$live_object" != "$TAG_OBJECT" ]]; then
    echo "The remote tag $tag changed since validation." >&2
    exit 1
  fi
}

verify_tag
for installer in "${installers[@]}"; do
  test -s "$installer"
done

# The list API includes drafts for this authenticated writer. A failed read
# must fail the job rather than be interpreted as a missing release.
release=$(gh api --paginate "$repo/releases?per_page=100" |
  jq -cs --arg tag "$tag" 'add | map(select(.tag_name == $tag)) |
    if length == 0 then empty elif length == 1 then .[0] else error("duplicate release") end')

if [[ -z "$release" ]]; then
  gh release create "$tag" --verify-tag --draft --generate-notes --title "$title" --notes "$marker"
else
  if [[ "$(jq -r .draft <<< "$release")" == false ]]; then
    echo "Release $tag already exists. Leaving it intact."
    exit 0
  fi
  jq -e --arg marker "$marker" '.body | contains($marker)' <<< "$release" >/dev/null || {
    echo "Draft for $tag belongs to another release operation." >&2
    exit 1
  }
fi

# Only this run's unpublished draft may have its installer assets replaced.
gh release upload "$tag" "${installers[@]}" --clobber
release_id=$(gh release view "$tag" --json databaseId --jq .databaseId)
assets=$(gh api "$repo/releases/$release_id/assets")
for installer in "${installers[@]}"; do
  digest=$(sha256sum "$installer")
  jq -e --arg name "${installer##*/}" --arg digest "sha256:${digest%% *}" '
    any(.[]; .name == $name and .state == "uploaded" and .digest == $digest)
  ' <<< "$assets" >/dev/null
done
verify_tag
gh api --method PATCH "$repo/releases/$release_id" -f name="$title" -F draft=false --jq .html_url
