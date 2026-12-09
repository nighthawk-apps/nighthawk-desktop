#!/usr/bin/env bash
# Build the xmrig mining sidecars from source into src-tauri/binaries/.
#
# Nighthawk does not ship upstream xmrig release binaries. Those always donate
# at least 1% of hashing (kMinimumDonateLevel = 1), so the miner would open its
# own connection to the XMRig donation pool even though the app asks for
# donate-level 0. This script builds the pinned upstream release with donation
# compiled out, links libuv, hwloc and OpenSSL statically, and leaves out the
# GPU backends and the MSR driver the app never uses. Every sidecar runs on a
# stock system with nothing else installed.
#
# Usage:
#   scripts/build-xmrig.sh              # every sidecar this host can build
#   scripts/build-xmrig.sh <triple>...  # only these sidecars
#
# Triples:
#   aarch64-apple-darwin, x86_64-apple-darwin  built on macOS with Xcode clang
#   x86_64-unknown-linux-gnu                   built on Alpine x86_64 (musl, fully static)
#   x86_64-pc-windows-msvc                     built on Alpine with mingw-w64 (static .exe)
#
# On any host other than Alpine, the Linux and Windows sidecars are built in
# the pinned Alpine image with podman or docker.
#
# After a rebuild, put the new SHA-256 of each sidecar (and of the universal
# macOS lipo printed below) in XMRIG_SHA256_ALLOWLIST in
# src-tauri/src/commands/mining.rs.
set -euo pipefail

XMRIG_VERSION="6.27.0"
XMRIG_SHA256="4cf0895edae1e32042c8c0103c4a9d1fa3b3a0bf8a81ce7733ad6539514b48f0"
UV_VERSION="1.53.0"
UV_SHA256="cb0d6dd2128d5a95bd242c6cc982a24fe608fa93da57b6b4ec763b0018c53e64"
HWLOC_VERSION="2.15.0"
HWLOC_SHA256="f54bbdfc9f8015308c2e7bbab3e7789e47436a4a016689e5749a0c35d6877619"
OPENSSL_VERSION="3.5.9"
OPENSSL_SHA256="603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a"
ALPINE_IMAGE="docker.io/library/alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f"
# xmrig v6.27.0 tag date, so __DATE__ and archive timestamps do not change per build.
export SOURCE_DATE_EPOCH=1795402378
export MACOSX_DEPLOYMENT_TARGET="11.0"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$ROOT/src-tauri/binaries"
WORK="${XMRIG_BUILD_DIR:-$ROOT/.xmrig-build}"
CACHE="$WORK/downloads"
JOBS="$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu)"

