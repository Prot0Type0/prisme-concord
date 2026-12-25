#!/usr/bin/env python3
"""
Unit & security test suite for `scripts/build-companion-pack.py`.

Uses only the Python 3 standard library and writes exclusively to ephemeral
temporary directories (zero committed binary fixtures or `.zip` artifacts).
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import warnings
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CLI = REPO_ROOT / "scripts" / "build-companion-pack.py"

# Minimal synthetic 1x1 WebP / PNG header fixtures
DUMMY_WEBP = (
    b"RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f"
    b"\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"
)
DUMMY_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
    b"\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
)


def run_cli(*args: str) -> tuple[int, dict]:
    proc = subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    raw = (proc.stdout if proc.returncode == 0 else proc.stderr).strip()
    data = json.loads(raw) if raw else {}
    return proc.returncode, data


def write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2), encoding="utf-8")


class CompanionPackCliTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="prisme_pack_test_")
        self.work = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_canonical_soft_mesh_assembly_and_verify(self) -> None:
        wp_dir = self.work / "wallpapers"
        for name in [
            "bg-desktop-day.png",
            "bg-desktop-day.webp",
            "bg-desktop-night.webp",
            "bg-fold-day.webp",
            "bg-fold-night.webp",
            "bg-mobile-day.webp",
            "bg-mobile-night.webp",
        ]:
            write_bytes(wp_dir / name, DUMMY_WEBP if name.endswith(".webp") else DUMMY_PNG)

        l2d_dir = self.work / "live2d"
        for fname in [
            "layers/body.webp",
            "layers/head.webp",
            "layers/eye_mask.webp",
            "layers/irises.webp",
            "variants/inline_alt/body.webp",
        ]:
            write_bytes(l2d_dir / fname, DUMMY_WEBP)
        write_json(
            l2d_dir / "manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "soft-mesh-v1",
                "canvasWidth": 832,
                "canvasHeight": 1248,
                "camera": {"focusCenterY": 0.3725, "halfSpanX": 0.705, "halfSpanY": 0.76},
                "anchors": {"neckPivot": [0.5, 0.3], "chestCenter": [0.5, 0.48]},
                "layers": [
                    {
                        "id": "body",
                        "file": "layers/body.webp",
                        "z": 10,
                        "uv": [0, 0.2, 1, 1],
                        "grid": [10, 10],
                        "rig": "body",
                        "anchor": "root",
                    },
                    {
                        "id": "head-base",
                        "file": "layers/head.webp",
                        "z": 20,
                        "uv": [0.3, 0.1, 0.7, 0.35],
                        "grid": [8, 8],
                        "rig": "head",
                        "anchor": "head",
                        "role": "face-base",
                    },
                    {
                        "id": "eye-mask",
                        "file": "layers/eye_mask.webp",
                        "z": 21,
                        "grid": [8, 8],
                        "rig": "head",
                        "anchor": "head",
                        "role": "eye-mask",
                    },
                    {
                        "id": "irises",
                        "file": "layers/irises.webp",
                        "z": 22,
                        "grid": [8, 8],
                        "rig": "head",
                        "anchor": "head",
                        "role": "iris",
                        "maskLayer": "eye-mask",
                    },
                ],
                "variants": {
                    "default": {"label": "Default", "overrides": {}},
                    "inline_alt": {
                        "label": "Inline Alt",
                        "overrides": {"body": "variants/inline_alt/body.webp"},
                    },
                },
            },
        )

        var_dir = self.work / "var_casual"
        write_bytes(var_dir / "body.webp", DUMMY_WEBP)

        sp_dir = self.work / "sprites"
        for mood in ["avatar-idle.webp", "avatar-done.webp", "sleeping.webp"]:
            write_bytes(sp_dir / mood, DUMMY_WEBP)

        out_zip = self.work / "out" / "canonical.zip"
        rc, res = run_cli(
            "--id", "sample-atelier-v1",
            "--name", "Sample Atelier",
            "--author", "Unit Test",
            "--license", "CC-BY-4.0",
            "--accent", "#C8A97E",
            "--display-name", "Guide",
            "--wallpapers-dir", str(wp_dir),
            "--live2d-dir", str(l2d_dir),
            "--variant", f"casual={var_dir}",
            "--sprites-dir", str(sp_dir),
            "--output", str(out_zip),
        )
        self.assertEqual(rc, 0, res)
        self.assertTrue(res.get("ok"))
        self.assertEqual(res["wallpapers"], 6)
        self.assertEqual(res["live2dLayers"], 4)

        with zipfile.ZipFile(out_zip) as zf:
            names = set(zf.namelist())
            self.assertIn("wallpapers/desktop-day.webp", names)
            self.assertNotIn("wallpapers/desktop-day.png", names)
            self.assertIn("companion/variants/inline_alt/body.webp", names)
            self.assertIn("companion/variants/casual/body.webp", names)
            pack_json = json.loads(zf.read("pack.json"))
            self.assertEqual(
                pack_json["companion"]["fallbackSprite"],
                "companion/sprites/idle.webp",
            )
            self.assertEqual(
                {v["id"] for v in pack_json["companion"]["variants"]},
                {"default", "inline_alt", "casual"},
            )

        rc_v, res_v = run_cli("--verify-only", str(out_zip))
        self.assertEqual(rc_v, 0, res_v)
        self.assertEqual(res_v["sha256"], res["sha256"])

    def test_legacy_object_map_rig_auto_upgrade(self) -> None:
        leg_dir = self.work / "legacy_rig"
        legacy_slots = {
            "wingL": "appendage_l.webp",
            "wingR": "appendage_r.webp",
            "backHair": "back_hair.webp",
            "body": "body.webp",
            "halo": "crest.webp",
            "sclera": "head_base.webp",
            "eyeMask": "eye_mask.webp",
            "irises": "irises.webp",
            "halfBlink": "head_half_blink.webp",
            "closed": "head_closed.webp",
            "mouthA": "mouth_open.webp",
            "mouthO": "mouth_round.webp",
            "frontHair": "front_hair.webp",
            "rose": "ornament.webp",
        }
        legacy_layers = {}
        for slot_key, fname in legacy_slots.items():
            write_bytes(leg_dir / fname, DUMMY_WEBP)
            legacy_layers[slot_key] = {
                "file": fname,
                "uv": [0.1, 0.1, 0.9, 0.9],
                "texW": 256,
                "texH": 256,
            }
        write_json(
            leg_dir / "manifest.json",
            {
                "canvasW": 832,
                "canvasH": 1248,
                "anchors": {
                    "neck": [0.52, 0.29],
                    "faceCenter": [0.50, 0.22],
                    "chestCenter": [0.52, 0.47],
                    "blushL": [0.43, 0.25],
                    "blushR": [0.57, 0.24],
                    "wingRootL": [0.38, 0.33],
                    "wingRootR": [0.62, 0.33],
                },
                "layers": legacy_layers,
            },
        )

        out_zip = self.work / "out" / "legacy.zip"
        rc, res = run_cli(
            "--id", "legacy-upgraded",
            "--name", "Legacy Upgraded",
            "--live2d-dir", str(leg_dir),
            "--output", str(out_zip),
        )
        self.assertEqual(rc, 0, res)
        self.assertEqual(res["live2dLayers"], 14)

        with zipfile.ZipFile(out_zip) as zf:
            rig = json.loads(zf.read("companion/manifest.json"))
            self.assertEqual(rig["schemaVersion"], 1)
            self.assertEqual(rig["renderer"], "soft-mesh-v1")
            self.assertAlmostEqual(rig["camera"]["focusCenterY"], 0.3725)
            self.assertIn("neckPivot", rig["anchors"])
            self.assertNotIn("neck", rig["anchors"])
            self.assertEqual(rig["anchors"]["blushRadius"], [0.044, 0.022])
            self.assertIn("blushLeft", rig["anchors"])
            self.assertIn("appendageRight", rig["anchors"])
            zs = [layer["z"] for layer in rig["layers"]]
            self.assertEqual(zs, sorted(zs))
            back_hair = next(l for l in rig["layers"] if l["id"] == "back-hair")
            self.assertEqual(back_hair["anchor"], "neck")
            self.assertEqual(back_hair["pivot"], "neckPivot")
            body_layer = next(l for l in rig["layers"] if l["id"] == "body")
            self.assertAlmostEqual(body_layer["neckFollow"]["cutoffV"], 0.07)
            iris_layer = next(l for l in rig["layers"] if l["id"] == "irises")
            self.assertEqual(iris_layer["maskLayer"], "eye-mask")
            self.assertAlmostEqual(iris_layer["iris"]["maxShiftX"], 0.018)
            self.assertAlmostEqual(iris_layer["iris"]["maxShiftY"], 0.008)

    def test_prepared_parallax_input_and_deterministic_sha256(self) -> None:
        prep_dir = self.work / "prepared"
        write_bytes(prep_dir / "companion/bg.webp", DUMMY_WEBP)
        write_bytes(prep_dir / "companion/fg.webp", DUMMY_WEBP)
        write_json(
            prep_dir / "companion/manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "parallax-2d",
                "layers": [
                    {"id": "bg", "src": "bg.webp", "z": 1, "sway": {"parallaxX": 0.02}},
                    {"id": "fg", "src": "fg.webp", "z": 2, "sway": {"parallaxX": 0.05}},
                ],
            },
        )
        write_json(
            prep_dir / "pack.json",
            {
                "schemaVersion": 1,
                "id": "parallax-demo",
                "name": "Parallax Demo",
                "companion": {"live2dManifest": "companion/manifest.json"},
            },
        )
        out_a = self.work / "out" / "a.zip"
        out_b = self.work / "out" / "b.zip"
        rc_a, res_a = run_cli("--input", str(prep_dir), "--output", str(out_a))
        rc_b, res_b = run_cli("--input", str(prep_dir), "--output", str(out_b))
        self.assertEqual(rc_a, 0, res_a)
        self.assertEqual(rc_b, 0, res_b)
        self.assertEqual(res_a["sha256"], res_b["sha256"])

    def test_negative_security_and_schema_rejections(self) -> None:
        # 1. Zip-Slip traversal
        slip_zip = self.work / "slip.zip"
        with zipfile.ZipFile(slip_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "ok", "name": "ok"}))
            zf.writestr("../escape.webp", DUMMY_WEBP)
        rc, err = run_cli("--verify-only", str(slip_zip))
        self.assertEqual(rc, 1)
        self.assertFalse(err.get("ok", True))

        # 2. POSIX symlink zip entry
        sym_zip = self.work / "symlink.zip"
        with zipfile.ZipFile(sym_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "ok", "name": "ok"}))
            zi = zipfile.ZipInfo("wallpapers/link.webp")
            zi.external_attr = 0o120777 << 16
            zf.writestr(zi, "/etc/passwd")
        rc, err = run_cli("--verify-only", str(sym_zip))
        self.assertEqual(rc, 1)
        self.assertIn("Symlink", err.get("error", ""))

        # 3. Disallowed extension (.js)
        ext_zip = self.work / "evil_ext.zip"
        with zipfile.ZipFile(ext_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "ok", "name": "ok"}))
            zf.writestr("evil.js", "alert(1)")
        rc, err = run_cli("--verify-only", str(ext_zip))
        self.assertEqual(rc, 1)
        self.assertIn("Disallowed", err.get("error", ""))

        # 4. Invalid pack ID
        rc, err = run_cli(
            "--id", "../bad",
            "--name", "Bad",
            "--output", str(self.work / "bad.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("Invalid --id", err.get("error", ""))

        # 5. Missing referenced file
        missing_zip = self.work / "missing.zip"
        with zipfile.ZipFile(missing_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "missing-ref",
                        "name": "Missing",
                        "wallpapers": {"desktopDay": "wallpapers/missing.webp"},
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(missing_zip))
        self.assertEqual(rc, 1)
        self.assertIn("missing archive file", err.get("error", ""))

        # 6. Unknown maskLayer reference
        mask_zip = self.work / "bad_mask.zip"
        with zipfile.ZipFile(mask_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "bad-mask",
                        "name": "Bad Mask",
                        "companion": {"live2dManifest": "companion/manifest.json"},
                    }
                ),
            )
            zf.writestr("companion/irises.webp", DUMMY_WEBP)
            zf.writestr(
                "companion/manifest.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "renderer": "soft-mesh-v1",
                        "layers": [
                            {
                                "id": "irises",
                                "file": "irises.webp",
                                "z": 1,
                                "role": "iris",
                                "maskLayer": "nonexistent",
                            }
                        ],
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(mask_zip))
        self.assertEqual(rc, 1)
        self.assertIn("unknown maskLayer", err.get("error", ""))

        # 7. Duplicate archive entry
        dup_zip = self.work / "dup.zip"
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(dup_zip, "w") as zf:
                zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "dup", "name": "Dup"}))
                zi2 = zipfile.ZipInfo("pack.json")
                zf.writestr(zi2, json.dumps({"schemaVersion": 1, "id": "dup", "name": "Dup"}))
        rc, err = run_cli("--verify-only", str(dup_zip))
        self.assertEqual(rc, 1)
        self.assertIn("Duplicate", err.get("error", ""))

        # 8. Invalid layer anchor
        anc_zip = self.work / "bad_anchor.zip"
        with zipfile.ZipFile(anc_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "bad-anc",
                        "name": "Bad Anchor",
                        "companion": {"live2dManifest": "companion/manifest.json"},
                    }
                ),
            )
            zf.writestr("companion/body.webp", DUMMY_WEBP)
            zf.writestr(
                "companion/manifest.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "renderer": "soft-mesh-v1",
                        "layers": [{"id": "body", "file": "body.webp", "z": 1, "anchor": "foot"}],
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(anc_zip))
        self.assertEqual(rc, 1)
        self.assertIn("invalid anchor", err.get("error", ""))

    def test_v1_1_dialogues_theme_hint_and_interaction_live2d(self) -> None:
        l2d_dir = self.work / "v11_live2d"
        write_bytes(l2d_dir / "layers/body.webp", DUMMY_WEBP)
        write_json(
            l2d_dir / "manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "soft-mesh-v1",
                "canvasWidth": 832,
                "canvasHeight": 1248,
                "layers": [{"id": "body", "file": "layers/body.webp", "z": 10, "rig": "body"}],
                "variants": {"default": {"label": "Daylight", "overrides": {}}},
            },
        )

        var_evening = self.work / "v11_evening"
        write_bytes(var_evening / "body_evening.webp", DUMMY_WEBP)
        write_json(
            var_evening / "variant.json",
            {
                "label": "Evening",
                "themeHint": "dark",
                "overrides": {"body": "body_evening.webp"},
            },
        )

        dialogues_file = self.work / "dialogues.json"
        write_json(
            dialogues_file,
            {
                "connected": {
                    "en": ["Tunnel online and steady."],
                    "zh-CN": ["连接稳定在线。"],
                    "ja": ["接続が安定しています。"],
                },
                "highSpeed": ["Throughput is cruising smoothly."],
                "slow": ["Route latency is elevated."],
                "disconnected": ["Standing by offline."],
                "probePass": ["Outbound check passed."],
                "headPat": ["Ready whenever you need a check."],
                "poke": ["Tap to test current latency."],
                "night": ["Quiet night mode active."],
            },
        )

        out_zip = self.work / "out" / "v11_live2d.zip"
        rc, res = run_cli(
            "--id", "atelier-v11",
            "--name", "Atelier v1.1",
            "--live2d-dir", str(l2d_dir),
            "--variant", f"evening={var_evening}",
            "--variant-theme", "default=light",
            "--dialogues", str(dialogues_file),
            "--persona-hint", "Concise, calm network diagnostics assistant.",
            "--head-zone", "0.0,0.38",
            "--gyro-scale", "1.25",
            "--output", str(out_zip),
        )
        self.assertEqual(rc, 0, res)
        self.assertTrue(res.get("ok"))

        with zipfile.ZipFile(out_zip) as zf:
            pack_json = json.loads(zf.read("pack.json"))
            rig_json = json.loads(zf.read("companion/manifest.json"))
            by_vid = {v["id"]: v for v in pack_json["companion"]["variants"]}
            self.assertEqual(by_vid["default"]["themeHint"], "light")
            self.assertEqual(by_vid["evening"]["themeHint"], "dark")
            self.assertEqual(rig_json["variants"]["default"]["themeHint"], "light")
            self.assertEqual(rig_json["variants"]["evening"]["themeHint"], "dark")
            self.assertEqual(rig_json["interaction"]["headZoneV"], [0.0, 0.38])
            self.assertAlmostEqual(rig_json["interaction"]["gyroScale"], 1.25)
            self.assertEqual(
                rig_json["personaHint"],
                "Concise, calm network diagnostics assistant.",
            )
            self.assertEqual(
                rig_json["dialogues"]["connected"]["ja"],
                ["接続が安定しています。"],
            )
            self.assertEqual(
                rig_json["dialogues"]["night"],
                ["Quiet night mode active."],
            )

        rc_v, res_v = run_cli("--verify-only", str(out_zip))
        self.assertEqual(rc_v, 0, res_v)

    def test_v1_1_sprite_only_pack_with_dialogues(self) -> None:
        sp_dir = self.work / "v11_sprites"
        write_bytes(sp_dir / "idle.webp", DUMMY_WEBP)
        dialogues_file = self.work / "sprite_dialogues.json"
        write_json(dialogues_file, {"connected": ["Ready."], "headPat": ["All good."]})

        out_zip = self.work / "out" / "v11_sprite_only.zip"
        rc, res = run_cli(
            "--id", "sprite-v11",
            "--name", "Sprite v1.1",
            "--sprites-dir", str(sp_dir),
            "--dialogues", str(dialogues_file),
            "--persona-hint", "Neutral technical summary style.",
            "--head-zone", "0.05,0.42",
            "--gyro-scale", "0.0",
            "--output", str(out_zip),
        )
        self.assertEqual(rc, 0, res)
        with zipfile.ZipFile(out_zip) as zf:
            pack_json = json.loads(zf.read("pack.json"))
            self.assertEqual(pack_json["companion"]["dialogues"]["connected"], ["Ready."])
            self.assertEqual(
                pack_json["companion"]["personaHint"],
                "Neutral technical summary style.",
            )
            self.assertEqual(pack_json["companion"]["interaction"]["headZoneV"], [0.05, 0.42])
            self.assertAlmostEqual(pack_json["companion"]["interaction"]["gyroScale"], 0.0)

        rc_v, _ = run_cli("--verify-only", str(out_zip))
        self.assertEqual(rc_v, 0)

    def test_v1_1_negative_dialogues_theme_hint_and_interaction(self) -> None:
        sp_dir = self.work / "neg_sprites"
        write_bytes(sp_dir / "idle.webp", DUMMY_WEBP)

        def build_with_dialogues(payload_obj: object, fname: str) -> tuple[int, dict]:
            dpath = self.work / fname
            write_json(dpath, payload_obj)  # type: ignore[arg-type]
            return run_cli(
                "--id", "neg-test",
                "--name", "Neg Test",
                "--sprites-dir", str(sp_dir),
                "--dialogues", str(dpath),
                "--output", str(self.work / f"{fname}.zip"),
            )

        # 1. HTML tag rejection
        rc, err = build_with_dialogues({"connected": ["<script>alert(1)</script>"]}, "d_html.json")
        self.assertEqual(rc, 1)
        self.assertIn("HTML", err.get("error", ""))

        # 2. Control characters & bidi override rejection
        for label, line in [("newline", "hello\nworld"), ("nul", "abc\x00def"), ("bidi", "\u202espoof")]:
            rc, err = build_with_dialogues({"connected": [line]}, f"d_{label}.json")
            self.assertEqual(rc, 1, f"{label} should fail")
            self.assertIn("forbidden", err.get("error", ""))

        # 3. Overlong line (> 120 chars)
        rc, err = build_with_dialogues({"connected": ["a" * 121]}, "d_long.json")
        self.assertEqual(rc, 1)
        self.assertIn("120", err.get("error", ""))

        # 4. Too many lines (> 16 per state list)
        rc, err = build_with_dialogues({"connected": [f"Line {i}" for i in range(17)]}, "d_count.json")
        self.assertEqual(rc, 1)
        self.assertIn("16", err.get("error", ""))

        # 5. Unknown dialogue state
        rc, err = build_with_dialogues({"unknownState": ["Hi"]}, "d_state.json")
        self.assertEqual(rc, 1)
        self.assertIn("unknown dialogue state", err.get("error", ""))

        # 6. Non-UTF-8 dialogue file
        bad_utf8 = self.work / "d_bad_utf8.json"
        bad_utf8.write_bytes(b"\xff\xfe\x00invalid")
        rc, err = run_cli(
            "--id", "neg-utf8",
            "--name", "Neg UTF8",
            "--sprites-dir", str(sp_dir),
            "--dialogues", str(bad_utf8),
            "--output", str(self.work / "bad_utf8.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("UTF-8", err.get("error", ""))

        # 7. Invalid themeHint in pack.json verified by --verify-only
        bad_theme_zip = self.work / "bad_theme.zip"
        with zipfile.ZipFile(bad_theme_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "bad-theme",
                        "name": "Bad Theme",
                        "companion": {
                            "variants": [{"id": "default", "label": "Default", "themeHint": "sepia"}]
                        },
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(bad_theme_zip))
        self.assertEqual(rc, 1)
        self.assertIn("invalid themeHint", err.get("error", ""))

        # 8. Invalid headZoneV (minV >= maxV)
        rc, err = run_cli(
            "--id", "bad-hz",
            "--name", "Bad HZ",
            "--sprites-dir", str(sp_dir),
            "--head-zone", "0.6,0.2",
            "--output", str(self.work / "bad_hz.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("headZoneV", err.get("error", ""))

        # 9. Out-of-range gyroScale
        rc, err = run_cli(
            "--id", "bad-gyro",
            "--name", "Bad Gyro",
            "--sprites-dir", str(sp_dir),
            "--gyro-scale", "5.0",
            "--output", str(self.work / "bad_gyro.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("gyroScale", err.get("error", ""))

        # 10. Invalid personaHint (HTML, control/bidi chars, blank, > 400 chars, non-string)
        for label, bad_hint, expected in [
            ("html", "<b>bold</b>", "HTML"),
            ("ctrl", "line1\nline2", "forbidden"),
            ("bidi", "\u202espoof", "forbidden"),
            ("blank", "   ", "blank"),
            ("long", "x" * 401, "400"),
        ]:
            rc, err = run_cli(
                "--id", f"bad-ph-{label}",
                "--name", "Bad PH",
                "--sprites-dir", str(sp_dir),
                "--persona-hint", bad_hint,
                "--output", str(self.work / f"bad_ph_{label}.zip"),
            )
            self.assertEqual(rc, 1, f"personaHint {label} should fail")
            self.assertIn(expected, err.get("error", ""))

        bad_ph_zip = self.work / "bad_ph_type.zip"
        with zipfile.ZipFile(bad_ph_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "bad-ph-type",
                        "name": "Bad PH Type",
                        "companion": {"personaHint": 12345},
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(bad_ph_zip))
        self.assertEqual(rc, 1)
        self.assertIn("must be a string", err.get("error", ""))

    def test_verify_single_top_level_folder_and_macosx_exclusion(self) -> None:
        # Finder-style archive with single top-level directory + __MACOSX / .DS_Store / AppleDouble
        wrapped_zip = self.work / "finder_wrapped.zip"
        with zipfile.ZipFile(wrapped_zip, "w") as zf:
            zf.writestr("my-pack-folder/", "")
            zf.writestr("my-pack-folder/.DS_Store", b"\x00\x00\x00\x01Bud1")
            zf.writestr("__MACOSX/", "")
            zf.writestr("__MACOSX/my-pack-folder/._pack.json", b"\x00\x05\x16\x07")
            zf.writestr(
                "my-pack-folder/pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "finder-pack",
                        "name": "Finder Wrapped Pack",
                        "wallpapers": {"desktopDay": "wallpapers/desktop-day.webp"},
                        "companion": {"live2dManifest": "companion/manifest.json"},
                    }
                ),
            )
            zf.writestr("my-pack-folder/wallpapers/desktop-day.webp", DUMMY_WEBP)
            zf.writestr("my-pack-folder/companion/layers/body.webp", DUMMY_WEBP)
            zf.writestr(
                "my-pack-folder/companion/manifest.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "renderer": "soft-mesh-v1",
                        "layers": [{"id": "body", "file": "layers/body.webp", "z": 10}],
                    }
                ),
            )

        rc, res = run_cli("--verify-only", str(wrapped_zip))
        self.assertEqual(rc, 0, res)
        self.assertEqual(res["id"], "finder-pack")
        self.assertEqual(res["files"], 4)

        # Multi-folder archive without root pack.json must still be rejected
        multi_zip = self.work / "multi_top.zip"
        with zipfile.ZipFile(multi_zip, "w") as zf:
            zf.writestr(
                "folderA/pack.json",
                json.dumps({"schemaVersion": 1, "id": "folder-a", "name": "A"}),
            )
            zf.writestr("folderB/extra.webp", DUMMY_WEBP)
        rc, err = run_cli("--verify-only", str(multi_zip))
        self.assertEqual(rc, 1)
        self.assertIn("pack.json", err.get("error", ""))

        # Zip-Slip traversal inside __MACOSX metadata entry must still be rejected
        slip_meta_zip = self.work / "slip_macosx.zip"
        with zipfile.ZipFile(slip_meta_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "ok", "name": "ok"}))
            zf.writestr("../__MACOSX/.DS_Store", b"x")
        rc, err = run_cli("--verify-only", str(slip_meta_zip))
        self.assertEqual(rc, 1)
        self.assertIn("traversal", err.get("error", "").lower())

    def test_cli_symlink_rejection_for_wallpaper_dialogues_and_fallback_sprite(self) -> None:
        real_img = self.work / "real.webp"
        write_bytes(real_img, DUMMY_WEBP)
        real_dlg = self.work / "real_dlg.json"
        write_json(real_dlg, {"connected": ["Online."]})

        link_img = self.work / "sym_img.webp"
        link_dlg = self.work / "sym_dlg.json"
        can_create_symlinks = True
        try:
            os.symlink(real_img, link_img)
            os.symlink(real_dlg, link_dlg)
        except (OSError, NotImplementedError):
            can_create_symlinks = False

        if can_create_symlinks:
            for flag, target in [
                ("--desktop-day", str(link_img)),
                ("--dialogues", str(link_dlg)),
                ("--fallback-sprite", str(link_img)),
            ]:
                rc, err = run_cli(
                    "--id", "sym-cli",
                    "--name", "Sym CLI",
                    flag, target,
                    "--output", str(self.work / "sym_out.zip"),
                )
                self.assertEqual(rc, 1, f"{flag} symlink must be rejected")
                self.assertIn("Symlink", err.get("error", ""))
        else:
            # Unprivileged Windows fallback: load module directly and mock is_symlink on target path
            spec = importlib.util.spec_from_file_location("build_companion_pack", CLI)
            assert spec is not None and spec.loader is not None
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            orig_is_symlink = Path.is_symlink

            for flag, target_path in [
                ("--desktop-day", real_img),
                ("--dialogues", real_dlg),
                ("--fallback-sprite", real_img),
            ]:
                def fake_is_symlink(p: Path, _target: Path = target_path) -> bool:
                    if p == _target:
                        return True
                    return orig_is_symlink(p)

                with unittest.mock.patch.object(Path, "is_symlink", fake_is_symlink):
                    parser = mod.build_arg_parser()
                    parsed = parser.parse_args(
                        [
                            "--id", "sym-cli",
                            "--name", "Sym CLI",
                            flag, str(target_path),
                            "--output", str(self.work / "sym_out.zip"),
                        ]
                    )
                    with self.assertRaisesRegex(mod.PackError, "Symlink"):
                        mod.assemble_from_args(parsed)

    def test_variant_collision_unknown_override_id_size_precheck_and_atomic_write(self) -> None:
        l2d_dir = self.work / "rig_base"
        write_bytes(l2d_dir / "layers/wing_l.webp", DUMMY_WEBP)
        write_bytes(l2d_dir / "layers/wing_r.webp", DUMMY_WEBP)
        write_json(
            l2d_dir / "manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "soft-mesh-v1",
                "layers": [
                    {"id": "appendage-left", "file": "layers/wing_l.webp", "z": 10},
                    {"id": "appendage-right", "file": "layers/wing_r.webp", "z": 11},
                ],
            },
        )

        # 1. Colliding filenames from different subdirectories inside variant.json
        var_collide = self.work / "var_collide"
        write_bytes(var_collide / "left/wing.webp", DUMMY_WEBP)
        write_bytes(var_collide / "right/wing.webp", DUMMY_PNG)
        write_json(
            var_collide / "variant.json",
            {
                "label": "Collide",
                "overrides": {
                    "appendage-left": "left/wing.webp",
                    "appendage-right": "right/wing.webp",
                },
            },
        )
        rc, err = run_cli(
            "--id", "collide-test",
            "--name", "Collide Test",
            "--live2d-dir", str(l2d_dir),
            "--variant", f"alt={var_collide}",
            "--output", str(self.work / "collide.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("Colliding destination filename", err.get("error", ""))

        # 2. Unknown override layer ID rejected during build and --verify-only
        var_bad_id = self.work / "var_bad_id"
        write_bytes(var_bad_id / "wing_extra.webp", DUMMY_WEBP)
        write_json(
            var_bad_id / "variant.json",
            {
                "label": "Bad Layer ID",
                "overrides": {"nonexistent-layer": "wing_extra.webp"},
            },
        )
        rc, err = run_cli(
            "--id", "bad-override-id",
            "--name", "Bad Override ID",
            "--live2d-dir", str(l2d_dir),
            "--variant", f"alt={var_bad_id}",
            "--output", str(self.work / "bad_override.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("unknown layer id", err.get("error", ""))

        bad_ov_zip = self.work / "bad_ov_verify.zip"
        with zipfile.ZipFile(bad_ov_zip, "w") as zf:
            zf.writestr(
                "pack.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "id": "bad-ov-zip",
                        "name": "Bad OV Zip",
                        "companion": {"live2dManifest": "companion/manifest.json"},
                    }
                ),
            )
            zf.writestr("companion/body.webp", DUMMY_WEBP)
            zf.writestr(
                "companion/manifest.json",
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "renderer": "soft-mesh-v1",
                        "layers": [{"id": "body", "file": "body.webp", "z": 10}],
                        "variants": {
                            "night": {"label": "Night", "overrides": {"ghost-layer": None}}
                        },
                    }
                ),
            )
        rc, err = run_cli("--verify-only", str(bad_ov_zip))
        self.assertEqual(rc, 1)
        self.assertIn("unknown layer id", err.get("error", ""))

        # 3. Pre-read st_size limit check (> 16 MiB single asset & > 1 MiB JSON)
        huge_img = self.work / "huge.webp"
        with huge_img.open("wb") as fp:
            fp.seek(16 * 1024 * 1024 + 1)
            fp.write(b"\x00")
        rc, err = run_cli(
            "--id", "huge-img",
            "--name", "Huge Img",
            "--desktop-day", str(huge_img),
            "--output", str(self.work / "huge.zip"),
        )
        self.assertEqual(rc, 1)
        self.assertIn("16 MiB", err.get("error", ""))

        # 4. Atomic output write: existing zip survives failed build and no .tmp files remain
        atomic_out = self.work / "atomic" / "pack.zip"
        rc_ok, res_ok = run_cli(
            "--id", "atomic-ok",
            "--name", "Atomic OK",
            "--live2d-dir", str(l2d_dir),
            "--output", str(atomic_out),
        )
        self.assertEqual(rc_ok, 0, res_ok)
        original_bytes = atomic_out.read_bytes()
        self.assertEqual(list(atomic_out.parent.glob(".*.tmp")), [])

        rc_fail, _ = run_cli(
            "--id", "atomic-fail",
            "--name", "Atomic Fail",
            "--desktop-day", str(huge_img),
            "--output", str(atomic_out),
        )
        self.assertEqual(rc_fail, 1)
        self.assertEqual(atomic_out.read_bytes(), original_bytes)
        self.assertEqual(list(atomic_out.parent.glob(".*.tmp")), [])

    def test_variant_dict_override_without_file_and_raw_zip_entry_cap_600(self) -> None:
        l2d_dir = self.work / "rig_opacity_base"
        write_bytes(l2d_dir / "layers/body.webp", DUMMY_WEBP)
        write_bytes(l2d_dir / "layers/crest.webp", DUMMY_WEBP)
        write_json(
            l2d_dir / "manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "soft-mesh-v1",
                "layers": [
                    {"id": "body", "file": "layers/body.webp", "z": 10},
                    {"id": "crest", "file": "layers/crest.webp", "z": 20},
                ],
            },
        )

        # variant.json with opacity/uv-only dict override (no file/src) must not crash validate_rel_path("")
        var_dim = self.work / "var_dim"
        write_bytes(var_dim / "body_night.webp", DUMMY_WEBP)
        write_json(
            var_dim / "variant.json",
            {
                "label": "Night Dim",
                "themeHint": "dark",
                "overrides": {
                    "body": {"file": "body_night.webp", "opacity": 0.92},
                    "crest": {"opacity": 0.35, "uv": [0.1, 0.1, 0.9, 0.9]},
                },
            },
        )
        out_zip = self.work / "out" / "opacity_only.zip"
        rc, res = run_cli(
            "--id", "opacity-override-pack",
            "--name", "Opacity Override Pack",
            "--live2d-dir", str(l2d_dir),
            "--variant", f"night={var_dim}",
            "--output", str(out_zip),
        )
        self.assertEqual(rc, 0, res)
        with zipfile.ZipFile(out_zip) as zf:
            rig = json.loads(zf.read("companion/manifest.json"))
            night_ov = rig["variants"]["night"]["overrides"]
            self.assertEqual(
                night_ov["body"],
                {"opacity": 0.92, "file": "variants/night/body_night.webp"},
            )
            self.assertEqual(
                night_ov["crest"],
                {"opacity": 0.35, "uv": [0.1, 0.1, 0.9, 0.9]},
            )
            self.assertNotIn("file", night_ov["crest"])
            self.assertNotIn("src", night_ov["crest"])

        # Raw zip entry limit aligned with web/src/lib/pack-loader.ts (600):
        # 560 raw entries (1 pack.json + 559 ignored __MACOSX metadata entries) succeeds, 601 fails.
        ok_600_zip = self.work / "raw_560.zip"
        with zipfile.ZipFile(ok_600_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "raw-ok", "name": "Raw OK"}))
            for idx in range(559):
                zf.writestr(f"__MACOSX/._meta_{idx}.webp", b"\x00\x05\x16\x07")
        rc_ok600, res_ok600 = run_cli("--verify-only", str(ok_600_zip))
        self.assertEqual(rc_ok600, 0, res_ok600)

        over_600_zip = self.work / "raw_601.zip"
        with zipfile.ZipFile(over_600_zip, "w") as zf:
            zf.writestr("pack.json", json.dumps({"schemaVersion": 1, "id": "raw-over", "name": "Raw Over"}))
            for idx in range(600):
                zf.writestr(f"__MACOSX/._meta_{idx}.webp", b"\x00\x05\x16\x07")
        rc_over, err_over = run_cli("--verify-only", str(over_600_zip))
        self.assertEqual(rc_over, 1)
        self.assertIn("600", err_over.get("error", ""))

    def test_fetch_geodb_accepts_123_byte_0x7b_geosite_entry_and_rejects_newline_json(self) -> None:
        fetch_script = REPO_ROOT / "scripts" / "fetch-geodb.py"
        spec = importlib.util.spec_from_file_location("fetch_geodb", fetch_script)
        assert spec is not None and spec.loader is not None
        fetch_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fetch_mod)

        def encode_varint(val: int) -> bytes:
            out = bytearray()
            while val > 0x7F:
                out.append((val & 0x7F) | 0x80)
                val >>= 7
            out.append(val)
            return bytes(out)

        # Build a valid GeoSiteEntry whose exact encoded byte length is 123 (0x7B == ord('{')):
        # entry = [0x0A, 0x02, b'c', b'n'] (4 B) + [0x12, 0x75] (2 B) + [0x12, 0x73, <115 B>] (117 B) = 123 B
        domain_msg_1 = b"\x12" + encode_varint(115) + (b"a" * 115)
        entry_123 = b"\x0a\x02cn\x12" + encode_varint(len(domain_msg_1)) + domain_msg_1
        self.assertEqual(len(entry_123), 0x7B)

        domain_msg_2 = b"\x12" + encode_varint(1400) + (b"b" * 1400)
        entry_2 = b"\x0a\x07private\x12" + encode_varint(len(domain_msg_2)) + domain_msg_2
        geosite_0x7b = (
            b"\x0a" + encode_varint(len(entry_123)) + entry_123
            + b"\x0a" + encode_varint(len(entry_2)) + entry_2
        )
        self.assertEqual(geosite_0x7b[:3], b"\x0a\x7b\x0a")

        valid_dat = self.work / "GeoSite.dat"
        write_bytes(valid_dat, geosite_0x7b)
        fetch_mod.validate_geodb_file(valid_dat, "GeoSite.dat")

        for idx, bad_payload in enumerate([
            b'\n{"error":1,"detail":"' + (b"x" * 1500) + b'"}',
            b'\n{\n"error":1,"detail":"' + (b"x" * 1500) + b'"}',
        ]):
            bad_dat = self.work / f"bad_{idx}_GeoSite.dat"
            write_bytes(bad_dat, bad_payload)
            with self.assertRaises(RuntimeError):
                fetch_mod.validate_geodb_file(bad_dat, "GeoSite.dat")

    def test_v1_2_full_body_articulation_and_emotions(self) -> None:
        prep_dir = self.work / "v12_full_body"
        for fname in [
            "companion/layers/skirt.webp",
            "companion/layers/arm_left.webp",
            "companion/layers/arm_right.webp",
            "companion/layers/body.webp",
            "companion/layers/head_base.webp",
            "companion/layers/eye_mask.webp",
            "companion/layers/irises.webp",
            "companion/layers/blink_smile.webp",
        ]:
            write_bytes(prep_dir / fname, DUMMY_WEBP)

        write_json(
            prep_dir / "companion/manifest.json",
            {
                "schemaVersion": 1,
                "renderer": "soft-mesh-v1",
                "canvasWidth": 832,
                "canvasHeight": 1440,
                "camera": {
                    "fovDeg": 30,
                    "focusCenterY": 0.50,
                    "halfSpanX": 0.92,
                    "halfSpanY": 1.02,
                    "maxYawDeg": 2.4,
                    "maxPitchDeg": 1.8,
                },
                "anchors": {
                    "neckPivot": [0.50, 0.24],
                    "faceCenter": [0.50, 0.17],
                    "chestCenter": [0.50, 0.39],
                    "armLeft": [0.36, 0.31],
                    "armRight": [0.64, 0.31],
                    "blushLeft": [0.43, 0.19],
                    "blushRight": [0.57, 0.19],
                    "blushRadius": [0.042, 0.020],
                },
                "layers": [
                    {
                        "id": "skirt",
                        "file": "layers/skirt.webp",
                        "z": 18,
                        "uv": [0.22, 0.48, 0.78, 0.88],
                        "grid": [12, 16],
                        "rig": "skirt",
                        "anchor": "body",
                        "sway": {"amp": 0.018, "waveAmp": 0.010, "speed": 1.3, "dropStart": 0.50, "dropSpan": 0.38},
                    },
                    {
                        "id": "arm-left",
                        "file": "layers/arm_left.webp",
                        "z": 24,
                        "uv": [0.24, 0.29, 0.42, 0.56],
                        "grid": [8, 12],
                        "rig": "arm",
                        "anchor": "body",
                        "pivot": "armLeft",
                        "sway": {"dir": -1, "amp": 0.022, "speed": 1.4},
                    },
                    {
                        "id": "arm-right",
                        "file": "layers/arm_right.webp",
                        "z": 25,
                        "uv": [0.58, 0.29, 0.76, 0.56],
                        "grid": [8, 12],
                        "rig": "arm",
                        "anchor": "body",
                        "pivot": "armRight",
                        "sway": {"dir": 1, "amp": 0.022, "speed": 1.4},
                    },
                    {
                        "id": "body",
                        "file": "layers/body.webp",
                        "z": 30,
                        "uv": [0.28, 0.23, 0.72, 0.96],
                        "grid": [14, 18],
                        "rig": "body",
                        "anchor": "root",
                        "pivot": "chestCenter",
                    },
                    {
                        "id": "head-base",
                        "file": "layers/head_base.webp",
                        "z": 50,
                        "uv": [0.36, 0.07, 0.64, 0.26],
                        "grid": [14, 16],
                        "rig": "head",
                        "anchor": "head",
                        "pivot": "neckPivot",
                        "role": "face-base",
                    },
                    {
                        "id": "eye-mask",
                        "file": "layers/eye_mask.webp",
                        "z": 51,
                        "uv": [0.36, 0.07, 0.64, 0.26],
                        "grid": [14, 16],
                        "rig": "head",
                        "anchor": "head",
                        "pivot": "neckPivot",
                        "role": "eye-mask",
                    },
                    {
                        "id": "irises",
                        "file": "layers/irises.webp",
                        "z": 52,
                        "uv": [0.36, 0.07, 0.64, 0.26],
                        "grid": [14, 16],
                        "rig": "head",
                        "anchor": "head",
                        "pivot": "neckPivot",
                        "role": "iris",
                        "maskLayer": "eye-mask",
                    },
                    {
                        "id": "blink-smile",
                        "file": "layers/blink_smile.webp",
                        "z": 54,
                        "uv": [0.36, 0.07, 0.64, 0.26],
                        "grid": [14, 16],
                        "rig": "head",
                        "anchor": "head",
                        "pivot": "neckPivot",
                        "role": "blink-smile",
                    },
                ],
                "moods": {
                    "calm": {
                        "blush": 0.06,
                        "lidFloor": 0.0,
                        "smileLid": 0.0,
                        "headTiltZ": 0.0,
                        "gazeBiasX": 0.0,
                        "gazeBiasY": 0.0,
                        "hipSwayScale": 0.85,
                        "armLift": 0.0,
                        "bounceAmp": 0.002,
                        "breathSpeed": 1.35,
                    },
                    "affectionate": {
                        "blush": 0.58,
                        "lidFloor": 0.15,
                        "smileLid": 0.85,
                        "headTiltZ": 0.045,
                        "gazeBiasX": 0.0,
                        "gazeBiasY": -0.05,
                        "hipSwayScale": 1.15,
                        "armLift": 0.25,
                        "bounceAmp": 0.004,
                        "breathSpeed": 1.52,
                    },
                    "curious": {
                        "blush": 0.10,
                        "lidFloor": 0.0,
                        "smileLid": 0.0,
                        "headTiltZ": -0.055,
                        "gazeBiasX": 0.12,
                        "gazeBiasY": -0.08,
                        "hipSwayScale": 0.95,
                        "armLift": 0.12,
                        "bounceAmp": 0.003,
                        "breathSpeed": 1.48,
                    },
                    "excited": {
                        "blush": 0.42,
                        "lidFloor": 0.0,
                        "smileLid": 0.92,
                        "headTiltZ": 0.03,
                        "gazeBiasX": 0.0,
                        "gazeBiasY": -0.04,
                        "hipSwayScale": 1.35,
                        "armLift": 0.45,
                        "bounceAmp": 0.008,
                        "breathSpeed": 1.85,
                    },
                    "alert": {
                        "blush": 0.04,
                        "lidFloor": 0.0,
                        "smileLid": 0.0,
                        "headTiltZ": 0.0,
                        "gazeBiasX": 0.0,
                        "gazeBiasY": 0.0,
                        "hipSwayScale": 0.55,
                        "armLift": 0.18,
                        "bounceAmp": 0.001,
                        "breathSpeed": 2.02,
                    },
                    "sleepy": {
                        "blush": 0.14,
                        "lidFloor": 0.85,
                        "smileLid": 0.20,
                        "headTiltZ": -0.03,
                        "gazeBiasX": -0.06,
                        "gazeBiasY": 0.18,
                        "hipSwayScale": 0.40,
                        "armLift": -0.15,
                        "bounceAmp": 0.001,
                        "breathSpeed": 0.92,
                    },
                },
                "interaction": {
                    "headZoneV": [0.0, 0.20],
                    "faceZoneV": [0.20, 0.34],
                    "armZoneU": 0.28,
                    "gyroScale": 1.15,
                },
                "dialogues": {
                    "connected": {"en": ["Tunnel online and ready."]},
                    "cheekTouch": {
                        "en": ["Systems steady."],
                        "zh-CN": ["当前状态稳定。"],
                        "ja": ["状態は安定しています。"],
                    },
                    "armTap": ["Tap to inspect routes."],
                },
            },
        )
        write_json(
            prep_dir / "pack.json",
            {
                "schemaVersion": 1,
                "id": "example-atelier-v12",
                "name": "Example Atelier v1.2",
                "companion": {
                    "displayName": "Companion",
                    "live2dManifest": "companion/manifest.json",
                },
            },
        )

        out_zip = self.work / "out" / "atelier_v12.zip"
        rc, res = run_cli("--input", str(prep_dir), "--output", str(out_zip))
        self.assertEqual(rc, 0, res)
        self.assertEqual(res["live2dLayers"], 8)

        rc_v, res_v = run_cli("--verify-only", str(out_zip))
        self.assertEqual(rc_v, 0, res_v)
        self.assertEqual(res_v["sha256"], res["sha256"])

        with zipfile.ZipFile(out_zip) as zf:
            rig = json.loads(zf.read("companion/manifest.json"))
            self.assertEqual(rig["interaction"]["faceZoneV"], [0.20, 0.34])
            self.assertAlmostEqual(rig["interaction"]["armZoneU"], 0.28)
            self.assertEqual(rig["anchors"]["armLeft"], [0.36, 0.31])
            self.assertEqual(rig["anchors"]["armRight"], [0.64, 0.31])
            self.assertEqual(
                rig["dialogues"]["cheekTouch"]["ja"],
                ["状態は安定しています。"],
            )
            self.assertEqual(rig["dialogues"]["armTap"], ["Tap to inspect routes."])
            by_id = {layer["id"]: layer for layer in rig["layers"]}
            self.assertEqual(by_id["arm-left"]["rig"], "arm")
            self.assertEqual(by_id["skirt"]["rig"], "skirt")
            self.assertEqual(by_id["blink-smile"]["role"], "blink-smile")

    def test_v1_2_negative_face_and_arm_zones(self) -> None:
        def verify_interaction_payload(interaction: dict, name: str) -> tuple[int, dict]:
            zpath = self.work / f"{name}.zip"
            with zipfile.ZipFile(zpath, "w") as zf:
                zf.writestr(
                    "pack.json",
                    json.dumps(
                        {
                            "schemaVersion": 1,
                            "id": "neg-v12",
                            "name": "Neg v1.2",
                            "companion": {"interaction": interaction},
                        }
                    ),
                )
            return run_cli("--verify-only", str(zpath))

        for label, bad_fz in [
            ("reversed", [0.45, 0.25]),
            ("equal", [0.30, 0.30]),
            ("above_one", [0.20, 1.05]),
            ("below_zero", [-0.05, 0.30]),
            ("wrong_len", [0.20]),
            ("bool", [False, True]),
            ("nan", [float("nan"), 0.40]),
            ("inf", [0.10, float("inf")]),
        ]:
            rc, err = verify_interaction_payload({"faceZoneV": bad_fz}, f"fz_{label}")
            self.assertEqual(rc, 1, f"faceZoneV {label} should fail")
            self.assertIn("faceZoneV", err.get("error", ""))

        for label, bad_au in [
            ("zero", 0.0),
            ("negative", -0.15),
            ("above_half", 0.51),
            ("bool", True),
            ("string", "0.25"),
            ("nan", float("nan")),
            ("inf", float("inf")),
        ]:
            rc, err = verify_interaction_payload({"armZoneU": bad_au}, f"au_{label}")
            self.assertEqual(rc, 1, f"armZoneU {label} should fail")
            self.assertIn("armZoneU", err.get("error", ""))


if __name__ == "__main__":
    unittest.main(verbosity=2)
