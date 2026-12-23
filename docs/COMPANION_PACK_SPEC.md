# Companion & Theme Pack Specification (`schemaVersion: 1`, Spec `v1.1`)

Prisme Concord ships with a clean, neutral open-source aesthetic (**Champagne Pearl** / **Obsidian Prism**) and bundles zero personal artwork or proprietary SDKs. Users can optionally personalize their client by importing a local `.zip` companion & theme pack containing multi-aspect wallpapers, static mood sprites, and/or a declarative zero-SDK WebGL soft-body layered Live2D rig.

> **Backward Compatibility:** `v1.1` keeps `schemaVersion: 1` and adds purely optional fields (`dialogues`, `variants[].themeHint`, and `interaction`). All existing `v1.0` packs remain 100% valid without modification.

---

## 1. Archive Layout & Packaging Constraints

A pack is a standard `.zip` archive using UTF-8 filenames and forward slashes (`/`). `pack.json` must sit at the archive root (a single top-level wrapper folder containing `pack.json` is also tolerated by Android `PackManager`, though root placement is canonical for browser & CLI tooling).

```text
my-theme-pack.zip
├── pack.json
├── wallpapers/                     # Optional multi-aspect day/night wallpapers
│   ├── desktop-day.webp            # viewport aspect > 1.25
│   ├── desktop-night.webp          # viewport aspect > 1.25
│   ├── fold-day.webp               # viewport aspect 0.78 .. 1.25
│   ├── fold-night.webp             # viewport aspect 0.78 .. 1.25
│   ├── mobile-day.webp             # viewport aspect < 0.78
│   └── mobile-night.webp           # viewport aspect < 0.78
└── companion/                      # Optional companion visuals
    ├── manifest.json               # Optional layered WebGL soft-body rig manifest
    ├── layers/                     # Tight-cropped RGBA WebP/PNG layer textures (<= 512 px recommended)
    │   └── *.webp
    ├── variants/                   # Optional outfit / appearance layer overrides
    │   └── <variant-id>/*.webp
    └── sprites/                    # Optional static fallback mood sprites
        ├── idle.webp
        ├── done.webp
        ├── thinking.webp
        ├── sleeping.webp
        └── error.webp
```

### Security & Resource Limits (Enforced by CLI, Android `PackManager`, and Web Loader)

| Constraint | Limit | Rationale |
| --- | --- | --- |
| Pack ID (`id`) | `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$` | Safe directory name & URL segment |
| Max archive file count | `160` files (CLI, Web, and Android `PackManager`) | Prevents entry-flood attacks |
| Max uncompressed pack size | `64 MiB` (`67,108,864` bytes) | Guards against zip bombs and storage bloat |
| Max single file size | `16 MiB` (`16,777,216` bytes) | Bounds single-asset decode memory |
| Max manifest JSON size | `1 MiB` (`1,048,576` bytes) | Bounds `pack.json` and `companion/manifest.json` parse cost |
| Allowed extensions | `.json`, `.webp`, `.png`, `.jpg`, `.jpeg`, `.avif`, `.svg` | Rejects executables, scripts, HTML, and unknown binaries |
| Path hygiene (Zip-Slip) | Relative POSIX paths only | Rejects leading `/`, `..`, `.`, `\`, `:`, NUL bytes, symlinks, and `://` URIs |

---

## 2. Root Manifest: `pack.json`

```json
{
  "schemaVersion": 1,
  "id": "example-atelier-pack",
  "name": "Example Atelier Pack",
  "version": "1.0.0",
  "author": "Community Creator",
  "license": "CC-BY-4.0",
  "accentHex": "#C8A97E",
  "wallpapers": {
    "desktopDay": "wallpapers/desktop-day.webp",
    "desktopNight": "wallpapers/desktop-night.webp",
    "foldDay": "wallpapers/fold-day.webp",
    "foldNight": "wallpapers/fold-night.webp",
    "mobileDay": "wallpapers/mobile-day.webp",
    "mobileNight": "wallpapers/mobile-night.webp"
  },
  "companion": {
    "displayName": "Companion",
    "live2dManifest": "companion/manifest.json",
    "fallbackSprite": "companion/sprites/idle.webp",
    "moodSprites": {
      "idle": "companion/sprites/idle.webp",
      "done": "companion/sprites/done.webp",
      "thinking": "companion/sprites/thinking.webp",
      "sleeping": "companion/sprites/sleeping.webp",
      "error": "companion/sprites/error.webp"
    },
    "defaultVariant": "default",
    "variants": [
      {
        "id": "default",
        "label": "Default",
        "manifest": "companion/manifest.json",
        "themeHint": "any"
      }
    ]
  }
}
```