die() {
  echo "error: $*" >&2
  exit 1
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

fetch() {
  local url="$1" name="$2" want="$3" out="$CACHE/$2"
  mkdir -p "$CACHE"
  if [[ ! -f "$out" || "$(sha256_of "$out")" != "$want" ]]; then
    curl -fsSL --retry 3 -o "$out.part" "$url"
    mv "$out.part" "$out"
  fi
  local got
  got="$(sha256_of "$out")"
  if [[ "$got" != "$want" ]]; then
    rm -f "$out"
    die "$name has SHA-256 $got, expected $want"
  fi
}

fetch_sources() {
  fetch "https://github.com/xmrig/xmrig/archive/refs/tags/v${XMRIG_VERSION}.tar.gz" \
    "xmrig-${XMRIG_VERSION}.tar.gz" "$XMRIG_SHA256"
  fetch "https://dist.libuv.org/dist/v${UV_VERSION}/libuv-v${UV_VERSION}.tar.gz" \
    "libuv-v${UV_VERSION}.tar.gz" "$UV_SHA256"
  fetch "https://download.open-mpi.org/release/hwloc/v${HWLOC_VERSION%.*}/hwloc-${HWLOC_VERSION}.tar.gz" \
    "hwloc-${HWLOC_VERSION}.tar.gz" "$HWLOC_SHA256"
  fetch "https://github.com/openssl/openssl/releases/download/openssl-${OPENSSL_VERSION}/openssl-${OPENSSL_VERSION}.tar.gz" \
    "openssl-${OPENSSL_VERSION}.tar.gz" "$OPENSSL_SHA256"
}

# Per-target toolchain settings, read by the build steps below.
setup_target() {
  TARGET="$1"
  EXE=""
  CC_BIN="cc"
  STRIP_BIN="strip"
  HOST_ARGS=()
  CMAKE_TARGET_ARGS=()
  XMRIG_ARGS=()
  OPENSSL_ARGS=()
  case "$TARGET" in
    aarch64-apple-darwin | x86_64-apple-darwin)
      [[ "$(uname -s)" == Darwin ]] || die "$TARGET builds on macOS only"
      local arch=arm64
      [[ "$TARGET" == x86_64-* ]] && arch=x86_64
      CC_BIN="clang -arch $arch"
      [[ "$arch" == "$(uname -m)" ]] || HOST_ARGS=(--host="$TARGET")
      CMAKE_TARGET_ARGS=(-DCMAKE_OSX_ARCHITECTURES="$arch")
      if [[ "$arch" == arm64 ]]; then
        OPENSSL_ARGS=(darwin64-arm64-cc)
      else
        OPENSSL_ARGS=(darwin64-x86_64-cc)
      fi
      ;;
    x86_64-unknown-linux-gnu)
      [[ -f /etc/alpine-release && "$(uname -m)" == x86_64 ]] ||
        die "$TARGET builds on Alpine x86_64 only (musl gives a fully static binary)"
      CC_BIN="gcc"
      XMRIG_ARGS=(-DBUILD_STATIC=ON)
      OPENSSL_ARGS=(linux-x86_64)
      ;;
    x86_64-pc-windows-msvc)
      [[ -f /etc/alpine-release ]] || die "$TARGET builds on Alpine only (mingw-w64 cross compiler)"
      EXE=".exe"
      CC_BIN="x86_64-w64-mingw32-gcc"
      STRIP_BIN="x86_64-w64-mingw32-strip"
      HOST_ARGS=(--host=x86_64-w64-mingw32)
      CMAKE_TARGET_ARGS=(
        -DCMAKE_SYSTEM_NAME=Windows
        -DCMAKE_SYSTEM_PROCESSOR=x86_64
        -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc
        -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++
        -DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres
        -DCMAKE_FIND_ROOT_PATH=/usr/x86_64-w64-mingw32
      )
      OPENSSL_ARGS=(mingw64 --cross-compile-prefix=x86_64-w64-mingw32-)
      ;;
    *)
      die "unknown target $TARGET"
      ;;
  esac
  SRC="$WORK/$TARGET/src"
  DEPS="$WORK/$TARGET/deps"
  # Build paths stay out of the binary, so the output does not depend on where WORK is.
  PREFIX_MAP="-ffile-prefix-map=$WORK/$TARGET=."
}

unpack() {
  rm -rf "${WORK:?}/${TARGET:?}"
  mkdir -p "$SRC" "$DEPS"
  local archive
  for archive in "xmrig-${XMRIG_VERSION}" "libuv-v${UV_VERSION}" "hwloc-${HWLOC_VERSION}" "openssl-${OPENSSL_VERSION}"; do
    tar -xzf "$CACHE/$archive.tar.gz" -C "$SRC"
  done
}

build_libuv() {
  cmake -S "$SRC/libuv-v${UV_VERSION}" -B "$SRC/libuv-build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$DEPS" \
    -DCMAKE_INSTALL_LIBDIR=lib \
    -DCMAKE_C_FLAGS="$PREFIX_MAP" \
    -DLIBUV_BUILD_SHARED=OFF \
    -DLIBUV_BUILD_TESTS=OFF \
    -DLIBUV_BUILD_BENCH=OFF \
    ${CMAKE_TARGET_ARGS[@]+"${CMAKE_TARGET_ARGS[@]}"}
  cmake --build "$SRC/libuv-build" -j "$JOBS"
  cmake --install "$SRC/libuv-build"
}

build_hwloc() {
  (
    cd "$SRC/hwloc-${HWLOC_VERSION}"
    CC="$CC_BIN" CFLAGS="-O2 $PREFIX_MAP" ./configure ${HOST_ARGS[@]+"${HOST_ARGS[@]}"} \
      --prefix="$DEPS" --libdir="$DEPS/lib" \
      --disable-shared --enable-static \
      --disable-io --disable-libudev --disable-libxml2 --disable-cairo --disable-readme
    make -j "$JOBS"
    make install
  )
}

