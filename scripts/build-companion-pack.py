#!/usr/bin/env python3
"""
Generic open-source CLI for building and validating Prisme Concord `.zip`
Companion & Theme Packs conforming to `docs/COMPANION_PACK_SPEC.md` (schemaVersion 1).

Uses only the Python 3 standard library. Contains zero private assets or
character-specific content.

Examples:
  # Package a prepared directory that already contains pack.json
  python scripts/build-companion-pack.py --input ./my-pack --output ./my-pack.zip

  # Assemble from loose wallpaper / Live2D / sprite directories
  python scripts/build-companion-pack.py \
    --id my-pack --name "My Pack" --author "Creator" --accent "#C8A97E" \
    --wallpapers-dir ./wallpapers --live2d-dir ./live2d --sprites-dir ./sprites \
    --output ./my-pack.zip

  # Verify an existing .zip archive
  python scripts/build-companion-pack.py --verify-only ./my-pack.zip
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
MAX_PACK_UNCOMPRESSED_BYTES = 64 * 1024 * 1024  # 64 MiB
MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024        # 16 MiB
MAX_MANIFEST_BYTES = 1 * 1024 * 1024            # 1 MiB
MAX_ENTRY_COUNT = 160                           # Web + Android universal cap
MAX_RAW_ZIP_ENTRIES = 600                       # Aligned with web/src/lib/pack-loader.ts & Android PackManager

SAFE_PACK_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
LOCALE_KEY_RE = re.compile(r"^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$")
ALLOWED_EXTS = {".json", ".webp", ".png", ".jpg", ".jpeg", ".avif", ".svg"}

DIALOGUE_STATES = (
    "connected",
    "highSpeed",
    "slow",
    "disconnected",
    "probePass",
    "headPat",
    "poke",
    "night",
    "cheekTouch",
    "armTap",
)
VALID_THEME_HINTS = ("light", "dark", "any")
MAX_DIALOGUE_LINE_CHARS = 120
MAX_DIALOGUE_LINES_PER_LIST = 16
MAX_DIALOGUE_LOCALES_PER_STATE = 12
MAX_DIALOGUE_TOTAL_LINES = 256
MAX_PERSONA_HINT_CHARS = 400
MAX_GYRO_SCALE = 2.5

WALLPAPER_SLOTS = (
    ("desktopDay", "desktop-day"),
    ("desktopNight", "desktop-night"),
    ("foldDay", "fold-day"),
    ("foldNight", "fold-night"),
    ("mobileDay", "mobile-day"),
    ("mobileNight", "mobile-night"),
)

# Generic keyword heuristics for auto-detecting wallpaper slots inside --wallpapers-dir.
WALLPAPER_PATTERNS: dict[str, tuple[str, ...]] = {
    "desktopDay": ("desktop-day", "desktop_day", "landscape-day", "wide-day", "16x9-day"),
    "desktopNight": ("desktop-night", "desktop_night", "landscape-night", "wide-night", "16x9-night"),
    "foldDay": ("fold-day", "fold_day", "square-day", "tablet-day"),
    "foldNight": ("fold-night", "fold_night", "square-night", "tablet-night"),
    "mobileDay": ("mobile-day", "mobile_day", "portrait-day", "phone-day", "cover-day"),
    "mobileNight": ("mobile-night", "mobile_night", "portrait-night", "phone-night", "cover-night"),
}

SPRITE_MOODS = ("idle", "connected", "done", "thinking", "sleeping", "error", "direct")

# Generic structural mapping used when upgrading a legacy object-map tight-crop
# manifest (`{ canvasW, canvasH, anchors, layers: { slot: { file, uv, ... } } }`)
# into canonical `schemaVersion: 1` `soft-mesh-v1` ordered `layers[]`.
LEGACY_SLOT_PRESETS: dict[str, dict[str, Any]] = {
    "wingL": {
        "id": "appendage-left",
        "z": 10,
        "grid": [12, 12],
        "rig": "flex-appendage",
        "anchor": "body",
        "pivot": "appendageLeft",
        "sway": {
            "dir": -1,
            "amp": 0.044,
            "burstAmp": 0.085,
            "tipLag": 0.032,
            "reachSpan": 0.36,
            "bodyFollowX": -0.008,
            "breatheAmp": 0.0026,
        },
    },
    "wingR": {
        "id": "appendage-right",
        "z": 11,
        "grid": [12, 12],
        "rig": "flex-appendage",
        "anchor": "body",
        "pivot": "appendageRight",
        "sway": {
            "dir": 1,
            "amp": 0.044,
            "burstAmp": 0.085,
            "tipLag": 0.032,
            "reachSpan": 0.36,
            "bodyFollowX": -0.008,
            "breatheAmp": 0.0026,
        },
    },
    "backHair": {
        "id": "back-hair",
        "z": 20,
        "grid": [16, 20],
        "rig": "hair-back",
        "anchor": "neck",
        "pivot": "neckPivot",
        "sway": {
            "amp": 0.020,
            "waveAmp": 0.0085,
            "speed": 1.32,
            "dropStart": 0.24,
            "dropSpan": 0.65,
            "neckDecayU": 0.6,
            "neckDecayV": 0.4,
            "stiffness": 24,
            "damping": 4.2,
        },
    },
    "body": {
        "id": "body",
        "z": 30,
        "grid": [14, 18],
        "rig": "body",
        "anchor": "root",
        "pivot": "chestCenter",
        "sway": {"breatheAmp": 0.011},
        "neckFollow": {
            "cutoffV": 0.070,
            "fadeSpanV": 0.075,
            "radiusU": 0.088,
            "radiusV": 0.068,
            "followX": 0.004,
            "followY": 0.003,
        },
    },
    "halo": {
        "id": "crest",
        "z": 40,
        "grid": [10, 4],
        "rig": "float",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": -0.2,
        "sway": {"amp": 0.0024, "speed": 1.85},
    },
    "sclera": {
        "id": "head-base",
        "z": 50,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "face-base",
    },
    "eyeMask": {
        "id": "eye-mask",
        "z": 51,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "eye-mask",
    },
    "irises": {
        "id": "irises",
        "z": 52,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "iris",
        "maskLayer": "eye-mask",
        "iris": {"maxShiftX": 0.018, "maxShiftY": 0.008, "sparkle": 1.0},
    },
    "halfBlink": {
        "id": "blink-half",
        "z": 53,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "blink-half",
        "blink": {"stage": "half", "fadeInStart": 0.12, "fadeOutEnd": 0.88},
    },
    "closed": {
        "id": "blink-closed",
        "z": 54,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "blink-closed",
        "blink": {"stage": "closed", "fadeInStart": 0.55, "fadeOutEnd": 1.0},
    },
    "mouthA": {
        "id": "mouth-open",
        "z": 55,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "mouth",
        "mouth": {"channel": "open", "weight": 1.0},
    },
    "mouthO": {
        "id": "mouth-round",
        "z": 56,
        "grid": [14, 16],
        "rig": "head",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.0,
        "role": "mouth",
        "mouth": {"channel": "round", "weight": 1.0},
    },
    "frontHair": {
        "id": "front-hair",
        "z": 60,
        "grid": [16, 16],
        "rig": "hair-front",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.04,
        "sway": {
            "amp": 0.0078,
            "waveAmp": 0.0046,
            "speed": 1.62,
            "dropStart": 0.27,
            "dropSpan": 0.26,
            "stiffness": 46,
            "damping": 6.0,
        },
    },
    "rose": {
        "id": "ornament",
        "z": 70,
        "grid": [6, 6],
        "rig": "ornament",
        "anchor": "head",
        "pivot": "neckPivot",
        "zDepth": 0.06,
        "sway": {"amp": 0.0009, "springAmp": 0.0007, "speed": 1.45, "stiffness": 46, "damping": 5.2},
    },
}

LEGACY_ANCHOR_RENAMES = {
    "neck": "neckPivot",
    "blushL": "blushLeft",
    "blushR": "blushRight",
    "wingRootL": "appendageLeft",
    "wingRootR": "appendageRight",
}

DEFAULT_MOODS: dict[str, dict[str, float]] = {
    "idle": {"blush": 0.08, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 1.48},
    "connected": {"blush": 0.14, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 1.48},
    "done": {"blush": 0.46, "lidFloor": 0.96, "mouthOpen": 0.85, "mouthRound": 0.0, "breathSpeed": 1.48},
    "thinking": {"blush": 0.12, "lidFloor": 0.22, "mouthOpen": 0.0, "mouthRound": 0.72, "breathSpeed": 1.55},
    "sleeping": {"blush": 0.16, "lidFloor": 1.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 0.92},
    "error": {"blush": 0.04, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.88, "breathSpeed": 2.05},
    "interact": {"blush": 0.62, "lidFloor": 1.0, "mouthOpen": 0.72, "mouthRound": 0.0, "breathSpeed": 1.65},
}


class PackError(Exception):
    """Raised when pack inputs or archive contents violate the specification."""


def validate_rel_path(raw: str, *, allow_dir: bool = False) -> str:
    if not isinstance(raw, str) or not raw:
        raise PackError("Empty archive path is not allowed.")
    if "\x00" in raw or "\\" in raw or ":" in raw or "://" in raw:
        raise PackError(f"Illegal character in archive path: {raw!r}")
    if raw.startswith("/"):
        raise PackError(f"Absolute archive path rejected: {raw!r}")
    trimmed = raw[:-1] if (allow_dir and raw.endswith("/")) else raw
    if not trimmed or trimmed.endswith("/"):
        raise PackError(f"Invalid empty/trailing-slash path: {raw!r}")
    segments = trimmed.split("/")
    for seg in segments:
        if seg in ("", ".", ".."):
            raise PackError(f"Path traversal segment rejected: {raw!r}")
    return trimmed


def check_allowed_extension(rel_path: str) -> None:
    ext = Path(rel_path).suffix.lower()
    if ext not in ALLOWED_EXTS:
        raise PackError(
            f"Disallowed file extension {ext!r} for {rel_path!r}. "
            f"Allowed: {sorted(ALLOWED_EXTS)}"
        )


def is_ignored_archive_metadata(raw_path: str) -> bool:
    """Return True for macOS Finder / AppleDouble metadata entries skipped by Android PackManager."""
    segments = [seg for seg in raw_path.split("/") if seg]
    if not segments:
        return False
    if "__MACOSX" in segments:
        return True
    leaf = segments[-1]
    return leaf == ".DS_Store" or leaf.startswith("._")


def strip_single_top_level_dir(
    raw_payload: dict[str, bytes], top_level_segments: set[str]
) -> dict[str, bytes]:
    """Unwrap archives whose contents live under a single top-level folder containing pack.json."""
    if "pack.json" in raw_payload:
        return raw_payload
    if len(top_level_segments) == 1:
        top_dir = next(iter(top_level_segments))
        prefix = f"{top_dir}/"
        if f"{prefix}pack.json" in raw_payload and all(k.startswith(prefix) for k in raw_payload):
            return {k[len(prefix):]: v for k, v in raw_payload.items()}
    return raw_payload


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def read_bounded_bytes(path: Path, max_bytes: int, label: str) -> bytes:
    """Check `st_size` before reading file bytes into memory to prevent OOM on oversized inputs."""
    limit_desc = (
        "1 MiB"
        if max_bytes == MAX_MANIFEST_BYTES
        else f"{max_bytes // (1024 * 1024)} MiB"
    )
    st = path.stat()
    if st.st_size > max_bytes:
        raise PackError(f"{label} ({st.st_size} bytes) exceeds {limit_desc} limit.")
    data = path.read_bytes()
    if len(data) > max_bytes:
        raise PackError(f"{label} ({len(data)} bytes) exceeds {limit_desc} limit.")
    return data


def validate_theme_hint(value: Any, ctx: str) -> None:
    if value is None:
        return
    if not isinstance(value, str) or value not in VALID_THEME_HINTS:
        raise PackError(
            f"{ctx}: invalid themeHint {value!r} (expected one of {VALID_THEME_HINTS})."
        )


def _has_forbidden_text_chars(text: str) -> str | None:
    if "<" in text or ">" in text:
        return "HTML angle brackets ('<' / '>') are forbidden in plain-text dialogues"
    for ch in text:
        code = ord(ch)
        if code < 0x20 or code == 0x7F or (0x80 <= code <= 0x9F):
            return f"control character U+{code:04X} is forbidden in dialogues"
        if code in (0x061C, 0x200E, 0x200F) or (0x202A <= code <= 0x202E) or (0x2066 <= code <= 0x2069):
            return f"bidirectional control U+{code:04X} is forbidden in dialogues"
    return None


def validate_dialogues(dialogues: Any, ctx: str = "dialogues") -> None:
    if dialogues is None:
        return
    if not isinstance(dialogues, dict):
        raise PackError(f"{ctx} must be a JSON object.")

    total_lines = 0

    def check_line_list(items: Any, item_ctx: str) -> None:
        nonlocal total_lines
        if not isinstance(items, list) or not items:
            raise PackError(f"{item_ctx} must be a non-empty array of strings.")
        if len(items) > MAX_DIALOGUE_LINES_PER_LIST:
            raise PackError(
                f"{item_ctx} has {len(items)} lines, exceeding limit of {MAX_DIALOGUE_LINES_PER_LIST}."
            )
        for idx, line in enumerate(items):
            if not isinstance(line, str):
                raise PackError(f"{item_ctx}[{idx}] must be a string.")
            stripped = line.strip()
            if not stripped:
                raise PackError(f"{item_ctx}[{idx}] must not be blank.")
            if len(line) > MAX_DIALOGUE_LINE_CHARS:
                raise PackError(
                    f"{item_ctx}[{idx}] length ({len(line)}) exceeds {MAX_DIALOGUE_LINE_CHARS} chars."
                )
            bad = _has_forbidden_text_chars(line)
            if bad:
                raise PackError(f"{item_ctx}[{idx}]: {bad}.")
            total_lines += 1
            if total_lines > MAX_DIALOGUE_TOTAL_LINES:
                raise PackError(
                    f"{ctx} exceeds maximum total line count of {MAX_DIALOGUE_TOTAL_LINES}."
                )

    for state, val in dialogues.items():
        if state not in DIALOGUE_STATES:
            raise PackError(
                f"{ctx}: unknown dialogue state {state!r}. Allowed: {DIALOGUE_STATES}."
            )
        if isinstance(val, list):
            check_line_list(val, f"{ctx}.{state}")
        elif isinstance(val, dict):
            if not val:
                raise PackError(f"{ctx}.{state} locale map must not be empty.")
            if len(val) > MAX_DIALOGUE_LOCALES_PER_STATE:
                raise PackError(
                    f"{ctx}.{state} has {len(val)} locales, exceeding {MAX_DIALOGUE_LOCALES_PER_STATE}."
                )
            for locale_key, lines in val.items():
                if not isinstance(locale_key, str) or not LOCALE_KEY_RE.match(locale_key):
                    raise PackError(f"{ctx}.{state}: invalid locale key {locale_key!r}.")
                check_line_list(lines, f"{ctx}.{state}.{locale_key}")
        else:
            raise PackError(
                f"{ctx}.{state} must be either a string array or a locale-to-string-array map."
            )


def validate_persona_hint(value: Any, ctx: str = "personaHint") -> None:
    if value is None:
        return
    if not isinstance(value, str):
        raise PackError(f"{ctx} must be a string.")
    if not value.strip():
        raise PackError(f"{ctx} must not be blank.")
    if len(value) > MAX_PERSONA_HINT_CHARS:
        raise PackError(
            f"{ctx} length ({len(value)}) exceeds {MAX_PERSONA_HINT_CHARS} chars."
        )
    bad = _has_forbidden_text_chars(value)
    if bad:
        raise PackError(f"{ctx}: {bad}.")


def validate_interaction(interaction: Any, ctx: str = "interaction") -> None:
    if interaction is None:
        return
    if not isinstance(interaction, dict):
        raise PackError(f"{ctx} must be a JSON object.")
    if "headZoneV" in interaction and interaction["headZoneV"] is not None:
        hz = interaction["headZoneV"]
        if (
            not isinstance(hz, list)
            or len(hz) != 2
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in hz)
        ):
            raise PackError(f"{ctx}.headZoneV must be a [minV, maxV] numeric pair.")
        min_v, max_v = float(hz[0]), float(hz[1])
        if not (0.0 <= min_v < max_v <= 1.0):
            raise PackError(
                f"{ctx}.headZoneV ({hz!r}) must satisfy 0.0 <= minV < maxV <= 1.0."
            )
    if "faceZoneV" in interaction and interaction["faceZoneV"] is not None:
        fz = interaction["faceZoneV"]
        if (
            not isinstance(fz, list)
            or len(fz) != 2
            or any(
                isinstance(v, bool)
                or not isinstance(v, (int, float))
                or not math.isfinite(v)
                for v in fz
            )
        ):
            raise PackError(f"{ctx}.faceZoneV must be a finite [v0, v1] numeric pair.")
        v0, v1 = float(fz[0]), float(fz[1])
        if not (0.0 <= v0 < v1 <= 1.0):
            raise PackError(
                f"{ctx}.faceZoneV ({fz!r}) must satisfy 0.0 <= v0 < v1 <= 1.0."
            )
    if "armZoneU" in interaction and interaction["armZoneU"] is not None:
        au = interaction["armZoneU"]
        if isinstance(au, bool) or not isinstance(au, (int, float)) or not math.isfinite(au):
            raise PackError(f"{ctx}.armZoneU must be a finite number.")
        arm_u = float(au)
        if not (0.0 < arm_u <= 0.5):
            raise PackError(
                f"{ctx}.armZoneU ({au!r}) must satisfy 0.0 < armZoneU <= 0.5."
            )
    if "gyroScale" in interaction and interaction["gyroScale"] is not None:
        gs = interaction["gyroScale"]
        if isinstance(gs, bool) or not isinstance(gs, (int, float)):
            raise PackError(f"{ctx}.gyroScale must be a number.")
        if not (0.0 <= float(gs) <= MAX_GYRO_SCALE):
            raise PackError(
                f"{ctx}.gyroScale ({gs!r}) must be within [0.0, {MAX_GYRO_SCALE}]."
            )


def validate_pack_manifest(manifest: dict[str, Any], available_files: set[str]) -> None:
    if not isinstance(manifest, dict):
        raise PackError("pack.json must be a JSON object.")
    if manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise PackError(
            f"Unsupported schemaVersion {manifest.get('schemaVersion')!r} (expected {SCHEMA_VERSION})."
        )
    pack_id = manifest.get("id")
    if not isinstance(pack_id, str) or not SAFE_PACK_ID_RE.match(pack_id):
        raise PackError(
            f"Invalid pack id {pack_id!r}: must match {SAFE_PACK_ID_RE.pattern}."
        )
    name = manifest.get("name")
    if not isinstance(name, str) or not name.strip():
        raise PackError("pack.json requires a non-empty 'name'.")
    accent = manifest.get("accentHex")
    if accent is not None and (not isinstance(accent, str) or not HEX_COLOR_RE.match(accent)):
        raise PackError(f"Invalid accentHex {accent!r}: expected '#RRGGBB'.")

    def check_ref(rel: Any, field: str) -> str | None:
        if rel is None or rel == "":
            return None
        if not isinstance(rel, str):
            raise PackError(f"{field} must be a relative path string.")
        clean = validate_rel_path(rel)
        check_allowed_extension(clean)
        if clean not in available_files:
            raise PackError(f"{field} references missing archive file: {clean!r}")
        return clean

    wallpapers = manifest.get("wallpapers")
    if wallpapers is not None:
        if not isinstance(wallpapers, dict):
            raise PackError("pack.json 'wallpapers' must be an object.")
        for key, value in wallpapers.items():
            check_ref(value, f"wallpapers.{key}")

    companion = manifest.get("companion")
    if companion is not None:
        if not isinstance(companion, dict):
            raise PackError("pack.json 'companion' must be an object.")
        check_ref(companion.get("live2dManifest"), "companion.live2dManifest")
        check_ref(companion.get("fallbackSprite"), "companion.fallbackSprite")
        mood_sprites = companion.get("moodSprites")
        if mood_sprites is not None:
            if not isinstance(mood_sprites, dict):
                raise PackError("companion.moodSprites must be an object.")
            for mkey, mval in mood_sprites.items():
                check_ref(mval, f"companion.moodSprites.{mkey}")
        variants = companion.get("variants")
        if variants is not None:
            if not isinstance(variants, list):
                raise PackError("companion.variants must be an array.")
            for idx, item in enumerate(variants):
                if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                    raise PackError(f"companion.variants[{idx}] requires string 'id'.")
                if not SAFE_PACK_ID_RE.match(item["id"]):
                    raise PackError(f"Invalid variant id: {item['id']!r}")
                validate_theme_hint(item.get("themeHint"), f"companion.variants[{idx}]")
                if item.get("manifest"):
                    check_ref(item["manifest"], f"companion.variants[{idx}].manifest")
        validate_dialogues(companion.get("dialogues"), "pack.json companion.dialogues")
        validate_interaction(companion.get("interaction"), "pack.json companion.interaction")
        validate_persona_hint(companion.get("personaHint"), "pack.json companion.personaHint")


def validate_rig_manifest(
    rig: dict[str, Any], rig_rel_path: str, available_files: set[str]
) -> None:
    if not isinstance(rig, dict):
        raise PackError(f"{rig_rel_path} must be a JSON object.")
    rig_dir = str(Path(rig_rel_path).parent).replace("\\", "/")
    if rig_dir == ".":
        rig_dir = ""

    def resolve_layer_ref(raw_file: str, ctx: str) -> str:
        clean = validate_rel_path(raw_file)
        check_allowed_extension(clean)
        candidates = [clean]
        if rig_dir and not clean.startswith(f"{rig_dir}/"):
            candidates.insert(0, f"{rig_dir}/{clean}")
        for cand in candidates:
            if cand in available_files:
                return cand
        raise PackError(f"{ctx} references missing layer file {raw_file!r} (checked {candidates}).")

    layers = rig.get("layers")
    if not isinstance(layers, list) or not layers:
        raise PackError(f"{rig_rel_path} requires a non-empty 'layers' array.")

    def _is_finite_num(v: Any) -> bool:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)

    def _is_strict_int(v: Any) -> bool:
        return isinstance(v, int) and not isinstance(v, bool)

    anchors = rig.get("anchors")
    if anchors is not None:
        if not isinstance(anchors, dict):
            raise PackError(f"{rig_rel_path}: 'anchors' must be an object.")
        for akey, aval in anchors.items():
            if (
                not isinstance(aval, list)
                or len(aval) != 2
                or not all(_is_finite_num(v) for v in aval)
            ):
                raise PackError(f"{rig_rel_path}: anchor {akey!r} must be a finite [u, v] numeric pair.")

    seen_ids: set[str] = set()
    mask_refs: list[tuple[str, str]] = []
    renderer = rig.get("renderer")
    if renderer is not None and renderer not in ("soft-mesh-v1", "parallax-2d"):
        raise PackError(
            f"{rig_rel_path}: unsupported renderer {renderer!r} "
            "(expected 'soft-mesh-v1' or 'parallax-2d')."
        )
    # `rig` (including v1.2 "arm", "skirt") and `role` (including v1.2 "blink-smile")
    # remain intentionally open so future spec additions stay backward-compatible.
    for idx, layer in enumerate(layers):
        if not isinstance(layer, dict):
            raise PackError(f"{rig_rel_path}: layers[{idx}] must be an object.")
        lid = layer.get("id")
        if not isinstance(lid, str) or not lid:
            raise PackError(f"{rig_rel_path}: layers[{idx}] requires non-empty string 'id'.")
        if lid in seen_ids:
            raise PackError(f"{rig_rel_path}: duplicate layer id {lid!r}.")
        seen_ids.add(lid)
        anchor = layer.get("anchor")
        if anchor is not None and anchor not in ("root", "body", "neck", "head"):
            raise PackError(
                f"{rig_rel_path}: layer {lid!r} has invalid anchor {anchor!r} "
                "(expected 'root', 'body', 'neck', or 'head')."
            )
        src = layer.get("file") or layer.get("src")
        if not isinstance(src, str) or not src:
            raise PackError(f"{rig_rel_path}: layer {lid!r} requires 'file' (or 'src').")
        resolve_layer_ref(src, f"{rig_rel_path}: layer {lid!r}")
        if layer.get("maskLayer"):
            if not isinstance(layer["maskLayer"], str):
                raise PackError(f"{rig_rel_path}: layer {lid!r} 'maskLayer' must be a string.")
            mask_refs.append((lid, layer["maskLayer"]))
        uv = layer.get("uv")
        if uv is not None:
            if (
                not isinstance(uv, list)
                or len(uv) != 4
                or not all(_is_finite_num(v) for v in uv)
            ):
                raise PackError(f"{rig_rel_path}: layer {lid!r} 'uv' must be finite [u0, v0, u1, v1].")
        grid = layer.get("grid")
        if grid is not None:
            if (
                not isinstance(grid, list)
                or len(grid) != 2
                or not all(_is_strict_int(v) and 1 <= v <= 32 for v in grid)
            ):
                raise PackError(f"{rig_rel_path}: layer {lid!r} 'grid' must be [nx, ny] in 1..32.")

    for lid, target_mask in mask_refs:
        if target_mask not in seen_ids:
            raise PackError(
                f"{rig_rel_path}: layer {lid!r} references unknown maskLayer {target_mask!r}."
            )

    variants = rig.get("variants")
    if variants is not None:
        if not isinstance(variants, dict):
            raise PackError(f"{rig_rel_path}: 'variants' must be an object.")
        for vid, vdef in variants.items():
            if not SAFE_PACK_ID_RE.match(vid):
                raise PackError(f"{rig_rel_path}: invalid variant id {vid!r}.")
            if not isinstance(vdef, dict):
                raise PackError(f"{rig_rel_path}: variant {vid!r} must be an object.")
            validate_theme_hint(vdef.get("themeHint"), f"{rig_rel_path}: variant {vid!r}")
            overrides = vdef.get("overrides", {})
            if not isinstance(overrides, dict):
                raise PackError(f"{rig_rel_path}: variant {vid!r} 'overrides' must be an object.")
            for target_id, ov in overrides.items():
                if not isinstance(target_id, str) or target_id not in seen_ids:
                    raise PackError(
                        f"{rig_rel_path}: variant {vid!r} override references unknown layer id {target_id!r}."
                    )
                if ov is None:
                    continue
                if isinstance(ov, str):
                    resolve_layer_ref(ov, f"{rig_rel_path}: variant {vid!r}.{target_id}")
                elif isinstance(ov, dict):
                    raw_ov_ref = ov.get("file") if ov.get("file") is not None else ov.get("src")
                    if raw_ov_ref is not None and not isinstance(raw_ov_ref, str):
                        raise PackError(
                            f"{rig_rel_path}: variant {vid!r} override for {target_id!r} has non-string file reference."
                        )
                    if isinstance(raw_ov_ref, str) and raw_ov_ref.strip():
                        resolve_layer_ref(
                            raw_ov_ref.strip(),
                            f"{rig_rel_path}: variant {vid!r}.{target_id}",
                        )
                else:
                    raise PackError(
                        f"{rig_rel_path}: variant {vid!r} override for {target_id!r} must be a string, object, or null."
                    )

    validate_dialogues(rig.get("dialogues"), f"{rig_rel_path}: dialogues")
    validate_interaction(rig.get("interaction"), f"{rig_rel_path}: interaction")
    validate_persona_hint(rig.get("personaHint"), f"{rig_rel_path}: personaHint")


def convert_legacy_rig_manifest(
    raw: dict[str, Any], source_dir: Path
) -> tuple[dict[str, Any], dict[str, Path]]:
    """
    Convert an object-map tight-crop manifest into canonical `schemaVersion: 1`
    `soft-mesh-v1` manifest and return `(rig_dict, {archive_rel_path: src_path})`.
    """
    canvas_w = int(raw.get("canvasW") or raw.get("canvasWidth") or 832)
    canvas_h = int(raw.get("canvasH") or raw.get("canvasHeight") or 1248)

    raw_anchors = raw.get("anchors") or {}
    anchors: dict[str, Any] = {}
    for k, v in raw_anchors.items():
        canonical_key = LEGACY_ANCHOR_RENAMES.get(k, k)
        anchors[canonical_key] = v
    anchors.setdefault("blushRadius", [0.044, 0.022])

    raw_layers = raw.get("layers")
    if not isinstance(raw_layers, dict) or not raw_layers:
        raise PackError("Legacy Live2D manifest must contain a non-empty 'layers' map.")

    ordered_layers: list[dict[str, Any]] = []
    files_to_copy: dict[str, Path] = {}
    fallback_z = 100
    root_dir = source_dir.resolve()

    for slot_key, meta in raw_layers.items():
        if not isinstance(meta, dict) or not isinstance(meta.get("file"), str):
            raise PackError(f"Legacy layer {slot_key!r} missing 'file' string.")
        src_rel = validate_rel_path(meta["file"])
        raw_path = root_dir / src_rel
        if raw_path.is_symlink():
            raise PackError(f"Symlink layer file rejected: {raw_path}")
        src_file = raw_path.resolve()
        if not src_file.is_relative_to(root_dir) or not src_file.is_file():
            raise PackError(f"Live2D layer file not found inside {root_dir}: {src_rel}")
        check_allowed_extension(src_file.name)

        dest_in_companion = src_rel if src_rel.startswith("layers/") else f"layers/{Path(src_rel).name}"
        dest_in_zip = f"companion/{dest_in_companion}"
        if dest_in_zip in files_to_copy and files_to_copy[dest_in_zip] != src_file:
            raise PackError(f"Colliding destination layer filename: {dest_in_zip}")
        files_to_copy[dest_in_zip] = src_file

        preset = LEGACY_SLOT_PRESETS.get(slot_key)
        if preset:
            entry: dict[str, Any] = dict(preset)
        else:
            fallback_z += 1
            entry = {
                "id": re.sub(r"[^a-zA-Z0-9_-]+", "-", slot_key).strip("-").lower() or f"layer-{fallback_z}",
                "z": fallback_z,
                "grid": [8, 8],
                "rig": "rigid",
            }
        entry["file"] = dest_in_companion
        if "uv" in meta:
            entry["uv"] = meta["uv"]
        if "boxPx" in meta:
            entry["boxPx"] = meta["boxPx"]
        if "texW" in meta:
            entry["texW"] = meta["texW"]
        if "texH" in meta:
            entry["texH"] = meta["texH"]
        ordered_layers.append(entry)

    ordered_layers.sort(key=lambda item: (item["z"], item["id"]))

    rig: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "renderer": "soft-mesh-v1",
        "canvasWidth": canvas_w,
        "canvasHeight": canvas_h,
        "camera": {
            "fovDeg": 30,
            "focusCenterY": 0.3725,
            "halfSpanX": 0.705,
            "halfSpanY": 0.76,
            "maxYawDeg": 2.2,
            "maxPitchDeg": 1.5,
        },
        "anchors": anchors,
        "layers": ordered_layers,
        "variants": {"default": {"label": "Default", "overrides": {}}},
        "moods": DEFAULT_MOODS,
    }
    return rig, files_to_copy


IMAGE_EXT_PRIORITY = {".webp": 0, ".avif": 1, ".jpg": 2, ".jpeg": 3, ".png": 4, ".svg": 5}


def discover_wallpapers(wallpapers_dir: Path) -> dict[str, Path]:
    found: dict[str, Path] = {}
    if wallpapers_dir.is_symlink():
        raise PackError(f"Symlink wallpapers directory rejected: {wallpapers_dir}")
    if not wallpapers_dir.is_dir():
        raise PackError(f"Wallpapers directory not found: {wallpapers_dir}")
    images = sorted(
        (
            p for p in wallpapers_dir.iterdir()
            if p.is_file() and not p.is_symlink() and p.suffix.lower() in ALLOWED_EXTS - {".json"}
        ),
        key=lambda p: (IMAGE_EXT_PRIORITY.get(p.suffix.lower(), 99), p.name.lower()),
    )
    for slot_key, patterns in WALLPAPER_PATTERNS.items():
        for img in images:
            stem = img.stem.lower()
            if any(pat in stem for pat in patterns):
                found[slot_key] = img
                break
    return found


def discover_sprites(sprites_dir: Path) -> dict[str, Path]:
    found: dict[str, Path] = {}
    if sprites_dir.is_symlink():
        raise PackError(f"Symlink sprites directory rejected: {sprites_dir}")
    if not sprites_dir.is_dir():
        raise PackError(f"Sprites directory not found: {sprites_dir}")
    images = sorted(
        (
            p for p in sprites_dir.iterdir()
            if p.is_file() and not p.is_symlink() and p.suffix.lower() in ALLOWED_EXTS - {".json"}
        ),
        key=lambda p: (IMAGE_EXT_PRIORITY.get(p.suffix.lower(), 99), p.name.lower()),
    )
    for mood in SPRITE_MOODS:
        for img in images:
            stem = img.stem.lower()
            if stem == mood or stem.endswith(f"-{mood}") or stem.endswith(f"_{mood}"):
                found[mood] = img
                break
    return found


def load_prepared_directory(input_dir: Path) -> dict[str, bytes]:
    if input_dir.is_symlink():
        raise PackError(f"Symlinks are forbidden inside packs: {input_dir}")
    if not input_dir.is_dir():
        raise PackError(f"Input directory not found: {input_dir}")
    root = input_dir.resolve()
    payload: dict[str, bytes] = {}
    total_bytes = 0
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise PackError(f"Symlinks are forbidden inside packs: {path}")
        if not path.is_file():
            continue
        if len(payload) >= MAX_ENTRY_COUNT:
            raise PackError(f"Pack exceeds limit of {MAX_ENTRY_COUNT} files.")
        rel = path.relative_to(root).as_posix()
        clean = validate_rel_path(rel)
        check_allowed_extension(clean)
        is_json = clean.lower().endswith(".json")
        max_b = MAX_MANIFEST_BYTES if is_json else MAX_SINGLE_FILE_BYTES
        label = f"Manifest {clean!r}" if is_json else f"File {clean!r}"
        data = read_bounded_bytes(path, max_b, label)
        total_bytes += len(data)
        if total_bytes > MAX_PACK_UNCOMPRESSED_BYTES:
            raise PackError(
                f"Total uncompressed pack size ({total_bytes} bytes) exceeds 64 MiB limit."
            )
        payload[clean] = data
    if "pack.json" not in payload:
        raise PackError(f"pack.json missing at root of {input_dir}")
    return payload


def assemble_from_args(args: argparse.Namespace) -> dict[str, bytes]:
    if not args.id or not args.name:
        raise PackError("Assembly mode requires --id and --name (or use --input <dir>).")
    if not SAFE_PACK_ID_RE.match(args.id):
        raise PackError(f"Invalid --id {args.id!r}: must match {SAFE_PACK_ID_RE.pattern}.")
    if args.accent and not HEX_COLOR_RE.match(args.accent):
        raise PackError(f"Invalid --accent {args.accent!r}: expected '#RRGGBB'.")

    payload: dict[str, bytes] = {}
    wallpapers_map: dict[str, str] = {}

    detected_wp: dict[str, Path] = {}
    if args.wallpapers_dir:
        detected_wp.update(discover_wallpapers(Path(args.wallpapers_dir)))
    for slot_key, cli_slug in WALLPAPER_SLOTS:
        explicit = getattr(args, cli_slug.replace("-", "_"), None)
        if explicit:
            p = Path(explicit)
            if p.is_symlink():
                raise PackError(f"Symlink wallpaper rejected for --{cli_slug}: {p}")
            if not p.is_file():
                raise PackError(f"Wallpaper file not found for --{cli_slug}: {p}")
            detected_wp[slot_key] = p

    for slot_key, cli_slug in WALLPAPER_SLOTS:
        src = detected_wp.get(slot_key)
        if not src:
            continue
        if src.is_symlink():
            raise PackError(f"Symlink wallpaper rejected for {slot_key}: {src}")
        ext = src.suffix.lower()
        check_allowed_extension(src.name)
        dest_rel = f"wallpapers/{cli_slug}{ext}"
        payload[dest_rel] = read_bounded_bytes(src, MAX_SINGLE_FILE_BYTES, f"File {dest_rel!r}")
        wallpapers_map[slot_key] = dest_rel

    companion_obj: dict[str, Any] = {}
    if args.display_name:
        companion_obj["displayName"] = args.display_name

    rig_dict: dict[str, Any] | None = None
    if args.live2d_dir:
        raw_l2d_dir = Path(args.live2d_dir)
        if raw_l2d_dir.is_symlink():
            raise PackError(f"Symlink --live2d-dir rejected: {raw_l2d_dir}")
        l2d_dir = raw_l2d_dir.resolve()
        manifest_file = l2d_dir / "manifest.json"
        if manifest_file.is_symlink():
            raise PackError(f"Symlink manifest.json rejected in --live2d-dir: {manifest_file}")
        if not manifest_file.is_file():
            raise PackError(f"manifest.json not found in --live2d-dir: {l2d_dir}")
        raw_manifest_bytes = read_bounded_bytes(
            manifest_file, MAX_MANIFEST_BYTES, "Manifest 'companion/manifest.json'"
        )
        raw_rig = json.loads(raw_manifest_bytes.decode("utf-8"))
        if isinstance(raw_rig.get("layers"), list):
            rig_dict = raw_rig
            rig_dict.setdefault("schemaVersion", SCHEMA_VERSION)

            def copy_rig_asset(raw_ref: str) -> None:
                rel = validate_rel_path(raw_ref)
                raw_p = l2d_dir / rel
                if raw_p.is_symlink():
                    raise PackError(f"Symlink asset rejected inside --live2d-dir: {raw_p}")
                src_path = raw_p.resolve()
                if not src_path.is_relative_to(l2d_dir) or not src_path.is_file():
                    raise PackError(f"Live2D asset missing inside {l2d_dir}: {rel}")
                check_allowed_extension(src_path.name)
                dest_rel = rel if rel.startswith("companion/") else f"companion/{rel}"
                max_b = MAX_MANIFEST_BYTES if dest_rel.lower().endswith(".json") else MAX_SINGLE_FILE_BYTES
                payload[dest_rel] = read_bounded_bytes(src_path, max_b, f"File {dest_rel!r}")

            for layer in rig_dict["layers"]:
                copy_rig_asset(layer.get("file") or layer.get("src") or "")
            for vdef in (rig_dict.get("variants") or {}).values():
                if not isinstance(vdef, dict):
                    continue
                for ov in (vdef.get("overrides") or {}).values():
                    if isinstance(ov, str):
                        copy_rig_asset(ov)
                    elif isinstance(ov, dict) and (ov.get("file") or ov.get("src")):
                        copy_rig_asset(ov.get("file") or ov.get("src"))
        elif isinstance(raw_rig.get("layers"), dict):
            rig_dict, layer_files = convert_legacy_rig_manifest(raw_rig, l2d_dir)
            for dest_rel, src_path in layer_files.items():
                payload[dest_rel] = read_bounded_bytes(
                    src_path, MAX_SINGLE_FILE_BYTES, f"File {dest_rel!r}"
                )
        else:
            raise PackError(f"Unrecognized manifest.json format in {l2d_dir}")

    # Optional --variant <id>=<dir> (overrides layers whose filename matches or via variant.json)
    if args.variant:
        if rig_dict is None:
            raise PackError("--variant requires --live2d-dir.")
        variants_map = rig_dict.setdefault(
            "variants", {"default": {"label": "Default", "overrides": {}}}
        )
        for spec in args.variant:
            if "=" not in spec:
                raise PackError(f"Invalid --variant {spec!r}; expected '<id>=<dir>'.")
            vid, vdir_str = spec.split("=", 1)
            if not SAFE_PACK_ID_RE.match(vid):
                raise PackError(f"Invalid variant id {vid!r}.")
            raw_vdir = Path(vdir_str)
            if raw_vdir.is_symlink():
                raise PackError(f"Symlink variant directory rejected for {vid!r}: {raw_vdir}")
            vdir = raw_vdir.resolve()
            if not vdir.is_dir():
                raise PackError(f"Variant directory not found: {vdir}")
            overrides: dict[str, Any] = {}
            vjson = vdir / "variant.json"
            v_theme_hint: str | None = None
            if vjson.is_symlink():
                raise PackError(f"Symlink variant.json rejected in variant {vid!r}: {vjson}")
            if vjson.is_file():
                vjson_bytes = read_bounded_bytes(
                    vjson, MAX_MANIFEST_BYTES, f"Variant {vid!r} variant.json"
                )
                vmeta = json.loads(vjson_bytes.decode("utf-8"))
                label = str(vmeta.get("label") or vid)
                if "themeHint" in vmeta and vmeta["themeHint"] is not None:
                    validate_theme_hint(vmeta["themeHint"], f"variant {vid!r}")
                    v_theme_hint = vmeta["themeHint"]
                variant_dest_sources: dict[str, Path] = {}
                for lid, ov in (vmeta.get("overrides") or {}).items():
                    if ov is None:
                        overrides[lid] = None
                        continue
                    if isinstance(ov, str):
                        fname = ov
                    elif isinstance(ov, dict):
                        raw_ref = ov.get("file") if ov.get("file") is not None else ov.get("src")
                        if isinstance(raw_ref, str):
                            raw_ref = raw_ref.strip()
                        if raw_ref is None or raw_ref == "":
                            overrides[lid] = {
                                k: v for k, v in ov.items() if k not in ("file", "src")
                            }
                            continue
                        if not isinstance(raw_ref, str):
                            raise PackError(
                                f"Variant {vid!r} override for {lid!r} has non-string file reference."
                            )
                        fname = raw_ref
                    else:
                        raise PackError(
                            f"Variant {vid!r} override for {lid!r} must be a string, object, or null."
                        )
                    clean = validate_rel_path(fname)
                    raw_src = vdir / clean
                    if raw_src.is_symlink():
                        raise PackError(f"Symlink asset rejected inside variant {vid!r}: {raw_src}")
                    src_p = raw_src.resolve()
                    if not src_p.is_relative_to(vdir) or not src_p.is_file():
                        raise PackError(f"Variant {vid!r} file missing or outside {vdir}: {clean}")
                    check_allowed_extension(src_p.name)
                    dest_in_comp = f"variants/{vid}/{Path(clean).name}"
                    prev_src = variant_dest_sources.get(dest_in_comp)
                    if prev_src is not None and prev_src != src_p:
                        prev_rel = prev_src.relative_to(vdir).as_posix()
                        raise PackError(
                            f"Colliding destination filename in variant {vid!r}: "
                            f"{clean!r} conflicts with {prev_rel!r} -> {dest_in_comp!r}"
                        )
                    variant_dest_sources[dest_in_comp] = src_p
                    dest_zip_path = f"companion/{dest_in_comp}"
                    payload[dest_zip_path] = read_bounded_bytes(
                        src_p, MAX_SINGLE_FILE_BYTES, f"File {dest_zip_path!r}"
                    )
                    overrides[lid] = (
                        dest_in_comp
                        if isinstance(ov, str)
                        else {**{k: v for k, v in ov.items() if k != "src"}, "file": dest_in_comp}
                    )
            else:
                label = vid
                by_filename: dict[str, str] = {}
                for layer in rig_dict["layers"]:
                    layer_ref = layer.get("file") or layer.get("src") or ""
                    if layer_ref:
                        by_filename[Path(layer_ref).name] = layer["id"]
                for p in sorted(vdir.iterdir()):
                    if p.is_symlink():
                        raise PackError(f"Symlink asset rejected inside variant {vid!r}: {p}")
                    if not p.is_file() or p.suffix.lower() not in ALLOWED_EXTS - {".json"}:
                        continue
                    resolved_p = p.resolve()
                    if not resolved_p.is_relative_to(vdir):
                        raise PackError(f"Variant {vid!r} file escapes directory: {p}")
                    target_lid = by_filename.get(p.name) or p.stem
                    dest_in_comp = f"variants/{vid}/{p.name}"
                    dest_zip_path = f"companion/{dest_in_comp}"
                    payload[dest_zip_path] = read_bounded_bytes(
                        resolved_p, MAX_SINGLE_FILE_BYTES, f"File {dest_zip_path!r}"
                    )
                    overrides[target_lid] = dest_in_comp
            v_entry: dict[str, Any] = {"label": label, "overrides": overrides}
            if v_theme_hint is not None:
                v_entry["themeHint"] = v_theme_hint
            variants_map[vid] = v_entry

    # Optional --variant-theme <id>=<light|dark|any>
    if args.variant_theme:
        if rig_dict is None:
            raise PackError("--variant-theme requires --live2d-dir.")
        variants_map = rig_dict.setdefault(
            "variants", {"default": {"label": "Default", "overrides": {}}}
        )
        for spec in args.variant_theme:
            if "=" not in spec:
                raise PackError(
                    f"Invalid --variant-theme {spec!r}; expected '<id>=<light|dark|any>'."
                )
            vid, hint = spec.split("=", 1)
            validate_theme_hint(hint, f"--variant-theme {vid!r}")
            if vid not in variants_map:
                raise PackError(f"--variant-theme references unknown variant id {vid!r}.")
            variants_map[vid]["themeHint"] = hint

    # Optional v1.1 --dialogues <json>
    dialogues_obj: dict[str, Any] | None = None
    if args.dialogues:
        dpath = Path(args.dialogues)
        if dpath.is_symlink():
            raise PackError(f"Symlink dialogues JSON rejected: {dpath}")
        if not dpath.is_file():
            raise PackError(f"Dialogues JSON file not found: {dpath}")
        raw_bytes = read_bounded_bytes(dpath, MAX_MANIFEST_BYTES, "Dialogues JSON")
        try:
            dialogues_obj = json.loads(raw_bytes.decode("utf-8"))
        except UnicodeDecodeError as exc:
            raise PackError(f"Dialogues JSON must be valid UTF-8: {exc}") from exc
        validate_dialogues(dialogues_obj, "--dialogues")

    # Optional v1.1 --head-zone / --gyro-scale
    interaction_obj: dict[str, Any] | None = None
    if args.head_zone is not None or args.gyro_scale is not None:
        interaction_obj = {}
        if args.head_zone is not None:
            parts = [p.strip() for p in args.head_zone.split(",")]
            if len(parts) != 2:
                raise PackError(f"Invalid --head-zone {args.head_zone!r}; expected 'minV,maxV'.")
            try:
                interaction_obj["headZoneV"] = [float(parts[0]), float(parts[1])]
            except ValueError as exc:
                raise PackError(f"Invalid numeric --head-zone {args.head_zone!r}.") from exc
        if args.gyro_scale is not None:
            interaction_obj["gyroScale"] = float(args.gyro_scale)
        validate_interaction(interaction_obj, "CLI interaction options")

    persona_hint: str | None = None
    if args.persona_hint is not None:
        validate_persona_hint(args.persona_hint, "--persona-hint")
        persona_hint = args.persona_hint

    if rig_dict is not None:
        if dialogues_obj is not None:
            rig_dict["dialogues"] = dialogues_obj
        if interaction_obj is not None:
            merged_int = dict(rig_dict.get("interaction") or {})
            merged_int.update(interaction_obj)
            validate_interaction(merged_int, "companion/manifest.json interaction")
            rig_dict["interaction"] = merged_int
        if persona_hint is not None:
            rig_dict["personaHint"] = persona_hint
        payload["companion/manifest.json"] = (
            json.dumps(rig_dict, indent=2, ensure_ascii=False) + "\n"
        ).encode("utf-8")
        companion_obj["live2dManifest"] = "companion/manifest.json"
        if isinstance(rig_dict.get("variants"), dict) and rig_dict["variants"]:
            companion_obj["defaultVariant"] = "default" if "default" in rig_dict["variants"] else next(iter(rig_dict["variants"]))
            pack_variants: list[dict[str, Any]] = []
            for vid, vdef in rig_dict["variants"].items():
                pv: dict[str, Any] = {
                    "id": vid,
                    "label": str(vdef.get("label") or vid),
                    "manifest": "companion/manifest.json",
                }
                if vdef.get("themeHint") is not None:
                    pv["themeHint"] = vdef["themeHint"]
                pack_variants.append(pv)
            companion_obj["variants"] = pack_variants
    else:
        if dialogues_obj is not None:
            companion_obj["dialogues"] = dialogues_obj
        if interaction_obj is not None:
            companion_obj["interaction"] = interaction_obj
        if persona_hint is not None:
            companion_obj["personaHint"] = persona_hint

    mood_sprites: dict[str, str] = {}
    if args.sprites_dir:
        for mood, src_p in discover_sprites(Path(args.sprites_dir)).items():
            ext = src_p.suffix.lower()
            dest_rel = f"companion/sprites/{mood}{ext}"
            payload[dest_rel] = read_bounded_bytes(
                src_p, MAX_SINGLE_FILE_BYTES, f"File {dest_rel!r}"
            )
            mood_sprites[mood] = dest_rel

    if args.fallback_sprite:
        fb = Path(args.fallback_sprite)
        if fb.is_symlink():
            raise PackError(f"Symlink fallback sprite rejected: {fb}")
        if not fb.is_file():
            raise PackError(f"Fallback sprite not found: {fb}")
        check_allowed_extension(fb.name)
        dest_rel = f"companion/sprites/fallback{fb.suffix.lower()}"
        payload[dest_rel] = read_bounded_bytes(
            fb, MAX_SINGLE_FILE_BYTES, f"File {dest_rel!r}"
        )
        companion_obj["fallbackSprite"] = dest_rel
    elif "idle" in mood_sprites:
        companion_obj["fallbackSprite"] = mood_sprites["idle"]
    elif mood_sprites:
        companion_obj["fallbackSprite"] = next(iter(mood_sprites.values()))

    if mood_sprites:
        companion_obj["moodSprites"] = mood_sprites

    pack_manifest: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "id": args.id,
        "name": args.name,
        "version": args.version,
        "author": args.author or "",
        "license": args.license or "",
        "accentHex": args.accent,
    }
    if wallpapers_map:
        pack_manifest["wallpapers"] = wallpapers_map
    if companion_obj:
        pack_manifest["companion"] = companion_obj

    payload["pack.json"] = (
        json.dumps(pack_manifest, indent=2, ensure_ascii=False) + "\n"
    ).encode("utf-8")
    return payload


def validate_payload(payload: dict[str, bytes]) -> dict[str, Any]:
    if len(payload) > MAX_ENTRY_COUNT:
        raise PackError(f"Pack has {len(payload)} files, exceeding limit of {MAX_ENTRY_COUNT}.")
    total_bytes = 0
    for rel, data in payload.items():
        validate_rel_path(rel)
        check_allowed_extension(rel)
        size = len(data)
        if size > MAX_SINGLE_FILE_BYTES:
            raise PackError(f"File {rel!r} ({size} bytes) exceeds 16 MiB limit.")
        if rel.endswith(".json") and size > MAX_MANIFEST_BYTES:
            raise PackError(f"Manifest {rel!r} ({size} bytes) exceeds 1 MiB limit.")
        total_bytes += size
        if total_bytes > MAX_PACK_UNCOMPRESSED_BYTES:
            raise PackError(
                f"Total uncompressed pack size ({total_bytes} bytes) exceeds 64 MiB limit."
            )

    if "pack.json" not in payload:
        raise PackError("Archive must contain 'pack.json' at root.")
    manifest = json.loads(payload["pack.json"].decode("utf-8"))
    available = set(payload.keys())
    validate_pack_manifest(manifest, available)

    rig_paths: set[str] = set()
    comp = manifest.get("companion") or {}
    if comp.get("live2dManifest"):
        rig_paths.add(validate_rel_path(comp["live2dManifest"]))
    for v in comp.get("variants") or []:
        if isinstance(v, dict) and v.get("manifest"):
            rig_paths.add(validate_rel_path(v["manifest"]))

    rig_layer_count = 0
    for rig_path in sorted(rig_paths):
        rig = json.loads(payload[rig_path].decode("utf-8"))
        validate_rig_manifest(rig, rig_path, available)
        rig_layer_count = max(rig_layer_count, len(rig.get("layers", [])))

    return {
        "id": manifest["id"],
        "name": manifest["name"],
        "files": len(payload),
        "uncompressedBytes": total_bytes,
        "wallpapers": len((manifest.get("wallpapers") or {}).keys()),
        "live2dLayers": rig_layer_count,
    }


def write_deterministic_zip(payload: dict[str, bytes], out_path: Path) -> str:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_fd, tmp_name = tempfile.mkstemp(
        prefix=f".{out_path.name}.",
        suffix=".tmp",
        dir=str(out_path.parent),
    )
    os.close(tmp_fd)
    tmp_path = Path(tmp_name)
    try:
        with zipfile.ZipFile(
            tmp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6
        ) as zf:
            for rel in sorted(payload.keys()):
                info = zipfile.ZipInfo(filename=rel, date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = (
                    zipfile.ZIP_STORED
                    if Path(rel).suffix.lower() in {".webp", ".png", ".jpg", ".jpeg", ".avif"}
                    else zipfile.ZIP_DEFLATED
                )
                info.external_attr = 0o644 << 16
                zf.writestr(info, payload[rel])
        digest = sha256_file(tmp_path)
        os.replace(tmp_path, out_path)
        return digest
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def verify_zip_archive(zip_path: Path) -> dict[str, Any]:
    if zip_path.is_symlink():
        raise PackError(f"Symlink zip archive rejected: {zip_path}")
    if not zip_path.is_file():
        raise PackError(f"Zip archive not found: {zip_path}")
    raw_payload: dict[str, bytes] = {}
    top_level_segments: set[str] = set()
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > MAX_RAW_ZIP_ENTRIES:
            raise PackError(
                f"Archive raw entry count ({len(infos)}) exceeds {MAX_RAW_ZIP_ENTRIES}."
            )
        file_count = 0
        total = 0
        for info in infos:
            # Reject POSIX symlinks encoded in external_attr before any metadata skip.
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise PackError(f"Symlink zip entry rejected: {info.filename!r}")
            clean = validate_rel_path(info.filename, allow_dir=info.is_dir())
            if is_ignored_archive_metadata(clean):
                continue
            top_level_segments.add(clean.split("/", 1)[0])
            if info.is_dir():
                continue
            file_count += 1
            if file_count > MAX_ENTRY_COUNT:
                raise PackError(f"Archive file count ({file_count}) exceeds {MAX_ENTRY_COUNT}.")
            check_allowed_extension(clean)
            if clean in raw_payload:
                raise PackError(f"Duplicate archive entry: {clean!r}")
            is_json = clean.lower().endswith(".json")
            entry_limit = MAX_MANIFEST_BYTES if is_json else MAX_SINGLE_FILE_BYTES
            with zf.open(info, "r") as fp:
                chunks: list[bytes] = []
                entry_size = 0
                while True:
                    chunk = fp.read(65536)
                    if not chunk:
                        break
                    entry_size += len(chunk)
                    total += len(chunk)
                    if entry_size > entry_limit:
                        limit_label = "1 MiB manifest" if is_json else "16 MiB uncompressed"
                        raise PackError(f"Entry {clean!r} exceeds {limit_label} limit.")
                    if total > MAX_PACK_UNCOMPRESSED_BYTES:
                        raise PackError("Archive exceeds 64 MiB total uncompressed limit.")
                    chunks.append(chunk)
                raw_payload[clean] = b"".join(chunks)
    payload = strip_single_top_level_dir(raw_payload, top_level_segments)
    summary = validate_payload(payload)
    summary["compressedBytes"] = zip_path.stat().st_size
    summary["sha256"] = sha256_file(zip_path)
    return summary


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Build or validate a Prisme Concord Companion & Theme Pack (.zip)."
    )
    p.add_argument("--input", help="Prepared pack directory containing pack.json")
    p.add_argument("--output", help="Destination .zip path")
    p.add_argument("--verify-only", metavar="ZIP", help="Validate an existing .zip archive")

    g = p.add_argument_group("assembly options (when --input is omitted)")
    g.add_argument("--id", help="Pack ID (^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$)")
    g.add_argument("--name", help="Human-readable pack name")
    g.add_argument("--version", default="1.0.0", help="Pack version (default: 1.0.0)")
    g.add_argument("--author", default="", help="Author attribution")
    g.add_argument("--license", default="", help="Asset license (e.g. CC-BY-4.0)")
    g.add_argument("--accent", default="#C8A97E", help="Default #RRGGBB accent color")
    g.add_argument("--display-name", help="Companion display name")
    g.add_argument("--wallpapers-dir", help="Directory containing aspect day/night wallpapers")
    for _, cli_slug in WALLPAPER_SLOTS:
        g.add_argument(f"--{cli_slug}", help=f"Explicit wallpaper image for {cli_slug}")
    g.add_argument("--live2d-dir", help="Directory containing manifest.json and layer textures")
    g.add_argument(
        "--variant",
        action="append",
        metavar="ID=DIR",
        help="Optional outfit/appearance variant override directory (repeatable)",
    )
    g.add_argument(
        "--variant-theme",
        action="append",
        metavar="ID=HINT",
        help="Optional v1.1 themeHint for a variant (light|dark|any, repeatable)",
    )
    g.add_argument(
        "--dialogues",
        metavar="JSON",
        help="Optional v1.1 plain-text companion dialogues JSON file",
    )
    g.add_argument(
        "--persona-hint",
        metavar="TEXT",
        help="Optional plain-text response-style reference hint (<= 400 chars, BYOK AI opt-in only)",
    )
    g.add_argument(
        "--head-zone",
        metavar="MIN,MAX",
        help="Optional v1.1 head-pat vertical hit-zone (e.g. 0.0,0.38)",
    )
    g.add_argument(
        "--gyro-scale",
        type=float,
        metavar="FLOAT",
        help="Optional v1.1 gyroscope parallax scale in [0.0, 2.5]",
    )
    g.add_argument("--sprites-dir", help="Directory containing static mood sprites (idle/done/...)")
    g.add_argument("--fallback-sprite", help="Explicit static fallback sprite image")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    try:
        if args.verify_only:
            summary = verify_zip_archive(Path(args.verify_only))
            print(json.dumps({"ok": True, "mode": "verify", **summary}, indent=2, ensure_ascii=False))
            return 0

        if not args.output:
            raise PackError("Missing required --output <path.zip>.")

        if args.input:
            payload = load_prepared_directory(Path(args.input))
        else:
            payload = assemble_from_args(args)

        summary = validate_payload(payload)
        out_path = Path(args.output)
        sha256 = write_deterministic_zip(payload, out_path)
        # Re-read the written archive through the full Zip-Slip & size verifier.
        verified = verify_zip_archive(out_path)
        verified["sha256"] = sha256
        verified["output"] = str(out_path)
        print(json.dumps({"ok": True, "mode": "build", **verified}, indent=2, ensure_ascii=False))
        return 0
    except (PackError, json.JSONDecodeError, zipfile.BadZipFile, OSError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
