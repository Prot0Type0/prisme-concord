#!/usr/bin/env bash
set -euo pipefail

SKIP_TSNET=0
ONLY_TSNET=0
for arg in "$@"; do
  case "$arg" in
    --skip-tsnet) SKIP_TSNET=1 ;;
    --only-tsnet) ONLY_TSNET=1 ;;
    *) echo "Unknown option: $arg (expected --skip-tsnet or --only-tsnet)" >&2; exit 2 ;;
  esac
done
if [ "$SKIP_TSNET" -eq 1 ] && [ "$ONLY_TSNET" -eq 1 ]; then
  echo "Cannot combine --skip-tsnet and --only-tsnet" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONCORD_DIR="$REPO_ROOT/third_party/concord"
NDK_VERSION="${NDK_VERSION:-28.2.13676358}"
API="${ANDROID_API:-24}"
TARGET="${RUST_TARGET:-aarch64-linux-android}"
CLANG_PREFIX="${CLANG_PREFIX:-aarch64-linux-android}"
ABI="${ANDROID_ABI:-arm64-v8a}"

NDK="${ANDROID_NDK_ROOT:-${ANDROID_SDK_ROOT:?Set ANDROID_SDK_ROOT}/ndk/$NDK_VERSION}"
HOST_PREBUILT="$(ls -d "$NDK"/toolchains/llvm/prebuilt/*/ | head -n 1)"
CLANG="${HOST_PREBUILT}bin/${CLANG_PREFIX}${API}-clang"
LLVM_READELF="${HOST_PREBUILT}bin/llvm-readelf"
LLVM_NM="${HOST_PREBUILT}bin/llvm-nm"
OUT_DIR="$REPO_ROOT/android/app/src/main/jniLibs/$ABI"
mkdir -p "$OUT_DIR"

verify_elf_16kb() {
  local so_path="$1"
  if [ "$ABI" != "arm64-v8a" ] && [ "$ABI" != "x86_64" ]; then
    return 0
  fi
  local loads
  loads="$("$LLVM_READELF" -l "$so_path" | grep -E '^[[:space:]]*LOAD[[:space:]]+')"
  if [ -z "$loads" ]; then
    echo "No PT_LOAD segments found in $so_path" >&2
    exit 1
  fi
  if echo "$loads" | grep -vE '0x4000[[:space:]]*$' >/dev/null; then
    echo "ELF 16 KB alignment check failed for $so_path:" >&2
    echo "$loads" >&2
    exit 1
  fi
}

verify_symbols() {
  local so_path="$1"
  shift
  local exports
  exports="$("$LLVM_NM" -D --defined-only "$so_path")"
  for sym in "$@"; do
    echo "$exports" | grep -E "[[:space:]]T[[:space:]]+${sym}$" >/dev/null || {
      echo "Missing required symbol in $so_path: $sym" >&2
      exit 1
    }
  done
}

TOOLCHAIN_FILE=""
cleanup() {
  if [ -n "$TOOLCHAIN_FILE" ]; then
    rm -f "$TOOLCHAIN_FILE"
  fi
  git -C "$CONCORD_DIR" checkout -- assets/ca-certificates.crt >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ "$ONLY_TSNET" -eq 0 ]; then
  CA_BUNDLE="cacert-2026-09-25.pem"
  CA_SHA256="a41b5d356aea97a529fe27e0f7316d2f9d946d75927476cf9cf1b90637d00505"
  CA_DEST="$CONCORD_DIR/assets/ca-certificates.crt"

  mkdir -p "$CONCORD_DIR/assets"
  if [ ! -f "$CA_DEST" ] || ! echo "$CA_SHA256  $CA_DEST" | sha256sum -c - >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$CA_DEST" "https://curl.se/ca/$CA_BUNDLE"
    echo "$CA_SHA256  $CA_DEST" | sha256sum -c -
  fi

  UNDER="${TARGET//-/_}"
  UPPER="$(echo "$UNDER" | tr '[:lower:]' '[:upper:]')"

  # Prefer NDK-bundled libclang when present so bindgen matches the NDK headers.
  if [ -z "${LIBCLANG_PATH:-}" ]; then
    for cand in "${HOST_PREBUILT}lib64" "${HOST_PREBUILT}lib"; do
      if compgen -G "$cand/libclang.so*" >/dev/null 2>&1 || compgen -G "$cand/libclang*.dylib" >/dev/null 2>&1; then
        export LIBCLANG_PATH="$cand"
        break
      fi
    done
  fi

  TOOLCHAIN_FILE="$(mktemp /tmp/concord-android-toolchain-XXXXXX.cmake)"
  {
    printf 'set(ANDROID_ABI "%s")\n' "$ABI"
    printf 'set(ANDROID_PLATFORM "android-%s")\n' "$API"
    if command -v ninja >/dev/null 2>&1; then
      NINJA_BIN="$(command -v ninja)"
      printf 'set(CMAKE_MAKE_PROGRAM "%s" CACHE FILEPATH "Ninja" FORCE)\n' "$NINJA_BIN"
    fi
    printf 'include("%s")\n' "$NDK/build/cmake/android.toolchain.cmake"
  } > "$TOOLCHAIN_FILE"

  CLANG_RESOURCE_INCLUDE="$(ls -d "${HOST_PREBUILT}lib/clang/"*/include 2>/dev/null | sort -V | tail -n 1 || true)"
  BINDGEN_ARGS="--sysroot=${HOST_PREBUILT}sysroot --target=${CLANG_PREFIX}${API}"
  if [ -n "$CLANG_RESOURCE_INCLUDE" ]; then
    BINDGEN_ARGS="$BINDGEN_ARGS -isystem $CLANG_RESOURCE_INCLUDE"
  fi

  export ANDROID_NDK_HOME="$NDK"
  export ANDROID_NDK_ROOT="$NDK"
  if command -v ninja >/dev/null 2>&1; then
    export CMAKE_GENERATOR="Ninja"
    export CMAKE_MAKE_PROGRAM="$(command -v ninja)"
  fi
  export "CC_${UNDER}=$CLANG"
  export "CXX_${UNDER}=${CLANG}++"
  export "AR_${UNDER}=${HOST_PREBUILT}bin/llvm-ar"
  export "CARGO_TARGET_${UPPER}_LINKER=$CLANG"
  export "CMAKE_TOOLCHAIN_FILE_${UNDER}=$TOOLCHAIN_FILE"
  export "BINDGEN_EXTRA_CLANG_ARGS_${UNDER}=$BINDGEN_ARGS"
  export BORING_BSSL_RUST_CPPLIB=c++_static
  export CFLAGS="-DNDEBUG"
  export CXXFLAGS="-DNDEBUG"

  (cd "$CONCORD_DIR" && cargo build --release --locked --target "$TARGET" -p concord-android)

  cp "$CONCORD_DIR/target/$TARGET/release/libconcord.so" "$OUT_DIR/libconcord.so"
  verify_elf_16kb "$OUT_DIR/libconcord.so"
  verify_symbols "$OUT_DIR/libconcord.so" \
    concord_start concord_set_platform_host concord_adopt_fd \
    concord_open_callback concord_send concord_close
  echo "Built $OUT_DIR/libconcord.so ($(du -h "$OUT_DIR/libconcord.so" | cut -f1))"