### `pack.json` Field Reference

- `schemaVersion` (**required**, integer): Must be `1`.
- `id` (**required**, string): Unique pack ID matching `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`.
- `name` (**required**, string): Human-readable pack title.
- `version` (optional, string): Pack version string.
- `author` (optional, string): Creator attribution.
- `license` (optional, string): SPDX or custom asset license identifier.
- `accentHex` (optional, string): `#RRGGBB` hex accent color suggested when this pack is active.
- `wallpapers` (optional, object): Relative paths to aspect-specific day/night images. All 6 keys are optional; the client falls back gracefully across aspects and themes:
  - `desktopDay`, `desktopNight` (`width / height > 1.25`)
  - `foldDay`, `foldNight` (`0.78 <= width / height <= 1.25`)
  - `mobileDay`, `mobileNight` (`width / height < 0.78`)
- `companion` (optional, object):
  - `displayName`: Label shown in Studio / Companion stage.
  - `live2dManifest`: Relative path to the layered WebGL rig JSON (`companion/manifest.json`).
  - `fallbackSprite`: Relative path to the default static fallback image (used when WebGL is unavailable, `prefers-reduced-motion: reduce` is active, or rig loading fails).
  - `moodSprites`: Optional map of mood keys (`idle`, `connected`, `done`, `thinking`, `sleeping`, `error`, `direct`) to relative static image paths.
  - `defaultVariant`: Optional default outfit/variant ID (defaults to `"default"`).
  - `variants`: Optional list of `{ id, label, manifest?, themeHint? }` entries describing selectable outfit/costume variants (`themeHint`: optional `"light" | "dark" | "any"` for optional theme-linked auto-switching; variants may also be declared inline inside `companion/manifest.json`).
  - `dialogues`: Optional `v1.1` status/interaction plain-text lines (primarily placed in `companion/manifest.json`; may also be placed here for static sprite-only packs that omit `live2dManifest`).
  - `interaction`: Optional `v1.1` hit-zone and gyroscope scaling hints (`{ headZoneV?, gyroScale? }`).
  - `personaHint`: Optional plain-text tone/response-style reference note (`1..400` characters; plain UTF-8 text without HTML `<`/`>` or control characters). Used **only** when the user explicitly opts into the optional BYOK AI Companion (disabled by default); ignored otherwise. May live in `companion/manifest.json` or `pack.json` `companion.personaHint`.

---

## 3. Layered Soft-Body Live2D Rig: `companion/manifest.json`

Prisme Concord renders layered companions using a **zero-SDK WebGL 1/2 soft-body mesh renderer** (no proprietary Live2D Cubism binary runtime required). Each pack describes its character purely declaratively in `companion/manifest.json`.

