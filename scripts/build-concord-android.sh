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
API="${ANDROID_API:-26}"
TARGET="${RUST_TARGET:-aarch64-linux-android}"
CLANG_PREFIX="${CLANG_PREFIX:-aarch64-linux-android}"
ABI="${ANDROID_ABI:-arm64-v8a}"

if [ -n "${ANDROID_SDK_ROOT:-}" ] && [ -d "$ANDROID_SDK_ROOT/ndk/$NDK_VERSION" ]; then
  NDK="$ANDROID_SDK_ROOT/ndk/$NDK_VERSION"
elif [ -n "${ANDROID_NDK_ROOT:-}" ] && [ -d "$ANDROID_NDK_ROOT" ]; then
  NDK="$ANDROID_NDK_ROOT"
else
  echo "Android NDK $NDK_VERSION not found (set ANDROID_SDK_ROOT or ANDROID_NDK_ROOT)" >&2
  exit 1
fi
PREBUILT_CANDIDATES=("$NDK"/toolchains/llvm/prebuilt/*/)
if [ "${#PREBUILT_CANDIDATES[@]}" -eq 0 ] || [ ! -d "${PREBUILT_CANDIDATES[0]}" ]; then
  echo "NDK LLVM prebuilt toolchain not found under $NDK/toolchains/llvm/prebuilt/" >&2
  exit 1
fi
HOST_PREBUILT="${PREBUILT_CANDIDATES[0]}"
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
  while IFS= read -r line; do
    local align_hex
    align_hex="$(echo "$line" | awk '{print $NF}')"
    if ! [[ "$align_hex" =~ ^0x[0-9a-fA-F]+$ ]]; then
      echo "ELF 16 KB alignment parse error for $so_path: $line" >&2
      exit 1
    fi
    local align_dec=$((align_hex))
    if [ "$align_dec" -le 0 ] || [ $((align_dec % 16384)) -ne 0 ]; then
      echo "ELF 16 KB alignment check failed for $so_path (align=$align_hex):" >&2
      echo "$loads" >&2
      exit 1
    fi
  done <<< "$loads"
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

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  else
    echo "Neither sha256sum nor shasum found on PATH" >&2
    return 1
  fi
}

verify_sha256() {
  local expected="$1"
  local file="$2"
  local actual
  actual="$(compute_sha256 "$file")" || return 1
  [ "$actual" = "$expected" ]
}

TMP_WORK_DIR=""
cleanup() {
  if [ -n "$TMP_WORK_DIR" ] && [ -d "$TMP_WORK_DIR" ]; then
    rm -rf "$TMP_WORK_DIR"
  fi
  git -C "$CONCORD_DIR" checkout -- assets/ca-certificates.crt >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ "$ONLY_TSNET" -eq 0 ]; then
  CA_BUNDLE="cacert-2026-09-25.pem"
  CA_SHA256="a41b5d356aea97a529fe27e0f7316d2f9d946d75927476cf9cf1b90637d00505"
  CA_DEST="$CONCORD_DIR/assets/ca-certificates.crt"

  mkdir -p "$CONCORD_DIR/assets"
  if [ ! -f "$CA_DEST" ] || ! verify_sha256 "$CA_SHA256" "$CA_DEST"; then
    curl -fsSL --retry 3 -o "$CA_DEST" "https://curl.se/ca/$CA_BUNDLE"
    if ! verify_sha256 "$CA_SHA256" "$CA_DEST"; then
      echo "CA bundle SHA-256 verification failed for $CA_DEST" >&2
      exit 1
    fi
  fi

  UNDER="${TARGET//-/_}"
  UPPER="$(echo "$UNDER" | tr '[:lower:]' '[:upper:]')"

  TMP_WORK_DIR="$(mktemp -d)"
  TOOLCHAIN_FILE="$TMP_WORK_DIR/concord-android-toolchain.cmake"
  {
    printf 'set(ANDROID_ABI "%s")\n' "$ABI"
    printf 'set(ANDROID_PLATFORM "android-%s")\n' "$API"
    if command -v ninja >/dev/null 2>&1; then
      NINJA_BIN="$(command -v ninja)"
      printf 'set(CMAKE_MAKE_PROGRAM "%s" CACHE FILEPATH "Ninja" FORCE)\n' "$NINJA_BIN"
    fi
    printf 'include("%s")\n' "$NDK/build/cmake/android.toolchain.cmake"
  } > "$TOOLCHAIN_FILE"

  # Match upstream third_party/concord/.github/actions/android-ndk:
  # keep system libclang and pass only --sysroot and --target so NDK <stdint.h> resolves cleanly.
  # Quote the sysroot path so shlex splitting in bindgen handles spaces in SDK/NDK paths.
  BINDGEN_ARGS="--sysroot=\"${HOST_PREBUILT}sysroot\" --target=${CLANG_PREFIX}${API}"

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
  WANT_GO="$(sed -n 's/^toolchain[[:space:]][[:space:]]*//p' "$TSNET_GO_DIR/go.mod" | head -n 1 | tr -d '\r')"
  EXACT_GO_MATCH=1
  if [ -z "$WANT_GO" ]; then
    GO_VER_NUM="$(sed -n 's/^go[[:space:]][[:space:]]*//p' "$TSNET_GO_DIR/go.mod" | head -n 1 | tr -d '\r')"
    if [ -n "$GO_VER_NUM" ]; then
      WANT_GO="go${GO_VER_NUM#go}"
      case "$WANT_GO" in
        go*.*.*) EXACT_GO_MATCH=1 ;;
        go*.*)   EXACT_GO_MATCH=0 ;;
      esac
    fi
  fi
  if [ -z "$WANT_GO" ]; then
    echo "Unable to determine required Go version from $TSNET_GO_DIR/go.mod" >&2
    exit 1
  fi
  HAVE_GO="$(GOTOOLCHAIN=local "$GO_BIN" env GOVERSION | tr -d '\r')"
  GO_MATCH=0
  if [ "$HAVE_GO" = "$WANT_GO" ]; then
    GO_MATCH=1
  elif [ "$EXACT_GO_MATCH" -eq 0 ]; then
    case "$HAVE_GO" in
      "${WANT_GO}."*) GO_MATCH=1 ;;
    esac
  fi
  if [ "$GO_MATCH" -ne 1 ]; then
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
    export CGO_ENABLED=1 GOOS=android GOARCH="$GOARCH"
    if [ -n "$GOARM_VAL" ]; then
      export GOARM="$GOARM_VAL"
    fi
    export GOTOOLCHAIN=local GOENV=off GOWORK=off GOFLAGS=-mod=readonly
    case "$CLANG" in
      *" "*) export CC="\"$CLANG\"" ;;
      *)     export CC="$CLANG" ;;
    esac
    export CGO_LDFLAGS="$CGO_LD"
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
