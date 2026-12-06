#!/usr/bin/env bash
set -euo pipefail

# ─── ArchCanvas Release Script ─────────────────────────────────────────
# Builds both architectures, signs updater bundles, and publishes to
# GitHub Releases. Usable both locally and from CI.
#
# Usage: ./scripts/release.sh [--dry-run] <patch|minor|major>
# ────────────────────────────────────────────────────────────────────────

DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
  shift
fi

BUMP_TYPE="${1:?Usage: ./scripts/release.sh [--dry-run] <patch|minor|major>}"

# ─── Validate bump type ────────────────────────────────────────────────
case "$BUMP_TYPE" in
  patch|minor|major) ;;
  *) echo "Error: bump type must be patch, minor, or major"; exit 1 ;;
esac

# ─── Validate prerequisites ────────────────────────────────────────────
SIGNING_KEY_PATH="$HOME/.archcanvas/updater-private-key"
REQUIRED_CMDS=(rustc node npm gh npx bun)

for cmd in "${REQUIRED_CMDS[@]}"; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "Error: $cmd not found on PATH"
    exit 1
  fi
done

if [[ ! -f "$SIGNING_KEY_PATH" ]]; then
  echo "Error: signing key not found at $SIGNING_KEY_PATH"
  echo "Generate one with: npx tauri signer generate -w $SIGNING_KEY_PATH"
  exit 1
fi

for target in aarch64-apple-darwin x86_64-apple-darwin; do
  if ! rustup target list --installed | grep -q "$target"; then
    echo "Error: Rust target $target not installed. Run: rustup target add $target"
    exit 1
  fi
done

# The release rewrites these files: a dry run reverts them (discarding any
# edits) and a real run commits them into the bump commit.
VERSION_FILES=(package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock)
git diff --quiet HEAD -- "${VERSION_FILES[@]}" || {
  echo "Error: commit or discard changes to ${VERSION_FILES[*]} first (the release rewrites them)"
  exit 1
}

# ─── Calculate version ─────────────────────────────────────────────────
LATEST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "v0.0.0")
CURRENT="${LATEST_TAG#v}"
IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT"

case "$BUMP_TYPE" in
  major) MAJOR=$((MAJOR + 1)); MINOR=0; PATCH=0 ;;
  minor) MINOR=$((MINOR + 1)); PATCH=0 ;;
  patch) PATCH=$((PATCH + 1)) ;;
esac

VERSION="${MAJOR}.${MINOR}.${PATCH}"
TAG="v${VERSION}"
echo "Bumping $BUMP_TYPE: $CURRENT → $VERSION"

# ─── Sync versions in config files ─────────────────────────────────────
node -e "
  const fs = require('fs');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  pkg.version = '$VERSION';
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
"
node -e "
  const fs = require('fs');
  const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  conf.version = '$VERSION';
  fs.writeFileSync('src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');
"
sed -i '' "s/^version = \".*\"/version = \"$VERSION\"/" src-tauri/Cargo.toml
echo "Synced version to $VERSION in package.json, tauri.conf.json, and Cargo.toml"

# ─── Build frontend (shared) ───────────────────────────────────────────
echo "Building frontend..."
npm run build

# ─── Build CLI binaries (fail before anything ships) ───────────────────
# bun downloads each --target runtime on first use, so the first release on a
# fresh machine needs network access. Binaries follow the installed bun version.
echo "Smoke-testing the CLI binary..."
npm run test:cli-binary
echo "Building CLI binaries..."
npm run build:cli:all

# ─── Build per-architecture ─────────────────────────────────────────────
export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
TAURI_SIGNING_PRIVATE_KEY=$(cat "$SIGNING_KEY_PATH")

TARGETS=(aarch64-apple-darwin x86_64-apple-darwin)
ARTIFACT_PREFIXES=(ArchCanvas-aarch64 ArchCanvas-x64)

RELEASE_DIR="release"
rm -rf "$RELEASE_DIR"
mkdir -p "$RELEASE_DIR"

CLI_BINARIES=(archcanvas-darwin-arm64 archcanvas-darwin-x64 archcanvas-linux-x64 archcanvas-linux-arm64)
for bin in "${CLI_BINARIES[@]}"; do
  cp "dist-cli/$bin" "$RELEASE_DIR/$bin"
done
(cd "$RELEASE_DIR" && shasum -a 256 archcanvas-* > SHA256SUMS)