### 3.1 Top-Level Schema (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "renderer": "soft-mesh-v1",
  "canvasWidth": 832,
  "canvasHeight": 1248,
  "camera": {
    "fovDeg": 30,
    "focusCenterY": 0.3725,
    "halfSpanX": 0.705,
    "halfSpanY": 0.76,
    "maxYawDeg": 2.2,
    "maxPitchDeg": 1.5
  },
  "anchors": {
    "neckPivot": [0.525, 0.295],
    "faceCenter": [0.499, 0.220],
    "chestCenter": [0.520, 0.475],
    "blushLeft": [0.430, 0.258],
    "blushRight": [0.568, 0.236],
    "blushRadius": [0.044, 0.022],
    "appendageLeft": [0.385, 0.335],
    "appendageRight": [0.625, 0.335]
  },
  "layers": [
    {
      "id": "appendage-left",
      "file": "layers/appendage_left.webp",
      "z": 10,
      "uv": [0.0, 0.022, 0.431, 0.486],
      "texW": 223,
      "texH": 360,
      "grid": [12, 12],
      "rig": "flex-appendage",
      "anchor": "body",
      "pivot": "appendageLeft",
      "sway": { "dir": -1, "amp": 0.044, "burstAmp": 0.085, "tipLag": 0.032, "reachSpan": 0.36, "bodyFollowX": -0.008, "breatheAmp": 0.0026 }
    },
    {
      "id": "back-hair",
      "file": "layers/back_hair.webp",
      "z": 20,
      "uv": [0.0, 0.068, 1.0, 0.781],
      "texW": 449,
      "texH": 480,
      "grid": [16, 20],
      "rig": "hair-back",
      "anchor": "neck",
      "pivot": "neckPivot",
      "sway": { "amp": 0.020, "waveAmp": 0.0085, "speed": 1.32, "dropStart": 0.24, "dropSpan": 0.65, "neckDecayU": 0.6, "neckDecayV": 0.4, "stiffness": 24, "damping": 4.2 }
    },
    {
      "id": "body",
      "file": "layers/body.webp",
      "z": 30,
      "uv": [0.0, 0.271, 1.0, 1.0],
      "texW": 439,
      "texH": 480,
      "grid": [14, 18],
      "rig": "body",
      "anchor": "root",
      "pivot": "chestCenter",
      "sway": { "breatheAmp": 0.011 },
      "neckFollow": { "cutoffV": 0.070, "fadeSpanV": 0.075, "radiusU": 0.088, "radiusV": 0.068, "followX": 0.004, "followY": 0.003 }
    },
    {
      "id": "head-base",
      "file": "layers/head_base.webp",
      "z": 50,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "zDepth": 0.0,
      "role": "face-base"
    },
    {
      "id": "eye-mask",
      "file": "layers/eye_mask.webp",
      "z": 51,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "eye-mask"
    },
    {
      "id": "irises",
      "file": "layers/irises.webp",
      "z": 52,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "iris",
      "maskLayer": "eye-mask",
      "iris": { "maxShiftX": 0.018, "maxShiftY": 0.008, "sparkle": 1.0 }
    },
    {
      "id": "blink-half",
      "file": "layers/head_half_blink.webp",
      "z": 53,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "blink-half",
      "blink": { "stage": "half", "fadeInStart": 0.12, "fadeOutEnd": 0.88 }
    },
    {
      "id": "blink-closed",
      "file": "layers/head_closed.webp",
      "z": 54,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "blink-closed",
      "blink": { "stage": "closed", "fadeInStart": 0.55, "fadeOutEnd": 1.0 }
    },
    {
      "id": "mouth-open",
      "file": "layers/mouth_open.webp",
      "z": 55,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "mouth",
      "mouth": { "channel": "open", "weight": 1.0 }
    },
    {
      "id": "mouth-round",
      "file": "layers/mouth_round.webp",
      "z": 56,
      "uv": [0.363, 0.092, 0.644, 0.319],
      "texW": 212,
      "texH": 256,
      "grid": [14, 16],
      "rig": "head",
      "anchor": "head",
      "pivot": "neckPivot",
      "role": "mouth",
      "mouth": { "channel": "round", "weight": 1.0 }
    },
    {
      "id": "front-hair",
      "file": "layers/front_hair.webp",
      "z": 60,
      "uv": [0.0, 0.068, 1.0, 0.684],
      "texW": 460,
      "texH": 425,
      "grid": [16, 16],
      "rig": "hair-front",
      "anchor": "head",
      "zDepth": 0.04,
      "sway": { "amp": 0.0078, "waveAmp": 0.0046, "speed": 1.62, "dropStart": 0.27, "dropSpan": 0.26, "stiffness": 46, "damping": 6.0 }
    },
    {
      "id": "ornament",
      "file": "layers/ornament.webp",
      "z": 70,
      "uv": [0.564, 0.092, 0.697, 0.211],
      "texW": 111,
      "texH": 148,
      "grid": [6, 6],
      "rig": "ornament",
      "anchor": "head",
      "zDepth": 0.06,
      "sway": { "amp": 0.0009, "springAmp": 0.0007, "speed": 1.45, "stiffness": 46, "damping": 5.2 }
    }
  ],
  "variants": {
    "default": { "label": "Default", "themeHint": "any", "overrides": {} }
  },
  "interaction": {
    "headZoneV": [0.0, 0.38],
    "gyroScale": 1.0
  },
  "personaHint": "Concise, calm technical assistant focused on clear network diagnostics and latency tradeoffs.",
  "dialogues": {
    "connected": {
      "en": ["Tunnel online and ready."],
      "zh-CN": ["连接已就绪。"],
      "ja": ["接続が安定しています。"]
    },
    "highSpeed": ["Throughput is running fast."],
    "slow": ["Latency looks elevated — try testing routes."],
    "disconnected": ["Standing by offline."],
    "probePass": ["Outbound route check succeeded."],
    "headPat": ["Ready whenever you are."],
    "poke": ["Tap to run a quick route check."],
    "night": ["Quiet night routing is active."]
  },
  "moods": {
    "idle": { "blush": 0.08, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 1.48 },
    "connected": { "blush": 0.14, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 1.48 },
    "done": { "blush": 0.46, "lidFloor": 0.96, "mouthOpen": 0.85, "mouthRound": 0.0, "breathSpeed": 1.48 },
    "thinking": { "blush": 0.12, "lidFloor": 0.22, "mouthOpen": 0.0, "mouthRound": 0.72, "breathSpeed": 1.55 },
    "sleeping": { "blush": 0.16, "lidFloor": 1.0, "mouthOpen": 0.0, "mouthRound": 0.0, "breathSpeed": 0.92 },
    "error": { "blush": 0.04, "lidFloor": 0.0, "mouthOpen": 0.0, "mouthRound": 0.88, "breathSpeed": 2.05 },
    "interact": { "blush": 0.62, "lidFloor": 1.0, "mouthOpen": 0.72, "mouthRound": 0.0, "breathSpeed": 1.65 }
  }
}
```

### 3.2 Coordinate System, Camera Framing & Head–Neck Continuity Kinematics

- **Normalized Canvas UV (`u, v`)**: Top-left is `(0, 0)`, bottom-right is `(1, 1)`.
- **Character World Space**:
  - `aspectChar = canvasWidth / canvasHeight`
  - `worldX = (u - 0.5) * 2.0 * aspectChar`
  - `worldY = (0.5 - v) * 2.0`
- **Camera Framing (`camera.focusCenterY`)**: Specified in **normalized canvas UV `v`** (`0` = top, `1` = bottom; e.g., `0.3725` maps to `centerWorldY = (0.5 - 0.3725) * 2.0 = +0.255`, framing crown-to-upper-torso cleanly).
- **Tight-Cropped Layer Mesh**: Each layer texture covers only its non-transparent bounding box `uv = [u0, v0, u1, v1]` inside the full reference canvas. The renderer subdivides `[u0..u1] x [v0..v1]` into `grid = [nx, ny]` quads and uploads only vertex positions via `gl.bufferSubData` per frame (zero GPU buffer reallocations).
- **Gaze Convention**: Normalized gaze `(gazeX, gazeY)` uses `gazeX ∈ [-1, 1]` (left → right) and `gazeY ∈ [-1, 1]` (up → down), aligned with canvas `(+u, +v)`:
  - `angleX = clamp(gazeX * 0.72 + idleHeadX, -0.95, 0.95)`
  - `angleY = clamp(gazeY * 0.62 + idleHeadY, -0.85, 0.85)`
  - `angleZ = clamp(idleHeadZ + gazeX * 0.032 + moodTiltZ, -0.07, 0.07)` (radians)
  - `bodyX = smoothed(angleX * 0.42)`

#### Head–Neck Zero-Separation Contract (`soft-mesh-v1`)

To prevent any gap or detachment between the head and torso across breathing peaks, extreme corner gazes `(-1, -1)..(1, 1)`, and tap impulses, renderers MUST couple body and head deformation through the **same evaluated neck displacement `[neckDu, neckDv]`** and **isotropic aspect-corrected rotation**:

1. **Unified Body Displacement `evalBodyOffset(u, v) -> [du, dv]`** (applied to `rig: "body"` vertices AND evaluated once per frame at `[pivU, pivV] = anchors.neckPivot ?? anchors.neck`):
   - Chest breathing envelope centered on `[chestU, chestV] = anchors.chestCenter`:
     `chestEnv = exp(-((u - chestU)^2 / 0.036 + (v - chestV)^2 / 0.025))`
     `du = (u - chestU) * breath * breatheAmp * chestEnv * 0.72 + bodyX * 0.007 * (1 - max(0, v - 0.45))`
     `dv = -breath * 0.004 * (1 - v * 0.55) - chestEnv * breath * 0.0036 + bounceY`
   - Smooth neck-spline follow on upper torso (`v < pivV + cutoffV`, default `cutoffV = 0.070`, `fadeSpanV = 0.075`, `radiusU = 0.088`, `radiusV = 0.068`, `followX = 0.004`, `followY = 0.003`):
     `ndx = (u - pivU) / radiusU`, `ndy = (v - pivV) / radiusV`, `nDist2 = ndx^2 + ndy^2`
     If `nDist2 < 2.8`:
     `upT = clamp((pivV + cutoffV - v) / fadeSpanV, 0, 1)`
     `neckInf = exp(-nDist2 * 1.25) * upT^2 * (3 - 2 * upT)`
     `du += angleX * followX * neckInf`; `dv += angleY * followY * neckInf`
2. **Head-Bound Point Transform `evalHeadPoint(u, v, zLocal) -> [hu, hv]`** (applied strictly to `anchor: "head"` layers — `rig: "head" | "hair-front" | "float" | "ornament"`):
   - Let `[neckDu, neckDv] = evalBodyOffset(pivU, pivV)`.
   - `neckLock = clamp((pivV + 0.014 - v) / 0.065, 0, 1)` — locks deformation to zero across the chin/neck overlap (`v >= pivV + 0.014`).
   - Dome depth-push around `[fcU0, fcV0] = anchors.faceCenter`:
     `r2 = (u - fcU0)^2 / 0.018 + (v - fcV0)^2 / 0.013`, `dome = exp(-r2 * 0.9)`
     `depthPush = (0.28 + dome * 0.66 + zLocal * 0.5) * neckLock`
     `ru = (u - pivU + angleX * 0.0064 * depthPush) * (1 - |angleX| * 0.024 * neckLock)`
     `rv = v - pivV + angleY * 0.0044 * depthPush`
   - **Isotropic rotation** around `neckPivot` (scaling `ru` by `aspectChar` before rotating avoids portrait-aspect horizontal shear):
     `rx = ru * aspectChar`, `ry = rv`
     `rrx = rx * cos(angleZ) - ry * sin(angleZ)`, `rry = rx * sin(angleZ) + ry * cos(angleZ)`
     `hu = pivU + rrx / aspectChar + neckDu + angleX * 0.002 * neckLock`
     `hv = pivV + rry + neckDv + angleY * 0.0018 * neckLock + interactDip * neckLock`
3. **Neck-Anchored Back Hair (`rig: "hair-back"`, `anchor: "neck"`)**:
   - MUST NOT apply rigid head rotation. Instead, interpolate from `(neckDu, neckDv)` at the crown (`drop = clamp((v - dropStart) / dropSpan, 0, 1)`) using `neckDu * (1 - drop * neckDecayU)` and `neckDv * (1 - drop * neckDecayV)` plus hair wave/spring sway weighted by `drop^2` / `drop^1.45`.
4. **Flex Appendages (`rig: "flex-appendage"`, `anchor: "body"`)**:
   - Compute directional reach `reach = clamp(((u - rootU) * dir) / reachSpan, 0, 1)`, rotate isotropically (`rx = (u - rootU) * aspectChar`) around `pivot`, and apply body breathing/bounce (`nu += bodyX * bodyFollowX`, `nv += bounceY - breath * breatheAmp`).
5. **Floating Crest (`rig: "float"`, `anchor: "head"`)**:
   - Applies `evalHeadPoint(u, v, zDepth)` plus vertical bobbing `hv += sin(t * speed) * amp` (no horizontal hair wave).
6. **Shared Face Mesh Alignment**:
   - All face-group layers (`face-base`, `eye-mask`, `iris`, `blink-half`, `blink-closed`, `mouth`) should declare identical `uv` and `grid` (e.g. `[14, 16]`) so masked pupils, eyelids, and mouths stay pixel-locked under curved dome deformation.

### 3.3 Layer Schema (`RigLayer`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique layer ID within the manifest |
| `file` | `string` | Yes | Texture path relative to `companion/` (alias `src` accepted for simple parallax-2d packs) |
| `z` | `number` | Yes | Back-to-front draw order (ascending) |
| `uv` | `[u0, v0, u1, v1]` | No | Normalized bounding box in reference canvas (default `[0, 0, 1, 1]`) |
| `boxPx` | `[x0, y0, x1, y1]` | No | Optional pixel crop box metadata |
| `texW`, `texH` | `number` | No | Optional pixel dimensions of texture (recommended `<= 512`) |
| `grid` | `[nx, ny]` | No | Mesh subdivision counts (`1..=32`, default `[1, 1]`) |
| `rig` | `string` | No | Deformation model: `"body" \| "head" \| "flex-appendage" \| "hair-back" \| "hair-front" \| "float" \| "ornament" \| "rigid"` (default `"rigid"`) |
| `anchor` | `string` | No | Transform attachment: `"root" \| "body" \| "neck" \| "head"` |
| `pivot` | `string \| [u, v]` | No | Named key in `anchors` or explicit `[u, v]` pivot |
| `neckFollow` | `object` | No | Optional body neck-spline coupling parameters on `rig: "body"` (`cutoffV`, `fadeSpanV`, `radiusU`, `radiusV`, `followX`, `followY`) |
| `zDepth` | `number` | No | Local depth offset along the head dome (`-0.5..0.5`, default `0.0`) |
| `role` | `string` | No | Shader/visibility role: `"standard" \| "face-base" \| "eye-mask" \| "iris" \| "blink-half" \| "blink-closed" \| "mouth"` (default `"standard"`) |
| `maskLayer` | `string` | No | Layer `id` with `role: "eye-mask"` used to clip `role: "iris"` |
| `sway` | `object` | No | Secondary motion parameters (`amp`, `waveAmp`, `burstAmp`, `tipLag`, `springAmp`, `speed`, `dir`, `reachSpan`, `dropStart`, `dropSpan`, `stiffness`, `damping`, `breatheAmp`, `parallaxX`, `parallaxY`) |
| `iris` | `object` | No | Pupil tracking config (`maxShiftX`, `maxShiftY`, `sparkle`) for `role: "iris"` |
| `blink` | `object` | No | Blink envelope (`stage: "half" \| "closed"`, `fadeInStart`, `fadeOutEnd`) |
| `mouth` | `object` | No | Expression channel (`channel: "open" \| "round" \| "smile"`, `weight`) |
| `opacity` | `number` | No | Base opacity `0..1` (default `1.0`) |

### 3.4 Outfit / Costume Variants (`variants`)

Packs may define arbitrary named appearance variants (for example `"style-a"`, `"style-b"`, `"casual"`, `"formal"`) inside `companion/manifest.json`:

```json
"variants": {
  "style-a": {
    "label": "Daylight Attire",
    "themeHint": "light",
    "overrides": {}
  },
  "style-b": {
    "label": "Evening Attire",
    "themeHint": "dark",
    "overrides": {
      "body": { "file": "variants/style-b/body.webp", "uv": [0.0, 0.27, 1.0, 1.0], "texW": 440, "texH": 480 },
      "ornament": { "file": "variants/style-b/ornament.webp" }
    }
  }
}
```

- Each entry in `overrides` maps a layer `id` to either a string (replacement `file` path relative to `companion/`) or a partial layer override object (`{ file, uv?, texW?, texH?, opacity? }`). Setting a layer override to `null` hides that layer in that variant.
- `themeHint` (optional, `v1.1`): `"light" | "dark" | "any"` (defaults to `"any"`). When a user enables theme-linked outfit switching, the client selects the first variant whose `themeHint` matches the active theme.
- Unlisted layers reuse the base textures so multi-outfit packs stay small in storage and VRAM.

### 3.4.1 Companion Dialogues (`dialogues`, `v1.1` Optional)

Packs may supply custom plain-text status bubble lines keyed by canonical companion states:

- Allowed state keys: `connected`, `highSpeed`, `slow`, `disconnected`, `probePass`, `headPat`, `poke`, `night`.
- Value per state: either a flat default string array (`string[]`) or a locale map (`Record<locale, string[]>`, e.g., `"en"`, `"zh-CN"`, `"ja"`, `"default"`). Renderers resolve the active UI locale first, then language prefix, then `"default"` / `"en"`, falling back to built-in neutral strings when absent.
- **Plain-text safety caps (enforced by CLI)**:
  - UTF-8 plain text only; `<` and `>` (HTML/markup) and ASCII/C1/bidi control characters are rejected.
  - `1..120` characters per line, `1..16` lines per list, `<= 12` locales per state, `<= 256` total lines per pack.

### 3.4.2 Interaction & Gyroscope Hints (`interaction`, `v1.1` Optional)

- `headZoneV` (optional `[minV, maxV]`): Normalized vertical touch hit-zone on the stage (`0.0 <= minV < maxV <= 1.0`, default `[0.0, 0.38]`). Taps inside `headZoneV` trigger `headPat`; taps outside trigger `poke`.
- `gyroScale` (optional number): Multiplier applied to `DeviceOrientationEvent` 2.5D parallax tilt (`0.0..2.5`, default `1.0`; `0.0` disables gyroscope tilt for rigs that prefer pointer-only motion).

### 3.4.3 Optional Response-Style Reference (`personaHint`, Optional)

- `personaHint` (optional `string`): Plain-text guidance (`1..400` characters) describing an optional tone or phrasing preference for users who opt into the **disabled-by-default** BYOK AI Companion.
- **Plain-text safety rules (enforced by CLI & loaders)**: UTF-8 plain text only; blank strings, `<` / `>` (HTML markup), ASCII/C1 control characters, and Unicode bidi override characters are rejected. Completely ignored when the BYOK AI Companion is off.

### 3.5 Simple Parallax Fallback (`renderer: "parallax-2d"`)

Creators who only have 2–5 flat full-canvas layers (without face rigging or tight-crop UVs) can omit `anchors`/`grid`/`role` and set `"renderer": "parallax-2d"`, specifying `file` (or `src`), `z`, and `sway: { parallaxX, parallaxY, breatheAmp, amp, speed }`. Renderers must support both `"soft-mesh-v1"` and `"parallax-2d"`.

---

## 4. Runtime Rendering & Memory Guarantees

Renderers implementing this specification (e.g. `web/src/components/CompanionStage.tsx`) must uphold:

1. **Single WebGL Context Budget**: Allocate at most **1 WebGL context** for the companion stage (keeping total page WebGL contexts `<= 6` on Android WebView), with `alpha: true`, `premultipliedAlpha: true`, `depth: false`, `stencil: false`.
2. **DPR Cap & VRAM Hygiene**: Cap `devicePixelRatio` to `<= 1.5` on mobile/coarse-pointer devices; immediately drop CPU-side `HTMLImageElement` / `ImageBitmap` references after `gl.texImage2D` upload.
3. **Zero-Allocation Frame Loop**: Pre-allocate typed arrays (`Float32Array`) and update vertex positions via `gl.bufferSubData` per frame.
4. **Power & Lifecycle Control**: Pause `requestAnimationFrame` on `document.hidden` (`visibilitychange`) and when scrolled out of view (`IntersectionObserver`). Handle `webglcontextlost` / `webglcontextrestored` cleanly, and delete all textures/buffers/programs + invoke `WEBGL_lose_context.loseContext()` on unmount.
5. **Accessibility Fallback**: Automatically render the static `moodSprites[mood]` (or `fallbackSprite`) whenever WebGL is unavailable or `prefers-reduced-motion: reduce` is enabled.

---

## 5. Building & Validating Packs with `scripts/build-companion-pack.py`

A generic, dependency-free Python 3 CLI is provided at `scripts/build-companion-pack.py`:

```bash
# 1. Package a pre-authored directory containing pack.json
python scripts/build-companion-pack.py --input ./my-pack-dir --output ./my-pack.zip

# 2. Assemble a pack directly from wallpaper & layered Live2D asset folders (with optional v1.1 dialogues & theme hints)
python scripts/build-companion-pack.py \
  --id my-atelier-pack \
  --name "My Atelier Pack" \
  --author "Creator" \
  --accent "#C8A97E" \
  --wallpapers-dir ./wallpapers \
  --live2d-dir ./live2d-layers \
  --variant evening=./variant-evening \
  --variant-theme default=light \
  --variant-theme evening=dark \
  --dialogues ./dialogues.json \
  --persona-hint "Concise, calm network diagnostics assistant." \
  --head-zone 0.0,0.38 \
  --gyro-scale 1.0 \
  --sprites-dir ./sprites \
  --output ./my-atelier-pack.zip

# 3. Validate any existing .zip pack against all schema & Zip-Slip security rules
python scripts/build-companion-pack.py --verify-only ./my-atelier-pack.zip
```

> **Open-Source Hygiene**: Never commit personal artwork, proprietary character packs, or generated `.zip` packs into the `prisme-concord` source repository. Keep packs in local user storage or external community releases.