fi

if [ "$SKIP_TSNET" -eq 0 ]; then
  TSNET_GO_DIR="$CONCORD_DIR/crates/tsnet/go"
  GO_BIN="${GO:-go}"
  command -v "$GO_BIN" >/dev/null 2>&1 || {
    echo "Go toolchain not found on PATH (or GO). Install Go matching crates/tsnet/go/go.mod or pass --skip-tsnet." >&2
    exit 1
  }
  WANT_GO="$(sed -n 's/^toolchain[[:space:]]\+//p' "$TSNET_GO_DIR/go.mod" | tr -d '\r')"
  HAVE_GO="$(GOTOOLCHAIN=local "$GO_BIN" env GOVERSION | tr -d '\r')"
  if [ "$HAVE_GO" != "$WANT_GO" ]; then
    echo "libconcord_tsnet.so requires $WANT_GO, found $HAVE_GO" >&2
    exit 1
  fi
  case "$TARGET" in
    aarch64-linux-android) GOARCH="arm64"; GOARM_VAL="" ;;
    x86_64-linux-android)  GOARCH="amd64"; GOARM_VAL="" ;;
    armv7-linux-androideabi) GOARCH="arm"; GOARM_VAL="7" ;;
    *) echo "Unsupported target for libconcord_tsnet.so: $TARGET" >&2; exit 1 ;;
  esac
  OMIT_TAGS="$(tr '\r\n' '  ' < "$TSNET_GO_DIR/omit-tags.txt" | xargs)"
  LDFLAGS="-s -w -buildid="
  CGO_LD=""
  if [ "$ABI" = "arm64-v8a" ] || [ "$ABI" = "x86_64" ]; then
    LDFLAGS="-s -w -buildid= -extldflags=-Wl,-z,max-page-size=16384"
    CGO_LD="-Wl,-z,max-page-size=16384"
  fi
  (
    cd "$TSNET_GO_DIR"
    CGO_ENABLED=1 GOOS=android GOARCH="$GOARCH" ${GOARM_VAL:+GOARM="$GOARM_VAL"} \
      GOTOOLCHAIN=local GOENV=off GOWORK=off GOFLAGS=-mod=readonly \
      CC="$CLANG" CGO_LDFLAGS="$CGO_LD" \
      "$GO_BIN" build -buildmode=c-shared -trimpath -buildvcs=false \
      -tags "$OMIT_TAGS" -ldflags "$LDFLAGS" \
      -o "$OUT_DIR/libconcord_tsnet.so" .
  )
  rm -f "$OUT_DIR/libconcord_tsnet.h"
  verify_elf_16kb "$OUT_DIR/libconcord_tsnet.so"
  verify_symbols "$OUT_DIR/libconcord_tsnet.so" \
    cts_abi_version cts_rx_ring_layout cts_start \
    cts_rx_ring_acquire cts_rx_ring_release cts_rx_space \
    cts_send cts_query_dns cts_control cts_serve_peerapi \
    cts_link_changed cts_stop cts_conn_ready cts_runtime_bytes
  echo "Built $OUT_DIR/libconcord_tsnet.so ($(du -h "$OUT_DIR/libconcord_tsnet.so" | cut -f1))"
fi