for i in 0 1; do
  RUST_TARGET="${TARGETS[$i]}"
  PREFIX="${ARTIFACT_PREFIXES[$i]}"

  echo ""
  echo "═══ Building for $RUST_TARGET ═══"

  # Build Tauri app (frontend already built — disable beforeBuildCommand)
  # Use --bundles app only; DMG is created manually below to avoid
  # AppleScript/Finder automation that fails without macOS Automation permission.
  echo "Building Tauri app..."
  npx tauri build --target "$RUST_TARGET" --bundles app \
    --config '{"build":{"beforeBuildCommand":""}}'

  # Collect updater artifacts
  MACOS_DIR="src-tauri/target/${RUST_TARGET}/release/bundle/macos"
  cp "$MACOS_DIR"/*.app.tar.gz "$RELEASE_DIR/${PREFIX}.app.tar.gz"
  cp "$MACOS_DIR"/*.app.tar.gz.sig "$RELEASE_DIR/${PREFIX}.app.tar.gz.sig"

  # Create DMG manually (no AppleScript — works headless and in CI)
  echo "Creating DMG..."
  DMG_STAGING=$(mktemp -d)
  cp -R "$MACOS_DIR/ArchCanvas.app" "$DMG_STAGING/"
  ln -s /Applications "$DMG_STAGING/Applications"
  hdiutil create -volname "ArchCanvas" -srcfolder "$DMG_STAGING" \
    -ov -format UDZO "$RELEASE_DIR/${PREFIX}.dmg"
  rm -rf "$DMG_STAGING"

  echo "Artifacts collected: ${PREFIX}.dmg, ${PREFIX}.app.tar.gz, ${PREFIX}.app.tar.gz.sig"
done

# ─── Commit version bump ─────────────────────────────────────────────
# Committed after build so Cargo.lock (updated by cargo build) is included.
# Skipped in dry-run mode — file changes are reverted at the end instead.
if ! $DRY_RUN; then
  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
  if ! git diff --cached --quiet; then
    git commit -m "chore: bump version to $VERSION"
  else
    echo "Version already at $VERSION, skipping commit"
  fi
fi

# ─── Generate latest.json ──────────────────────────────────────────────
echo ""
echo "Generating latest.json..."

SIG_AARCH64=$(cat "$RELEASE_DIR/ArchCanvas-aarch64.app.tar.gz.sig")
SIG_X64=$(cat "$RELEASE_DIR/ArchCanvas-x64.app.tar.gz.sig")
PUB_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

cat > "$RELEASE_DIR/latest.json" <<MANIFEST
{
  "version": "${VERSION}",
  "notes": "ArchCanvas v${VERSION}",
  "pub_date": "${PUB_DATE}",
  "platforms": {
    "darwin-aarch64": {
      "url": "https://github.com/dangtrivan15/archcanvas/releases/download/${TAG}/${ARTIFACT_PREFIXES[0]}.app.tar.gz",
      "signature": "${SIG_AARCH64}"
    },
    "darwin-x86_64": {
      "url": "https://github.com/dangtrivan15/archcanvas/releases/download/${TAG}/${ARTIFACT_PREFIXES[1]}.app.tar.gz",
      "signature": "${SIG_X64}"
    }
  }
}
MANIFEST

echo "latest.json generated"

# ─── Publish ────────────────────────────────────────────────────────────
if $DRY_RUN; then
  echo ""
  echo "═══ DRY RUN — skipping publish ═══"
  echo "Would create tag: $TAG"
  echo "Would upload:"
  ls -lh "$RELEASE_DIR"
  echo ""
  echo "latest.json contents:"
  cat "$RELEASE_DIR/latest.json"

  # Revert version changes so dry-run leaves the repo clean
  echo ""
  echo "Reverting version changes..."
  git checkout -- package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
  exit 0
fi

echo ""
echo "═══ Publishing $TAG ═══"

git push origin HEAD
git tag "$TAG"
git push origin "$TAG"

gh release create "$TAG" \
  --title "ArchCanvas $VERSION" \
  --generate-notes \
  "$RELEASE_DIR/ArchCanvas-aarch64.dmg" \
  "$RELEASE_DIR/ArchCanvas-x64.dmg" \
  "$RELEASE_DIR/ArchCanvas-aarch64.app.tar.gz" \
  "$RELEASE_DIR/ArchCanvas-x64.app.tar.gz" \
  "$RELEASE_DIR/ArchCanvas-aarch64.app.tar.gz.sig" \
  "$RELEASE_DIR/ArchCanvas-x64.app.tar.gz.sig" \
  "$RELEASE_DIR/latest.json" \
  "$RELEASE_DIR"/archcanvas-darwin-arm64 \
  "$RELEASE_DIR"/archcanvas-darwin-x64 \
  "$RELEASE_DIR"/archcanvas-linux-x64 \
  "$RELEASE_DIR"/archcanvas-linux-arm64 \
  "$RELEASE_DIR"/SHA256SUMS

# ─── Trigger the Homebrew tap ───────────────────────────────────────────
# The tap's schedule is disabled after 60 idle days and its main only accepts
# pushes from its own App, so trigger its updater workflow here. The release
# has already shipped, so a failure only warns.
TAP_REPO="dangtrivan15/homebrew-tap"
if ! { gh workflow enable check-releases.yml -R "$TAP_REPO" \
    && gh workflow run check-releases.yml -R "$TAP_REPO"; }; then
  echo "Warning: could not trigger the Homebrew tap updater. Run manually:"
  echo "  gh workflow enable check-releases.yml -R $TAP_REPO"
  echo "  gh workflow run check-releases.yml -R $TAP_REPO"
fi

echo ""
echo "Release $TAG published successfully!"
echo "https://github.com/dangtrivan15/archcanvas/releases/tag/$TAG"
