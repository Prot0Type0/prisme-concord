import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Compass,
  Minus,
  Plus,
  Power,
  Radar,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group'
import { GlassPillButton } from '@/components/GlassPillButton'
import { useI18n, type MessageKey } from '@/lib/i18n'
import {
  loadNativePackLive2dRig,
  pickCompanionDialogue,
  pickVariantForTheme,
  resolveEffectiveLayers,
  resolvePackAssetUrl,
} from '@/lib/pack-loader'
import type {
  CompanionDialogueKey,
  InstalledPack,
  Live2dInteractionConfig,
  Live2dLayerSpec,
  Live2dMoodConfig,
  Live2dNeckFollowConfig,
  Live2dRigManifest,
  TrafficSample,
  TunnelMode,
  VpnState,
} from '@/lib/types'

interface CompanionFraming {
  zoom: number
  offsetY: number
}

export type CompanionTouchZone = 'headPat' | 'cheekTouch' | 'armTap' | 'poke'

export type CompanionExternalMood =
  | 'calm'
  | 'happy'
  | 'affectionate'
  | 'curious'
  | 'thinking'
  | 'excited'
  | 'alert'
  | 'sleepy'
  | 'interact'
  | null

export interface CompanionExternalImpulse {
  kind: CompanionTouchZone
  seq: number
}

export interface CompanionSpeakingPulse {
  seq: number
  durationMs: number
}

export interface CompanionStageControlHandle {
  toggleGyro: () => void
  toggleFraming: () => void
  resetFraming: () => void
}

export interface CompanionStageUiState {
  gyroEnabled: boolean
  framingOpen: boolean
  canRenderWebgl: boolean
  isFramingModified: boolean
}

export interface CompanionVariantChangeDetail {
  packId?: string | null
  auto?: boolean
  variantId?: string | null
  source?: 'chat' | 'stage'
}

export const COMPANION_VARIANT_CHANGE_EVENT = 'prisme-companion-variant-change'

interface CompanionStageProps {
  activePack: InstalledPack | null
  vpnState: VpnState
  accentHex: string
  isDark: boolean
  traffic: TrafficSample
  activeDelayMs?: number | null
  activeNodeName?: string
  selectableGroupNow?: string | null
  mode?: TunnelMode
  favoriteNodes?: string[]
  fastestAltNode?: { name: string; delayMs: number } | null
  aiEnabled?: boolean
  isActive?: boolean
  glassLive?: boolean
  reducedEffects?: boolean
  chatMode?: boolean
  fullPage?: boolean
  imeFocused?: boolean
  companionTitle?: string
  activeModelLabel?: string
  medallionCollapsed?: boolean
  externalMood?: CompanionExternalMood
  externalImpulse?: CompanionExternalImpulse | null
  speakingPulse?: CompanionSpeakingPulse | null
  mobileAvatarControl?: ReactNode
  mobileStageToggleControl?: ReactNode
  stageControlRef?: { current: CompanionStageControlHandle | null }
  onStageUiStateChange?: (state: CompanionStageUiState) => void
  onReactionTrigger?: (zone: CompanionTouchZone) => void
  onDialogueTap?: () => void
  onVariantsResolved?: (
    variants: Array<{ id: string; label: string; themeHint?: 'light' | 'dark' | 'any' }>
  ) => void
  compact?: boolean
  embedded?: boolean
  onOpenStudio: () => void
  onToggleVpn: () => Promise<void>
  onQuickProbe: () => void
  onReleaseMemory: () => Promise<void>
  onSwitchNode?: (nodeName: string) => void
  onOpenAiChat?: () => void
  onEnableLocalCompanion?: () => void
}

interface CompiledLayer {
  spec: Live2dLayerSpec
  tex: WebGLTexture
  nx: number
  ny: number
  uv: [number, number, number, number]
  pivot: [number, number]
  baseUvs: Float32Array
  posBufferData: Float32Array
  posBuffer: WebGLBuffer
  uvBuffer: WebGLBuffer
  indexBuffer: WebGLBuffer
  indexCount: number
  springX: number
  springV: number
}

interface EmpathySnapshot {
  vpnState: VpnState
  highSpeed: boolean
  slow: boolean
  compact: boolean
  chatMode: boolean
  fullPage: boolean
  imeFocused: boolean
  medallionCollapsed: boolean
  isWideStage: boolean
  isActive: boolean
  reducedEffects: boolean
  externalMood: CompanionExternalMood
  gyroEnabled: boolean
  framing: CompanionFraming
  reaction: 'none' | CompanionTouchZone
  reactionUntil: number
}

const GYRO_STORAGE_KEY = 'prisme-companion-gyro-v1'
const AUTO_THEME_VARIANT_KEY = 'prisme-companion-auto-variant-v1'
const VARIANT_STORAGE_KEY = 'prisme-companion-variant-v1'
const FRAMING_STORAGE_KEY = 'prisme-companion-framing-v1'
const DEFAULT_FRAMING: CompanionFraming = { zoom: 1, offsetY: 0 }
const MAX_LIVE2D_TEXTURE_DIM = 1280
const LOW_MEM_LIVE2D_TEXTURE_DIM = 1024
const HIBERNATE_DELAY_MS = 1500
const PROGRAMMATIC_SCROLL_IGNORE_MS = 250
const MAX_RIG_CACHE_ENTRIES = 4

const nativeRigCache = new Map<string, Live2dRigManifest | null>()
let rigCacheTrimListenerBound = false

function ensureRigCacheTrimListener(): void {
  if (rigCacheTrimListenerBound || typeof window === 'undefined') return
  rigCacheTrimListenerBound = true
  window.addEventListener('prisme-memory-trim', () => {
    nativeRigCache.clear()
  })
}

function getCachedNativeRig(cacheKey: string): Live2dRigManifest | null | undefined {
  if (!nativeRigCache.has(cacheKey)) return undefined
  const cached = nativeRigCache.get(cacheKey) ?? null
  nativeRigCache.delete(cacheKey)
  nativeRigCache.set(cacheKey, cached)
  return cached
}

function setCachedNativeRig(cacheKey: string, rig: Live2dRigManifest | null): void {
  ensureRigCacheTrimListener()
  if (nativeRigCache.has(cacheKey)) {
    nativeRigCache.delete(cacheKey)
  } else if (nativeRigCache.size >= MAX_RIG_CACHE_ENTRIES) {
    const oldest = nativeRigCache.keys().next().value
    if (oldest !== undefined) nativeRigCache.delete(oldest)
  }
  nativeRigCache.set(cacheKey, rig)
}

function clearOtherCachedNativeRigs(packId: string): void {
  const prefix = `${packId}:`
  for (const key of Array.from(nativeRigCache.keys())) {
    if (!key.startsWith(prefix)) {
      nativeRigCache.delete(key)
    }
  }
}

const AMBIENT_OFFLINE_TIPS: Record<'en' | 'zh-CN' | 'ja', readonly string[]> = {
  en: [
    'Tip: Tap head or body to interact, or open Companion Chat for /diag offline health checks.',
    'Tip: Tune Liquid Glass blur, opacity, and wallpapers live in Settings → Appearance.',
    'Tip: Ask /fastest in Companion Chat to rank tested nodes with zero network traffic.',
  ],
  'zh-CN': [
    '提示：点按头部或身体即可互动，打开伙伴对话可离线运行 /diag 网络体检。',
    '提示：在「设置 → 外观」可实时微调液态玻璃通透度、模糊与壁纸。',
    '提示：在伙伴对话发一句 /fastest，零流量排行已测速最快节点。',
  ],
  ja: [
    'ヒント：頭や体をタップすると反応します。チャットで /diag オフライン診断も使えます。',
    'ヒント：「設定 → 外観」でリキッドグラスの透過度・ぼかし・壁紙を調整できます。',
    'ヒント：チャットで /fastest を送ると外部通信なしで最速ノードを提案します。',
  ],
}

