import { Unzip, UnzipInflate, UnzipPassThrough, strFromU8 } from 'fflate'
import type {
  CompanionDialogueKey,
  CompanionDialogueValue,
  CompanionPackManifest,
  InstalledPack,
  Live2dInteractionConfig,
  Live2dLayerSpec,
  Live2dRigManifest,
  Live2dVariantDef,
} from './types'

export const MAX_PACK_FILES = 160
export const MAX_RAW_ZIP_ENTRIES = 600
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
export const MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024
export const MAX_MANIFEST_BYTES = 1 * 1024 * 1024
const PACK_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const ALLOWED_EXT = /\.(json|webp|png|jpg|jpeg|avif|svg)$/i

function isIgnoredArchiveMetadata(safePath: string): boolean {
  const segments = safePath.split('/')
  if (segments.some((seg) => seg === '__MACOSX')) return true
  const leaf = segments[segments.length - 1] ?? ''
  return leaf === '.DS_Store' || leaf.startsWith('._')
}

function unwrapSingleTopLevelFolder(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  if (files.has('pack.json') || files.size === 0) return files
  let commonRoot: string | null = null
  for (const key of files.keys()) {
    const slashIdx = key.indexOf('/')
    if (slashIdx <= 0) return files
    const root = key.slice(0, slashIdx)
    if (commonRoot === null) {
      commonRoot = root
    } else if (commonRoot !== root) {
      return files
    }
  }
  if (!commonRoot || !files.has(`${commonRoot}/pack.json`)) return files
  const prefix = `${commonRoot}/`
  const unwrapped = new Map<string, Uint8Array>()
  for (const [key, bytes] of files.entries()) {
    unwrapped.set(key.slice(prefix.length), bytes)
  }
  return unwrapped
}

export function sanitizeZipRelativePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.endsWith('/')) return null
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes('://')) {
    return null
  }
  if (normalized.includes('\0') || rawPath.includes('\\')) return null
  const segments = normalized.split('/')
  if (segments.some((seg) => seg === '..' || seg === '.' || seg.length === 0)) {
    return null
  }
  return segments.join('/')
}

function mimeForPath(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.json')) return 'application/json'
  return 'application/octet-stream'
}

function joinRelative(baseDir: string, rel: string): string {
  const cleanRel = sanitizeZipRelativePath(rel)
  if (!cleanRel) return ''
  if (!baseDir) return cleanRel
  if (cleanRel.startsWith(`${baseDir}/`)) return cleanRel
  return `${baseDir}/${cleanRel}`
}

function sanitizeDialogueText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // Strip control characters, bidi overrides, and angle brackets to enforce safe plain text
  const cleaned = raw.replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>]/g, '').trim()
  if (!cleaned) return null
  return cleaned.slice(0, 120)
}

export function sanitizePersonaHint(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>]/g, '').trim()
  if (!cleaned) return undefined
  return cleaned.slice(0, 400)
}

type CanonicalDialogueLocale = 'en' | 'zh-CN' | 'ja' | 'default'

function normalizeDialogueLocaleKey(rawKey: string): CanonicalDialogueLocale | null {
  const lower = rawKey.trim().toLowerCase()
  if (lower === 'default') return 'default'
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en'
  if (lower === 'zh' || lower.startsWith('zh-') || lower.startsWith('zh_')) return 'zh-CN'
  if (lower === 'ja' || lower.startsWith('ja-') || lower.startsWith('ja_')) return 'ja'
  return null
}

function sanitizeDialogueList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, 16)
    .map(sanitizeDialogueText)
    .filter((s): s is string => Boolean(s))
}

