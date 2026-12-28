#!/usr/bin/env bash
# Builds the APK for everybody and, with --publish, puts it on the Releases page on GitHub.
# It is built from a fresh copy of the last commit, so files that git ignores, such as the
# owner's training log, cannot end up in it.
#   scripts/release-apk.sh             builds IronPulse-public.apk
#   scripts/release-apk.sh --publish   builds it, then uploads it as a release
set -euo pipefail
cd "$(dirname "$0")/.."
here="$PWD"

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit your changes first: the public APK is built from the last commit." >&2
  exit 1
fi
scripts/build-apk.sh --tools-only

copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
git clone -q "$here" "$copy/app"
cd "$copy/app"
if [ -n "$(find . -path ./.git -prune -o -name '*.local.*' -print)" ]; then
  echo "A private *.local.* file is part of the commit. Remove it first." >&2
  exit 1
fi
npm ci --no-audit --no-fund
ANDROID_TOOLS="$here/.android-tools" scripts/build-apk.sh
cp IronPulse.apk "$here/IronPulse-public.apk"
echo "Done: $here/IronPulse-public.apk"
[ "${1:-}" = "--publish" ] || exit 0

# The workflow release.yml turns this branch into a release and deletes the branch again.
origin="$(git -C "$here" remote get-url origin)"
if [ "$(git -C "$here" ls-remote "$origin" refs/heads/main | cut -f1)" != "$(git rev-parse HEAD)" ]; then
  echo "Push main first, so that the release points to published code." >&2
  exit 1
fi
version="$(sed -n 's/.*versionName "\(.*\)".*/\1/p' android/app/build.gradle)"
git config user.name "$(git -C "$here" config user.name)"
git config user.email "$(git -C "$here" config user.email)"
git add -f IronPulse.apk
git commit -q -m "IronPulse $version"
git push -q "$origin" HEAD:refs/heads/release-upload
echo "Uploaded. GitHub publishes version $version in about a minute."
