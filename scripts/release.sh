#!/usr/bin/env bash
# Usage: scripts/release.sh [--minor|--major] [--install]
# Sets package.json to the next version and packages the .vsix into releases/ (gitignored),
# then commits package.json ("chore: bump version to <version>") and tags that commit as v<version>.
# Next version = latest v*.*.* tag with patch +1 (--minor: minor +1, --major: major +1). No tag yet: v0.0.1.
# If the latest tag already marks HEAD, it builds that version again and does not tag.
# After the build it prints a Changelog: the commits between the previous tag and the new one.
# --install: then runs `code --install-extension --force` on the new .vsix (--force: a rebuild of the same version installs too).
set -euo pipefail
cd "$(dirname "$0")/.."

bump=patch install=
for arg in "$@"; do
  case $arg in
    --minor) bump=minor ;;
    --major) bump=major ;;
    --install) install=1 ;;
    *) echo "usage: $0 [--minor|--major] [--install]" >&2; exit 1 ;;
  esac
done

name=$(node -p 'require("./package.json").name')

# $1 = version, $2 = previous tag (empty: from the first commit), $3 = new tag
finish() {
  printf '\nChangelog\n'
  git --no-pager log --oneline "${2:+$2..}$3"
  if [ -n "$install" ]; then code --install-extension "releases/$name-$1.vsix" --force; fi
}

mkdir -p releases

[ -z "$(git status --porcelain)" ] || echo "warning: working tree is dirty; the tagged commit has only package.json on top of HEAD, the .vsix has your uncommitted changes" >&2

tags=$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname)
last=$(sed -n 1p <<< "$tags")
if [ -n "$last" ] && [ "$(git rev-list -n1 "$last")" = "$(git rev-parse HEAD)" ]; then
  echo "$last already tags HEAD: not bumping, building $last again" >&2
  pnpm package "${last#v}" --no-update-package-json -o releases/
  finish "${last#v}" "$(sed -n 2p <<< "$tags")" "$last"
  exit
fi

IFS=. read -r major minor patch <<< "${last#v}"
if [ -z "$last" ]; then major=0 minor=0 patch=0; fi

case $bump in
  major) major=$((major + 1)) minor=0 patch=0 ;;
  minor) minor=$((minor + 1)) patch=0 ;;
  patch) patch=$((patch + 1)) ;;
esac
version=$major.$minor.$patch

# The bump commit takes package.json as it is, and a failed build restores it from HEAD.
git diff --quiet HEAD -- package.json || { echo "package.json has uncommitted changes: commit or stash them first" >&2; exit 1; }
node -e 'const p = require("./package.json"); p.version = process.argv[1]; require("fs").writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");' "$version"
# Package first: a failed build must not burn a version number.
pnpm package -o releases/ || { git checkout HEAD -- package.json; exit 1; }
git commit -m "chore: bump version to $version" -- package.json
git tag "v$version"
echo "tagged v$version"
finish "$version" "$last" "v$version"
