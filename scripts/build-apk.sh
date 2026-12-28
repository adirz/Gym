#!/usr/bin/env bash
# Builds IronPulse.apk, the Android app. The first run downloads Java and Google's Android
# build tools (about 1 GB) into .android-tools, and asks you to accept Google's license.
# The APK contains your own starting point (src/db/startingPoint.local.ts) if you have one;
# scripts/release-apk.sh builds the one to share.
set -euo pipefail
cd "$(dirname "$0")/.."
tools="${ANDROID_TOOLS:-$PWD/.android-tools}"
export JAVA_HOME="$tools/jdk" ANDROID_HOME="$tools/sdk"
mkdir -p "$tools"

if [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "Downloading Java 17…"
  mkdir -p "$tools/jdk.part"
  curl -fL --progress-bar https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse |
    tar -xz -C "$tools/jdk.part" --strip-components=1
  mv "$tools/jdk.part" "$JAVA_HOME"
fi

sdkmanager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [ ! -x "$sdkmanager" ]; then
  echo "Downloading the Android tools…"
  curl -fL --progress-bar -o "$tools/cmdline-tools.zip" \
    https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
  mkdir -p "$ANDROID_HOME/cmdline-tools/unpacked"
  unzip -q -o "$tools/cmdline-tools.zip" -d "$ANDROID_HOME/cmdline-tools/unpacked"
  mv "$ANDROID_HOME/cmdline-tools/unpacked/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi
if [ ! -d "$ANDROID_HOME/platforms/android-34" ] || [ ! -d "$ANDROID_HOME/build-tools/34.0.0" ]; then
  "$sdkmanager" "platform-tools" "platforms;android-34" "build-tools;34.0.0"
fi

if [ "${1:-}" = "--tools-only" ]; then exit; fi

npm run build
npx cap sync android
(cd android && ./gradlew --console=plain assembleRelease)
cp android/app/build/outputs/apk/release/app-release.apk IronPulse.apk
echo "Done: $PWD/IronPulse.apk"