function loadSavedPackVariant(packId: string): string | null {
  try {
    const raw = localStorage.getItem(VARIANT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const val = parsed?.[packId]
    return typeof val === 'string' && val.trim() ? val : null
  } catch {
    return null
  }
}

function savePackVariant(packId: string, variantId: string): void {
  try {
    const raw = localStorage.getItem(VARIANT_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {}
    const next = parsed && typeof parsed === 'object' ? { ...parsed, [packId]: variantId } : { [packId]: variantId }
    localStorage.setItem(VARIANT_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
}

function loadFramingPref(): CompanionFraming {
  try {
    const raw = localStorage.getItem(FRAMING_STORAGE_KEY)
    if (!raw) return DEFAULT_FRAMING
    const parsed = JSON.parse(raw) as Partial<CompanionFraming>
    const zoom =
      typeof parsed.zoom === 'number' && Number.isFinite(parsed.zoom)
        ? clamp(Math.round(parsed.zoom * 100) / 100, 0.8, 1.35)
        : 1
    const offsetY =
      typeof parsed.offsetY === 'number' && Number.isFinite(parsed.offsetY)
        ? clamp(Math.round(parsed.offsetY * 100) / 100, -0.15, 0.15)
        : 0
    return { zoom, offsetY }
  } catch {
    return DEFAULT_FRAMING
  }
}

const VERT_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
}
`

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform sampler2D u_mask;
uniform float u_useMask;
uniform vec2 u_uvShift;
uniform float u_alpha;
uniform float u_blush;
uniform vec2 u_blushCenterL;
uniform vec2 u_blushCenterR;
uniform vec2 u_blushRadius;
varying vec2 v_uv;
void main() {
  vec2 sampleUv = clamp(v_uv - u_uvShift, vec2(0.0), vec2(1.0));
  vec4 c = texture2D(u_tex, sampleUv);
  float maskA = u_useMask > 0.5 ? texture2D(u_mask, v_uv).a : 1.0;
  float a = maskA * u_alpha;
  vec3 rgb = c.rgb;
  if (u_blush > 0.001 && c.a > 0.004) {
    vec2 dL = (v_uv - u_blushCenterL) / max(u_blushRadius, vec2(0.001));
    vec2 dR = (v_uv - u_blushCenterR) / max(u_blushRadius, vec2(0.001));
    float b = max(exp(-dot(dL, dL) * 1.45), exp(-dot(dR, dR) * 1.45));
    vec3 straight = rgb / c.a;
    vec3 tinted = mix(straight, straight * vec3(1.04, 0.74, 0.78), b * u_blush * 0.58);
    rgb = clamp(tinted, 0.0, 1.0) * c.a;
  }
  gl_FragColor = vec4(rgb * a, c.a * a);
}
`

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function lerp(a: number, b: number, factor: number): number {
  return a + (b - a) * Math.min(1, factor)
}

function resolveAnchor(
  rig: Live2dRigManifest,
  pivot: string | [number, number] | undefined,
  fallback: [number, number]
): [number, number] {
  if (Array.isArray(pivot) && pivot.length === 2) return [pivot[0], pivot[1]]
  if (typeof pivot === 'string') {
    if (rig.anchors?.[pivot]) return rig.anchors[pivot]
    if (pivot === 'neckPivot' && rig.anchors?.neck) return rig.anchors.neck
  }
  return fallback
}

const DEFAULT_EMOTION_MOODS: Record<string, Live2dMoodConfig> = {
  idle: {
    blush: 0.08,
    lidFloor: 0,
    smileLid: 0,
    breathSpeed: 1.4,
    headTiltZ: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 0.92,
    armLift: 0,
    bounceAmp: 0,
  },
  connected: {
    blush: 0.14,
    lidFloor: 0,
    smileLid: 0,
    breathSpeed: 1.46,
    headTiltZ: 0.008,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 1.0,
    armLift: 0.015,
    bounceAmp: 0,
  },
  calm: {
    blush: 0.1,
    lidFloor: 0.04,
    smileLid: 0,
    breathSpeed: 1.32,
    headTiltZ: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 0.88,
    armLift: 0,
    bounceAmp: 0,
  },
  happy: {
    blush: 0.28,
    lidFloor: 0,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 0,
    breathSpeed: 1.54,
    headTiltZ: 0.02,
    gazeBiasX: 0,
    gazeBiasY: -0.04,
    hipSwayScale: 1.16,
    armLift: 0.036,
    bounceAmp: 0.0016,
  },
  affectionate: {
    blush: 0.48,
    lidFloor: 0,
    smileLid: 1,
    mouthOpen: 0,
    mouthRound: 0,
    breathSpeed: 1.42,
    headTiltZ: -0.028,
    gazeBiasX: 0.03,
    gazeBiasY: -0.03,
    hipSwayScale: 1.06,
    armLift: 0.046,
    bounceAmp: 0.0008,
  },
  curious: {
    blush: 0.14,
    lidFloor: 0,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 0,
    breathSpeed: 1.56,
    headTiltZ: 0.04,
    gazeBiasX: 0.06,
    gazeBiasY: -0.05,
    hipSwayScale: 1.02,
    armLift: 0.03,
    bounceAmp: 0.001,
  },
  thinking: {
    blush: 0.08,
    lidFloor: 0.35,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 1,
    breathSpeed: 1.34,
    headTiltZ: -0.024,
    gazeBiasX: -0.14,
    gazeBiasY: -0.12,
    hipSwayScale: 0.72,
    armLift: 0.02,
    bounceAmp: 0,
  },
  excited: {
    blush: 0.34,
    lidFloor: 0,
    smileLid: 1,
    mouthOpen: 1,
    mouthRound: 0,
    breathSpeed: 1.78,
    headTiltZ: 0.024,
    gazeBiasX: 0,
    gazeBiasY: -0.06,
    hipSwayScale: 1.38,
    armLift: 0.075,
    bounceAmp: 0.0032,
  },
  alert: {
    blush: 0.04,
    lidFloor: 0,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 0,
    breathSpeed: 1.88,
    headTiltZ: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 0.66,
    armLift: 0.016,
    bounceAmp: 0,
  },
  error: {
    blush: 0.04,
    lidFloor: 0,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 1,
    breathSpeed: 1.94,
    headTiltZ: 0,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 0.65,
    armLift: 0.016,
    bounceAmp: 0,
  },
  sleepy: {
    blush: 0.16,
    lidFloor: 1,
    smileLid: 0,
    mouthOpen: 0,
    mouthRound: 0,
    breathSpeed: 0.96,
    headTiltZ: -0.032,
    gazeBiasX: 0,
    gazeBiasY: 0.16,
    hipSwayScale: 0.55,
    armLift: -0.015,
    bounceAmp: 0,
  },
  interact: {
    blush: 0.54,
    lidFloor: 1,
    smileLid: 1,
    mouthOpen: 1,
    mouthRound: 0,
    breathSpeed: 1.6,
    headTiltZ: 0.026,
    gazeBiasX: 0,
    gazeBiasY: 0,
    hipSwayScale: 1.15,
    armLift: 0.05,
    bounceAmp: 0.002,
  },
}

export interface ExclusiveFacialCelInput {
  hasSmileLayer: boolean
  hasClosedLayer: boolean
  hasHalfLayer: boolean
  hasOpenMouth: boolean
  hasRoundMouth: boolean
  smileVal: number
  blinkVal: number
  isSpeaking: boolean
  speakOpenWave: number
  speakRoundWave: number
  moodMouthOpen: number
  moodMouthRound: number
}

export interface ExclusiveFacialCelState {
  eye: 'open' | 'half' | 'closed' | 'smile'
  mouth: 'none' | 'open' | 'round'
}

export function resolveExclusiveFacialCels(
  inp: ExclusiveFacialCelInput
): ExclusiveFacialCelState {
  let eye: ExclusiveFacialCelState['eye'] = 'open'
  if (inp.hasSmileLayer && inp.smileVal >= 0.55) {
    eye = 'smile'
  } else if (inp.hasClosedLayer && inp.blinkVal >= (inp.hasHalfLayer ? 0.62 : 0.45)) {
    eye = 'closed'
  } else if (inp.hasHalfLayer && inp.blinkVal >= 0.22) {
    eye = 'half'
  }

  let mouth: ExclusiveFacialCelState['mouth'] = 'none'
  if (inp.isSpeaking) {
    const o = inp.hasOpenMouth ? inp.speakOpenWave : 0
    const r = inp.hasRoundMouth ? inp.speakRoundWave : 0
    if (r >= 0.42 && r > o * 1.05) {
      mouth = 'round'
    } else if (o >= 0.38) {
      mouth = 'open'
    }
  } else {
    const o = inp.hasOpenMouth ? inp.moodMouthOpen : 0
    const r = inp.hasRoundMouth ? inp.moodMouthRound : 0
    if (Math.max(o, r) >= 0.5) {
      mouth = r > o ? 'round' : 'open'
    }
  }
  return { eye, mouth }
}

function moodForEmpathy(snap: EmpathySnapshot, now: number): string {
  if (now < snap.reactionUntil && snap.reaction !== 'none') {
    if (snap.reaction === 'headPat') return 'interact'
    if (snap.reaction === 'cheekTouch') return 'affectionate'
    if (snap.reaction === 'armTap') return 'curious'
    return 'excited'
  }
  if (snap.externalMood) return snap.externalMood
  if (snap.vpnState === 'CONNECTED') {
    if (snap.highSpeed) return 'excited'
    if (snap.slow) return 'alert'
    return 'connected'
  }
  if (snap.vpnState === 'STARTING' || snap.vpnState === 'STOPPING') return 'thinking'
  if (snap.vpnState === 'ERROR') return 'error'
  return 'idle'
}

function classifyTouchZone(
  charU: number,
  charV: number,
  rig: Live2dRigManifest | null,
  fallbackInteraction?: Live2dInteractionConfig
): CompanionTouchZone {
  const inter = rig?.interaction ?? fallbackInteraction
  const rawHead = inter?.headZoneV ?? [0, 0.22]
  const explicitFace = inter?.faceZoneV
  const faceZone: [number, number] = explicitFace ?? [0.22, Math.max(0.36, rawHead[1])]
  const crownMaxV = explicitFace
    ? rawHead[1] >= faceZone[1]
      ? faceZone[0]
      : rawHead[1]
    : Math.min(rawHead[1], faceZone[0])
  const armZoneU = inter?.armZoneU ?? 0.2
  if (charV <= crownMaxV) return 'headPat'
  if (charV <= faceZone[1]) return 'cheekTouch'
  if (Math.abs(charU - 0.5) >= armZoneU) return 'armTap'
  return 'poke'
}

function resolveMaxLive2dTextureDim(reducedEffects: boolean): number {
  const devMem =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined
  if (reducedEffects || (typeof devMem === 'number' && devMem <= 4)) {
    return LOW_MEM_LIVE2D_TEXTURE_DIM
  }
  return MAX_LIVE2D_TEXTURE_DIM
}

async function decodeClampedBitmap(blob: Blob, maxDim: number): Promise<ImageBitmap> {
  const src = await createImageBitmap(blob)
  const longest = Math.max(src.width, src.height)
  if (longest <= maxDim || maxDim <= 0) {
    return src
  }
  const scale = maxDim / longest
  const resizeWidth = Math.max(1, Math.round(src.width * scale))
  const resizeHeight = Math.max(1, Math.round(src.height * scale))
  try {
    const resized = await createImageBitmap(src, {
      resizeWidth,
      resizeHeight,
      resizeQuality: 'high',
    })
    src.close()
    return resized
  } catch {
    try {
      const tmp = document.createElement('canvas')
      tmp.width = resizeWidth
      tmp.height = resizeHeight
      const ctx2d = tmp.getContext('2d')
      if (ctx2d) {
        ctx2d.imageSmoothingEnabled = true
        ctx2d.imageSmoothingQuality = 'high'
        ctx2d.drawImage(src, 0, 0, resizeWidth, resizeHeight)
        const resized = await createImageBitmap(tmp)
        src.close()
        tmp.width = 0
        tmp.height = 0
        return resized
      }
    } catch {
      // Fall back to original bitmap without leaking
    }
    return src
  }
}

function loadBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch {
    // ignore
  }
  return fallback
}

/**
 * Zero-SDK Open-Source Soft-Body Mesh WebGL Live2D Renderer (`soft-mesh-v1` + `parallax-2d`).
 *
 * v1.1 upgrades:
 * - Head–Neck Zero-Separation Contract (`evalBodyOffset` + shared `[neckDu, neckDv]` + `neckLock` + isotropic `aspectChar` rotation)
 * - Smooth half-width (`1/2`) bust-up peek framing <-> full-width (`2/2`) stage zoom within a SINGLE WebGL context
 * - Real-time traffic/VPN empathy modulation + zoned touch (`headPat` vs `poke`) + double-tap shortcut
 * - Optional gyroscope 2.5D parallax (`DeviceOrientationEvent`) with baseline calibration & auto-pause
 * - VRAM dimension clamp, streaming 1-by-1 GPU texture upload, and background hibernation
 */
function SoftMeshLive2dCanvas({
  rig,
  variantId,
  empathy,
  externalImpulse,
  speakingPulse,
  fallbackInteraction,
  onZoneTap,
}: {
  rig: Live2dRigManifest
  variantId: string | null
  empathy: EmpathySnapshot
  externalImpulse?: CompanionExternalImpulse | null
  speakingPulse?: CompanionSpeakingPulse | null
  fallbackInteraction?: Live2dInteractionConfig
  onZoneTap: (zone: CompanionTouchZone) => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pointerRef = useRef({ x: 0, y: 0, tx: 0, ty: 0 })
  const gyroRef = useRef({
    rawGamma: null as number | null,
    rawBeta: null as number | null,
    baseGamma: null as number | null,
    baseBeta: null as number | null,
    smoothX: 0,
    smoothY: 0,
  })
  const burstRef = useRef(0)
  const armTapImpulseRef = useRef(0)
  const bounceVelRef = useRef(0)
  const lastExternalImpulseSeqRef = useRef(externalImpulse?.seq ?? 0)
  const speakingStartRef = useRef(0)
  const speakingUntilRef = useRef(0)
  const lastSpeakingSeqRef = useRef(speakingPulse?.seq ?? 0)
  const cameraViewRef = useRef<{
    focusY: number
    halfY: number
    scaleX: number
    charAspect: number
  }>({
    focusY: rig.camera?.focusCenterY ?? 0.3725,
    halfY: rig.camera?.halfSpanY ?? 0.76,
    scaleX: 1,
    charAspect: (rig.canvasWidth ?? rig.width ?? 832) / Math.max(1, rig.canvasHeight ?? rig.height ?? 1248),
  })
  const tapPointerRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startAt: number
    cancelled: boolean
  } | null>(null)
  const boostUntilRef = useRef(0)
  const empathyRef = useRef<EmpathySnapshot>(empathy)
  empathyRef.current = empathy

  const effectiveLayers = useMemo(
    () => resolveEffectiveLayers(rig, variantId),
    [rig, variantId]
  )
  const effectiveLayersRef = useRef<Live2dLayerSpec[]>(effectiveLayers)
  effectiveLayersRef.current = effectiveLayers
  const reloadLayersRef = useRef<((layers: Live2dLayerSpec[]) => void) | null>(null)
  const scheduleRenderRef = useRef<(() => void) | null>(null)
  const syncActiveRef = useRef<(() => void) | null>(null)
  const wakeIfHibernatedRef = useRef<(() => void) | null>(null)

  const headZoneV = rig.interaction?.headZoneV ?? [0, 0.38]
  const gyroScale = rig.interaction?.gyroScale ?? 1.0

  useEffect(() => {
    canvasRef.current?.setAttribute('data-companion-peek', empathy.compact ? 'half' : 'full')
  }, [empathy.compact])

  // Optional DeviceOrientationEvent gyroscope listener with 5s auto-recenter + 1.5° deadzone in render loop
  useEffect(() => {
    if (!empathy.gyroEnabled || !empathy.isActive) {
      gyroRef.current = {
        rawGamma: null,
        rawBeta: null,
        baseGamma: null,
        baseBeta: null,
        smoothX: 0,
        smoothY: 0,
      }
      return
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return

    gyroRef.current.baseGamma = null
    gyroRef.current.baseBeta = null

    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (document.hidden || !empathyRef.current.isActive) return
      const gamma = typeof ev.gamma === 'number' ? ev.gamma : null
      const beta = typeof ev.beta === 'number' ? ev.beta : null
      if (gamma === null || beta === null) return
      if (gyroRef.current.baseGamma === null || gyroRef.current.baseBeta === null) {
        gyroRef.current.baseGamma = gamma
        gyroRef.current.baseBeta = beta
      }
      gyroRef.current.rawGamma = gamma
      gyroRef.current.rawBeta = beta
    }

    window.addEventListener('deviceorientation', onOrientation, { passive: true })
    return () => {
      window.removeEventListener('deviceorientation', onOrientation)
      gyroRef.current = {
        rawGamma: null,
        rawBeta: null,
        baseGamma: null,
        baseBeta: null,
        smoothX: 0,
        smoothY: 0,
      }
    }
  }, [empathy.gyroEnabled, empathy.isActive])

  useEffect(() => {
    const host = hostRef.current
    if (!host || rig.layers.length === 0) return

    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-label', 'Soft-mesh WebGL companion stage')
    canvas.setAttribute('data-companion-peek', empathyRef.current.compact ? 'half' : 'full')
    canvas.className = 'block h-full w-full cursor-pointer rounded-[inherit] object-contain'
    host.replaceChildren(canvas)
    canvasRef.current = canvas

    const glOpts: WebGLContextAttributes = {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    }
    const gl2 = canvas.getContext('webgl2', glOpts)
    const gl: WebGLRenderingContext | WebGL2RenderingContext | null =
      gl2 ?? canvas.getContext('webgl', glOpts)
    if (!gl) {
      if (canvas.parentNode === host) host.removeChild(canvas)
      if (canvasRef.current === canvas) canvasRef.current = null
      return
    }
    const isWebGL2 = Boolean(gl2)
    canvas.setAttribute('data-webgl-version', isWebGL2 ? '2' : '1')
    let anisoExt: EXT_texture_filter_anisotropic | null = null
    let maxAniso = 1
    const isPowerOfTwo = (n: number) => n > 0 && (n & (n - 1)) === 0

    let disposed = false
    let contextLost = false
    let isVisible = true
    let hibernated = false
    let hibernateTimer = 0
    let wakeLoadTimer = 0
    let resizeReloadTimer = 0
    let rafId = 0
    let loadGeneration = 0
    let loadedMaxDim = 0
    let requestedMaxDim = 0
    let requestedLayersRef: Live2dLayerSpec[] | null = null
    let loadedLayersRef: Live2dLayerSpec[] | null = null
    let compiledLayers: CompiledLayer[] = []
    let maskById = new Map<string, WebGLTexture>()
    let vs: WebGLShader | null = null
    let fs: WebGLShader | null = null
    let program: WebGLProgram | null = null
    let aPos = -1
    let aUv = -1
    let uTex: WebGLUniformLocation | null = null
    let uMask: WebGLUniformLocation | null = null
    let uUseMask: WebGLUniformLocation | null = null
    let uUvShift: WebGLUniformLocation | null = null
    let uAlpha: WebGLUniformLocation | null = null
    let uBlush: WebGLUniformLocation | null = null
    let uBlushCenterL: WebGLUniformLocation | null = null
    let uBlushCenterR: WebGLUniformLocation | null = null
    let uBlushRadius: WebGLUniformLocation | null = null
    let bodyBreatheAmp = 0.011
    let nf: Required<Live2dNeckFollowConfig> = {
      cutoffV: 0.07,
      fadeSpanV: 0.075,
      radiusU: 0.088,
      radiusV: 0.068,
      followX: 0.004,
      followY: 0.003,
    }

    const syncBodyParams = (layers: Live2dLayerSpec[]) => {
      const bodySpec = layers.find((l) => l.rig === 'body')
      bodyBreatheAmp = bodySpec?.sway?.breatheAmp ?? 0.011
      nf = {
        cutoffV: bodySpec?.neckFollow?.cutoffV ?? 0.07,
        fadeSpanV: bodySpec?.neckFollow?.fadeSpanV ?? 0.075,
        radiusU: bodySpec?.neckFollow?.radiusU ?? 0.088,
        radiusV: bodySpec?.neckFollow?.radiusV ?? 0.068,
        followX: bodySpec?.neckFollow?.followX ?? 0.004,
        followY: bodySpec?.neckFollow?.followY ?? 0.003,
      }
    }

    const freeCompiledList = (list: CompiledLayer[]) => {
      for (const layer of list) {
        gl.deleteTexture(layer.tex)
        gl.deleteBuffer(layer.posBuffer)
        gl.deleteBuffer(layer.uvBuffer)
        gl.deleteBuffer(layer.indexBuffer)
      }
    }

    const freeLayerResources = () => {
      freeCompiledList(compiledLayers)
      compiledLayers = []
      maskById = new Map()
    }

    const freeProgramResources = () => {
      freeLayerResources()
      if (program) {
        gl.deleteProgram(program)
        program = null
      }
      if (vs) {
        gl.deleteShader(vs)
        vs = null
      }
      if (fs) {
        gl.deleteShader(fs)
        fs = null
      }
    }

    const initPipeline = (): boolean => {
      anisoExt =
        gl.getExtension('EXT_texture_filter_anisotropic') ||
        gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
        gl.getExtension('MOZ_EXT_texture_filter_anisotropic')
      maxAniso = anisoExt
        ? Math.min(4, Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1)
        : 1

      const compile = (type: number, source: string) => {
        const sh = gl.createShader(type)
        if (!sh) return null
        gl.shaderSource(sh, source)
        gl.compileShader(sh)
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh)
          return null
        }
        return sh
      }
      vs = compile(gl.VERTEX_SHADER, VERT_SRC)
      fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC)
      if (!vs || !fs) {
        freeProgramResources()
        return false
      }
      program = gl.createProgram()
      if (!program) {
        freeProgramResources()
        return false
      }
      gl.attachShader(program, vs)
      gl.attachShader(program, fs)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        freeProgramResources()
        return false
      }

      gl.useProgram(program)
      aPos = gl.getAttribLocation(program, 'a_pos')
      aUv = gl.getAttribLocation(program, 'a_uv')
      uTex = gl.getUniformLocation(program, 'u_tex')
      uMask = gl.getUniformLocation(program, 'u_mask')
      uUseMask = gl.getUniformLocation(program, 'u_useMask')
      uUvShift = gl.getUniformLocation(program, 'u_uvShift')
      uAlpha = gl.getUniformLocation(program, 'u_alpha')
      uBlush = gl.getUniformLocation(program, 'u_blush')
      uBlushCenterL = gl.getUniformLocation(program, 'u_blushCenterL')
      uBlushCenterR = gl.getUniformLocation(program, 'u_blushCenterR')
      uBlushRadius = gl.getUniformLocation(program, 'u_blushRadius')
      gl.uniform1i(uTex, 0)
      gl.uniform1i(uMask, 1)

      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      return true
    }

    let pendingWidth = 2
    let pendingHeight = 2

    const clearResizeReloadTimer = () => {
      if (resizeReloadTimer !== 0) {
        window.clearTimeout(resizeReloadTimer)
        resizeReloadTimer = 0
      }
    }

    const computeEffectiveMaxDim = () => {
      const baseMaxDim = resolveMaxLive2dTextureDim(empathyRef.current.reducedEffects)
      const effW = pendingWidth > 2 ? pendingWidth : canvas.width
      const effH = pendingHeight > 2 ? pendingHeight : canvas.height
      const stageDim = Math.max(effW || 512, effH || 512)
      return Math.min(baseMaxDim, Math.max(512, Math.ceil(stageDim * 1.35)))
    }

    const measureCanvas = (applyNow = false) => {
      if (disposed || contextLost) return
      // Use layout dimensions (`clientWidth`/`clientHeight`) rather than transformed rect so
      // temporary `scale-75` IME collapse animations never shrink the WebGL backing buffer.
      const cssW = canvas.clientWidth || host.clientWidth
      const cssH = canvas.clientHeight || host.clientHeight
      if (cssW <= 0 || cssH <= 0) return
      const isSmallMedallion = cssW <= 160 || cssH <= 160
      const dpr = Math.min(window.devicePixelRatio || 1, isSmallMedallion ? 3 : 2)
      pendingWidth = Math.max(2, Math.round(cssW * dpr))
      pendingHeight = Math.max(2, Math.round(cssH * dpr))
      if (applyNow) {
        if (canvas.width !== pendingWidth || canvas.height !== pendingHeight) {
          canvas.width = pendingWidth
          canvas.height = pendingHeight
        }
        gl.viewport(0, 0, canvas.width, canvas.height)
      } else {
        scheduleRender()
        const targetMaxDim = computeEffectiveMaxDim()
        const currentCap = Math.max(loadedMaxDim, requestedMaxDim)
        if (!hibernated && loadedLayersRef && currentCap > 0 && targetMaxDim > currentCap + 128) {
          clearResizeReloadTimer()
          resizeReloadTimer = window.setTimeout(() => {
            resizeReloadTimer = 0
            if (
              disposed ||
              contextLost ||
              document.hidden ||
              hibernated ||
              !empathyRef.current.isActive
            ) {
              return
            }
            measureCanvas(true)
            void loadAllLayers(effectiveLayersRef.current, true)
          }, 200)
        }
      }
    }

    const loadAllLayers = async (layers: Live2dLayerSpec[], force = false) => {
      if (disposed || contextLost || document.hidden || hibernated || !empathyRef.current.isActive) {
        return
      }
      if (!force && (layers === loadedLayersRef || layers === requestedLayersRef)) return
      requestedLayersRef = layers
      const gen = ++loadGeneration
      const effectiveMaxDim = computeEffectiveMaxDim()
      requestedMaxDim = effectiveMaxDim
      const defaultPivot = resolveAnchor(rig, 'neckPivot', [0.5, 0.3])

      // Stream upload 1 layer at a time so at most 1 ImageBitmap lives in CPU RAM while keeping
      // existing compiledLayers intact until swap (0 flicker, 0 GPU leaks on mid-load cancel).
      const nextCompiled: CompiledLayer[] = []
      const nextMasks = new Map<string, WebGLTexture>()
      const abortNext = () => {
        freeCompiledList(nextCompiled)
        nextCompiled.length = 0
        nextMasks.clear()
        if (requestedLayersRef === layers) requestedLayersRef = null
        if (gen === loadGeneration) requestedMaxDim = 0
      }
      const shouldAbortLoad = () =>
        disposed ||
        contextLost ||
        gen !== loadGeneration ||
        hibernated ||
        document.hidden ||
        !empathyRef.current.isActive

      for (const spec of layers) {
        if (shouldAbortLoad()) {
          abortNext()
          return
        }
        const url = spec.file || spec.src
        if (!url) continue
        let bitmap: ImageBitmap | null = null
        try {
          const res = await fetch(url)
          if (shouldAbortLoad()) {
            abortNext()
            return
          }
          if (!res.ok) continue
          const blob = await res.blob()
          if (shouldAbortLoad()) {
            abortNext()
            return
          }
          bitmap = await decodeClampedBitmap(blob, effectiveMaxDim)
          if (shouldAbortLoad()) {
            bitmap.close()
            abortNext()
            return
          }

          const tex = gl.createTexture()
          if (!tex) {
            bitmap.close()
            continue
          }
          const canMipmap =
            isWebGL2 || (isPowerOfTwo(bitmap.width) && isPowerOfTwo(bitmap.height))
          gl.bindTexture(gl.TEXTURE_2D, tex)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
          if (canMipmap) {
            gl.generateMipmap(gl.TEXTURE_2D)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
            if (anisoExt && maxAniso > 1) {
              gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso)
            }
          } else {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
          }
          bitmap.close()
          bitmap = null

          const nx = Math.max(1, Math.min(32, Math.round(spec.grid?.[0] ?? 4)))
          const ny = Math.max(1, Math.min(32, Math.round(spec.grid?.[1] ?? 4)))
          const uv: [number, number, number, number] = spec.uv ?? [0, 0, 1, 1]
          const vertCount = (nx + 1) * (ny + 1)
          const baseUvs = new Float32Array(vertCount * 2)
          const posBufferData = new Float32Array(vertCount * 2)
          let p = 0
          for (let j = 0; j <= ny; j++) {
            const tv = j / ny
            for (let i = 0; i <= nx; i++) {
              const tu = i / nx
              baseUvs[p] = tu
              baseUvs[p + 1] = tv
              p += 2
            }
          }
          const indices = new Uint16Array(nx * ny * 6)
          let q = 0
          for (let j = 0; j < ny; j++) {
            for (let i = 0; i < nx; i++) {
              const r0 = j * (nx + 1) + i
              const r1 = (j + 1) * (nx + 1) + i
              indices[q++] = r0
              indices[q++] = r1
              indices[q++] = r0 + 1
              indices[q++] = r0 + 1
              indices[q++] = r1
              indices[q++] = r1 + 1
            }
          }

          const posBuffer = gl.createBuffer()
          const uvBuffer = gl.createBuffer()
          const indexBuffer = gl.createBuffer()
          if (!posBuffer || !uvBuffer || !indexBuffer) {
            gl.deleteTexture(tex)
            if (posBuffer) gl.deleteBuffer(posBuffer)
            if (uvBuffer) gl.deleteBuffer(uvBuffer)
            if (indexBuffer) gl.deleteBuffer(indexBuffer)
            continue
          }

          gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer)
          gl.bufferData(gl.ARRAY_BUFFER, posBufferData, gl.DYNAMIC_DRAW)
          gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer)
          gl.bufferData(gl.ARRAY_BUFFER, baseUvs, gl.STATIC_DRAW)
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer)
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)

          if (spec.role === 'eye-mask') {
            nextMasks.set(spec.id, tex)
          }

          nextCompiled.push({
            spec,
            tex,
            nx,
            ny,
            uv,
            pivot: resolveAnchor(rig, spec.pivot, defaultPivot),
            baseUvs,
            posBufferData,
            posBuffer,
            uvBuffer,
            indexBuffer,
            indexCount: indices.length,
            springX: 0,
            springV: 0,
          })
        } catch {
          if (bitmap) bitmap.close()
          // Skip unreadable layer gracefully
        }
      }

      if (shouldAbortLoad()) {
        abortNext()
        return
      }

      syncBodyParams(layers)
      const prevCompiled = compiledLayers
      compiledLayers = nextCompiled
      maskById = nextMasks
      loadedLayersRef = layers
      loadedMaxDim = effectiveMaxDim
      freeCompiledList(prevCompiled)
      scheduleRender()
    }

    if (!initPipeline()) {
      freeProgramResources()
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
      if (canvas.parentNode === host) host.removeChild(canvas)
      if (canvasRef.current === canvas) canvasRef.current = null
      return
    }

    measureCanvas(true)
    const ro = new ResizeObserver(() => measureCanvas(false))
    ro.observe(canvas)

    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries.some((e) => e.isIntersecting)
        if (isVisible) scheduleRender()
      },
      { threshold: 0.01 }
    )
    io.observe(canvas)

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const startMs = performance.now()
    let lastMs = startMs
    let lastDrawMs = 0
    let isScrolling = false
    let scrollResumeTimer = 0
    let prevMoodKey = ''
    let nextBlinkAt = startMs + 2800 + Math.random() * 2600
    let blinkStartAt = -1
    const BLINK_DURATION_MS = 230
    const IDLE_FRAME_INTERVAL_MS = 33.3
    const SCROLL_PAUSE_MS = 120

    const clearScrollTimer = () => {
      if (scrollResumeTimer !== 0) {
        window.clearTimeout(scrollResumeTimer)
        scrollResumeTimer = 0
      }
    }

    const clearHibernateTimer = () => {
      if (hibernateTimer !== 0) {
        window.clearTimeout(hibernateTimer)
        hibernateTimer = 0
      }
    }

    const onScroll = () => {
      if (Date.now() - (window.__prismeProgrammaticScrollAt ?? 0) < PROGRAMMATIC_SCROLL_IGNORE_MS) {
        return
      }
      isScrolling = true
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      clearScrollTimer()
      scrollResumeTimer = window.setTimeout(() => {
        scrollResumeTimer = 0
        isScrolling = false
        lastMs = performance.now()
        scheduleRender()
      }, SCROLL_PAUSE_MS)
    }
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })

    const canvasW = rig.canvasWidth ?? rig.width ?? 832
    const canvasH = rig.canvasHeight ?? rig.height ?? 1248
    const charAspect = canvasW / Math.max(1, canvasH)
    const neckPivot = resolveAnchor(rig, 'neckPivot', [0.5, 0.3])
    const faceCenter = resolveAnchor(rig, 'faceCenter', [
      neckPivot[0],
      Math.max(0.05, neckPivot[1] - 0.075),
    ])
    const chestPivot = resolveAnchor(rig, 'chestCenter', [
      0.5,
      Math.min(0.85, neckPivot[1] + 0.18),
    ])
    const blushLAnchor = resolveAnchor(rig, 'blushLeft', [
      Math.max(0.05, faceCenter[0] - 0.068),
      Math.min(0.95, faceCenter[1] + 0.036),
    ])
    const blushRAnchor = resolveAnchor(rig, 'blushRight', [
      Math.min(0.95, faceCenter[0] + 0.068),
      Math.min(0.95, faceCenter[1] + 0.022),
    ])
    const blushRadAnchor = resolveAnchor(rig, 'blushRadius', [0.044, 0.022])

    const camFocusY = rig.camera?.focusCenterY ?? 0.3725
    const camHalfX = rig.camera?.halfSpanX ?? Math.max(0.62, charAspect * 0.85)
    const camHalfY = rig.camera?.halfSpanY ?? 0.76
    const peekFocusY = Math.max(0.18, Math.min(camFocusY, faceCenter[1] + 0.085))
    const medallionFocusY = Math.max(0.14, Math.min(peekFocusY, faceCenter[1] + 0.025))
    const scenicHalfY = clamp(camHalfY * 0.7, 0.48, 0.56)
    const scenicHalfX = Math.min(camHalfX, charAspect * 0.78)
    const scenicFocusY = clamp(faceCenter[1] + 0.034, 0.5 * scenicHalfY + 0.012, camFocusY)

    // Full-page full-body extent [minV, maxV] across non-eye-mask layers (fallback [0.03, 1.0])
    let rigMinV = 1.0
    let rigMaxV = 0.0
    let hasExtent = false
    for (const l of rig.layers) {
      if (l.role === 'eye-mask') continue
      if (l.uv && l.uv.length === 4) {
        rigMinV = Math.min(rigMinV, l.uv[1])
        rigMaxV = Math.max(rigMaxV, l.uv[3])
        hasExtent = true
      }
    }
    const minV = hasExtent && rigMaxV > rigMinV ? clamp(rigMinV, 0, 0.45) : 0.03
    const maxV = hasExtent && rigMaxV > rigMinV ? clamp(rigMaxV, 0.55, 1.0) : 1.0
    const fullFocusY = clamp((minV + maxV) * 0.5 + 0.02, 0.46, 0.54)
    const fullHalfY = clamp((maxV - minV) * 0.52, 0.46, 0.54)
    const fullWorldHalfY = fullHalfY * 2.24
    const fullWorldHalfX = charAspect * fullHalfY * 2.04 * 0.92
    const imeFocusY = clamp(faceCenter[1] + 0.08, 0.24, 0.36)
    const imeHalfY = 0.32
    const imeWorldHalfY = imeHalfY * 2.0
    const imeWorldHalfX = charAspect * 0.3 * 2.0
    const isParallaxOnly = rig.renderer === 'parallax-2d'

    syncBodyParams(effectiveLayersRef.current)

    let angleX = 0
    let angleY = 0
    let angleZ = 0
    let bodyX = 0
    let eyeX = 0
    let eyeY = 0
    let bounceY = 0
    let breathPhase = 0
    let hipPhase = 0
    let smoothMoodTiltZ = 0
    let smoothGazeBiasX = 0
    let smoothGazeBiasY = 0
    let smoothHipScale = 1.0
    let smoothArmLift = 0
    let smoothBounceAmp = 0
    let smoothZoomBonus = 0
    let peekBlend = empathyRef.current.compact ? 1 : 0
    let medallionBlend =
      empathyRef.current.chatMode && canvas.clientWidth > 0 && canvas.clientWidth <= 110 ? 1 : 0
    let scenicBlend =
      !empathyRef.current.fullPage &&
      empathyRef.current.chatMode &&
      !empathyRef.current.medallionCollapsed &&
      canvas.clientHeight > 0 &&
      canvas.clientWidth / Math.max(1, canvas.clientHeight) > 1.05
        ? 1
        : 0
    let imeBlend = empathyRef.current.fullPage && empathyRef.current.imeFocused ? 1 : 0

    const render = (now: number) => {
      rafId = 0
      const emp = empathyRef.current
      if (
        disposed ||
        contextLost ||
        hibernated ||
        document.hidden ||
        !isVisible ||
        !emp.isActive ||
        (!emp.fullPage && emp.chatMode && emp.medallionCollapsed && !emp.isWideStage) ||
        !program
      ) {
        return
      }

      // Pause WebGL rAF completely during active scrolling (window OR inner chat thread);
      // resumed cleanly via single debounced timer once scrolling settles.
      if (lastDrawMs > 0 && isScrolling) {
        return
      }

      if (pendingWidth <= 2 || pendingHeight <= 2) {
        measureCanvas(true)
        if (pendingWidth <= 2 || pendingHeight <= 2) return
      }

      const staticMode = reducedMotion || emp.reducedEffects
      const targetAspect = pendingWidth / Math.max(1, pendingHeight)
      const isImeTarget = emp.fullPage && emp.imeFocused
      const isScenicTarget =
        !emp.fullPage && emp.chatMode && !emp.medallionCollapsed && targetAspect > 1.05
      const isMedallionTarget =
        !emp.fullPage &&
        !isScenicTarget &&
        emp.chatMode &&
        canvas.clientWidth > 0 &&
        canvas.clientWidth <= 110
      const isBustPeekTarget =
        !emp.fullPage &&
        !isScenicTarget &&
        (emp.compact || (emp.chatMode && canvas.clientWidth > 110 && canvas.clientWidth < 180))
      const currentMoodKey = moodForEmpathy(emp, now)
      if (prevMoodKey && currentMoodKey !== prevMoodKey) {
        boostUntilRef.current = Math.max(boostUntilRef.current, now + 1800)
      }
      prevMoodKey = currentMoodKey

      const needsResize = canvas.width !== pendingWidth || canvas.height !== pendingHeight
      const blendingStage =
        Math.abs(peekBlend - (isBustPeekTarget ? 1 : 0)) > 0.01 ||
        Math.abs(medallionBlend - (isMedallionTarget ? 1 : 0)) > 0.01 ||
        Math.abs(scenicBlend - (isScenicTarget ? 1 : 0)) > 0.01 ||
        Math.abs(imeBlend - (isImeTarget ? 1 : 0)) > 0.008
      const speakingActive = now < speakingUntilRef.current
      const isBoosted =
        needsResize ||
        staticMode ||
        now < boostUntilRef.current ||
        speakingActive ||
        emp.gyroEnabled ||
        (now < emp.reactionUntil && emp.reaction !== 'none') ||
        blendingStage

      // Throttle idle animation cleanly to 30fps (33.3ms); auto-boost to 60fps on interaction/gyro/mood/blend/speaking
      if (!isBoosted && lastDrawMs > 0 && now - lastDrawMs < IDLE_FRAME_INTERVAL_MS - 1) {
        if (!staticMode) rafId = requestAnimationFrame(render)
        return
      }
      lastDrawMs = now

      if (needsResize) {
        canvas.width = pendingWidth
        canvas.height = pendingHeight
        gl.viewport(0, 0, canvas.width, canvas.height)
      }

      const dt = clamp((now - lastMs) / 1000, 0.001, 0.05)
      lastMs = now
      const t = (now - startMs) / 1000

      // Smoothly transition between full stage, bust-up peek, scenic upper half-body, IME portrait, and compact zoom
      const isMedallion = isMedallionTarget
      const isBustPeek = isBustPeekTarget
      peekBlend = staticMode
        ? isBustPeek
          ? 1
          : 0
        : lerp(peekBlend, isBustPeek ? 1 : 0, dt * 8)
      medallionBlend = staticMode
        ? isMedallion
          ? 1
          : 0
        : lerp(medallionBlend, isMedallion ? 1 : 0, dt * 10)
      scenicBlend = staticMode
        ? isScenicTarget
          ? 1
          : 0
        : lerp(scenicBlend, isScenicTarget ? 1 : 0, dt * 10)
      imeBlend = staticMode
        ? isImeTarget
          ? 1
          : 0
        : lerp(imeBlend, isImeTarget ? 1 : 0, dt * 7.5)

      // Full-body 2.5D gyroscope filter: 5s slow baseline auto-recenter + 1.5° deadzone
      const ptr = pointerRef.current
      const gyro = gyroRef.current
      if (
        !staticMode &&
        emp.gyroEnabled &&
        gyro.rawGamma !== null &&
        gyro.rawBeta !== null &&
        gyro.baseGamma !== null &&
        gyro.baseBeta !== null
      ) {
        const recenterAlpha = 1 - Math.exp(-dt / 5.0)
        gyro.baseGamma += (gyro.rawGamma - gyro.baseGamma) * recenterAlpha
        gyro.baseBeta += (gyro.rawBeta - gyro.baseBeta) * recenterAlpha
        const deadzone = (deg: number) =>
          Math.abs(deg) <= 1.5 ? 0 : Math.sign(deg) * (Math.abs(deg) - 1.5)
        const targetGx = clamp((deadzone(gyro.rawGamma - gyro.baseGamma) / 24) * gyroScale, -1, 1)
        const targetGy = clamp((deadzone(gyro.rawBeta - gyro.baseBeta) / 24) * gyroScale, -1, 1)
        gyro.smoothX = lerp(gyro.smoothX, targetGx, dt * 6.5)
        gyro.smoothY = lerp(gyro.smoothY, targetGy, dt * 6.5)
      } else {
        gyro.smoothX = lerp(gyro.smoothX, 0, dt * 6.0)
        gyro.smoothY = lerp(gyro.smoothY, 0, dt * 6.0)
      }
      const gx = staticMode ? 0 : gyro.smoothX
      const gy = staticMode ? 0 : gyro.smoothY

      // Subtle gaze follow from gyro (capped ±0.35 so head never detaches from torso)
      const gyroGazeX = clamp(gx * 0.35, -0.35, 0.35)
      const gyroGazeY = clamp(gy * 0.32, -0.35, 0.35)
      const targetGazeX = clamp(ptr.tx + gyroGazeX, -1, 1)
      const targetGazeY = clamp(ptr.ty + gyroGazeY, -1, 1)
      ptr.x = lerp(ptr.x, targetGazeX, dt * 8)
      ptr.y = lerp(ptr.y, targetGazeY, dt * 8)
      burstRef.current *= Math.exp(-dt * 4.2)
      armTapImpulseRef.current *= Math.exp(-dt * 4.8)

      const bounceAccel = -bounceY * 150
      bounceVelRef.current = (bounceVelRef.current + bounceAccel * dt) * Math.exp(-12.5 * dt)
      bounceY = staticMode ? 0 : clamp(bounceY + bounceVelRef.current * dt, -0.018, 0.018)

      const interacting = now < emp.reactionUntil && emp.reaction !== 'none'
      const isHeadPat = interacting && emp.reaction === 'headPat'
      const isCheekTouch = interacting && emp.reaction === 'cheekTouch'
      const moodKey = moodForEmpathy(emp, now)
      const rigMood: Live2dMoodConfig | undefined =
        rig.moods?.[moodKey] ??
        (moodKey === 'alert'
          ? rig.moods?.error
          : moodKey === 'happy' || moodKey === 'excited' || moodKey === 'affectionate'
            ? (rig.moods?.connected ?? rig.moods?.idle)
            : moodKey === 'sleepy'
              ? (rig.moods?.sleeping ?? rig.moods?.idle)
              : moodKey === 'calm' || moodKey === 'curious'
                ? rig.moods?.idle
                : undefined)
      const mood: Live2dMoodConfig = {
        ...(DEFAULT_EMOTION_MOODS[moodKey] ?? DEFAULT_EMOTION_MOODS.calm),
        ...(rigMood ?? {}),
      }

      smoothMoodTiltZ = staticMode ? 0 : lerp(smoothMoodTiltZ, mood.headTiltZ ?? 0, dt * 4.2)
      smoothGazeBiasX = staticMode ? 0 : lerp(smoothGazeBiasX, mood.gazeBiasX ?? 0, dt * 4.5)
      smoothGazeBiasY = staticMode ? 0 : lerp(smoothGazeBiasY, mood.gazeBiasY ?? 0, dt * 4.5)
      smoothHipScale = staticMode ? 1 : lerp(smoothHipScale, mood.hipSwayScale ?? 1.0, dt * 3.6)
      smoothArmLift = staticMode ? 0 : lerp(smoothArmLift, mood.armLift ?? 0, dt * 4.5)
      smoothBounceAmp = staticMode ? 0 : lerp(smoothBounceAmp, mood.bounceAmp ?? 0, dt * 4.5)
      const targetZoomBonus =
        moodKey === 'curious' ? 0.025 : moodKey === 'affectionate' ? 0.015 : 0
      smoothZoomBonus = staticMode ? 0 : lerp(smoothZoomBonus, targetZoomBonus, dt * 4.2)

      // 60fps multi-syllable vowel lip-sync envelope (active whenever no touch reaction overrides)
      let speakOpenWave = 0
      let speakRoundWave = 0
      const isSpeaking = !staticMode && now < speakingUntilRef.current && emp.reaction === 'none'
      if (isSpeaking) {
        const remain = speakingUntilRef.current - now
        const envelope = Math.min(1, remain / 220)
        const tSec = (now - speakingStartRef.current) * 0.001
        const syllableGate = 0.55 + 0.45 * Math.sin(tSec * 5.4)
        speakOpenWave =
          Math.max(0, 0.52 + 0.48 * Math.sin(tSec * 12.8 + Math.sin(tSec * 3.7))) *
          syllableGate *
          envelope
        speakRoundWave =
          Math.max(0, 0.45 + 0.55 * Math.sin(tSec * 9.1 + 1.1)) *
          (1 - 0.55 * speakOpenWave) *
          syllableGate *
          envelope
      }

      const speedBoost = emp.highSpeed ? 1.16 : emp.vpnState === 'OFF' ? 0.82 : 1.0
      const breathSpeed = (mood.breathSpeed ?? 1.44) * speedBoost
      breathPhase = (breathPhase + dt * breathSpeed) % (Math.PI * 200)
      hipPhase = (hipPhase + dt * 0.42 * smoothHipScale) % (Math.PI * 200)
      const breath = staticMode ? 0 : Math.sin(breathPhase)
      const moodBounceY = staticMode ? 0 : -Math.abs(Math.sin(t * 3.4)) * smoothBounceAmp

      const hasSmileLayer = compiledLayers.some((l) => l.spec.role === 'blink-smile')
      const hasClosedLayer = compiledLayers.some((l) => l.spec.role === 'blink-closed')
      const hasHalfLayer = compiledLayers.some((l) => l.spec.role === 'blink-half')
      const openMouthLayer = compiledLayers.find(
        (l) => l.spec.role === 'mouth' && (l.spec.mouth?.channel ?? 'open') === 'open'
      )
      const roundMouthLayer = compiledLayers.find(
        (l) => l.spec.role === 'mouth' && l.spec.mouth?.channel === 'round'
      )
      const smileVal = clamp(
        Math.max(isHeadPat || isCheekTouch ? 1 : 0, mood.smileLid ?? 0),
        0,
        1
      )

      if (staticMode) {
        blinkStartAt = -1
      } else if (now >= nextBlinkAt && blinkStartAt < 0) {
        blinkStartAt = now
        nextBlinkAt = now + 3100 + Math.random() * 3400
      }
      let autoBlink = 0
      if (!staticMode && blinkStartAt >= 0) {
        const elapsed = now - blinkStartAt
        if (elapsed >= BLINK_DURATION_MS) {
          blinkStartAt = -1
        } else {
          const p = elapsed / BLINK_DURATION_MS
          autoBlink = p < 0.45 ? p / 0.45 : 1 - (p - 0.45) / 0.55
        }
      }
      const legacySmileLid = !hasSmileLayer && smileVal > 0.55 ? (smileVal - 0.35) / 0.65 : 0
      const patLid = !hasSmileLayer && isHeadPat ? 0.88 : 0
      const blinkVal = clamp(
        Math.max(mood.lidFloor ?? 0, patLid, legacySmileLid, autoBlink),
        0,
        1
      )

      const idleHeadX = staticMode ? 0 : Math.sin(t * 0.58) * 0.16
      const idleHeadY = staticMode ? 0 : Math.sin(t * 0.88 + 0.6) * 0.11
      const idleHeadZ = staticMode ? 0 : Math.sin(t * 0.52 - 0.2) * 0.018
      const speakPitchY = isSpeaking ? speakOpenWave * 0.085 : 0
      const reactionTiltZ =
        isHeadPat && !staticMode
          ? Math.sin(t * 4.8) * 0.032
          : isCheekTouch && !staticMode
            ? -0.034 + Math.sin(t * 3.6) * 0.012
            : interacting && !staticMode
              ? Math.sin(t * 5.2) * 0.022
              : 0

      angleX = staticMode
        ? 0
        : lerp(
            angleX,
            clamp((ptr.x + smoothGazeBiasX * 0.55) * 0.72 + idleHeadX, -0.95, 0.95),
            dt * 5.8
          )
      angleY = staticMode
        ? 0
        : lerp(
            angleY,
            clamp((ptr.y + smoothGazeBiasY * 0.55) * 0.62 + idleHeadY + speakPitchY, -0.85, 0.85),
            dt * 5.8
          )
      angleZ = staticMode
        ? 0
        : lerp(
            angleZ,
            clamp(idleHeadZ + smoothMoodTiltZ + ptr.x * 0.032 + reactionTiltZ, -0.085, 0.085),
            dt * 5.4
          )
      bodyX = staticMode ? 0 : lerp(bodyX, clamp(angleX * 0.42 + gx * 0.25, -0.85, 0.85), dt * 3.6)
      eyeX = staticMode
        ? 0
        : lerp(eyeX, clamp(ptr.x * 0.95 + smoothGazeBiasX, -1.0, 1.0), dt * 14.0)
      eyeY = staticMode
        ? 0
        : lerp(eyeY, clamp(ptr.y * 0.85 + smoothGazeBiasY, -1.0, 1.0), dt * 14.0)

      // Figure-8 idle weight-shift across hips with subtle opposite shoulder/head counter-balance
      const hipSwayX = staticMode ? 0 : Math.sin(hipPhase) * 0.0085 + bodyX * 0.005
      const hipFigure8Y = staticMode ? 0 : Math.sin(hipPhase * 2.0) * 0.0014

      const [pivU, pivV] = neckPivot
      const [fcU0, fcV0] = faceCenter
      const [chestU, chestV] = chestPivot
      const cosZ = Math.cos(angleZ)
      const sinZ = Math.sin(angleZ)
      const speakDip = isSpeaking ? speakOpenWave * 0.0012 : 0
      const interactDip =
        (isHeadPat && !staticMode ? 0.0028 : interacting && !staticMode ? 0.0016 : 0) + speakDip

      let bodyOutDu = 0
      let bodyOutDv = 0
      const evalBodyOffset = (u: number, v: number) => {
        const dxC = u - chestU
        const dyC = v - chestV
        const chestEnv = Math.exp(-((dxC * dxC) / 0.036 + (dyC * dyC) / 0.025))
        // Opposite shoulder counter-balance (-0.35 * hipSwayX) smoothly transitioning to +1.0 * hipSwayX at hips
        const hipProfile = clamp((v - chestV) / 0.22, -0.35, 1.0)
        let du =
          dxC * breath * bodyBreatheAmp * chestEnv * 0.72 +
          bodyX * 0.007 * (1.0 - Math.max(0, v - 0.45)) +
          hipSwayX * hipProfile +
          gx * 0.005
        let dv =
          -breath * 0.004 * (1.0 - v * 0.55) -
          chestEnv * breath * 0.0036 +
          bounceY +
          moodBounceY +
          hipFigure8Y * Math.max(0, hipProfile) +
          gy * 0.004 +
          (v - chestV) * gy * 0.005

        const cutoffY = pivV + nf.cutoffV
        if (v < cutoffY) {
          const ndx = (u - pivU) / nf.radiusU
          const ndy = (v - pivV) / nf.radiusV
          const nDist2 = ndx * ndx + ndy * ndy
          if (nDist2 < 2.8) {
            const upT = clamp((cutoffY - v) / Math.max(0.01, nf.fadeSpanV), 0, 1)
            const neckInf = Math.exp(-nDist2 * 1.25) * upT * upT * (3 - 2 * upT)
            du += angleX * nf.followX * neckInf
            dv += angleY * nf.followY * neckInf
          }
        }
        bodyOutDu = du
        bodyOutDv = dv
      }

      evalBodyOffset(pivU, pivV)
      const neckDu = bodyOutDu
      const neckDv = bodyOutDv

      let headOutU = 0
      let headOutV = 0
      const evalHeadPoint = (u: number, v: number, zLocal: number) => {
        const neckLock = clamp((pivV + 0.014 - v) / 0.065, 0, 1)
        const fcU = u - fcU0
        const fcV = v - fcV0
        const r2 = (fcU * fcU) / 0.018 + (fcV * fcV) / 0.013
        const dome = Math.exp(-r2 * 0.9)
        const depthPush = (0.28 + dome * 0.66 + zLocal * 0.5) * neckLock

        let ru = u - pivU + angleX * 0.0064 * depthPush
        const rv = v - pivV + angleY * 0.0044 * depthPush
        ru *= 1.0 - Math.abs(angleX) * 0.024 * neckLock

        const rx = ru * charAspect
        const ry = rv
        const rrx = rx * cosZ - ry * sinZ
        const rry = rx * sinZ + ry * cosZ

        // NeckLock guarantees 0px head-neck seam (+0.005/+0.004 at collar -> +0.009/+0.007 across face)
        headOutU = pivU + rrx / charAspect + neckDu + (angleX * 0.002 + gx * 0.004) * neckLock
        headOutV =
          pivV + rry + neckDv + (angleY * 0.0018 + gy * 0.003 + interactDip) * neckLock
      }

      const viewAspect = canvas.width / Math.max(1, canvas.height)
      const safeViewAspect = Math.max(0.25, viewAspect)
      const zoomFactor = 1 / clamp(emp.framing.zoom + smoothZoomBonus, 0.8, 1.38)
      let baseFocusY: number
      let blendedHalfY: number
      let blendedHalfX: number
      if (emp.fullPage) {
        baseFocusY = lerp(fullFocusY, imeFocusY, imeBlend)
        blendedHalfY = lerp(fullWorldHalfY, imeWorldHalfY, imeBlend) * zoomFactor
        blendedHalfX = lerp(fullWorldHalfX, imeWorldHalfX, imeBlend) * zoomFactor
      } else {
        const nonScenicFocusY = lerp(
          lerp(camFocusY, peekFocusY, peekBlend),
          medallionFocusY,
          medallionBlend
        )
        baseFocusY = lerp(nonScenicFocusY, scenicFocusY, scenicBlend)
        const nonScenicSpan = lerp(lerp(1.0, 0.76, peekBlend), 0.5, medallionBlend)
        blendedHalfY = lerp(camHalfY * nonScenicSpan, scenicHalfY, scenicBlend) * zoomFactor
        blendedHalfX = lerp(camHalfX * nonScenicSpan, scenicHalfX, scenicBlend) * zoomFactor
      }
      const activeFocusY = clamp(baseFocusY + emp.framing.offsetY, 0.1, 0.85)
      const effectiveHalfY = Math.max(blendedHalfY, blendedHalfX / safeViewAspect)
      const scaleY = 1 / Math.max(0.2, effectiveHalfY)
      const scaleX = scaleY / safeViewAspect
      cameraViewRef.current.focusY = activeFocusY
      cameraViewRef.current.halfY = effectiveHalfY
      cameraViewRef.current.scaleX = scaleX
      cameraViewRef.current.charAspect = charAspect
      const centerWorldY = (0.5 - activeFocusY) * 2.0

      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(program)

      const empathyBlushBonus =
        isHeadPat || isCheekTouch
          ? 0.56
          : emp.externalMood === 'affectionate'
            ? 0.46
            : emp.externalMood === 'interact' || emp.externalMood === 'excited'
              ? 0.34
              : emp.externalMood === 'happy'
                ? 0.28
                : emp.highSpeed
                  ? 0.14
                  : 0

      const openWeight = openMouthLayer?.spec.mouth?.weight ?? 1
      const roundWeight = roundMouthLayer?.spec.mouth?.weight ?? 1
      const cel = resolveExclusiveFacialCels({
        hasSmileLayer,
        hasClosedLayer,
        hasHalfLayer,
        hasOpenMouth: Boolean(openMouthLayer),
        hasRoundMouth: Boolean(roundMouthLayer),
        smileVal,
        blinkVal,
        isSpeaking,
        speakOpenWave: speakOpenWave * openWeight,
        speakRoundWave: speakRoundWave * roundWeight,
        moodMouthOpen: (mood.mouthOpen ?? 0) * openWeight,
        moodMouthRound: (mood.mouthRound ?? 0) * roundWeight,
      })

      for (const layer of compiledLayers) {
        const spec = layer.spec
        if (spec.role === 'eye-mask') continue

        const baseOpacity = spec.opacity ?? 1
        let alpha = baseOpacity
        if (spec.role === 'blink-smile') {
          alpha = cel.eye === 'smile' ? baseOpacity : 0
        } else if (spec.role === 'blink-closed') {
          alpha = cel.eye === 'closed' ? baseOpacity : 0
        } else if (spec.role === 'blink-half') {
          alpha = cel.eye === 'half' ? baseOpacity : 0
        } else if (spec.role === 'iris') {
          alpha = cel.eye === 'open' ? baseOpacity : 0
        } else if (spec.role === 'mouth') {
          alpha =
            (cel.mouth === 'open' && layer === openMouthLayer) ||
            (cel.mouth === 'round' && layer === roundMouthLayer)
              ? baseOpacity
              : 0
        }
        if (alpha <= 0.005) continue

        const sway = spec.sway ?? {}
        const stiffness = sway.stiffness ?? 32
        const damping = sway.damping ?? 5.2
        const breeze =
          0.26 * Math.sin(t * (sway.speed ?? 1.35)) + 0.12 * Math.sin(t * 2.7 + 0.7)
        const targetSpring = clamp(-angleX * 0.52 - angleZ * 7.5 + breeze, -1.8, 1.8)
        const accel = (targetSpring - layer.springX) * stiffness - layer.springV * damping
        layer.springV += accel * dt
        layer.springX += layer.springV * dt

        const [u0, v0, u1, v1] = layer.uv
        const duSpan = u1 - u0
        const dvSpan = v1 - v0
        const pos = layer.posBufferData
        const baseUvs = layer.baseUvs
        const rigType = spec.rig ?? 'rigid'
        const isBackHair = rigType === 'hair-back'
        const isHeadBound =
          !isBackHair &&
          (rigType === 'head' ||
            rigType === 'hair-front' ||
            rigType === 'float' ||
            rigType === 'ornament' ||
            (spec.anchor === 'head' &&
              rigType !== 'body' &&
              rigType !== 'arm' &&
              rigType !== 'skirt' &&
              rigType !== 'flex-appendage'))

        // Precompute shoulder pivot & locked torso displacement for `rig: 'arm'` (0px shoulder seam separation)
        let armShU = 0.5
        let armShV = 0.36
        let armRootDu = 0
        let armRootDv = 0
        let armCos = 1
        let armSin = 0
        if (rigType === 'arm') {
          const uCenter = (u0 + u1) * 0.5
          const armDir = sway.dir ?? (uCenter < 0.5 ? -1 : 1)
          const inferredShoulder: [number, number] = [
            armDir < 0 ? u1 - 0.04 : u0 + 0.04,
            v0 + 0.04,
          ]
          ;[armShU, armShV] = spec.pivot
            ? resolveAnchor(rig, spec.pivot, inferredShoulder)
            : inferredShoulder
          evalBodyOffset(armShU, armShV)
          armRootDu = bodyOutDu
          armRootDv = bodyOutDv
          const baseArmSway = staticMode
            ? 0
            : Math.sin(breathPhase - 0.45) * (sway.amp ?? 0.028) +
              layer.springX * (sway.springAmp ?? 0.012)
          const speakGesture = isSpeaking ? speakOpenWave * 0.032 : 0
          const burstSleeve = staticMode
            ? 0
            : Math.sin(t * 7.4) * 0.032 * burstRef.current
          const armTapWave = staticMode
            ? 0
            : Math.sin(t * 11.5) * 0.065 * armTapImpulseRef.current
          const armAngle = armDir * (baseArmSway + smoothArmLift + speakGesture + burstSleeve + armTapWave)
          armCos = Math.cos(armAngle)
          armSin = Math.sin(armAngle)
        }

        const zLocal =
          spec.zDepth ??
          (rigType === 'float'
            ? -0.2
            : rigType === 'hair-front'
              ? 0.04
              : rigType === 'ornament'
                ? 0.06
                : 0.0)
        const floatV =
          rigType === 'float' && !staticMode
            ? Math.sin(t * (sway.speed ?? 1.85)) * (sway.amp ?? 0.0024)
            : 0
        const ornBounce =
          rigType === 'ornament' && !staticMode
            ? Math.sin(t * (sway.speed ?? 1.45) - 0.5) * (sway.amp ?? 0.0009) +
              layer.springX * (sway.springAmp ?? 0.0007)
            : 0

        for (let idx = 0; idx < baseUvs.length; idx += 2) {
          const lu = baseUvs[idx]
          const lv = baseUvs[idx + 1]
          let u = u0 + lu * duSpan
          let v = v0 + lv * dvSpan

          if (isParallaxOnly) {
            const px = sway.parallaxX ?? 0.025
            const py = sway.parallaxY ?? 0.018
            const bAmp = sway.breatheAmp ?? 0.008
            u += staticMode ? 0 : ptr.x * px + Math.sin(t * (sway.speed ?? 1.2)) * (sway.amp ?? 0.004)
            v += staticMode ? 0 : ptr.y * py + breath * bAmp
          } else if (rigType === 'body') {
            evalBodyOffset(u, v)
            u += bodyOutDu
            v += bodyOutDv
          } else if (rigType === 'arm') {
            evalBodyOffset(u, v)
            const seamU = u + bodyOutDu
            const seamV = v + bodyOutDv
            const rx = (u - armShU) * charAspect
            const ry = v - armShV
            const rrx = rx * armCos - ry * armSin
            const rry = rx * armSin + ry * armCos
            const rotU = armShU + rrx / charAspect + armRootDu
            const rotV = armShV + rry + armRootDv
            const reach = clamp(Math.hypot(rx, Math.max(0, ry)) / 0.055, 0, 1)
            const wArm = reach * reach * (3 - 2 * reach)
            u = lerp(seamU, rotU, wArm)
            v = lerp(seamV, rotV, wArm)
          } else if (rigType === 'skirt') {
            evalBodyOffset(u, v)
            let skU = u + bodyOutDu
            let skV = v + bodyOutDv
            const skirtStart = Math.max(v0 + 0.02, sway.dropStart ?? v0 + 0.06)
            const skirtSpan = Math.max(0.08, sway.dropSpan ?? v1 - v0)
            if (!staticMode && v > skirtStart) {
              const waistUnlock = clamp((v - skirtStart) / 0.08, 0, 1)
              const drop = clamp((v - skirtStart) / skirtSpan, 0, 1)
              const skirtHip = hipSwayX * Math.sin(drop * Math.PI * 0.85) * 0.65
              const pleatWave =
                Math.sin(t * 1.65 + (u - 0.5) * 9.0 - drop * 3.2) *
                (sway.waveAmp ?? 0.0055) *
                drop
              const clothSpring = layer.springX * (sway.amp ?? 0.0075) * drop * drop
              skU += (skirtHip + pleatWave + clothSpring) * waistUnlock
              skV += Math.abs(pleatWave) * 0.14 * waistUnlock
            }
            u = skU
            v = skV
          } else if (isBackHair) {
            // Scalp-lock back-hair crown & temples 1:1 with front-hair / head rotation, smoothly releasing below chin
            const backHairZ = spec.zDepth ?? 0.04
            evalHeadPoint(u, v, backHairZ)
            const tRelease = clamp((v - (pivV - 0.025)) / 0.12, 0, 1)
            const headAttach = 1 - tRelease * tRelease * (3 - 2 * tRelease)
            const freeWeight = 1 - headAttach

            const dropStart = sway.dropStart ?? 0.24
            const dropSpan = Math.max(0.1, sway.dropSpan ?? 0.65)
            const drop = clamp((v - dropStart) / dropSpan, 0, 1)
            const w1 = drop * drop
            const wave = staticMode
              ? 0
              : Math.sin(t * (sway.speed ?? 1.32) - v * 5.0 + (u - 0.5) * 2.6) *
                  (sway.waveAmp ?? 0.0085) +
                Math.sin(t * 2.2 - v * 8.2) * 0.0028
            const hairSway = staticMode
              ? 0
              : layer.springX * (sway.amp ?? 0.02) * Math.pow(drop, 1.45)
            const breathOut = (u - 0.5) * breath * 0.011 * drop
            const burstFan = staticMode
              ? 0
              : (u - 0.5) * Math.sin(t * 9.2 - drop * 3.0) * 0.018 * drop * burstRef.current
            const decayU = sway.neckDecayU ?? 0.6
            const decayV = sway.neckDecayV ?? 0.4
            const freeU =
              u +
              neckDu * (1 - drop * decayU) +
              (wave * w1 + hairSway + breathOut + burstFan - gx * 0.008 * drop) * freeWeight
            const freeV =
              v +
              neckDv * (1 - drop * decayV) +
              (Math.abs(hairSway) * 0.07 * drop - Math.abs(burstFan) * 0.18 - gy * 0.006 * drop) *
                freeWeight
            u = lerp(freeU, headOutU, headAttach)
            v = lerp(freeV, headOutV, headAttach)
          } else if (rigType === 'flex-appendage') {
            const [rootU, rootV] = layer.pivot
            const dir = sway.dir ?? 1
            const reach = clamp(((u - rootU) * dir) / Math.max(0.08, sway.reachSpan ?? 0.36), 0, 1)
            const flex = reach * reach
            const baseFlap = staticMode
              ? 0
              : Math.sin(breathPhase - 0.5) * (sway.amp ?? 0.044)
            const excite = staticMode
              ? 0
              : Math.sin(t * 10.0) * (sway.burstAmp ?? 0.085) * burstRef.current
            const tipLag = staticMode
              ? 0
              : Math.sin(breathPhase - 1.25) * (sway.tipLag ?? 0.032)
            const ang = ((baseFlap + excite) * reach + tipLag * flex) * dir
            const cA = Math.cos(ang)
            const sA = Math.sin(ang)
            const rx = (u - rootU) * charAspect
            const ry = v - rootV
            const rrx = rx * cA - ry * sA
            const rry = rx * sA + ry * cA
            u = rootU + rrx / charAspect + bodyX * (sway.bodyFollowX ?? -0.008) - gx * 0.008
            v =
              rootV +
              rry +
              bounceY -
              breath * (sway.breatheAmp ?? 0.0026) -
              gy * 0.006 +
              (staticMode ? 0 : flex * Math.sin(t * 2.0 + v * 6.0) * 0.002)
          } else if (isHeadBound) {
            evalHeadPoint(u, v, zLocal)
            u = headOutU
            v = headOutV

            if (rigType === 'float') {
              u += gx * 0.004
              v += floatV + gy * 0.003
            } else if (rigType === 'hair-front' && !staticMode) {
              const dropStart = sway.dropStart ?? 0.27
              const dropSpan = Math.max(0.08, sway.dropSpan ?? 0.26)
              const tipW = clamp((v - dropStart) / dropSpan, 0, 1)
              const tipCurve = tipW * tipW
              const curlSway =
                (Math.sin(t * (sway.speed ?? 1.62) - v * 8.2 + (u - 0.5) * 3.8) *
                  (sway.waveAmp ?? 0.0046) +
                  layer.springX * (sway.amp ?? 0.0078)) *
                tipCurve
              u += curlSway
            } else if (rigType === 'ornament') {
              u += ornBounce + gx * 0.004
              v += Math.abs(ornBounce) * 0.25 + gy * 0.003
            }
          } else {
            evalBodyOffset(u, v)
            u += bodyOutDu
            v += bodyOutDv
          }

          const worldX = (u - 0.5) * 2.0 * charAspect
          const worldY = (0.5 - v) * 2.0
          pos[idx] = worldX * scaleX
          pos[idx + 1] = (worldY - centerWorldY) * scaleY
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, layer.posBuffer)
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos)
        gl.enableVertexAttribArray(aPos)
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

        gl.bindBuffer(gl.ARRAY_BUFFER, layer.uvBuffer)
        gl.enableVertexAttribArray(aUv)
        gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0)

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.indexBuffer)

        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, layer.tex)

        const maskTex = spec.maskLayer ? maskById.get(spec.maskLayer) : undefined
        if (spec.role === 'iris' && spec.maskLayer && !maskTex) {
          continue
        }
        if (spec.role === 'iris' && maskTex) {
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, maskTex)
          gl.uniform1f(uUseMask, 1.0)
          const shiftX = eyeX * (spec.iris?.maxShiftX ?? 0.018)
          const shiftY = eyeY * (spec.iris?.maxShiftY ?? 0.008)
          gl.uniform2f(uUvShift, shiftX, shiftY)
        } else {
          // Bind a valid complete texture to unit 1 even when uUseMask is 0 so Adreno/ANGLE
          // never logs "there is no texture bound to the unit 1" or falls back to a dummy sampler.
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, layer.tex)
          gl.uniform1f(uUseMask, 0.0)
          gl.uniform2f(uUvShift, 0.0, 0.0)
        }

        const supportsBlush =
          spec.role === 'face-base' ||
          spec.role === 'blink-half' ||
          spec.role === 'blink-closed' ||
          spec.role === 'blink-smile' ||
          spec.role === 'mouth'
        const blushLevel = supportsBlush
          ? clamp(Math.max(mood.blush ?? 0, empathyBlushBonus), 0, 1)
          : 0
        if (blushLevel > 0.001 && duSpan > 0.001 && dvSpan > 0.001) {
          gl.uniform1f(uBlush, blushLevel)
          gl.uniform2f(
            uBlushCenterL,
            (blushLAnchor[0] - u0) / duSpan,
            (blushLAnchor[1] - v0) / dvSpan
          )
          gl.uniform2f(
            uBlushCenterR,
            (blushRAnchor[0] - u0) / duSpan,
            (blushRAnchor[1] - v0) / dvSpan
          )
          gl.uniform2f(uBlushRadius, blushRadAnchor[0] / duSpan, blushRadAnchor[1] / dvSpan)
        } else {
          gl.uniform1f(uBlush, 0.0)
        }

        gl.uniform1f(uAlpha, alpha)
        gl.drawElements(gl.TRIANGLES, layer.indexCount, gl.UNSIGNED_SHORT, 0)
      }

      if (
        !staticMode &&
        !document.hidden &&
        !hibernated &&
        isVisible &&
        empathyRef.current.isActive &&
        !isScrolling
      ) {
        rafId = requestAnimationFrame(render)
      }
    }

    const scheduleRender = () => {
      if (
        !disposed &&
        !contextLost &&
        !hibernated &&
        !document.hidden &&
        isVisible &&
        empathyRef.current.isActive &&
        !isScrolling &&
        rafId === 0
      ) {
        rafId = requestAnimationFrame(render)
      }
    }

    const clearWakeLoadTimer = () => {
      if (wakeLoadTimer !== 0) {
        window.clearTimeout(wakeLoadTimer)
        wakeLoadTimer = 0
      }
    }

    const scheduleLoadAllLayers = (layers: Live2dLayerSpec[], force = false) => {
      clearWakeLoadTimer()
      clearResizeReloadTimer()
      const transitionUntil =
        typeof window !== 'undefined'
          ? ((window as unknown as { __prismeTabTransitionUntil?: number })
              .__prismeTabTransitionUntil ?? 0)
          : 0
      const remainingMs = transitionUntil - Date.now()
      const delayMs = remainingMs > 0 ? Math.min(remainingMs, 300) : 0
      if (delayMs <= 0) {
        measureCanvas(true)
        void loadAllLayers(layers, force)
        return
      }
      wakeLoadTimer = window.setTimeout(() => {
        wakeLoadTimer = 0
        if (disposed || contextLost || document.hidden || hibernated || !empathyRef.current.isActive) {
          return
        }
        measureCanvas(true)
        void loadAllLayers(effectiveLayersRef.current, force)
      }, delayMs)
    }

    const hibernateGpuResources = () => {
      clearHibernateTimer()
      clearWakeLoadTimer()
      clearResizeReloadTimer()
      clearScrollTimer()
      isScrolling = false
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      loadGeneration += 1
      hibernated = true
      freeLayerResources()
      loadedLayersRef = null
      requestedLayersRef = null
      loadedMaxDim = 0
      requestedMaxDim = 0
      canvas.width = 2
      canvas.height = 2
      pendingWidth = 2
      pendingHeight = 2
    }

    const wakeFromHibernation = () => {
      clearHibernateTimer()
      if (disposed || contextLost || document.hidden || !empathyRef.current.isActive) return
      const targetLayers = effectiveLayersRef.current
      if (hibernated) {
        hibernated = false
        scheduleLoadAllLayers(targetLayers, true)
      } else if (loadedLayersRef !== targetLayers && requestedLayersRef !== targetLayers) {
        scheduleLoadAllLayers(targetLayers, false)
      } else {
        lastMs = performance.now()
        scheduleRender()
      }
    }

    const scheduleHibernation = () => {
      if (hibernated || hibernateTimer !== 0) return
      hibernateTimer = window.setTimeout(() => {
        hibernateTimer = 0
        if (!disposed && !contextLost && (document.hidden || !empathyRef.current.isActive)) {
          hibernateGpuResources()
        }
      }, HIBERNATE_DELAY_MS)
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (!disposed && !contextLost) {
          hibernateGpuResources()
        }
      } else {
        wakeFromHibernation()
      }
    }

    const onMemoryTrim = () => {
      if (disposed || contextLost) return
      // Never blank a visibly active foreground stage (no upcoming visibilitychange/tab wake event)
      if (!document.hidden && empathyRef.current.isActive) return
      hibernateGpuResources()
    }

    const onContextLost = (e: Event) => {
      e.preventDefault()
      contextLost = true
      anisoExt = null
      maxAniso = 1
      clearHibernateTimer()
      clearWakeLoadTimer()
      clearResizeReloadTimer()
      clearScrollTimer()
      isScrolling = false
      loadGeneration += 1
      requestedLayersRef = null
      loadedLayersRef = null
      loadedMaxDim = 0
      requestedMaxDim = 0
      compiledLayers = []
      maskById = new Map()
      program = null
      vs = null
      fs = null
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const onContextRestored = () => {
      if (disposed) return
      contextLost = false
      if (initPipeline()) {
        if (!document.hidden && empathyRef.current.isActive) {
          hibernated = false
          measureCanvas(true)
          void loadAllLayers(effectiveLayersRef.current, true)
        } else {
          // Stay hibernated while inactive/hidden so the next wake reloads textures cleanly.
          hibernateGpuResources()
        }
      } else {
        freeProgramResources()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('prisme-memory-trim', onMemoryTrim)
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)

    reloadLayersRef.current = (layers) => {
      clearWakeLoadTimer()
      clearResizeReloadTimer()
      measureCanvas(true)
      void loadAllLayers(layers)
    }
    scheduleRenderRef.current = scheduleRender
    wakeIfHibernatedRef.current = wakeFromHibernation
    syncActiveRef.current = () => {
      if (!empathyRef.current.isActive) {
        clearWakeLoadTimer()
        clearResizeReloadTimer()
        clearScrollTimer()
        isScrolling = false
        if (rafId !== 0) {
          cancelAnimationFrame(rafId)
          rafId = 0
        }
        if (document.hidden) {
          if (!disposed && !contextLost) {
            hibernateGpuResources()
          }
        } else {
          scheduleHibernation()
        }
      } else {
        wakeFromHibernation()
      }
    }
    scheduleLoadAllLayers(effectiveLayersRef.current, false)

    return () => {
      disposed = true
      reloadLayersRef.current = null
      scheduleRenderRef.current = null
      syncActiveRef.current = null
      wakeIfHibernatedRef.current = null
      clearHibernateTimer()
      clearWakeLoadTimer()
      clearResizeReloadTimer()
      clearScrollTimer()
      if (rafId !== 0) cancelAnimationFrame(rafId)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('prisme-memory-trim', onMemoryTrim)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      ro.disconnect()
      io.disconnect()
      freeProgramResources()
      if (!contextLost && !gl.isContextLost()) {
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
      if (canvas.parentNode === host) host.removeChild(canvas)
      if (canvasRef.current === canvas) canvasRef.current = null
    }
  }, [rig])

  // Pause rAF immediately when tab/stage becomes inactive; resume/reload layers cleanly when active again
  useEffect(() => {
    syncActiveRef.current?.()
  }, [empathy.isActive])

  // Trigger physics bounce & burst when an external chat impulse arrives (headPat / cheekTouch / armTap / poke)
  useEffect(() => {
    if (
      !externalImpulse ||
      externalImpulse.seq <= 0 ||
      externalImpulse.seq === lastExternalImpulseSeqRef.current
    ) {
      return
    }
    lastExternalImpulseSeqRef.current = externalImpulse.seq
    boostUntilRef.current = Math.max(boostUntilRef.current, performance.now() + 1800)
    if (externalImpulse.kind === 'headPat') {
      bounceVelRef.current = -0.072
      burstRef.current = 0.55
    } else if (externalImpulse.kind === 'cheekTouch') {
      bounceVelRef.current = -0.045
      burstRef.current = 0.35
    } else if (externalImpulse.kind === 'armTap') {
      bounceVelRef.current = -0.055
      burstRef.current = 0.48
      armTapImpulseRef.current = 1.0
    } else {
      bounceVelRef.current = -0.092
      burstRef.current = 1.0
    }
    wakeIfHibernatedRef.current?.()
    scheduleRenderRef.current?.()
  }, [externalImpulse])

  // Trigger 60fps multi-syllable lip-sync window via refs (zero extra React re-renders, zero extra textures/buffers)
  useEffect(() => {
    if (!speakingPulse) {
      lastSpeakingSeqRef.current = 0
      speakingUntilRef.current = 0
      return
    }
    if (speakingPulse.seq <= 0 || speakingPulse.seq === lastSpeakingSeqRef.current) {
      return
    }
    lastSpeakingSeqRef.current = speakingPulse.seq
    const now = performance.now()
    speakingStartRef.current = now
    speakingUntilRef.current = now + Math.max(0, speakingPulse.durationMs)
    boostUntilRef.current = Math.max(boostUntilRef.current, speakingUntilRef.current)
    wakeIfHibernatedRef.current?.()
    scheduleRenderRef.current?.()
  }, [speakingPulse])

  // Swap variant textures on the EXISTING WebGL context (0 extra contexts, 0 lost-context taint)
  useEffect(() => {
    reloadLayersRef.current?.(effectiveLayers)
  }, [effectiveLayers])

  // Redraw immediately on framing/layout/mood/lite-mode/touch-reaction changes even when continuous rAF is paused
  useEffect(() => {
    scheduleRenderRef.current?.()
  }, [
    empathy.framing.zoom,
    empathy.framing.offsetY,
    empathy.compact,
    empathy.chatMode,
    empathy.fullPage,
    empathy.imeFocused,
    empathy.medallionCollapsed,
    empathy.isWideStage,
    empathy.reducedEffects,
    empathy.vpnState,
    empathy.externalMood,
    empathy.reaction,
    empathy.reactionUntil,
  ])

  const updatePointerGaze = (el: HTMLDivElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect()
    pointerRef.current.tx = clamp(
      ((clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2,
      -1,
      1
    )
    pointerRef.current.ty = clamp(
      ((clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2,
      -1,
      1
    )
  }

  return (
    <div
      ref={hostRef}
      onPointerMove={(e) => {
        wakeIfHibernatedRef.current?.()
        boostUntilRef.current = Math.max(boostUntilRef.current, performance.now() + 1800)
        const tap = tapPointerRef.current
        if (tap && tap.pointerId === e.pointerId && !tap.cancelled) {
          if (Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY) >= 10) {
            tap.cancelled = true
          }
        }
        updatePointerGaze(e.currentTarget, e.clientX, e.clientY)
        scheduleRenderRef.current?.()
      }}
      onPointerLeave={() => {
        pointerRef.current.tx = 0
        pointerRef.current.ty = 0
      }}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        wakeIfHibernatedRef.current?.()
        const now = performance.now()
        boostUntilRef.current = Math.max(boostUntilRef.current, now + 1800)
        tapPointerRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startAt: now,
          cancelled: false,
        }
        updatePointerGaze(e.currentTarget, e.clientX, e.clientY)
        scheduleRenderRef.current?.()
      }}
      onPointerCancel={(e) => {
        if (tapPointerRef.current?.pointerId === e.pointerId) {
          tapPointerRef.current = null
        }
        if (e.pointerType !== 'mouse') {
          pointerRef.current.tx = 0
          pointerRef.current.ty = 0
        }
      }}
      onPointerUp={(e) => {
        if (e.pointerType !== 'mouse') {
          pointerRef.current.tx = 0
          pointerRef.current.ty = 0
        }
        const tap = tapPointerRef.current
        if (!tap || tap.pointerId !== e.pointerId) return
        tapPointerRef.current = null
        const dist = Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY)
        const elapsed = performance.now() - tap.startAt
        if (tap.cancelled || dist >= 10 || elapsed >= 260) {
          return
        }
        boostUntilRef.current = Math.max(boostUntilRef.current, performance.now() + 1800)
        const rect = e.currentTarget.getBoundingClientRect()
        const normX = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1)
        const normY = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1)
        const cam = cameraViewRef.current
        const charV = clamp(cam.focusY + (normY - 0.5) * cam.halfY, 0, 1)
        const charU = clamp(
          0.5 + (normX - 0.5) / Math.max(0.05, cam.charAspect * cam.scaleX),
          0,
          1
        )
        const zone = classifyTouchZone(charU, charV, rig, fallbackInteraction)
        if (zone === 'headPat') {
          bounceVelRef.current = -0.072
          burstRef.current = 0.55
        } else if (zone === 'cheekTouch') {
          bounceVelRef.current = -0.045
          burstRef.current = 0.35
        } else if (zone === 'armTap') {
          bounceVelRef.current = -0.055
          burstRef.current = 0.48
          armTapImpulseRef.current = 1.0
        } else {
          bounceVelRef.current = -0.092
          burstRef.current = 1.0
        }
        onZoneTap(zone)
      }}
      className={`${
        empathy.fullPage
          ? 'h-full w-full'
          : empathy.chatMode
            ? 'h-[228px] w-full sm:h-[256px] min-[720px]:h-72 min-[720px]:w-full min-[720px]:rounded-2xl'
            : empathy.compact
              ? 'h-44 w-full rounded-2xl sm:h-52'
              : 'h-60 w-full rounded-2xl sm:h-72'
      } cursor-pointer touch-pan-y select-none overflow-hidden transition-[height] duration-200`}
    />
  )
}

