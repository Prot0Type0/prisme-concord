#!/usr/bin/env python3
"""Fetch official MetaCubeX GeoIP / GeoSite / ASN databases for APK bundling.

Downloads `geoip.metadb`, `GeoSite.dat`, and (optionally) `ASN.mmdb` into
`android/app/src/main/assets/geodb/` and writes a SHA-256 `manifest.json` so
the Android `:vpn` process can extract them locally on first boot (< 200 ms,
0 network dependency) and refresh untouched bundled copies on APK upgrades.

Uses only the Python 3 standard library.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "android" / "app" / "src" / "main" / "assets" / "geodb"

MAX_FILE_BYTES = 32 * 1024 * 1024  # 32 MiB hard cap per DB
MIN_FILE_BYTES = 1024

# Exact filenames expected by upstream Concord (`crates/rules/src/geo/mod.rs`)
# on case-sensitive Android ext4/f2fs filesystems.
GEO_SPECS: List[Tuple[str, List[str]]] = [
    (
        "geoip.metadb",
        [
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.metadb",
            "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
            "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb",
        ],
    ),
    (
        "GeoSite.dat",
        [
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat",
            "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
            "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
        ],
    ),
    (
        "ASN.mmdb",
        [
            "https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/GeoLite2-ASN.mmdb",
            "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
            "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
        ],
    ),
]


MAXMIND_METADATA_MARKER = b"\xab\xcd\xefMaxMind.com"
GEOSITE_OUTER_WIRE_TAG = 0x0A  # Protobuf field 1, wire type 2 (length-delimited GeoSiteEntry)


def _decode_protobuf_varint(buf: bytes, offset: int) -> Tuple[int, int]:
    """Decode a base-128 Protobuf varint starting at `buf[offset]`.

    Returns `(value, next_offset)` or raises `RuntimeError` if truncated or > 64 bits.
    """
    value = 0
    shift = 0
    for idx in range(10):
        pos = offset + idx
        if pos >= len(buf):
            raise RuntimeError("Truncated Protobuf varint header")
        b = buf[pos]
        value |= (b & 0x7F) << shift
        if b < 0x80:
            if idx > 0 and b == 0:
                raise RuntimeError("Overlong Protobuf varint encoding")
            if idx == 9 and b > 0x01:
                raise RuntimeError("Protobuf varint overflows uint64")
            return value, pos + 1
        shift += 7
    raise RuntimeError("Malformed Protobuf varint (> 10 bytes)")


def _validate_geosite_protobuf_header(raw_head: bytes, total_size: int, filename: str) -> None:
    """Verify minimal v2ray/MetaCubeX GeoSiteList Protobuf wire framing (matches Concord `dat.rs`)."""
    if len(raw_head) < 4 or raw_head[0] != GEOSITE_OUTER_WIRE_TAG:
        first = f"0x{raw_head[0]:02x}" if raw_head else "EOF"
        raise RuntimeError(
            f"GeoDB {filename} does not start with expected Protobuf wire tag 0x0A (got {first})"
        )
    try:
        entry_len, entry_start = _decode_protobuf_varint(raw_head, 1)
    except RuntimeError as exc:
        raise RuntimeError(f"GeoDB {filename} has invalid outer Protobuf varint: {exc}") from exc
    if entry_len <= 0 or entry_start + entry_len > total_size:
        raise RuntimeError(
            f"GeoDB {filename} outer Protobuf entry length ({entry_len}) is invalid for file size ({total_size} bytes)"
        )
    # Concord `crates/rules/src/geo/dat.rs` requires each GeoSiteEntry to begin with
    # `country_code` (string tag 1 -> wire tag 0x0A) + valid varint code length within `entry_len`.
    if entry_start >= len(raw_head) or raw_head[entry_start] != GEOSITE_OUTER_WIRE_TAG:
        inner = f"0x{raw_head[entry_start]:02x}" if entry_start < len(raw_head) else "EOF"
        raise RuntimeError(
            f"GeoDB {filename} first GeoSiteEntry is missing country_code wire tag 0x0A (got {inner})"
        )
    try:
        code_len, code_start = _decode_protobuf_varint(raw_head, entry_start + 1)
    except RuntimeError as exc:
        raise RuntimeError(f"GeoDB {filename} has invalid country_code Protobuf varint: {exc}") from exc
    inner_prefix = (code_start - entry_start) + code_len
    if code_len <= 0 or code_len > 128 or inner_prefix > entry_len:
        raise RuntimeError(
            f"GeoDB {filename} first GeoSiteEntry has invalid country_code length ({code_len})"
        )
    code_end = code_start + code_len
    if code_end > len(raw_head):
        raise RuntimeError(
            f"GeoDB {filename} truncated before end of first GeoSiteEntry country_code"
        )
    code_bytes = raw_head[code_start:code_end]
    for ch in code_bytes:
        if ch < 0x21 or ch > 0x7E or ch in b'{}"\'<>\\':
            raise RuntimeError(
                f"GeoDB {filename} first GeoSiteEntry country_code contains invalid byte 0x{ch:02x}"
            )


def validate_geodb_file(path: Path, filename: str) -> None:
    if not path.is_file():
        raise RuntimeError(f"GeoDB file does not exist: {path}")
    size = path.stat().st_size
    if size <= MIN_FILE_BYTES:
        raise RuntimeError(f"GeoDB {filename} unexpectedly small ({size} bytes)")
    if size > MAX_FILE_BYTES:
        raise RuntimeError(f"GeoDB {filename} exceeds {MAX_FILE_BYTES} bytes limit")
    with path.open("rb") as f:
        raw_head = f.read(256)
        lower_name = filename.lower()
        if lower_name.endswith(".dat"):
            # Do NOT run lstrip().startswith(b"{") on GeoSite.dat: a valid Protobuf
            # GeoSiteList starts with 0x0A ('\n') + varint entryLen, which equals
            # 0x7B ('{') whenever the first category entry is 123 bytes long!
            _validate_geosite_protobuf_header(raw_head, size, filename)
            return
        head = raw_head.lstrip().lower()
        if (
            head.startswith(b"<html")
            or head.startswith(b"<!doctype")
            or head.startswith(b"<?xml")
            or head.startswith(b"{")
        ):
            raise RuntimeError(f"GeoDB {filename} appears to be HTML/text error payload instead of binary database")
        if lower_name.endswith((".metadb", ".mmdb")):
            tail_len = min(size, 131072)
            f.seek(size - tail_len)
            tail = f.read(tail_len)
            if MAXMIND_METADATA_MARKER not in tail:
                raise RuntimeError(f"GeoDB {filename} is missing MaxMind metadata trailer (truncated or corrupt)")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def download_from_mirrors(dest: Path, mirrors: List[str], timeout_sec: float) -> Tuple[int, str, str]:
    last_err: Exception | None = None
    for url in mirrors:
        tmp_fd, tmp_name = tempfile.mkstemp(prefix=f".{dest.name}.", suffix=".tmp", dir=str(dest.parent))
        os.close(tmp_fd)
        tmp_path = Path(tmp_name)
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "PrismeConcord-GeoFetcher/1.0"},
            )
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                status = getattr(resp, "status", 200)
                if status < 200 or status >= 300:
                    raise RuntimeError(f"HTTP {status}")
                content_type = (resp.headers.get("Content-Type") or "").lower()
                if any(tok in content_type for tok in ("text/html", "text/plain", "application/json", "application/xml")):
                    raise RuntimeError(f"Unexpected Content-Type: {content_type}")
                raw_cl = resp.headers.get("Content-Length")
                expected_len: int | None = None
                if raw_cl is not None:
                    try:
                        parsed_cl = int(raw_cl.strip())
                        if parsed_cl > 0:
                            expected_len = parsed_cl
                    except ValueError:
                        expected_len = None
                if expected_len is not None and expected_len > MAX_FILE_BYTES:
                    raise RuntimeError(f"Content-Length {expected_len} exceeds {MAX_FILE_BYTES} bytes limit")
                h = hashlib.sha256()
                total = 0
                with tmp_path.open("wb") as out:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > MAX_FILE_BYTES:
                            raise RuntimeError(f"File exceeds {MAX_FILE_BYTES} bytes limit")
                        h.update(chunk)
                        out.write(chunk)
                remaining = getattr(resp, "length", None)
                if remaining not in (None, 0):
                    raise RuntimeError(f"Premature EOF while downloading {dest.name} ({remaining} bytes remaining)")
                if expected_len is not None and total != expected_len:
                    raise RuntimeError(f"Truncated download for {dest.name} ({total} != {expected_len} bytes)")
                validate_geodb_file(tmp_path, dest.name)
                os.chmod(tmp_path, 0o644)
                os.replace(tmp_path, dest)
                return total, h.hexdigest(), url
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            last_err = exc
            print(f"[fetch-geodb] Mirror skipped for {dest.name} ({url}): {exc}", file=sys.stderr)
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
    raise RuntimeError(f"Failed to download {dest.name} from all mirrors: {last_err}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch MetaCubeX GeoDB assets for APK bundling.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help="Destination directory (default: android/app/src/main/assets/geodb)",
    )
    parser.add_argument(
        "--skip-asn",
        action="store_true",
        help="Skip ASN.mmdb (~9 MiB) to reduce APK size when IP-ASN rules are unused.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download even when existing non-empty files already exist.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=45.0,
        help="Per-mirror HTTP timeout in seconds (default: 45).",
    )
    args = parser.parse_args()

    out_dir: Path = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    specs = [s for s in GEO_SPECS if not (args.skip_asn and s[0] == "ASN.mmdb")]
    if args.skip_asn:
        (out_dir / "ASN.mmdb").unlink(missing_ok=True)

    files_meta: Dict[str, Dict[str, object]] = {}
    for filename, mirrors in specs:
        dest = out_dir / filename
        if not args.force and dest.is_file():
            try:
                validate_geodb_file(dest, filename)
                digest = sha256_file(dest)
                size = dest.stat().st_size
                print(f"[fetch-geodb] Reusing cached {filename} ({size:,} bytes, sha256={digest[:12]}...)")
                files_meta[filename] = {"size": size, "sha256": digest}
                continue
            except RuntimeError as exc:
                print(f"[fetch-geodb] Cached {filename} failed integrity check ({exc}); re-downloading...", file=sys.stderr)
        size, digest, used_url = download_from_mirrors(dest, mirrors, args.timeout)
        print(f"[fetch-geodb] Downloaded {filename} ({size:,} bytes, sha256={digest[:12]}...) from {used_url}")
        files_meta[filename] = {"size": size, "sha256": digest}

    now_ms = int(time.time() * 1000)
    now_iso = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest_path = out_dir / "manifest.json"
    manifest: Dict[str, object] = {
        "schemaVersion": 1,
        "generatedAtMs": now_ms,
        "generatedAt": now_iso,
        "files": files_meta,
    }
    manifest_tmp = out_dir / ".manifest.json.tmp"
    manifest_tmp.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(manifest_tmp, manifest_path)
    print(f"[fetch-geodb] Wrote {manifest_path} ({len(files_meta)} bundled GeoDB files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
