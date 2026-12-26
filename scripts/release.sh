#!/usr/bin/env bash
set -euo pipefail

# ─── ArchCanvas Release Script ─────────────────────────────────────────
# Bumps the version, builds the CLI binaries and the @archcanvas/react package
# tarball, and publishes them to GitHub Releases (plus the carried desktop
# updater manifest, see LAST_DESKTOP_RELEASE).
# Usable both locally and from CI.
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
REQUIRED_CMDS=(node npm gh bun)

for cmd in "${REQUIRED_CMDS[@]}"; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "Error: $cmd not found on PATH"
    exit 1
  fi
done

# Installed desktop apps poll releases/latest/download/latest.json. The desktop
# app is retired, so every new release carries the latest.json of this last
# desktop release: an app still below it updates once to that build, which
# tells the user where ArchCanvas went. Its URLs are versioned, so they stay
# valid. Bump this only if the last desktop release is itself replaced.
LAST_DESKTOP_RELEASE=v0.24.0

# The release rewrites these files: a dry run reverts them (discarding any
# edits) and a real run commits them into the bump commit.
VERSION_FILES=(package.json package-lock.json)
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

# ─── Sync version ──────────────────────────────────────────────────────
# Updates package.json and package-lock.json together.
npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null
echo "Synced version to $VERSION in ${VERSION_FILES[*]}"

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

RELEASE_DIR="release"
rm -rf "$RELEASE_DIR"
mkdir -p "$RELEASE_DIR"

CLI_BINARIES=(archcanvas-darwin-arm64 archcanvas-darwin-x64 archcanvas-linux-x64 archcanvas-linux-arm64)
for bin in "${CLI_BINARIES[@]}"; do
  cp "dist-cli/$bin" "$RELEASE_DIR/$bin"
done

# The @archcanvas/react package: packed into the release directory beside the
# binaries, before the bump commit and the tag.
echo "Building the @archcanvas/react package..."
npm run build:lib
npm pack ./dist-lib --pack-destination "$RELEASE_DIR"
PACKAGE_TARBALL="archcanvas-react-$VERSION.tgz"
[[ -f "$RELEASE_DIR/$PACKAGE_TARBALL" ]] || {
  echo "Error: $RELEASE_DIR/$PACKAGE_TARBALL was not produced"
  exit 1
}

# Every artifact is checksummed before the smoke test runs, and the sums are kept in
# this shell's memory (no SHA256SUMS file exists yet), so nothing the smoke test runs
# can rewrite them. The smoke test installs third-party packages (locked, no install
# scripts) and runs on a copy of the tarball. Afterwards the artifacts must still
# match, and only then is the published SHA256SUMS written from the saved sums.
artifact_sums() { (cd "$RELEASE_DIR" && shasum -a 256 archcanvas-*); }
EXPECTED_SUMS="$(artifact_sums)"
SMOKE_DIR="$(mktemp -d)"
cp "$RELEASE_DIR/$PACKAGE_TARBALL" "$SMOKE_DIR/$PACKAGE_TARBALL"
bash test/package/smoke.sh "$SMOKE_DIR/$PACKAGE_TARBALL"
rm -rf "$SMOKE_DIR"
[[ "$(artifact_sums)" == "$EXPECTED_SUMS" ]] || {
  echo "Error: a release artifact changed while the package smoke test ran"
  exit 1
}
printf '%s\n' "$EXPECTED_SUMS" > "$RELEASE_DIR/SHA256SUMS"

# ─── Commit version bump ─────────────────────────────────────────────
# Skipped in dry-run mode — file changes are reverted at the end instead.
if ! $DRY_RUN; then
  git add "${VERSION_FILES[@]}"
  if ! git diff --cached --quiet; then
    git commit -m "chore: bump version to $VERSION"
  else
    echo "Version already at $VERSION, skipping commit"
  fi
fi

# ─── Carry the desktop updater manifest ─────────────────────────────────
if $DRY_RUN; then
  echo ""
  echo "Would download latest.json from $LAST_DESKTOP_RELEASE (skipped in dry run)"
else
  echo ""
  echo "Downloading latest.json from $LAST_DESKTOP_RELEASE..."
  gh release download "$LAST_DESKTOP_RELEASE" --repo dangtrivan15/archcanvas \
    --pattern latest.json --dir "$RELEASE_DIR"
fi

# ─── Publish ────────────────────────────────────────────────────────────
if $DRY_RUN; then
  echo ""
  echo "═══ DRY RUN — skipping publish ═══"
  echo "Would create tag: $TAG"
  echo "Would upload:"
  ls -lh "$RELEASE_DIR"
  echo "  latest.json (from $LAST_DESKTOP_RELEASE)"

  # Revert version changes so dry-run leaves the repo clean
  echo ""
  echo "Reverting version changes..."
  git checkout -- "${VERSION_FILES[@]}"
  exit 0
fi

echo ""
echo "═══ Publishing $TAG ═══"

[[ "$(artifact_sums)" == "$EXPECTED_SUMS" ]] || {
  echo "Error: a release artifact changed before the publish; nothing was pushed"
  exit 1
}

git push origin HEAD
git tag "$TAG"
git push origin "$TAG"

# Re-verify the artifacts right before the upload: nothing may have changed since the post-smoke check.
[[ "$(artifact_sums)" == "$EXPECTED_SUMS" ]] || {
  echo "Error: a release artifact changed before the upload; nothing was published"
  exit 1
}

gh release create "$TAG" \
  --title "ArchCanvas $VERSION" \
  --generate-notes \
  "$RELEASE_DIR/latest.json" \
  "$RELEASE_DIR"/archcanvas-darwin-arm64 \
  "$RELEASE_DIR"/archcanvas-darwin-x64 \
  "$RELEASE_DIR"/archcanvas-linux-x64 \
  "$RELEASE_DIR"/archcanvas-linux-arm64 \
  "$RELEASE_DIR/$PACKAGE_TARBALL" \
  "$RELEASE_DIR"/SHA256SUMS

# ─── Check the release URL serves the tarball ───────────────────────────
# Downloads only (nothing is installed or run). The release has already shipped, so
# a failure only warns.
PACKAGE_URL="https://github.com/dangtrivan15/archcanvas/releases/download/$TAG/$PACKAGE_TARBALL"
PACKAGE_SHA256="$(awk -v f="$PACKAGE_TARBALL" '$2 == f {print $1}' <<< "$EXPECTED_SUMS")"
PACKAGE_CHECK_DIR="$(mktemp -d)"
if curl -fsSL -o "$PACKAGE_CHECK_DIR/$PACKAGE_TARBALL" "$PACKAGE_URL" \
    && [[ "$(shasum -a 256 "$PACKAGE_CHECK_DIR/$PACKAGE_TARBALL" | cut -d' ' -f1)" == "$PACKAGE_SHA256" ]]; then
  echo "The release URL serves the tarball: $PACKAGE_URL"
else
  echo "Warning: the release URL did not serve the tarball that shipped: $PACKAGE_URL"
fi
rm -rf "$PACKAGE_CHECK_DIR"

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