export function sanitizeDialogues(
  raw: Live2dRigManifest['dialogues']
): Live2dRigManifest['dialogues'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Partial<Record<CompanionDialogueKey, CompanionDialogueValue>> = {}
  const keys: CompanionDialogueKey[] = [
    'connected',
    'highSpeed',
    'slow',
    'disconnected',
    'probePass',
    'headPat',
    'cheekTouch',
    'armTap',
    'poke',
    'night',
  ]
  const canonicalKeys: CanonicalDialogueLocale[] = ['en', 'zh-CN', 'ja', 'default']
  for (const key of keys) {
    const val = raw[key]
    if (Array.isArray(val)) {
      const list = sanitizeDialogueList(val)
      if (list.length > 0) out[key] = list
    } else if (val && typeof val === 'object') {
      const locMap: Partial<Record<CanonicalDialogueLocale, string[]>> = {}
      const rawObj = val as Record<string, unknown>
      // Prefer exact canonical keys first, then fall back to language-prefix aliases (en-US -> en, zh -> zh-CN, ja-JP -> ja)
      for (const loc of canonicalKeys) {
        const list = sanitizeDialogueList(rawObj[loc])
        if (list.length > 0) locMap[loc] = list
      }
      for (const [rawLoc, rawArr] of Object.entries(rawObj)) {
        const norm = normalizeDialogueLocaleKey(rawLoc)
        if (!norm || locMap[norm]) continue
        const list = sanitizeDialogueList(rawArr)
        if (list.length > 0) locMap[norm] = list
      }
      if (Object.keys(locMap).length > 0) out[key] = locMap
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeInteraction(
  raw: Live2dInteractionConfig | undefined
): Live2dInteractionConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Live2dInteractionConfig = {}
  if (
    Array.isArray(raw.headZoneV) &&
    raw.headZoneV.length === 2 &&
    Number.isFinite(raw.headZoneV[0]) &&
    Number.isFinite(raw.headZoneV[1])
  ) {
    const lo = Math.max(0, Math.min(1, raw.headZoneV[0]))
    const hi = Math.max(lo + 0.05, Math.min(1, raw.headZoneV[1]))
    out.headZoneV = [lo, hi]
  }
  if (
    Array.isArray(raw.faceZoneV) &&
    raw.faceZoneV.length === 2 &&
    Number.isFinite(raw.faceZoneV[0]) &&
    Number.isFinite(raw.faceZoneV[1]) &&
    raw.faceZoneV[0] >= 0 &&
    raw.faceZoneV[1] <= 1 &&
    raw.faceZoneV[0] < raw.faceZoneV[1]
  ) {
    out.faceZoneV = [raw.faceZoneV[0], raw.faceZoneV[1]]
  }
  if (
    typeof raw.armZoneU === 'number' &&
    Number.isFinite(raw.armZoneU) &&
    raw.armZoneU > 0 &&
    raw.armZoneU <= 0.5
  ) {
    out.armZoneU = raw.armZoneU
  }
  if (typeof raw.gyroScale === 'number' && Number.isFinite(raw.gyroScale)) {
    out.gyroScale = Math.max(0, Math.min(2.5, raw.gyroScale))
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function pickCompanionDialogue(
  dialogues: Live2dRigManifest['dialogues'] | undefined,
  key: CompanionDialogueKey,
  locale: 'en' | 'zh-CN' | 'ja',
  fallback: string,
  seed = 0
): string {
  const safeDialogues = sanitizeDialogues(dialogues)
  const entry = safeDialogues?.[key]
  let candidates: string[] = []
  if (Array.isArray(entry)) {
    candidates = entry
  } else if (entry && typeof entry === 'object') {
    candidates =
      entry[locale] ?? entry.default ?? entry.en ?? entry['zh-CN'] ?? entry.ja ?? []
  }
  if (candidates.length === 0) return fallback
  const idx = Math.abs(Math.floor(seed)) % candidates.length
  return candidates[idx] || fallback
}

export function pickVariantForTheme(
  rig: Live2dRigManifest | null | undefined,
  isDark: boolean
): string | null {
  if (!rig?.variants) return null
  const want = isDark ? 'dark' : 'light'
  for (const [id, def] of Object.entries(rig.variants)) {
    if (def.themeHint === want) return id
  }
  return null
}

function resolveRigWithResolver(
  rigRaw: Live2dRigManifest,
  rigDir: string,
  resolveUrl: (relPath: string) => string | null
): Live2dRigManifest {
  const resolveLayerPath = (raw?: string): string | null => {
    if (!raw) return null
    const joined = joinRelative(rigDir, raw)
    return (joined ? resolveUrl(joined) : null) ?? resolveUrl(raw)
  }

  const layers: Live2dLayerSpec[] = []
  for (const layer of rigRaw.layers ?? []) {
    const rawPath = layer.file || layer.src
    const url = resolveLayerPath(rawPath)
    if (!url) continue
    layers.push({
      ...layer,
      file: url,
      src: url,
      z: typeof layer.z === 'number' ? layer.z : 0,
    })
  }

  let variants: Record<string, Live2dVariantDef> | undefined
  if (rigRaw.variants && typeof rigRaw.variants === 'object' && !Array.isArray(rigRaw.variants)) {
    variants = {}
    for (const [vid, def] of Object.entries(rigRaw.variants)) {
      const resolvedOverrides: Live2dVariantDef['overrides'] = {}
      for (const [layerId, ov] of Object.entries(def.overrides ?? {})) {
        if (ov === null) {
          resolvedOverrides[layerId] = null
        } else if (typeof ov === 'string') {
          const url = resolveLayerPath(ov)
          if (url) resolvedOverrides[layerId] = url
        } else if (ov && typeof ov === 'object') {
          const rawOverridePath = ov.file?.trim() || ov.src?.trim()
          if (rawOverridePath) {
            const url = resolveLayerPath(rawOverridePath)
            if (!url) continue
            resolvedOverrides[layerId] = {
              ...ov,
              file: url,
              src: url,
            }
          } else {
            const cleanOv = { ...ov }
            delete cleanOv.file
            delete cleanOv.src
            resolvedOverrides[layerId] = cleanOv
          }
        }
      }
      const themeHint =
        def.themeHint === 'light' || def.themeHint === 'dark' || def.themeHint === 'any'
          ? def.themeHint
          : undefined
      variants[vid] = {
        label: def.label || vid,
        themeHint,
        overrides: resolvedOverrides,
      }
    }
  }

  return {
    ...rigRaw,
    renderer: rigRaw.renderer || 'soft-mesh-v1',
    canvasWidth: rigRaw.canvasWidth ?? rigRaw.width ?? 832,
    canvasHeight: rigRaw.canvasHeight ?? rigRaw.height ?? 1248,
    layers,
    variants,
    personaHint: sanitizePersonaHint(rigRaw.personaHint),
    dialogues: sanitizeDialogues(rigRaw.dialogues),
    interaction: sanitizeInteraction(rigRaw.interaction),
  }
}

export interface StreamingUnzipLimits {
  maxFiles?: number
  maxTotalBytes?: number
  maxSingleFileBytes?: number
  maxManifestBytes?: number
}

/**
 * Streaming ZIP extraction enforcing actual decompressed byte limits per chunk
 * (immune to forged central-directory `originalSize` zip-bombs) and Zip-Slip path checks.
 */
export function extractPackZipBytes(
  buffer: Uint8Array,
  limits?: StreamingUnzipLimits
): Map<string, Uint8Array> {
  const maxFiles = limits?.maxFiles ?? MAX_PACK_FILES
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES
  const maxSingleBytes = limits?.maxSingleFileBytes ?? MAX_SINGLE_FILE_BYTES
  const maxManifestBytes = limits?.maxManifestBytes ?? MAX_MANIFEST_BYTES

  const safeMap = new Map<string, Uint8Array>()
  let rawEntryCount = 0
  let fileCount = 0
  let actualTotalBytes = 0
  let abortError: Error | null = null

  const unzipper = new Unzip((entry) => {
    if (abortError) return
    rawEntryCount += 1
    if (rawEntryCount > MAX_RAW_ZIP_ENTRIES) {
      abortError = new Error(`Pack archive exceeds ${MAX_RAW_ZIP_ENTRIES} raw entries.`)
      return
    }
    if (entry.name.endsWith('/')) return

    const safePath = sanitizeZipRelativePath(entry.name)
    if (!safePath) {
      abortError = new Error(`Unsafe archive entry rejected (Zip-Slip guard): ${entry.name}`)
      return
    }

    if (isIgnoredArchiveMetadata(safePath)) {
      return
    }

    fileCount += 1
    if (fileCount > maxFiles) {
      abortError = new Error(`Pack archive has too many files (> ${maxFiles}).`)
      return
    }

    if (!ALLOWED_EXT.test(safePath)) {
      return
    }

    const isJson = safePath.toLowerCase().endsWith('.json')
    const fileLimit = isJson ? Math.min(maxSingleBytes, maxManifestBytes) : maxSingleBytes
    const chunks: Uint8Array[] = []
    let entryBytes = 0

    entry.ondata = (err, chunk, final) => {
      if (abortError) return
      if (err) {
        abortError = err instanceof Error ? err : new Error(String(err))
        return
      }
      if (chunk && chunk.byteLength > 0) {
        entryBytes += chunk.byteLength
        actualTotalBytes += chunk.byteLength
        if (entryBytes > fileLimit) {
          abortError = new Error(
            isJson
              ? `Manifest file exceeds ${maxManifestBytes} byte limit: ${safePath}`
              : `Archive file exceeds ${maxSingleBytes} byte limit: ${safePath}`
          )
          entry.terminate()
          return
        }
        if (actualTotalBytes > maxTotalBytes) {
          abortError = new Error(
            `Uncompressed pack size exceeds ${maxTotalBytes} byte safety limit.`
          )
          entry.terminate()
          return
        }
        chunks.push(chunk)
      }
      if (final && !abortError) {
        if (chunks.length === 1) {
          safeMap.set(safePath, chunks[0])
        } else {
          const merged = new Uint8Array(entryBytes)
          let offset = 0
          for (const c of chunks) {
            merged.set(c, offset)
            offset += c.byteLength
          }
          safeMap.set(safePath, merged)
        }
      }
    }

    entry.start()
  })

  unzipper.register(UnzipPassThrough)
  unzipper.register(UnzipInflate)
  unzipper.push(buffer, true)

  if (abortError) {
    throw abortError
  }

  return unwrapSingleTopLevelFolder(safeMap)
}

export function parsePackZipBytes(
  buffer: Uint8Array,
  limits?: StreamingUnzipLimits
): InstalledPack {
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_TOTAL_UNCOMPRESSED_BYTES
  if (buffer.byteLength > maxTotalBytes) {
    throw new Error('Pack archive exceeds the 64 MiB safety limit.')
  }

  const safeMap = extractPackZipBytes(buffer, limits)

  const manifestBytes = safeMap.get('pack.json')
  if (!manifestBytes) {
    throw new Error('Missing pack.json at archive root (see docs/COMPANION_PACK_SPEC.md).')
  }

  const manifest = JSON.parse(strFromU8(manifestBytes)) as CompanionPackManifest
  if (manifest.schemaVersion !== 1 || !manifest.id || !manifest.name) {
    throw new Error('Invalid pack.json: requires schemaVersion=1, id, and name.')
  }
  if (!PACK_ID_PATTERN.test(manifest.id)) {
    throw new Error('Invalid pack.json id format.')
  }

  const resolvedAssets: Record<string, string> = {}
  const registerAsset = (relPath?: string): string | null => {
    if (!relPath) return null
    const safe = sanitizeZipRelativePath(relPath)
    if (!safe) return null
    if (resolvedAssets[safe]) return resolvedAssets[safe]
    const bytes = safeMap.get(safe)
    if (!bytes) return null
    const needsCopy =
      !(bytes.buffer instanceof ArrayBuffer) ||
      bytes.byteOffset !== 0 ||
      bytes.byteLength !== bytes.buffer.byteLength
    const payload = needsCopy ? new Uint8Array(bytes) : bytes
    const blob = new Blob([payload as BlobPart], { type: mimeForPath(safe) })
    const url = URL.createObjectURL(blob)
    resolvedAssets[safe] = url
    return url
  }

  let live2dRig: Live2dRigManifest | null = null
  try {
    if (manifest.wallpapers) {
      Object.values(manifest.wallpapers).forEach((p) => registerAsset(p))
    }
    if (manifest.companion?.fallbackSprite) {
      registerAsset(manifest.companion.fallbackSprite)
    }
    if (manifest.companion?.moodSprites) {
      Object.values(manifest.companion.moodSprites).forEach((p) => registerAsset(p))
    }
    if (manifest.companion?.dialogues || manifest.companion?.personaHint) {
      manifest.companion = {
        ...manifest.companion,
        personaHint: sanitizePersonaHint(manifest.companion.personaHint),
        dialogues: sanitizeDialogues(manifest.companion.dialogues),
      }
    }

    const rigManifestRel = manifest.companion?.live2dManifest
    if (rigManifestRel) {
      const rigPath = sanitizeZipRelativePath(rigManifestRel)
      if (rigPath && safeMap.has(rigPath)) {
        const rigBytes = safeMap.get(rigPath)!
        const rigRaw = JSON.parse(strFromU8(rigBytes)) as Live2dRigManifest
        const rigDir = rigPath.includes('/') ? rigPath.slice(0, rigPath.lastIndexOf('/')) : ''
        live2dRig = resolveRigWithResolver(rigRaw, rigDir, (rel) => registerAsset(rel))
      }
    }
  } catch (err) {
    for (const url of Object.values(resolvedAssets)) {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url)
      }
    }
    throw err
  }

  if (manifest.companion?.interaction) {
    manifest.companion.interaction = sanitizeInteraction(manifest.companion.interaction)
  }

  return {
    id: manifest.id,
    name: manifest.name,
    author: manifest.author,
    accentHex: manifest.accentHex,
    manifest,
    resolvedAssets,
    live2dRig,
    source: 'browser',
  }
}

export async function parseBrowserPackZip(file: File): Promise<InstalledPack> {
  if (file.size > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new Error('Pack archive exceeds the 64 MiB safety limit.')
  }
  const buffer = new Uint8Array(await file.arrayBuffer())
  return parsePackZipBytes(buffer)
}

export function packHasCompanionVisual(pack: InstalledPack | null): boolean {
  const companion = pack?.manifest.companion
  return Boolean(
    pack &&
      (pack.live2dRig ||
        companion?.live2dManifest ||
        companion?.fallbackSprite ||
        (companion?.moodSprites && Object.values(companion.moodSprites).some(Boolean)))
  )
}

export function revokePackAssets(pack: InstalledPack): void {
  if (pack.source !== 'browser' || !pack.resolvedAssets) return
  for (const url of Object.values(pack.resolvedAssets)) {
    if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url)
    }
  }
}

