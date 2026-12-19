#!/usr/bin/env bash
set -euo pipefail

# ─── Visual tests against the Linux baselines ──────────────────────────
# CI compares screenshots with the committed `*-linux.png` baselines, in the
# Playwright image on linux/amd64. This runs the same suite in the same image,
# from a copy of the working tree, so it never touches the host's node_modules
# (built for the host) or dist.
#
#   npm run test:visual-linux           compare, as CI does
#   npm run test:visual-linux-update    re-render the baselines that fail
#   ... -- --all                        re-render every baseline (implies --update)
#
# Re-rendered baselines are copied back into test/visual/*-snapshots/ only when
# their bytes changed. --update rewrites only the baselines that fail; --all also
# rewrites ones a pixel or two of rendering noise apart, so review its list.
# On an arm64 machine Docker emulates amd64 (slow, but the renders match CI's;
# an arm64 render can differ by a few pixels).
# ────────────────────────────────────────────────────────────────────────

MODE=compare
ALL=false
for arg in "$@"; do
  case "$arg" in
    --update) [ "$MODE" = compare ] && MODE=changed ;;
    --all) ALL=true ;;
    *) echo "Usage: $0 [--update] [--all]"; exit 1 ;;
  esac
done
$ALL && MODE=all

command -v docker >/dev/null || { echo "Error: docker not found on PATH"; exit 1; }

REPO=$(git rev-parse --show-toplevel)
# The image must match Playwright exactly, as in .github/workflows/ci.yml: the version the
# lockfile pins, which is what `npm ci` installs in the container.
PW_VERSION=$(cd "$REPO" && node -p "require('./package-lock.json').packages['node_modules/@playwright/test'].version")
IMAGE="mcr.microsoft.com/playwright:v${PW_VERSION}-noble"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT" || true' EXIT

case "$MODE" in
  compare) UPDATE="" ;;
  changed) UPDATE="--update-snapshots=changed" ;;
  all) UPDATE="--update-snapshots=all" ;;
esac

echo "Running the visual suite in $IMAGE (linux/amd64)..."
STATUS=0
docker run --rm --platform linux/amd64 --ipc=host -e CI=1 -e UPDATE="$UPDATE" \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  -v "$REPO":/src:ro -v "$OUT":/out \
  "$IMAGE" bash -c '
    set -euo pipefail
    mkdir /work
    cd /src
    tar --exclude=./node_modules --exclude=./dist --exclude=./dist-cli --exclude=./release \
      --exclude=./test-results --exclude=./playwright-report --exclude=./.git --exclude=./.superpowers -cf - . | (cd /work && tar xf -)
    cd /work
    npm ci --no-audit --no-fund --loglevel=error
    status=0
    npx playwright test --config playwright.config.visual.ts --reporter=line $UPDATE || status=$?
    if [ -n "$UPDATE" ]; then
      for f in test/visual/*-snapshots/*-linux.png; do
        if ! cmp -s "$f" "/src/$f"; then mkdir -p "/out/$(dirname "$f")"; cp "$f" "/out/$f"; fi
      done
    fi
    # The container runs as root: hand what it wrote back to the host user (Docker on Linux
    # keeps root ownership, and the host could not clean it up).
    chown -R "$HOST_UID:$HOST_GID" /out
    exit $status
  ' || STATUS=$?

if [ "$MODE" != compare ]; then
  CHANGED=$(cd "$OUT" && find . -name '*-linux.png' | sed 's|^\./||' | sort)
  if [ -z "$CHANGED" ]; then
    echo "No Linux baseline changed."
  else
    echo "Re-rendered Linux baselines:"
    while IFS= read -r f; do
      mkdir -p "$(dirname "$REPO/$f")"
      cp "$OUT/$f" "$REPO/$f"
      echo "  $f"
    done <<< "$CHANGED"
  fi
fi
exit "$STATUS"