# Same feature set as xmrig's scripts/build.openssl3.sh: TLS 1.2/1.3 for the pool only.
build_openssl() {
  (
    cd "$SRC/openssl-${OPENSSL_VERSION}"
    local cc="clang"
    [[ "$TARGET" == *-linux-* || "$TARGET" == *-windows-* ]] && cc="gcc"
    CC="$cc" ./Configure "${OPENSSL_ARGS[@]}" --prefix="$DEPS" --libdir=lib \
      no-shared no-module no-dso no-pinshared no-apps no-tests no-docs no-makedepend \
      no-legacy no-engine no-autoload-config no-ssl3 no-dtls no-srp no-comp no-quic \
      no-aria no-bf no-blake2 no-camellia no-cast no-des no-idea no-md4 no-mdc2 no-ocb no-rc2 no-rc4 \
      no-rmd160 no-seed no-siv no-sm2 no-sm3 no-sm4 no-whirlpool no-argon2 no-scrypt no-ec2m no-dsa \
      no-gost no-ml-dsa no-slh-dsa no-cms no-ts no-ct no-cmp no-srtp no-rfc3779 no-http no-ui-console \
      no-integrity-only-ciphers no-tls-deprecated-ec no-multiblock \
      -ffunction-sections -fdata-sections -O2 "$PREFIX_MAP"
    make -j "$JOBS" build_libs
    make install_dev
  )
}

# xmrig includes some Windows headers with MSVC capitalisation (<Windows.h>).
# mingw-w64 ships them in lower case, which only resolves on a case-insensitive
# file system, so give each one a forwarding header and print the shim dir.
mingw_case_shims() {
  local src="$1" inc="/usr/x86_64-w64-mingw32/include" shims="$WORK/$TARGET/case-shims" header lower
  mkdir -p "$shims"
  while read -r header; do
    lower="$(tr '[:upper:]' '[:lower:]' <<<"$header")"
    if [[ "$header" != "$lower" && ! -e "$inc/$header" && -e "$inc/$lower" ]]; then
      mkdir -p "$shims/$(dirname "$header")"
      printf '#include <%s>\n' "$lower" >"$shims/$header"
    fi
  done < <(grep -rhoE '#[[:space:]]*include[[:space:]]*<[A-Za-z0-9_/]+\.h>' "$src/src" | sed -E 's/.*<(.*)>/\1/' | sort -u)
  echo "$shims"
}

build_xmrig() {
  local src="$SRC/xmrig-${XMRIG_VERSION}"
  local donate="$src/src/donate.h"
  sed -i.orig \
    -e 's/kDefaultDonateLevel = 1;/kDefaultDonateLevel = 0;/' \
    -e 's/kMinimumDonateLevel = 1;/kMinimumDonateLevel = 0;/' \
    "$donate"
  if ! grep -q 'kDefaultDonateLevel = 0;' "$donate" || ! grep -q 'kMinimumDonateLevel = 0;' "$donate"; then
    die "could not turn off donation in $donate"
  fi

  local flags="$PREFIX_MAP"
  if [[ "$TARGET" == *-windows-* ]]; then
    flags+=" -I$(mingw_case_shims "$src")"
  fi

  cmake -S "$src" -B "$SRC/xmrig-build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_FLAGS="$flags" \
    -DCMAKE_CXX_FLAGS="$flags" \
    -DXMRIG_DEPS="$DEPS" \
    -DWITH_OPENCL=OFF \
    -DWITH_CUDA=OFF \
    -DWITH_MSR=OFF \
    ${CMAKE_TARGET_ARGS[@]+"${CMAKE_TARGET_ARGS[@]}"} \
    ${XMRIG_ARGS[@]+"${XMRIG_ARGS[@]}"}
  cmake --build "$SRC/xmrig-build" -j "$JOBS"

  OUT="$BIN/xmrig-$TARGET$EXE"
  mkdir -p "$BIN"
  cp -f "$SRC/xmrig-build/xmrig$EXE" "$OUT"
  $STRIP_BIN "$OUT"
  if [[ "$TARGET" == *-apple-darwin ]]; then
    # strip drops the linker's ad-hoc signature; Apple Silicon refuses unsigned code.
    codesign --force --sign - "$OUT"
  fi
  chmod +x "$OUT"
}

# The sidecar must not load anything that a stock install of its OS lacks.
check_linkage() {
  local libs bad=""
  case "$TARGET" in
    *-apple-darwin)
      libs="$(otool -L "$OUT" | tail -n +2 | awk '{print $1}')"
      bad="$(grep -Ev '^(/usr/lib/|/System/Library/)' <<<"$libs" || true)"
      ;;
    *-linux-*)
      bad="$(readelf -d "$OUT" | grep NEEDED || true)"
      ;;
    *-windows-*)
      libs="$(x86_64-w64-mingw32-objdump -p "$OUT" | awk '/DLL Name:/ {print tolower($3)}')"
      bad="$(grep -Ev '^(api-ms-win-.*|advapi32|bcrypt|crypt32|dbghelp|gdi32|iphlpapi|kernel32|msvcrt|ntdll|ole32|psapi|secur32|shell32|synchronization|user32|userenv|ws2_32)\.dll$' <<<"$libs" || true)"
      ;;
  esac
  [[ -z "$bad" ]] || die "$OUT links libraries a stock system does not have:"$'\n'"$bad"
}