const DEFAULT_PRESET_BASE_URL = './presets/prisme-hime'

function sanitizePresetBaseUrl(rawBase?: string | null): string | null {
  const candidate = (rawBase || DEFAULT_PRESET_BASE_URL).trim().replace(/\/+$/, '')
  if (!candidate || candidate.includes('\\') || candidate.includes('\0') || candidate.includes(':')) {
    return null
  }
  if (candidate.startsWith('//')) return null
  if (candidate.startsWith('./')) {
    const inner = sanitizeZipRelativePath(candidate.slice(2))
    return inner ? `./${inner}` : null
  }
  if (candidate.startsWith('/')) {
    const inner = sanitizeZipRelativePath(candidate.slice(1))
    return inner ? `/${inner}` : null
  }
  return sanitizeZipRelativePath(candidate)
}

export function resolvePackAssetUrl(pack: InstalledPack | null, relPath?: string | null): string | null {
  if (!pack || !relPath) return null
  const trimmed = relPath.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('blob:')) {
    if (pack.source === 'browser' && pack.resolvedAssets) {
      return Object.values(pack.resolvedAssets).includes(trimmed) ? trimmed : null
    }
    return null
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.includes(':')) {
    return null
  }
  if (pack.source === 'preset') {
    if (trimmed.includes('\\') || trimmed.includes('\0')) return null
    const base = sanitizePresetBaseUrl(pack.baseUrl)
    if (!base) return null
    if (trimmed.startsWith(`${base}/`)) {
      const suffix = sanitizeZipRelativePath(trimmed.slice(base.length + 1).replace(/^(\.\/)+/, ''))
      return suffix ? `${base}/${suffix}` : null
    }
    const normalizedRel = trimmed.replace(/^(\.\/)+/, '')
    const safe = sanitizeZipRelativePath(normalizedRel)
    return safe ? `${base}/${safe}` : null
  }
  const base = (pack.baseUrl || `/packs/${encodeURIComponent(pack.id)}/`).replace(/\/+$/, '')
  if (trimmed.startsWith('/packs/')) {
    if (pack.source !== 'native' || !trimmed.startsWith(`${base}/`)) {
      return null
    }
    const suffix = sanitizeZipRelativePath(trimmed.slice(base.length + 1))
    return suffix ? `${base}/${suffix}` : null
  }
  const safe = sanitizeZipRelativePath(trimmed)
  if (!safe) return null
  if (pack.source === 'browser') {
    return pack.resolvedAssets?.[safe] ?? null
  }
  return `${base}/${safe}`
}

