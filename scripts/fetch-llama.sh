#!/usr/bin/env bash
# Downloads a pinned prebuilt llama.cpp (llama-server + libs) into vendor/llama/.
# The app bundles this directory and spawns llama-server from it.
#
# Usage: scripts/fetch-llama.sh [cuda|vulkan|cpu]   (default: cuda)
#   LLAMA_TAG=b12835 overrides the pinned build.
set -euo pipefail

BACKEND="${1:-cuda}"
TAG="${LLAMA_TAG:-b12835}"
CUDA_VER="13.5"
BASE="https://github.com/ggml-org/llama.cpp/releases/download/${TAG}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${ROOT}/vendor/llama"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

case "$BACKEND" in
  cuda)   ASSETS=("llama-${TAG}-bin-ubuntu-cuda-${CUDA_VER}-x64.tar.gz"
                  "cudart-llama-${TAG}-bin-ubuntu-cuda-${CUDA_VER}-x64.tar.gz") ;;
  vulkan) ASSETS=("llama-${TAG}-bin-ubuntu-vulkan-x64.tar.gz") ;;
  cpu)    ASSETS=("llama-${TAG}-bin-ubuntu-x64.tar.gz") ;;
  *) echo "unknown backend: $BACKEND" >&2; exit 1 ;;
esac

rm -rf "$DEST"; mkdir -p "$DEST" "$TMP/x"
for a in "${ASSETS[@]}"; do
  echo "downloading $a"
  curl -fL --retry 3 -o "$TMP/$a" "$BASE/$a"
  tar -xzf "$TMP/$a" -C "$TMP/x"
done

# Flatten: copy every file (binaries + .so) into vendor/llama/.
find "$TMP/x" \( -type f -o -type l \) -exec cp -P {} "$DEST/" \;
test -x "$DEST/llama-server" || { echo "llama-server not found in archive" >&2; exit 1; }
printf '%s\n%s\n' "$TAG" "$BACKEND" > "$DEST/VERSION"
echo "installed llama.cpp $TAG ($BACKEND) -> $DEST"
LD_LIBRARY_PATH="$DEST" "$DEST/llama-server" --version 2>&1 | head -3 || true