export function CompanionStage({
  activePack,
  vpnState,
  accentHex,
  isDark,
  traffic,
  activeDelayMs,
  activeNodeName,
  selectableGroupNow = null,
  mode,
  favoriteNodes = [],
  fastestAltNode = null,
  aiEnabled = false,
  isActive = true,
  glassLive = false,
  reducedEffects = false,
  chatMode = false,
  fullPage = false,
  imeFocused = false,
  companionTitle,
  medallionCollapsed = false,
  externalMood = null,
  externalImpulse = null,
  speakingPulse = null,
  mobileAvatarControl,
  mobileStageToggleControl,
  stageControlRef,
  onStageUiStateChange,
  onReactionTrigger,
  onDialogueTap,
  onVariantsResolved,
  compact = false,
  embedded = false,
  onOpenStudio,
  onToggleVpn,
  onQuickProbe,
  onReleaseMemory,
  onSwitchNode,
  onOpenAiChat,
  onEnableLocalCompanion,
}: CompanionStageProps) {
  const { t, locale } = useI18n()
  const [rig, setRig] = useState<Live2dRigManifest | null>(null)
  const [variantId, setVariantId] = useState<string | null>(null)
  const [bgParked, setBgParked] = useState<boolean>(
    () => typeof document !== 'undefined' && document.hidden
  )
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const onVisChange = () => {
      if (document.hidden) {
        setBgParked(true)
      } else {
        setBgParked(false)
      }
    }
    const onMemoryTrim = (e: Event) => {
      const level = (e as CustomEvent<{ level?: number }>).detail?.level ?? 20
      if (level >= 20 && (document.hidden || !isActiveRef.current)) {
        setBgParked(true)
      }
    }
    const onResume = () => {
      if (!document.hidden) {
        setBgParked(false)
      }
    }
    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('prisme-memory-trim', onMemoryTrim)
    window.addEventListener('prisme-app-resume', onResume)
    return () => {
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('prisme-memory-trim', onMemoryTrim)
      window.removeEventListener('prisme-app-resume', onResume)
    }
  }, [])

  useEffect(() => {
    if (isActive && typeof document !== 'undefined' && !document.hidden) {
      setBgParked(false)
    }
  }, [isActive])
  const [gyroEnabled, setGyroEnabled] = useState<boolean>(() =>
    loadBoolPref(GYRO_STORAGE_KEY, false)
  )
  const [autoThemeVariant, setAutoThemeVariant] = useState<boolean>(() =>
    loadBoolPref(AUTO_THEME_VARIANT_KEY, true)
  )
  const [framing, setFraming] = useState<CompanionFraming>(() => loadFramingPref())
  const [framingOpen, setFramingOpen] = useState(false)
  const [bubbleCycle, setBubbleCycle] = useState(0)
  const [dialoguePulse, setDialoguePulse] = useState(false)
  const [localSpeakingPulse, setLocalSpeakingPulse] = useState<CompanionSpeakingPulse | null>(null)
  const stageRootRef = useRef<HTMLDivElement | null>(null)
  const dialoguePulseTimerRef = useRef<number | null>(null)
  const lastStageImpulseSeqRef = useRef(externalImpulse?.seq ?? 0)
  const onVariantsResolvedRef = useRef(onVariantsResolved)
  onVariantsResolvedRef.current = onVariantsResolved
  const onStageUiStateChangeRef = useRef(onStageUiStateChange)
  onStageUiStateChangeRef.current = onStageUiStateChange
  const onReactionTriggerRef = useRef(onReactionTrigger)
  onReactionTriggerRef.current = onReactionTrigger

  useEffect(() => {
    if (medallionCollapsed) setFramingOpen(false)
  }, [medallionCollapsed])

  useEffect(() => {
    return () => {
      if (dialoguePulseTimerRef.current !== null) {
        window.clearTimeout(dialoguePulseTimerRef.current)
      }
    }
  }, [])

  const triggerDialogueHighlight = () => {
    if (dialoguePulseTimerRef.current !== null) {
      window.clearTimeout(dialoguePulseTimerRef.current)
    }
    setDialoguePulse(true)
    dialoguePulseTimerRef.current = window.setTimeout(() => {
      dialoguePulseTimerRef.current = null
      setDialoguePulse(false)
    }, 900)
  }

  const [reaction, setReaction] = useState<{
    kind: 'none' | CompanionTouchZone
    until: number
    seed: number
  }>({ kind: 'none', until: 0, seed: 0 })

  useEffect(() => {
    if (
      !externalImpulse ||
      externalImpulse.seq <= 0 ||
      externalImpulse.seq === lastStageImpulseSeqRef.current
    ) {
      return
    }
    lastStageImpulseSeqRef.current = externalImpulse.seq
    setReaction((prev) => ({
      kind: externalImpulse.kind,
      until: performance.now() + 2600,
      seed: prev.seed + 1,
    }))
    triggerDialogueHighlight()
  }, [externalImpulse])

  const updateFraming = (next: CompanionFraming) => {
    const clean: CompanionFraming = {
      zoom: clamp(Math.round(next.zoom * 100) / 100, 0.8, 1.35),
      offsetY: clamp(Math.round(next.offsetY * 100) / 100, -0.15, 0.15),
    }
    setFraming(clean)
    try {
      localStorage.setItem(FRAMING_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    let active = true
    if (!activePack) {
      setRig(null)
      setVariantId(null)
      return
    }
    clearOtherCachedNativeRigs(activePack.id)
    const savedVar = loadSavedPackVariant(activePack.id)
    const defaultVar = activePack.manifest.companion?.defaultVariant ?? null
    setVariantId(savedVar ?? defaultVar)

    if (activePack.source === 'browser') {
      setRig(activePack.live2dRig ?? null)
      return
    }
    const rigCacheKey = `${activePack.id}:${activePack.baseUrl || ''}:${activePack.manifest.version || ''}:${activePack.manifest.companion?.live2dManifest || ''}`
    const cachedRig = getCachedNativeRig(rigCacheKey)
    if (cachedRig !== undefined) {
      setRig(cachedRig)
      return
    }
    setRig(null)
    void loadNativePackLive2dRig(activePack).then((loaded) => {
      if (loaded) setCachedNativeRig(rigCacheKey, loaded)
      if (active) setRig(loaded)
    })
    return () => {
      active = false
    }
  }, [activePack])

  // Instantaneous variant sync from floating menu in CompanionChatView (zero prop-drilling regressions)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onVariantChange = (ev: Event) => {
      const detail = (ev as CustomEvent<CompanionVariantChangeDetail>).detail
      if (detail?.source === 'stage') return
      const nextAuto =
        typeof detail?.auto === 'boolean'
          ? detail.auto
          : loadBoolPref(AUTO_THEME_VARIANT_KEY, true)
      setAutoThemeVariant(nextAuto)
      if (activePack && (!detail?.packId || detail.packId === activePack.id)) {
        const nextVar =
          detail?.variantId ??
          loadSavedPackVariant(activePack.id) ??
          activePack.manifest.companion?.defaultVariant ??
          null
        setVariantId(nextVar)
      }
    }
    window.addEventListener(COMPANION_VARIANT_CHANGE_EVENT, onVariantChange)
    return () => window.removeEventListener(COMPANION_VARIANT_CHANGE_EVENT, onVariantChange)
  }, [activePack])

  const variantEntries = useMemo(() => {
    const out: Array<{ id: string; label: string; themeHint?: 'light' | 'dark' | 'any' }> = []
    if (rig?.variants) {
      for (const [id, def] of Object.entries(rig.variants)) {
        out.push({ id, label: def.label || id, themeHint: def.themeHint })
      }
    } else if (activePack?.manifest.companion?.variants) {
      for (const def of activePack.manifest.companion.variants) {
        out.push({ id: def.id, label: def.label || def.id, themeHint: def.themeHint })
      }
    }
    return out
  }, [rig, activePack])

  useEffect(() => {
    onVariantsResolvedRef.current?.(variantEntries)
  }, [variantEntries])

  const hasThemeHintVariants = useMemo(
    () => variantEntries.some((v) => v.themeHint === 'light' || v.themeHint === 'dark'),
    [variantEntries]
  )

  // Derive active outfit immediately so light/dark auto-theme never causes a double texture fetch
  const activeVariantId = useMemo(() => {
    const validIds = new Set(variantEntries.map((v) => v.id))
    const fallbackVariant =
      variantId && (validIds.size === 0 || validIds.has(variantId))
        ? variantId
        : (activePack?.manifest.companion?.defaultVariant ?? variantEntries[0]?.id ?? null)
    if (autoThemeVariant && hasThemeHintVariants) {
      if (rig) {
        return pickVariantForTheme(rig, isDark) ?? fallbackVariant
      }
      const want = isDark ? 'dark' : 'light'
      return variantEntries.find((v) => v.themeHint === want)?.id ?? fallbackVariant
    }
    return fallbackVariant
  }, [autoThemeVariant, rig, hasThemeHintVariants, isDark, variantId, activePack, variantEntries])

  // Expire temporary headPat / poke bubble after 2.6s
  useEffect(() => {
    if (reaction.kind === 'none') return
    const msLeft = Math.max(0, reaction.until - performance.now())
    const timer = window.setTimeout(() => {
      setReaction((prev) => ({ ...prev, kind: 'none' }))
    }, msLeft + 40)
    return () => window.clearTimeout(timer)
  }, [reaction])

  const toggleGyro = async () => {
    const next = !gyroEnabled
    if (next && typeof window !== 'undefined') {
      const devOri = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>
      }
      if (typeof devOri?.requestPermission === 'function') {
        try {
          const perm = await devOri.requestPermission()
          if (perm !== 'granted') return
        } catch {
          return
        }
      }
    }
    setGyroEnabled(next)
    try {
      localStorage.setItem(GYRO_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // ignore
    }
  }

  const toggleAutoThemeVariant = () => {
    const next = !autoThemeVariant
    setAutoThemeVariant(next)
    try {
      localStorage.setItem(AUTO_THEME_VARIANT_KEY, next ? '1' : '0')
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent<CompanionVariantChangeDetail>(COMPANION_VARIANT_CHANGE_EVENT, {
          detail: { packId: activePack?.id ?? null, auto: next, variantId, source: 'stage' },
        })
      )
    }
  }

  const handleSelectManualVariant = (nextVariantId: string) => {
    setAutoThemeVariant(false)
    setVariantId(nextVariantId)
    try {
      localStorage.setItem(AUTO_THEME_VARIANT_KEY, '0')
      if (activePack) savePackVariant(activePack.id, nextVariantId)
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent<CompanionVariantChangeDetail>(COMPANION_VARIANT_CHANGE_EVENT, {
          detail: {
            packId: activePack?.id ?? null,
            auto: false,
            variantId: nextVariantId,
            source: 'stage',
          },
        })
      )
    }
  }

  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const highSpeed = vpnState === 'CONNECTED' && traffic.down >= 2_000_000
  const slow =
    vpnState === 'CONNECTED' &&
    typeof activeDelayMs === 'number' &&
    (activeDelayMs < 0 || activeDelayMs > 320)

  const dialogueKey: CompanionDialogueKey = useMemo(() => {
    if (reaction.kind !== 'none') return reaction.kind
    if (vpnState === 'OFF' || vpnState === 'ERROR') return 'disconnected'
    if (highSpeed) return 'highSpeed'
    if (slow) return 'slow'
    const hour = new Date().getHours()
    if (isDark && (hour >= 22 || hour < 6)) return 'night'
    return 'connected'
  }, [reaction.kind, vpnState, highSpeed, slow, isDark])

  useEffect(() => {
    setBubbleCycle(0)
  }, [dialogueKey])

  const mergedDialogues = rig?.dialogues ?? activePack?.manifest.companion?.dialogues
  const fallbackDialogue =
    dialogueKey === 'cheekTouch'
      ? t('companion.cue.cheekTouch')
      : dialogueKey === 'armTap'
        ? t('companion.cue.armTap')
        : t(`companion.dlg.${dialogueKey}` as MessageKey)
  const bubbleText = useMemo(() => {
    const primary = pickCompanionDialogue(
      mergedDialogues,
      dialogueKey,
      locale,
      fallbackDialogue,
      reaction.seed + bubbleCycle
    )
    if (bubbleCycle === 0) return primary
    // If pack has multiple distinct lines for this key, primary already advances; otherwise cycle ambient tips.
    const base = pickCompanionDialogue(
      mergedDialogues,
      dialogueKey,
      locale,
      fallbackDialogue,
      reaction.seed
    )
    if (primary !== base) return primary
    const tips = [base, ...AMBIENT_OFFLINE_TIPS[locale]]
    return tips[bubbleCycle % tips.length] ?? primary
  }, [mergedDialogues, dialogueKey, locale, fallbackDialogue, reaction.seed, bubbleCycle])

  const [isWideStage, setIsWideStage] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 720px)').matches
      : false
  )

  useEffect(() => {
    if (!chatMode || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(min-width: 720px)')
    const sync = () => setIsWideStage(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [chatMode])

  const empathy: EmpathySnapshot = {
    vpnState,
    highSpeed,
    slow,
    compact,
    chatMode,
    fullPage,
    imeFocused,
    medallionCollapsed,
    isWideStage,
    isActive,
    reducedEffects,
    externalMood,
    gyroEnabled,
    framing,
    reaction: reaction.kind,
    reactionUntil: reaction.until,
  }

  const isDirectMode = mode === 'direct'
  const currentDockChoice = selectableGroupNow ?? activeNodeName

  const showSmartSwitch = Boolean(
    !isDirectMode &&
      fastestAltNode &&
      onSwitchNode &&
      fastestAltNode.name !== activeNodeName &&
      fastestAltNode.name !== currentDockChoice &&
      (slow || (typeof activeDelayMs === 'number' && activeDelayMs > fastestAltNode.delayMs + 80))
  )

  const handleCycleFavoriteNode = () => {
    if (isDirectMode || !onSwitchNode || favoriteNodes.length === 0) return
    const idx = currentDockChoice ? favoriteNodes.indexOf(currentDockChoice) : -1
    const nextNode = favoriteNodes[(idx + 1) % favoriteNodes.length]
    if (nextNode && nextNode !== currentDockChoice) onSwitchNode(nextNode)
  }

  const handleZoneTap = (zone: CompanionTouchZone) => {
    setReaction((prev) => ({
      kind: zone,
      until: performance.now() + 2600,
      seed: prev.seed + 1,
    }))
    triggerDialogueHighlight()
    onReactionTriggerRef.current?.(zone)
  }

  const handleDialogueTap = () => {
    setReaction((prev) => (prev.kind === 'none' ? prev : { ...prev, kind: 'none' }))
    setBubbleCycle((n) => n + 1)
    triggerDialogueHighlight()
    if (onDialogueTap) {
      onDialogueTap()
    } else {
      setLocalSpeakingPulse((prev) => ({ seq: (prev?.seq ?? 0) + 1, durationMs: 1400 }))
    }
  }

  const effectiveSpeakingPulse = speakingPulse ?? localSpeakingPulse

  const moodKey = moodForEmpathy(empathy, performance.now())
  const variantMeta = activeVariantId
    ? activePack?.manifest.companion?.variants?.find((v) => v.id === activeVariantId)
    : undefined
  const moodSpritePath =
    variantMeta?.fallbackSprite ||
    activePack?.manifest.companion?.moodSprites?.[moodKey] ||
    (moodKey === 'alert'
      ? activePack?.manifest.companion?.moodSprites?.error
      : moodKey === 'happy'
        ? activePack?.manifest.companion?.moodSprites?.connected
        : undefined) ||
    activePack?.manifest.companion?.moodSprites?.idle ||
    activePack?.manifest.companion?.fallbackSprite
  const fallbackSpriteUrl = resolvePackAssetUrl(activePack, moodSpritePath)

  const canRenderWebgl = Boolean(
    rig && rig.layers.length > 0 && !reducedEffects && (!reducedMotion || !fallbackSpriteUrl)
  )
  const hasCompanionVisual = Boolean(canRenderWebgl || fallbackSpriteUrl)

  const vpnDotClass =
    vpnState === 'CONNECTED'
      ? 'bg-emerald-500'
      : vpnState === 'STARTING' || vpnState === 'STOPPING'
        ? 'bg-amber-500 animate-pulse'
        : vpnState === 'ERROR'
          ? 'bg-rose-500'
          : 'bg-neutral-400'

  const isFramingModified = framing.zoom !== 1 || framing.offsetY !== 0
  const headerGlassLive = Boolean(glassLive && (!chatMode || isWideStage))

  const toggleGyroRef = useRef(toggleGyro)
  toggleGyroRef.current = toggleGyro
  const updateFramingRef = useRef(updateFraming)
  updateFramingRef.current = updateFraming

  useEffect(() => {
    if (!stageControlRef) return
    stageControlRef.current = {
      toggleGyro: () => {
        void toggleGyroRef.current()
      },
      toggleFraming: () => {
        setFramingOpen((v) => !v)
      },
      resetFraming: () => {
        updateFramingRef.current(DEFAULT_FRAMING)
      },
    }
    return () => {
      stageControlRef.current = null
    }
  }, [stageControlRef])

  useEffect(() => {
    onStageUiStateChangeRef.current?.({
      gyroEnabled,
      framingOpen,
      canRenderWebgl,
      isFramingModified,
    })
  }, [gyroEnabled, framingOpen, canRenderWebgl, isFramingModified])

  useEffect(() => {
    if (!isActive) setFramingOpen(false)
  }, [isActive])

  if (fullPage) {
    return (
      <div
        ref={stageRootRef}
        data-companion-fullpage-stage=""
        data-companion-stage-mode="fullpage"
        className="absolute inset-0 h-full w-full overflow-hidden"
      >
        {/* Opaque High-Diffusion Atmospheric Studio Backdrop (prevents portrait wallpaper ghosting behind full-body Live2D) */}
        <div
          aria-hidden="true"
          data-companion-scenic-backdrop=""
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundColor: isDark ? '#0b0e14' : '#f4efe6',
            backgroundImage: isDark
              ? `radial-gradient(circle at 50% 34%, color-mix(in srgb, ${accentHex} 20%, rgba(148, 179, 230, 0.14)), transparent 62%), radial-gradient(circle at 22% 16%, rgba(196, 215, 245, 0.08), transparent 48%), radial-gradient(ellipse 58% 14% at 50% 94%, rgba(0, 0, 0, 0.36), transparent 76%), linear-gradient(180deg, #0b0e14 0%, #101622 54%, #141b29 100%)`
              : `radial-gradient(circle at 50% 32%, color-mix(in srgb, ${accentHex} 18%, rgba(255, 252, 245, 0.86)), transparent 64%), radial-gradient(circle at 24% 16%, rgba(255, 255, 255, 0.74), transparent 50%), radial-gradient(ellipse 56% 12% at 50% 94%, rgba(45, 36, 26, 0.09), transparent 75%), linear-gradient(180deg, #f4efe6 0%, #efe8dc 54%, #ebe2d3 100%)`,
          }}
        />

        {/* Full-Viewport Interactive Stage Layer */}
        <div className="relative z-[1] h-full w-full">
          {bgParked ? (
            <div className="h-full w-full" aria-hidden="true" />
          ) : canRenderWebgl && rig ? (
            <SoftMeshLive2dCanvas
              rig={rig}
              variantId={activeVariantId}
              empathy={empathy}
              externalImpulse={externalImpulse}
              speakingPulse={effectiveSpeakingPulse}
              fallbackInteraction={activePack?.manifest.companion?.interaction}
              onZoneTap={handleZoneTap}
            />
          ) : fallbackSpriteUrl ? (
            <img
              src={fallbackSpriteUrl}
              data-companion-sprite-tap=""
              alt={activePack?.manifest.companion?.displayName || 'Companion'}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const normX = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1)
                const normY = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1)
                const charV = imeFocused ? clamp(0.04 + normY * 0.62, 0, 1) : normY
                handleZoneTap(
                  classifyTouchZone(normX, charV, rig, activePack?.manifest.companion?.interaction)
                )
              }}
              className={`mx-auto h-full w-full cursor-pointer touch-pan-y select-none object-contain pt-[calc(var(--safe-top)+24px)] pb-4 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                imeFocused ? 'origin-[50%_18%] translate-y-[6%] scale-[1.52]' : 'scale-100'
              }`}
            />
          ) : null}
        </div>

        {/* Floating Full-Page Framing Popover (anchored under top-right toolbar when toggled) */}
        {framingOpen && canRenderWebgl && (
          <div
            data-companion-framing-panel=""
            data-blur-chrome=""
            className="pointer-events-auto absolute right-3.5 z-30 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_88%,var(--prisme-bg))] px-3 py-2 text-[11px] shadow-[0_18px_40px_-14px_rgba(0,0,0,0.38)] backdrop-blur-md"
            style={{ top: 'calc(var(--safe-top) + 58px)' }}
          >
            <div className="flex items-center gap-1">
              <span className="text-[var(--prisme-ink-muted)]">{t('companion.framingZoom')}</span>
              <GlassPillButton
                size="sm"
                aria-label={t('a11y.zoomOut')}
                onClick={() => updateFraming({ ...framing, zoom: framing.zoom - 0.05 })}
                className="!h-8 !min-h-[32px] !w-8 !min-w-[32px] !px-0"
              >
                <Minus className="size-3.5" />
              </GlassPillButton>
              <span className="w-10 text-center font-mono tabular-nums">
                {framing.zoom.toFixed(2)}×
              </span>
              <GlassPillButton
                size="sm"
                aria-label={t('a11y.zoomIn')}
                onClick={() => updateFraming({ ...framing, zoom: framing.zoom + 0.05 })}
                className="!h-8 !min-h-[32px] !w-8 !min-w-[32px] !px-0"
              >
                <Plus className="size-3.5" />
              </GlassPillButton>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-[var(--prisme-ink-muted)]">{t('companion.framingY')}</span>
              <GlassPillButton
                size="sm"
                aria-label={t('a11y.shiftUp')}
                onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY - 0.02 })}
                className="!h-8 !min-h-[32px] !w-8 !min-w-[32px] !px-0"
              >
                <Minus className="size-3.5" />
              </GlassPillButton>
              <span className="w-10 text-center font-mono tabular-nums">
                {framing.offsetY >= 0 ? `+${framing.offsetY.toFixed(2)}` : framing.offsetY.toFixed(2)}
              </span>
              <GlassPillButton
                size="sm"
                aria-label={t('a11y.shiftDown')}
                onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY + 0.02 })}
                className="!h-8 !min-h-[32px] !w-8 !min-w-[32px] !px-0"
              >
                <Plus className="size-3.5" />
              </GlassPillButton>
            </div>

            <GlassPillButton
              size="sm"
              data-companion-framing-reset=""
              icon={<RotateCcw className="size-3" />}
              onClick={() => updateFraming(DEFAULT_FRAMING)}
              className="!min-h-[32px] !px-2.5 text-[11px]"
            >
              {t('companion.framingReset')}
            </GlassPillButton>
          </div>
        )}
      </div>
    )
  }

  const containerClass = embedded
    ? 'flex flex-col gap-2.5'
    : chatMode
      ? 'flex w-full flex-col items-stretch gap-0 bg-transparent p-0 min-[720px]:gap-2.5 min-[720px]:rounded-[26px] min-[720px]:border min-[720px]:border-[var(--prisme-border)] min-[720px]:bg-[var(--prisme-bg-panel)] min-[720px]:p-5 min-[720px]:backdrop-blur-[var(--prisme-panel-blur)] min-[720px]:shadow-[0_16px_36px_-18px_rgba(0,0,0,0.35)]'
      : `bento-panel flex flex-col gap-2.5 ${compact ? 'rounded-[22px] p-3.5' : 'rounded-[26px] p-5'}`

  const renderOpenAiChatBtn = () =>
    headerGlassLive ? (
      <GlassButton
        material="clear"
        size="sm"
        data-companion-ai-btn=""
        aria-label={t('companion.aiOpen')}
        icon={<Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />}
        iconPosition="start"
        onClick={onOpenAiChat}
        style={{
          borderColor: 'color-mix(in srgb, var(--prisme-accent) 48%, transparent)',
        }}
        className="!h-11 !min-h-[44px] !px-3.5 border text-[11px] font-semibold [&>[data-glass-in]]:min-w-0"
      >
        <span className="min-w-0 truncate">{compact ? 'AI' : t('companion.aiOpen')}</span>
      </GlassButton>
    ) : (
      <GlassPillButton
        size="sm"
        tone="accent"
        accentHex={accentHex}
        data-companion-ai-btn=""
        aria-label={t('companion.aiOpen')}
        icon={<Sparkles className="size-3.5 shrink-0" />}
        onClick={onOpenAiChat}
        className="text-[11px]"
      >
        {compact ? 'AI' : t('companion.aiOpen')}
      </GlassPillButton>
    )

  const renderEnableLocalBtn = () => (
    <GlassPillButton
      size="sm"
      tone="accent"
      accentHex={accentHex}
      data-companion-enable-local-btn=""
      aria-label={t('companion.enableLocalCta')}
      icon={<Sparkles className="size-3.5 shrink-0" />}
      onClick={onEnableLocalCompanion}
      className="max-w-[180px] text-[11px] [&>span:last-child]:truncate"
    >
      {t('companion.enableLocalCta')}
    </GlassPillButton>
  )

  return (
    <div
      ref={stageRootRef}
      className={containerClass}
      data-companion-stage-mode={chatMode ? 'chat' : compact ? 'compact' : 'full'}
    >
      <div
        className={`flex-wrap items-center justify-between gap-2 ${
          chatMode ? (hasCompanionVisual ? 'hidden min-[720px]:flex' : 'hidden') : 'flex'
        }`}
      >
        {!chatMode && (
          <div className="min-w-[140px] flex-1">
            <div className="flex items-center gap-1.5">
              <span
                className="inline-flex size-2 shrink-0 rounded-full"
                style={{ backgroundColor: accentHex }}
              />
              <h2
                className={`truncate font-semibold tracking-tight ${compact ? 'text-xs' : 'text-sm'}`}
              >
                {activePack?.manifest.companion?.displayName ||
                  activePack?.name ||
                  t('overview.widget.companion')}
              </h2>
            </div>
          </div>
        )}

        {hasCompanionVisual ? (
          <div className={`flex shrink-0 flex-wrap items-center gap-1.5 ${chatMode ? 'w-full justify-between' : ''}`}>
            {aiEnabled && onOpenAiChat && !chatMode
              ? renderOpenAiChatBtn()
              : !aiEnabled && onEnableLocalCompanion && !chatMode
                ? renderEnableLocalBtn()
                : null}

            {headerGlassLive ? (
              <GlassButtonGroup
                material="clear"
                size="sm"
                aria-label={t('companion.framing')}
                className="!p-0.5 max-w-full"
              >
                <GlassButtonGroupItem
                  data-companion-gyro={gyroEnabled ? 'on' : 'off'}
                  aria-pressed={gyroEnabled}
                  aria-label={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                  title={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                  onClick={() => void toggleGyro()}
                  className={`!h-11 !min-h-[44px] !min-w-11 !px-2.5 text-[11px] font-medium ${
                    gyroEnabled
                      ? '!font-semibold bg-black/[0.08] ring-1 ring-inset ring-[color-mix(in_srgb,var(--prisme-accent)_55%,transparent)] dark:bg-white/[0.18]'
                      : ''
                  }`}
                >
                  <Smartphone className="size-3.5 shrink-0" style={gyroEnabled ? { color: accentHex } : undefined} />
                  {!compact && (
                    <span className={chatMode ? 'hidden xl:inline' : undefined}>
                      {gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                    </span>
                  )}
                </GlassButtonGroupItem>

                {canRenderWebgl && (
                  <>
                    <GlassButtonGroupSeparator />
                    <GlassButtonGroupItem
                      data-companion-framing-toggle={framingOpen ? 'open' : 'closed'}
                      aria-expanded={framingOpen}
                      aria-label={t('companion.framing')}
                      title={t('companion.framing')}
                      onClick={() => setFramingOpen((v) => !v)}
                      className={`!h-11 !min-h-[44px] !min-w-11 !px-2.5 text-[11px] font-medium ${
                        framingOpen
                          ? '!font-semibold bg-black/[0.08] ring-1 ring-inset ring-[color-mix(in_srgb,var(--prisme-accent)_55%,transparent)] dark:bg-white/[0.18]'
                          : ''
                      }`}
                    >
                      <SlidersHorizontal
                        className="size-3.5 shrink-0"
                        style={framingOpen ? { color: accentHex } : undefined}
                      />
                    </GlassButtonGroupItem>
                  </>
                )}

                {!compact && (
                  <>
                    <GlassButtonGroupSeparator />
                    <GlassButtonGroupItem
                      aria-label={t('companion.quickProbe')}
                      title={t('companion.quickProbe')}
                      onClick={onQuickProbe}
                      className="!h-11 !min-h-[44px] !min-w-11 !px-2.5 text-[11px] font-medium"
                    >
                      <Radar className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      <span className={chatMode ? 'hidden xl:inline' : undefined}>
                        {t('companion.quickProbe')}
                      </span>
                    </GlassButtonGroupItem>
                  </>
                )}
              </GlassButtonGroup>
            ) : (
              <div
                role="group"
                aria-label={t('companion.framing')}
                className="crystal-capsule inline-flex max-w-full shrink-0 items-center rounded-full p-0.5"
              >
                <button
                  type="button"
                  data-companion-gyro={gyroEnabled ? 'on' : 'off'}
                  aria-pressed={gyroEnabled}
                  aria-label={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                  title={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                  onClick={() => void toggleGyro()}
                  className="lg-press inline-flex h-11 min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-[transform,background-color,color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                  style={
                    gyroEnabled
                      ? {
                          backgroundColor: 'var(--prisme-accent-soft)',
                          color: 'var(--prisme-accent-ink)',
                          fontWeight: 600,
                        }
                      : { color: 'var(--prisme-ink-muted)' }
                  }
                >
                  <Smartphone className="size-3.5 shrink-0" />
                  {!compact && (
                    <span className={chatMode ? 'hidden xl:inline' : undefined}>
                      {gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                    </span>
                  )}
                </button>

                {canRenderWebgl && (
                  <>
                    <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-current opacity-20" />
                    <button
                      type="button"
                      data-companion-framing-toggle={framingOpen ? 'open' : 'closed'}
                      aria-expanded={framingOpen}
                      aria-label={t('companion.framing')}
                      title={t('companion.framing')}
                      onClick={() => setFramingOpen((v) => !v)}
                      className="lg-press inline-flex h-11 min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-[transform,background-color,color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                      style={
                        framingOpen
                          ? {
                              backgroundColor: 'var(--prisme-accent-soft)',
                              color: 'var(--prisme-accent-ink)',
                              fontWeight: 600,
                            }
                          : { color: 'var(--prisme-ink-muted)' }
                      }
                    >
                      <SlidersHorizontal className="size-3.5 shrink-0" />
                    </button>
                  </>
                )}

                {!compact && (
                  <>
                    <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-current opacity-20" />
                    <button
                      type="button"
                      aria-label={t('companion.quickProbe')}
                      title={t('companion.quickProbe')}
                      onClick={onQuickProbe}
                      className="lg-press inline-flex h-11 min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.04] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                    >
                      <Radar className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      <span className={chatMode ? 'hidden xl:inline' : undefined}>
                        {t('companion.quickProbe')}
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ) : aiEnabled && onOpenAiChat && !chatMode ? (
          renderOpenAiChatBtn()
        ) : (
          !aiEnabled &&
          onEnableLocalCompanion &&
          !chatMode &&
          renderEnableLocalBtn()
        )}
      </div>

      {hasCompanionVisual ? (
        <div
          className={`relative flex flex-col ${
            chatMode
              ? 'w-full gap-1.5 overflow-visible p-0 min-[720px]:gap-2 min-[720px]:overflow-hidden min-[720px]:rounded-2xl min-[720px]:border min-[720px]:border-[var(--prisme-border)] min-[720px]:bg-[var(--prisme-bg-subpanel)] min-[720px]:p-3'
              : `bento-subpanel gap-2 overflow-hidden rounded-2xl ${compact ? 'p-2' : 'p-3'}`
          }`}
        >
          {/* Single WebGL / Sprite Visual Stage:
              - <720px expanded: Scenic upper half-body 2D Live stage (h-[228px] sm:h-[256px]) with bottom dissolve mask
              - <720px collapsed: Compact 52px mini bar (preserving WebGL backing dimensions without reallocation)
              - >=720px: Full split-stage card (h-72) */}
          <div
            data-companion-scenic-stage={chatMode && !isWideStage ? '' : undefined}
            data-stage-collapsed={
              chatMode && !isWideStage && medallionCollapsed ? 'true' : undefined
            }
            data-medallion-collapsed={chatMode && medallionCollapsed ? 'true' : undefined}
            className={
              chatMode
                ? `${
                    medallionCollapsed ? 'mt-2 h-[52px]' : 'h-[228px] sm:h-[256px]'
                  } relative w-full overflow-hidden transition-[height,margin-top] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] min-[720px]:mt-0 min-[720px]:h-auto min-[720px]:overflow-visible`
                : 'contents'
            }
          >
            {/* Stage Artwork Area (.companion-stage-scenic-mask dissolves lower torso smoothly on <720px) */}
            <div
              data-companion-stage-artwork=""
              className={`relative overflow-hidden ${
                chatMode
                  ? `companion-stage-scenic-mask h-[228px] w-full transition-opacity duration-150 sm:h-[256px] min-[720px]:h-auto min-[720px]:rounded-2xl min-[720px]:[mask-image:none] min-[720px]:[-webkit-mask-image:none] ${
                      medallionCollapsed
                        ? 'pointer-events-none opacity-0 min-[720px]:pointer-events-auto min-[720px]:opacity-100'
                        : 'opacity-100'
                    }`
                  : 'rounded-2xl'
              }`}
            >
              <div
                aria-hidden="true"
                data-companion-aura=""
                className="pointer-events-none absolute inset-0 rounded-[inherit]"
                style={{
                  background: isDark
                    ? `radial-gradient(circle at 50% 42%, color-mix(in srgb, ${accentHex} 22%, transparent), rgba(14, 20, 32, 0.24) 60%, transparent 84%)`
                    : `radial-gradient(circle at 50% 42%, color-mix(in srgb, ${accentHex} 18%, transparent), rgba(255, 250, 240, 0.32) 60%, transparent 84%)`,
                }}
              />

              <div className="relative z-[1] h-full w-full">
                {bgParked ? (
                  <div className="h-full w-full" aria-hidden="true" />
                ) : canRenderWebgl && rig ? (
                  <SoftMeshLive2dCanvas
                    rig={rig}
                    variantId={activeVariantId}
                    empathy={empathy}
                    externalImpulse={externalImpulse}
                    speakingPulse={effectiveSpeakingPulse}
                    fallbackInteraction={activePack?.manifest.companion?.interaction}
                    onZoneTap={handleZoneTap}
                  />
                ) : fallbackSpriteUrl ? (
                  <img
                    src={fallbackSpriteUrl}
                    data-companion-sprite-tap=""
                    alt={activePack?.manifest.companion?.displayName || 'Companion'}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect()
                      const rawNormY = clamp(
                        (e.clientY - rect.top) / Math.max(1, rect.height),
                        0,
                        1
                      )
                      const charV =
                        chatMode && !isWideStage ? 0.049 + rawNormY * 0.532 : rawNormY
                      const headZone =
                        rig?.interaction?.headZoneV ??
                        activePack?.manifest.companion?.interaction?.headZoneV ?? [0, 0.38]
                      const normX = clamp(
                        (e.clientX - rect.left) / Math.max(1, rect.width),
                        0,
                        1
                      )
                      const zone = chatMode && !isWideStage
                        ? classifyTouchZone(
                            normX,
                            charV,
                            rig,
                            activePack?.manifest.companion?.interaction
                          )
                        : charV >= headZone[0] && charV <= headZone[1]
                          ? 'headPat'
                          : 'poke'
                      handleZoneTap(zone)
                    }}
                    className={`${
                      chatMode
                        ? 'mx-auto -mt-[9.4%] h-[188%] w-full cursor-pointer touch-pan-y select-none object-contain object-top transition-transform duration-150 active:scale-[0.99] min-[720px]:mt-0 min-[720px]:h-60 min-[720px]:rounded-xl'
                        : compact
                          ? 'h-44 w-full cursor-pointer rounded-xl object-contain transition-transform duration-150 active:scale-[0.98]'
                          : 'h-60 w-full cursor-pointer rounded-xl object-contain transition-transform duration-150 active:scale-[0.98]'
                    }`}
                  />
                ) : null}
              </div>
            </div>

            {/* <720px Floating Stage Controls on Expanded Scenic Stage (outside scenic mask so pills remain 100% opaque) */}
            {chatMode && !isWideStage && !medallionCollapsed && (
              <div
                data-companion-stage-controls=""
                className="pointer-events-none absolute inset-x-3.5 bottom-1.5 z-20 flex items-center justify-between gap-1.5 min-[720px]:hidden"
              >
                <div className="pointer-events-auto min-w-0">{mobileAvatarControl}</div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
                  <div
                    role="group"
                    aria-label={t('companion.framing')}
                    className="crystal-capsule inline-flex items-center rounded-full p-0.5"
                  >
                    <button
                      type="button"
                      data-companion-gyro={gyroEnabled ? 'on' : 'off'}
                      aria-pressed={gyroEnabled}
                      aria-label={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                      title={gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                      onClick={() => void toggleGyro()}
                      className="lg-press relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[11px] font-medium transition-[transform,background-color,color] duration-150 after:absolute after:-inset-1.5 hover:bg-black/[0.04] active:scale-[0.96] dark:hover:bg-white/[0.08]"
                      style={
                        gyroEnabled
                          ? {
                              backgroundColor: 'var(--prisme-accent-soft)',
                              color: 'var(--prisme-accent-ink)',
                              fontWeight: 600,
                            }
                          : { color: 'var(--prisme-ink-muted)' }
                      }
                    >
                      <Smartphone className="size-3.5 shrink-0" />
                    </button>

                    {canRenderWebgl && (
                      <>
                        <span
                          aria-hidden="true"
                          className="mx-0.5 h-3.5 w-px shrink-0 bg-current opacity-20"
                        />
                        <button
                          type="button"
                          data-companion-framing-toggle={framingOpen ? 'open' : 'closed'}
                          aria-expanded={framingOpen}
                          aria-label={t('companion.framing')}
                          title={t('companion.framing')}
                          onClick={() => setFramingOpen((v) => !v)}
                          className="lg-press relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[11px] font-medium transition-[transform,background-color,color] duration-150 after:absolute after:-inset-1.5 hover:bg-black/[0.04] active:scale-[0.96] dark:hover:bg-white/[0.08]"
                          style={
                            framingOpen
                              ? {
                                  backgroundColor: 'var(--prisme-accent-soft)',
                                  color: 'var(--prisme-accent-ink)',
                                  fontWeight: 600,
                                }
                              : { color: 'var(--prisme-ink-muted)' }
                          }
                        >
                          <SlidersHorizontal className="size-3.5 shrink-0" />
                        </button>
                      </>
                    )}

                    {canRenderWebgl && isFramingModified && !framingOpen && (
                      <>
                        <span
                          aria-hidden="true"
                          className="mx-0.5 h-3.5 w-px shrink-0 bg-current opacity-20"
                        />
                        <button
                          type="button"
                          data-companion-framing-reset=""
                          aria-label={t('companion.framingReset')}
                          title={t('companion.framingReset')}
                          onClick={() => updateFraming(DEFAULT_FRAMING)}
                          className="lg-press relative inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 after:absolute after:-inset-1.5 hover:bg-black/[0.04] hover:text-[var(--prisme-ink)] active:scale-[0.96] dark:hover:bg-white/[0.08]"
                        >
                          <RotateCcw className="size-3.5 shrink-0" />
                        </button>
                      </>
                    )}
                  </div>

                  {mobileStageToggleControl}
                </div>
              </div>
            )}

            {/* <720px Compact 52px Mini Bar (auto-collapsed on composer focus or manually toggled) */}
            {chatMode && !isWideStage && medallionCollapsed && (
              <div
                data-companion-compact-bar=""
                className="pointer-events-auto absolute inset-0 z-20 flex h-[52px] w-full items-center justify-center gap-1.5 pr-[112px] pl-[66px] min-[720px]:hidden"
              >
                {mobileAvatarControl}
                {mobileStageToggleControl}
              </div>
            )}
          </div>

          {/* <720px Inline Framing Tuner & Clickable Status Dialogue Chip (Expanded Only) */}
          {chatMode && !isWideStage && !medallionCollapsed && (
            <div className="flex flex-col gap-1.5 px-3.5 min-[720px]:hidden">
              {framingOpen && canRenderWebgl && (
                <div
                  data-companion-framing-panel=""
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 py-1.5 text-[11px] backdrop-blur-md"
                >
                  <div className="flex items-center gap-1">
                    <span className="text-[var(--prisme-ink-muted)]">
                      {t('companion.framingZoom')}
                    </span>
                    <GlassPillButton
                      size="sm"
                      aria-label={t('a11y.zoomOut')}
                      onClick={() => updateFraming({ ...framing, zoom: framing.zoom - 0.05 })}
                      className="!h-9 !min-h-[36px] !w-9 !min-w-[36px] !px-0"
                    >
                      <Minus className="size-3.5" />
                    </GlassPillButton>
                    <span className="w-10 text-center font-mono tabular-nums">
                      {framing.zoom.toFixed(2)}×
                    </span>
                    <GlassPillButton
                      size="sm"
                      aria-label={t('a11y.zoomIn')}
                      onClick={() => updateFraming({ ...framing, zoom: framing.zoom + 0.05 })}
                      className="!h-9 !min-h-[36px] !w-9 !min-w-[36px] !px-0"
                    >
                      <Plus className="size-3.5" />
                    </GlassPillButton>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[var(--prisme-ink-muted)]">
                      {t('companion.framingY')}
                    </span>
                    <GlassPillButton
                      size="sm"
                      aria-label={t('a11y.shiftUp')}
                      onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY - 0.02 })}
                      className="!h-9 !min-h-[36px] !w-9 !min-w-[36px] !px-0"
                    >
                      <Minus className="size-3.5" />
                    </GlassPillButton>
                    <span className="w-10 text-center font-mono tabular-nums">
                      {framing.offsetY >= 0
                        ? `+${framing.offsetY.toFixed(2)}`
                        : framing.offsetY.toFixed(2)}
                    </span>
                    <GlassPillButton
                      size="sm"
                      aria-label={t('a11y.shiftDown')}
                      onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY + 0.02 })}
                      className="!h-9 !min-h-[36px] !w-9 !min-w-[36px] !px-0"
                    >
                      <Plus className="size-3.5" />
                    </GlassPillButton>
                  </div>
                  <GlassPillButton
                    size="sm"
                    data-companion-framing-reset=""
                    icon={<RotateCcw className="size-3.5" />}
                    onClick={() => updateFraming(DEFAULT_FRAMING)}
                    className="!min-h-[36px] !px-2.5 text-[11px]"
                  >
                    {t('companion.framingReset')}
                  </GlassPillButton>
                </div>
              )}

              <div className="flex justify-center">
                <button
                  type="button"
                  data-companion-dialogue-chip={dialogueKey}
                  data-companion-bubble-btn=""
                  onClick={handleDialogueTap}
                  className={`crystal-capsule lg-press inline-flex min-h-[36px] max-w-full cursor-pointer items-center gap-2 rounded-full px-3.5 py-1 text-left text-[11.5px] leading-snug text-[var(--prisme-ink)] transition-[transform,box-shadow] duration-200 active:scale-[0.98] ${
                    dialoguePulse
                      ? 'ring-1 ring-[color-mix(in_srgb,var(--prisme-accent)_55%,transparent)]'
                      : ''
                  }`}
                >
                  <span
                    data-glass-skip=""
                    className={`size-1.5 shrink-0 rounded-full ${vpnDotClass}`}
                  />
                  <span className="line-clamp-1">{bubbleText}</span>
                </button>
              </div>
            </div>
          )}

          {/* Classic Stage Chrome: ALWAYS shown in Overview, and on >=720px unfolded Chat */}
          <div className={chatMode ? 'hidden min-[720px]:flex min-[720px]:flex-col min-[720px]:gap-2' : 'contents'}>
            {framingOpen && canRenderWebgl && (
              <div
                data-companion-framing-panel=""
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] px-3 py-2 text-[11px]"
              >
                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--prisme-ink-muted)]">{t('companion.framingZoom')}</span>
                  <GlassPillButton
                    size="sm"
                    aria-label={t('a11y.zoomOut')}
                    onClick={() => updateFraming({ ...framing, zoom: framing.zoom - 0.05 })}
                    className="!min-h-[36px] !size-9 !px-0"
                  >
                    <Minus className="size-3.5" />
                  </GlassPillButton>
                  <span className="w-11 text-center font-mono tabular-nums">
                    {framing.zoom.toFixed(2)}×
                  </span>
                  <GlassPillButton
                    size="sm"
                    aria-label={t('a11y.zoomIn')}
                    onClick={() => updateFraming({ ...framing, zoom: framing.zoom + 0.05 })}
                    className="!min-h-[36px] !size-9 !px-0"
                  >
                    <Plus className="size-3.5" />
                  </GlassPillButton>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[var(--prisme-ink-muted)]">{t('companion.framingY')}</span>
                  <GlassPillButton
                    size="sm"
                    aria-label={t('a11y.shiftUp')}
                    onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY - 0.02 })}
                    className="!min-h-[36px] !size-9 !px-0"
                  >
                    <Minus className="size-3.5" />
                  </GlassPillButton>
                  <span className="w-11 text-center font-mono tabular-nums">
                    {framing.offsetY >= 0 ? `+${framing.offsetY.toFixed(2)}` : framing.offsetY.toFixed(2)}
                  </span>
                  <GlassPillButton
                    size="sm"
                    aria-label={t('a11y.shiftDown')}
                    onClick={() => updateFraming({ ...framing, offsetY: framing.offsetY + 0.02 })}
                    className="!min-h-[36px] !size-9 !px-0"
                  >
                    <Plus className="size-3.5" />
                  </GlassPillButton>
                </div>

                <GlassPillButton
                  size="sm"
                  icon={<RotateCcw className="size-3" />}
                  onClick={() => updateFraming(DEFAULT_FRAMING)}
                  className="!min-h-[36px] !px-2.5 text-[11px]"
                >
                  {t('companion.framingReset')}
                </GlassPillButton>
              </div>
            )}

            {/* Non-occluding empathy speech bubble + smart switch recommendation */}
            <div
              data-companion-bubble={dialogueKey}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] px-3 py-2 text-[11px] transition-shadow duration-200 ${
                dialoguePulse
                  ? 'ring-1 ring-[color-mix(in_srgb,var(--prisme-accent)_50%,transparent)]'
                  : ''
              }`}
            >
              <button
                type="button"
                data-companion-bubble-btn=""
                onClick={handleDialogueTap}
                className="min-w-[160px] flex-1 cursor-pointer text-left leading-snug text-[var(--prisme-ink)] transition-opacity hover:opacity-85 active:opacity-70"
              >
                {bubbleText}
              </button>

              {(dialogueKey === 'disconnected' || dialogueKey === 'slow' || showSmartSwitch) && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {showSmartSwitch && fastestAltNode && onSwitchNode && (
                    <GlassPillButton
                      size="sm"
                      tone="accent"
                      accentHex={accentHex}
                      data-companion-smart-switch=""
                      icon={<Zap className="size-3.5 shrink-0" />}
                      onClick={() => onSwitchNode(fastestAltNode.name)}
                      className="max-w-[180px] text-[11px] [&>span:last-child]:truncate"
                    >
                      {t('companion.smartSwitch')} {fastestAltNode.name} ({fastestAltNode.delayMs}ms)
                    </GlassPillButton>
                  )}

                  {dialogueKey === 'disconnected' ? (
                    <GlassPillButton
                      size="sm"
                      tone="accent"
                      accentHex={accentHex}
                      icon={<Power className="size-3.5" />}
                      onClick={() => void onToggleVpn()}
                      className="text-[11px]"
                    >
                      {t('companion.quickReconnect')}
                    </GlassPillButton>
                  ) : dialogueKey === 'slow' ? (
                    <>
                      <GlassPillButton
                        size="sm"
                        tone="accent"
                        accentHex={accentHex}
                        icon={<Radar className="size-3.5" />}
                        onClick={onQuickProbe}
                        className="text-[11px]"
                      >
                        {t('companion.quickProbe')}
                      </GlassPillButton>
                      {!compact && (
                        <GlassPillButton
                          size="sm"
                          icon={<Trash2 className="size-3.5" />}
                          onClick={() => {
                            void Promise.resolve(onReleaseMemory()).catch(() => {})
                          }}
                          className="text-[11px]"
                        >
                          {t('companion.quickTrim')}
                        </GlassPillButton>
                      )}
                    </>
                  ) : null}
                </div>
              )}
            </div>

            {/* Practical Quick Node Dock (tap to cycle ★ favorites; disabled in direct mode) */}
            {activeNodeName && (
              <button
                type="button"
                data-companion-node-dock=""
                disabled={isDirectMode || !onSwitchNode || favoriteNodes.length <= 1}
                title={isDirectMode ? t('companion.directModeDisabled') : t('companion.dockCycle')}
                onClick={handleCycleFavoriteNode}
                className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-black/[0.03] disabled:cursor-default disabled:opacity-70 dark:hover:bg-white/[0.06]"
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Radio className="size-3.5 shrink-0" style={{ color: accentHex }} />
                  <span className="truncate font-medium text-[var(--prisme-ink)]">
                    {activeNodeName}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--prisme-ink-muted)]">
                  {typeof activeDelayMs === 'number' && activeDelayMs > 0
                    ? `${activeDelayMs} ms`
                    : activeDelayMs === -1
                      ? t('proxies.timeout')
                      : '—'}
                </span>
              </button>
            )}
          </div>

          {variantEntries.length > 1 && (
            <div
              className={`${
                chatMode ? 'hidden min-[720px]:flex' : 'flex'
              } flex-wrap items-center justify-between gap-2 border-t border-[var(--prisme-border)] pt-2`}
            >
              {!compact && (
                <span className="text-[11px] font-medium text-[var(--prisme-ink-muted)]">
                  {t('stage.variant')}
                </span>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {variantEntries.map((v) => {
                  const active = (activeVariantId ?? variantEntries[0].id) === v.id
                  return (
                    <GlassPillButton
                      key={v.id}
                      size="sm"
                      tone={active ? 'accent' : 'default'}
                      accentHex={accentHex}
                      data-variant-btn={v.id}
                      aria-pressed={active}
                      onClick={() => handleSelectManualVariant(v.id)}
                      className="text-[11px]"
                    >
                      {v.label}
                    </GlassPillButton>
                  )
                })}
                {hasThemeHintVariants && (
                  <GlassPillButton
                    size="sm"
                    tone={autoThemeVariant ? 'accent' : 'default'}
                    accentHex={accentHex}
                    data-variant-auto={autoThemeVariant ? 'on' : 'off'}
                    aria-pressed={autoThemeVariant}
                    onClick={toggleAutoThemeVariant}
                    className="text-[11px]"
                  >
                    {t('companion.themeAuto')}
                  </GlassPillButton>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        chatMode ? (
          <div className="flex w-full flex-col min-[720px]:block">
            {/* <720px Compact 52px Top Bar while rig loads or when pack lacks visual */}
            {!isWideStage && (
              <div
                data-companion-compact-bar=""
                className="mt-2 flex h-[52px] w-full items-center justify-center gap-1.5 pr-[112px] pl-[66px] min-[720px]:hidden"
              >
                {mobileAvatarControl}
              </div>
            )}

            {/* >=720px Unfolded Neutral Card (preserved cleanly in left 38% column) */}
            <div
              className="bento-subpanel relative hidden overflow-hidden rounded-2xl px-4 py-3.5 min-[720px]:block"
              style={{
                background: `linear-gradient(135deg, color-mix(in srgb, ${accentHex} 12%, transparent), transparent 62%)`,
              }}
            >
              <div className="flex flex-col gap-2.5">
                <div className="flex min-w-[160px] flex-1 items-center gap-2.5">
                  <div
                    className="grid size-11 shrink-0 place-items-center rounded-2xl border border-[var(--prisme-border)]"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                  >
                    <Compass className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{t('stage.neutralTitle')}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--prisme-ink-muted)]">
                      {t('stage.neutralDesc')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenStudio}
                  className="inline-flex min-h-[44px] w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
                >
                  <Sparkles className="size-3.5 shrink-0" />
                  <span className="truncate">{t('stage.openStudio')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
        <div
          className={`bento-subpanel relative overflow-hidden rounded-2xl ${
            compact ? 'p-3' : 'px-4 py-3.5'
          }`}
          style={{
            background: `linear-gradient(135deg, color-mix(in srgb, ${accentHex} 12%, transparent), transparent 62%)`,
          }}
        >
          <div
            className={`flex gap-2.5 ${
              compact
                ? 'flex-col'
                : 'flex-col min-[480px]:flex-row min-[480px]:flex-wrap min-[480px]:items-center min-[480px]:justify-between'
            }`}
          >
            <div className="flex min-w-[160px] flex-1 items-center gap-2.5">
              <div
                className={`grid shrink-0 place-items-center rounded-2xl border border-[var(--prisme-border)] ${
                  compact ? 'size-9' : 'size-11'
                }`}
                style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
              >
                <Compass className={compact ? 'size-4' : 'size-5'} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold">{t('stage.neutralTitle')}</p>
                <p
                  className={`mt-0.5 text-[11px] leading-snug text-[var(--prisme-ink-muted)] ${
                    compact ? 'line-clamp-2' : 'leading-relaxed'
                  }`}
                >
                  {t('stage.neutralDesc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenStudio}
              className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08] ${
                compact ? 'w-full' : 'w-full min-[480px]:w-auto'
              }`}
            >
              <Sparkles className="size-3.5 shrink-0" />
              <span className="truncate">{t('stage.openStudio')}</span>
            </button>
          </div>
        </div>
        )
      )}
    </div>
  )
}