# Run the sidecar where this host can, and confirm it reports donation off.
check_runs() {
  local runner=()
  case "$TARGET" in
    "$(uname -m | sed 's/arm64/aarch64/')-apple-darwin") ;;
    x86_64-apple-darwin)
      arch -x86_64 /usr/bin/true 2>/dev/null || return 0
      runner=(arch -x86_64)
      ;;
    x86_64-unknown-linux-gnu) ;;
    *) return 0 ;;
  esac
  local cfg="$WORK/$TARGET/check.json"
  cat >"$cfg" <<'JSON'
{"autosave": false, "donate-level": 0, "pools": [{"url": "127.0.0.1:1", "user": "x"}]}
JSON
  local summary
  summary="$(${runner[@]+"${runner[@]}"} "$OUT" --no-color --dry-run -c "$cfg" 2>&1)" || die "$OUT --dry-run failed:"$'\n'"$summary"
  grep -Eq "ABOUT +XMRig/${XMRIG_VERSION}" <<<"$summary" || die "$OUT is not XMRig ${XMRIG_VERSION}:"$'\n'"$summary"
  grep -Eq "DONATE +0%" <<<"$summary" || die "$OUT still donates:"$'\n'"$summary"
}

build_target() {
  setup_target "$1"
  echo "==> xmrig ${XMRIG_VERSION} for $TARGET"
  unpack
  build_libuv
  build_hwloc
  build_openssl
  build_xmrig
  check_linkage
  check_runs
  echo "==> $(sha256_of "$OUT")  ${OUT#"$ROOT"/}"
}

run_in_alpine() {
  local engine
  engine="$(command -v podman || command -v docker || true)"
  [[ -n "$engine" ]] || die "building $* needs Alpine Linux, podman or docker"
  "$engine" run --rm --platform "${XMRIG_CONTAINER_PLATFORM:-linux/amd64}" \
    -e XMRIG_HOST_UID="$(id -u)" -e XMRIG_HOST_GID="$(id -g)" \
    -v "$ROOT:/src" -w /src "$ALPINE_IMAGE" \
    sh -euc 'apk add --no-cache bash binutils build-base cmake curl linux-headers mingw-w64-gcc perl >/dev/null
             exec bash scripts/build-xmrig.sh "$@"' sh "$@"
}

main() {
  local targets=("$@")
  if [[ ${#targets[@]} -eq 0 ]]; then
    case "$(uname -s)" in
      Darwin) targets=(aarch64-apple-darwin x86_64-apple-darwin) ;;
      *) targets=(x86_64-unknown-linux-gnu x86_64-pc-windows-msvc) ;;
    esac
  fi

  local native=() alpine=() t
  for t in "${targets[@]}"; do
    case "$t" in
      *-linux-* | *-windows-*)
        if [[ -f /etc/alpine-release ]]; then native+=("$t"); else alpine+=("$t"); fi
        ;;
      *) native+=("$t") ;;
    esac
  done

  if [[ ${#native[@]} -gt 0 ]]; then
    fetch_sources
    for t in "${native[@]}"; do
      build_target "$t"
    done
  fi
  if [[ ${#alpine[@]} -gt 0 ]]; then
    run_in_alpine "${alpine[@]}"
  fi

  if [[ -n "${XMRIG_HOST_UID:-}" ]]; then
    chown -R "$XMRIG_HOST_UID:${XMRIG_HOST_GID:-$XMRIG_HOST_UID}" "$BIN" "$WORK"
  fi
  if [[ "$(uname -s)" == Darwin && -f "$BIN/xmrig-aarch64-apple-darwin" && -f "$BIN/xmrig-x86_64-apple-darwin" ]]; then
    local universal="$WORK/xmrig-universal-apple-darwin"
    # Same command and order as the macOS job in .github/workflows/release.yml.
    lipo -create "$BIN/xmrig-aarch64-apple-darwin" "$BIN/xmrig-x86_64-apple-darwin" -output "$universal"
    echo "==> $(sha256_of "$universal")  universal-apple-darwin (lipo, built in release.yml)"
  fi
}

main "$@"
