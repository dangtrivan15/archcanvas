#!/usr/bin/env bash
# Package smoke test: installs the packed @archcanvas/react tarball into a scratch host and checks what a host would
# meet. With no argument it builds and packs the package first; with one it tests that tarball (release.sh passes the
# one it is about to ship). Needs the npm cache (and network on a cold cache): the scratch host runs `npm ci`, then npm installs the tarball offline.
#
# Usage: bash test/package/smoke.sh [tarball]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo; echo "== $*"; }

# The scratch host's registry dependencies are pinned in test/package/host/package.json and locked in its
# package-lock.json, and are installed with `npm ci --ignore-scripts`: nothing new is resolved and no install script
# runs. npm then installs the tarball from disk (--offline, --no-save, --legacy-peer-deps, --ignore-scripts). When a pin moves, edit package.json and run
#   npm install --package-lock-only --ignore-scripts --prefix test/package/host
# (newest vite 6.3.x; the newest @vitejs/plugin-react whose peer range includes Vite 6; the newest @types 19.2.x).
# release.sh runs this on the release machine, so the host never sees a forge token.
unset GH_TOKEN GITHUB_TOKEN

# ─── 1. Tarball ──────────────────────────────────────────────────────────
if [[ $# -ge 1 ]]; then
  TARBALL="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
  [[ -f "$TARBALL" ]] || fail "tarball not found: $1"
else
  step "Build and pack the package (with a canary env value that must not reach the bundle)"
  CANARY="canary$(node -p "require('node:crypto').randomBytes(8).toString('hex')")"
  (cd "$REPO_ROOT" \
    && VITE_ARCHCANVAS_CANARY="$CANARY" VITE_KEYCLOAK_URL="https://$CANARY.invalid" npm run build:lib)
  if grep -rF "$CANARY" "$REPO_ROOT/dist-lib" >/dev/null; then
    grep -rlF "$CANARY" "$REPO_ROOT/dist-lib" >&2
    fail "an env value reached the public bundle (see the files above)"
  fi
  mkdir -p "$TMP/pack"
  (cd "$REPO_ROOT" && npm pack ./dist-lib --pack-destination "$TMP/pack" >/dev/null)
  TARBALL="$(ls "$TMP"/pack/*.tgz)"
fi
echo "tarball: $TARBALL"

# ─── 2. Contents ─────────────────────────────────────────────────────────
step "Tarball contents"
FIXED=$'package/ArchCanvas.d.ts\npackage/LICENSE\npackage/LICENSE-AGPL\npackage/README.md\npackage/contract.d.ts\npackage/index.d.ts\npackage/index.js\npackage/package.json'
LISTED="$(tar -tzf "$TARBALL" | LC_ALL=C sort)"
STRAY="$(echo "$LISTED" | grep -vxF -f <(echo "$FIXED") | grep -Ev '^package/chunks/[^/]+\.js$' || true)"
[[ -z "$STRAY" ]] || fail "unexpected files in the tarball:
$STRAY"
MISSING="$(echo "$FIXED" | grep -vxF -f <(echo "$LISTED") || true)"
[[ -z "$MISSING" ]] || fail "missing from the tarball:
$MISSING"
echo "$LISTED" | grep -Eq '^package/chunks/[^/]+\.js$' || fail "the tarball has no chunks/*.js"

mkdir -p "$TMP/unpacked"
tar -xzf "$TARBALL" -C "$TMP/unpacked"
for needle in "$REPO_ROOT" "$HOME"; do
  if grep -rF -- "$needle" "$TMP/unpacked" >/dev/null; then
    grep -rlF -- "$needle" "$TMP/unpacked" >&2
    fail "the tarball carries a path from this machine: $needle"
  fi
done
if grep -rlF 'process.env.NODE_ENV' "$TMP/unpacked" --include='*.js' >&2; then
  fail "process.env.NODE_ENV remains in the bundle (see the files above); a host without that define would throw on import"
fi
echo "ok: exactly the expected files, no machine path, no process.env.NODE_ENV"

# ─── 3. Host ─────────────────────────────────────────────────────────────
step "Scratch host"
HOST="$TMP/host"
mkdir -p "$HOST"
cp "$REPO_ROOT"/test/package/host/* "$HOST/"

# ─── 4. Checks in the host ───────────────────────────────────────────────
cd "$HOST"
step "npm ci (locked, no install scripts), then npm installs the tarball (offline, no save)"
npm ci --ignore-scripts --no-audit --no-fund
# --legacy-peer-deps: --offline gives npm no registry metadata to check the peers against, and npm 10 then fails
# the peer range with ERESOLVE on a cold cache (npm 11 doesn't). The peers are installed above and proven by tsc and vite.
npm install --no-save --offline --legacy-peer-deps --ignore-scripts --no-audit --no-fund "$TARBALL"
[[ -f node_modules/@archcanvas/react/package.json ]] || fail "npm did not install @archcanvas/react into the host"

step "tsc, moduleResolution bundler (skipLibCheck false)"
npx tsc -p tsconfig.json || fail "the host does not typecheck under moduleResolution bundler"

step "tsc, moduleResolution nodenext (skipLibCheck false)"
npx tsc -p tsconfig.nodenext.json || fail "the host does not typecheck under moduleResolution nodenext"

step "import in plain Node (no DOM): nothing may run on import"
node --input-type=module -e "await import('@archcanvas/react')" \
  || fail "importing the package in Node threw"

step "vite optimize (the dev server's esbuild pre-bundle)"
npx vite optimize --force
ls node_modules/.vite/deps | grep -q archcanvas_react \
  || fail "vite optimize produced no archcanvas_react file in node_modules/.vite/deps"

step "vite build"
npx vite build
FONTS="$(cat dist/assets/*.js | grep -o 'data:font/woff2;base64' | wc -l | tr -d ' ')"
[[ "$FONTS" -ge 3 ]] || fail "the host build holds $FONTS inlined woff2 fonts, expected at least 3"
echo "ok: $FONTS inlined woff2 fonts in the host build"

step "vite build, every dependency in one vendor chunk (no chunk may be reachable only by a dynamic import)"
npx vite build -c vite.config.vendor.ts
node --input-type=module -e "
import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('dist-vendor/.vite/manifest.json', 'utf8'));
const reached = new Set();
const visit = (key) => {
  if (reached.has(key) || !manifest[key]) return;
  reached.add(key);
  (manifest[key].imports ?? []).forEach(visit);
};
Object.keys(manifest).filter((key) => manifest[key].isEntry).forEach(visit);
const lazy = Object.entries(manifest)
  .filter(([key, chunk]) => chunk.file.endsWith('.js') && !reached.has(key))
  .map(([, chunk]) => chunk.file);
if (lazy.length > 0) {
  console.error('chunks not reached from the entry by static imports:\n' + lazy.join('\n'));
  process.exit(1);
}
console.log('ok: every chunk is reached from the entry');
" || fail "the package has a lazy chunk a bundle-everything host cannot place (see the chunks above)"

# ─── 5. Sizes, for the release recap ─────────────────────────────────────
step "Sizes"
JS_BYTES="$(cat "$TMP"/unpacked/package/index.js "$TMP"/unpacked/package/chunks/*.js | wc -c | tr -d ' ')"
GZ_BYTES="$(cat "$TMP"/unpacked/package/index.js "$TMP"/unpacked/package/chunks/*.js | gzip -9 | wc -c | tr -d ' ')"
TGZ_BYTES="$(wc -c < "$TARBALL" | tr -d ' ')"
echo "tarball:            $TGZ_BYTES bytes"
echo "unpacked JS:        $JS_BYTES bytes"
echo "unpacked JS gzip:   $GZ_BYTES bytes"
echo
echo "package smoke test passed"