export function selectWallpaperForViewport(
  pack: InstalledPack | null,
  width: number,
  height: number,
  isDark: boolean
): string | null {
  const wp = pack?.manifest.wallpapers
  if (!pack || !wp) return null
  const aspect = height > 0 ? width / height : 1
  const candidates: Array<string | undefined> =
    aspect > 1.25
      ? isDark
        ? [wp.desktopNight, wp.foldNight, wp.desktopDay, wp.mobileNight]
        : [wp.desktopDay, wp.foldDay, wp.desktopNight, wp.mobileDay]
      : aspect >= 0.78
        ? isDark
          ? [wp.foldNight, wp.desktopNight, wp.mobileNight, wp.foldDay]
          : [wp.foldDay, wp.desktopDay, wp.mobileDay, wp.foldNight]
        : isDark
          ? [wp.mobileNight, wp.foldNight, wp.desktopNight, wp.mobileDay]
          : [wp.mobileDay, wp.foldDay, wp.desktopDay, wp.mobileNight]

  for (const rel of candidates) {
    const url = resolvePackAssetUrl(pack, rel)
    if (url) return url
  }
  return null
}

export async function loadNativePackLive2dRig(pack: InstalledPack): Promise<Live2dRigManifest | null> {
  if (pack.source !== 'native' && pack.source !== 'preset') {
    return pack.live2dRig ?? null
  }
  const manifestPath = pack.manifest.companion?.live2dManifest
  if (!manifestPath) return null
  const manifestUrl = resolvePackAssetUrl(pack, manifestPath)
  if (!manifestUrl) return null
  try {
    const res = await fetch(manifestUrl)
    if (!res.ok) return null
    const rigRaw = (await res.json()) as Live2dRigManifest
    const cleanManifestPath =
      sanitizeZipRelativePath(manifestPath.trim().replace(/^(\.\/)+/, '')) ?? manifestPath
    const rigDir = cleanManifestPath.includes('/')
      ? cleanManifestPath.slice(0, cleanManifestPath.lastIndexOf('/'))
      : ''
    return resolveRigWithResolver(rigRaw, rigDir, (rel) => resolvePackAssetUrl(pack, rel))
  } catch {
    return null
  }
}

export function resolveEffectiveLayers(
  rig: Live2dRigManifest,
  variantId: string | null
): Live2dLayerSpec[] {
  const variant = variantId ? rig.variants?.[variantId] : undefined
  const overrides = variant?.overrides
  if (!overrides) {
    return [...rig.layers].sort((a, b) => a.z - b.z)
  }
  const result: Live2dLayerSpec[] = []
  for (const layer of rig.layers) {
    if (Object.prototype.hasOwnProperty.call(overrides, layer.id)) {
      const ov = overrides[layer.id]
      if (ov === null) continue
      if (typeof ov === 'string') {
        result.push({ ...layer, file: ov, src: ov })
      } else if (ov) {
        const nextAsset = ov.file?.trim() || ov.src?.trim() || undefined
        result.push({
          ...layer,
          file: nextAsset ?? layer.file,
          src: nextAsset ?? layer.src,
          uv: ov.uv ?? layer.uv,
          texW: ov.texW ?? layer.texW,
          texH: ov.texH ?? layer.texH,
          opacity: ov.opacity ?? layer.opacity,
        })
      }
    } else {
      result.push(layer)
    }
  }
  return result.sort((a, b) => a.z - b.z)
}
