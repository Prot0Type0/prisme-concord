import {
  DEFAULT_VPN_SETTINGS,
  DemoConcordEngine,
  sanitizeVpnSettingsPatch,
  validateVpnSettingsPatch,
} from './demo-engine'
export { sanitizeVpnSettingsPatch, validateVpnSettingsPatch }
import type {
  AiChatRequest,
  AiChatResponse,
  AiModelsResult,
  AppMetaInfo,
  BridgeInfo,
  ComposeReport,
  ConnectionDelta,
  ConnectionInfo,
  CoreStats,
  CoreWarning,
  DeepLinkPayload,
  DelayRecord,
  DelayResult,
  DelayRunEvent,
  DnsQueryResult,
  DnsWatchEntry,
  FindProcessMode,
  GeneralState,
  GeoDbType,
  InstalledAppInfo,
  InstalledPack,
  LogEntry,
  LogLevel,
  MeshPingResult,
  MeshStatus,
  MitmCertificateInfo,
  MitmModuleStatus,
  MitmModuleView,
  MitmQueryAnswer,
  MitmScriptOutput,
  NavTab,
  OutboundIpResult,
  ProcessMemoryInfo,
  ProfileRecord,
  ProxyDelta,
  ProxyGroups,
  ProxyStates,
  RuleEntry,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  UpdateCheckResult,
  UrlHealth,
  VpnSettings,
  VpnStatus,
} from './types'

export const OUTBOUND_IP_PROBE_URLS: readonly string[] = [
  'https://api.ip.sb/geoip',
  'https://ipwho.is/',
  'https://ipapi.co/json/',
  'https://ipinfo.io/json',
  'https://api.myip.la/en?json',
  'https://1.1.1.1/cdn-cgi/trace',
]

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: number
  method: string
  params: unknown
  timeoutMs: number
  retriedHello?: boolean
  onRetryId?: (newId: number) => void
  isCancelled?: () => boolean
}

interface StreamSub {
  reqId: number
  subId: number | null
  method: string
  params: Record<string, unknown>
  onEvent: (events: unknown[]) => void
  onResync?: () => void
  active: boolean
}

interface SubscribeStreamOptions {
  onError?: (err: Error) => void
  autoRestart?: boolean
  openTimeoutMs?: number
}

interface PendingBridgeCall {
  resolve: (payload: unknown) => void
  reject: (err: Error) => void
  timer: number
}

const LOG_SEVERITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warning: 2,
  error: 3,
  silent: 4,
}

export interface ExternalUrlValidation {
  ok: boolean
  kind?: 'github' | 'tailscale-official' | 'tailscale-custom'
  host?: string
  normalizedUrl?: string
  error?: string
}

function effectivePort(u: URL): string {
  if (u.port) return u.port
  return u.protocol === 'https:' ? '443' : '80'
}

/**
 * Validates external URLs allowed by Prisme Concord's security policy:
 * - GitHub repos & release assets (`github.com`, `objects.githubusercontent.com`)
 * - Official Tailscale OAuth (`login.tailscale.com`)
 * - Custom Headscale OAuth matching saved `tailscaleControlUrl` (`https:` + exact host + effectivePort)
 * Strictly rejects non-HTTPS, userinfo (`@`), and any other origin.
 */
export function validateExternalUrl(
  rawUrl: string,
  savedTailscaleControlUrl = ''
): ExternalUrlValidation {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.includes('@')) {
    return { ok: false, error: 'URL rejected: userinfo or empty URL is not allowed.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Invalid URL format.' }
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false, error: 'Only HTTPS URLs without credentials are allowed.' }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  const port = effectivePort(parsed)
  if ((host === 'github.com' || host === 'objects.githubusercontent.com') && port === '443') {
    return { ok: true, kind: 'github', host: parsed.host, normalizedUrl: parsed.toString() }
  }
  if (host === 'login.tailscale.com' && port === '443') {
    return { ok: true, kind: 'tailscale-official', host: parsed.host, normalizedUrl: parsed.toString() }
  }
  const ctrlRaw = savedTailscaleControlUrl.trim()
  if (ctrlRaw && !ctrlRaw.includes('@')) {
    try {
      const ctrl = new URL(ctrlRaw)
      if (
        ctrl.protocol === 'https:' &&
        !ctrl.username &&
        !ctrl.password &&
        ctrl.hostname.toLowerCase().replace(/\.+$/, '') === host &&
        effectivePort(ctrl) === port
      ) {
        return { ok: true, kind: 'tailscale-custom', host: parsed.host, normalizedUrl: parsed.toString() }
      }
    } catch {
      // ignore invalid saved control URL
    }
  }
  return { ok: false, error: 'URL host is not in the verified allowlist.' }
}

/**
 * Strips write-only secret flags or any accidental auth-key / API-key fields before exporting settings JSON.
 */
export function sanitizeVpnSettingsForExport(
  settings: VpnSettings & Record<string, unknown>
): Omit<VpnSettings, 'tailscaleHasAuthKey' | 'aiHasApiKey'> {
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(settings)) {
    const lower = k.toLowerCase()
    if (
      k === 'tailscaleHasAuthKey' ||
      k === 'aiHasApiKey' ||
      lower.includes('authkey') ||
      lower.includes('auth-key') ||
      lower.includes('auth_key') ||
      lower.includes('apikey') ||
      lower.includes('api-key') ||
      lower.includes('api_key')
    ) {
      continue
    }
    clean[k] = v
  }
  return clean as Omit<VpnSettings, 'tailscaleHasAuthKey' | 'aiHasApiKey'>
}

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'fd00:ec2::254',
])

const INTERNAL_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.lan',
  '.internal',
  '.home.arpa',
  '.ts.net',
  '.metadata.google.internal',
]

const VALID_NAV_TABS: ReadonlySet<string> = new Set<NavTab>([
  'overview',
  'proxies',
  'profiles',
  'network',
  'companion',
  'settings',
])

const SAFE_PACKAGE_NAME_RE = /^[a-zA-Z0-9._-]+$/

const DEMO_APP_LABELS: Readonly<Record<string, string>> = {
  'org.mozilla.firefox': 'Firefox',
  'com.android.chrome': 'Chrome',
  'com.termux': 'Termux',
  'com.github.android': 'GitHub',
  'com.google.android.youtube': 'YouTube',
  'com.spotify.music': 'Spotify',
  'org.telegram.messenger': 'Telegram',
  'com.whatsapp': 'WhatsApp',
  'com.Slack': 'Slack',
  'com.slack': 'Slack',
  'com.android.vending': 'Play Store',
  'com.android.settings': 'Settings',
  'com.google.android.gms': 'Google Play Services',
  'com.discord': 'Discord',
  'com.openai.chatgpt': 'ChatGPT',
  'tv.danmaku.bili': 'Bilibili',
  'com.netflix.mediaclient': 'Netflix',
  'com.anthropic.claude': 'Claude',
  'com.google.android.apps.bard': 'Gemini',
  'com.zhiliaoapp.musically': 'TikTok',
}

function isNonStandardIpv4Literal(host: string): boolean {
  if (!host || host.includes(':')) return false
  const parts = host.split('.')
  const allNumericParts = parts.every(
    (part) =>
      part.length > 0 &&
      (/^\d+$/.test(part) || (/^0x[0-9a-f]+$/i.test(part) && part.length > 2))
  )
  if (!allNumericParts) return false
  if (parts.length !== 4) return true
  return parts.some(
    (part) => /^0x/i.test(part) || (part.length > 1 && part.startsWith('0'))
  )
}

function isBlockedIpv4Bytes(b0: number, b1: number, b2: number, _b3: number): boolean {
  if (b0 === 0 || b0 === 10 || b0 === 127) return true
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true // CGNAT / Tailscale
  if (b0 === 169 && b1 === 254) return true // Link-local / Cloud metadata
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true // RFC1918
  if (b0 === 192 && b1 === 0 && (b2 === 0 || b2 === 2)) return true // IETF / TEST-NET-1
  if (b0 === 192 && b1 === 168) return true // RFC1918
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true // Benchmark / Fake-IP
  if (b0 === 198 && b1 === 51 && b2 === 100) return true // TEST-NET-2
  if (b0 === 203 && b1 === 0 && b2 === 113) return true // TEST-NET-3
  if (b0 >= 224) return true // Multicast / Reserved / Broadcast
  return false
}

function parseIpv4Bytes(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || (p.length > 1 && p.startsWith('0'))) return null
    const n = Number(p)
    if (n < 0 || n > 255) return null
    nums.push(n)
  }
  return [nums[0], nums[1], nums[2], nums[3]]
}

function parseIpv6Bytes(rawHost: string): Uint8Array | null {
  const host = rawHost.toLowerCase()
  if (!host.includes(':') || host.includes('%')) return null
  let work = host
  let ipv4Tail: [number, number, number, number] | null = null
  if (work.includes('.')) {
    const lastColon = work.lastIndexOf(':')
    if (lastColon < 0) return null
    ipv4Tail = parseIpv4Bytes(work.slice(lastColon + 1))
    if (!ipv4Tail) return null
    const hi = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16)
    const lo = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16)
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`
  }

  const dblSplit = work.split('::')
  if (dblSplit.length > 2) return null

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return []
    const items = seg.split(':')
    const out: number[] = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null
      out.push(parseInt(item, 16))
    }
    return out
  }

  const left = parseGroups(dblSplit[0])
  if (!left) return null
  let groups: number[]
  if (dblSplit.length === 2) {
    const right = parseGroups(dblSplit[1])
    if (!right) return null
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    groups = [...left, ...new Array<number>(missing).fill(0), ...right]
  } else {
    if (left.length !== 8) return null
    groups = left
  }

  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    bytes[i * 2] = (groups[i] >> 8) & 0xff
    bytes[i * 2 + 1] = groups[i] & 0xff
  }
  return bytes
}

function isBlockedIpv6Bytes(bytes: Uint8Array): boolean {
  const b0 = bytes[0]
  const b1 = bytes[1]
  const b2 = bytes[2]
  const b3 = bytes[3]

  const allZeroPrefix15 = bytes.slice(0, 15).every((b) => b === 0)
  // Unspecified (::) and Loopback (::1)
  if (allZeroPrefix15 && (bytes[15] === 0 || bytes[15] === 1)) return true
  // Multicast (ff00::/8)
  if (b0 === 0xff) return true
  // Unique Local Addresses (fc00::/7)
  if ((b0 & 0xfe) === 0xfc) return true
  // Link-Local (fe80::/10)
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return true
  // Deprecated Site-Local (fec0::/10)
  if (b0 === 0xfe && (b1 & 0xc0) === 0xc0) return true
  // Discard-Only (100::/64)
  if (b0 === 0x01 && b1 === 0x00 && bytes.slice(2, 8).every((b) => b === 0)) return true
  // Teredo / IP4P (2001:0::/32)
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return true
  // Benchmarking (2001:2::/48)
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x00 && b3 === 0x02 && bytes[4] === 0 && bytes[5] === 0) {
    return true
  }
  // Documentation (2001:db8::/32)
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) return true
  // Local-use NAT64 (64:ff9b:1::/48)
  if (b0 === 0x00 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b && bytes[4] === 0 && bytes[5] === 1) {
    return true
  }
  // Well-known NAT64 (64:ff9b::/96)
  const isNat64 =
    b0 === 0x00 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b && bytes.slice(4, 12).every((b) => b === 0)
  // IPv4-mapped (::ffff:0:0/96)
  const isV4Mapped =
    bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff
  // IPv4-translated (::ffff:0:0:0/96)
  const isV4Translated =
    bytes.slice(0, 8).every((b) => b === 0) &&
    bytes[8] === 0xff &&
    bytes[9] === 0xff &&
    bytes[10] === 0x00 &&
    bytes[11] === 0x00
  // IPv4-compatible (::/96)
  const isV4Compat = bytes.slice(0, 12).every((b) => b === 0)
  if (isNat64 || isV4Mapped || isV4Translated || isV4Compat) {
    if (isBlockedIpv4Bytes(bytes[12], bytes[13], bytes[14], bytes[15])) return true
  }
  // 6to4 (2002::/16)
  if (b0 === 0x20 && b1 === 0x02) {
    if (isBlockedIpv4Bytes(bytes[2], bytes[3], bytes[4], bytes[5])) return true
  }
  return false
}

function isBlockedHostLiteral(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host || host.includes('%')) return true
  if (METADATA_HOSTS.has(host)) return true
  if (host === '0.0.0.0' || host === '::' || host === '::1') return true
  if (INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  if (isNonStandardIpv4Literal(host)) return true

  if (/^[0-9.]+$/.test(host)) {
    const v4 = parseIpv4Bytes(host)
    return v4 === null || isBlockedIpv4Bytes(v4[0], v4[1], v4[2], v4[3])
  }
  if (host.includes(':')) {
    const v6 = parseIpv6Bytes(host)
    // Fail-closed if an IPv6-like literal cannot be cleanly parsed
    return v6 === null || isBlockedIpv6Bytes(v6)
  }
  return false
}

function extractRawAuthorityHost(rawUrl: string): string {
  const schemeSep = rawUrl.indexOf('://')
  if (schemeSep < 0) return ''
  const afterScheme = rawUrl.slice(schemeSep + 3)
  const endIdx = afterScheme.search(/[/?#]/)
  const authority = endIdx >= 0 ? afterScheme.slice(0, endIdx) : afterScheme
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']')
    return close > 0 ? authority.slice(1, close) : authority
  }
  const colonIdx = authority.lastIndexOf(':')
  return colonIdx > 0 ? authority.slice(0, colonIdx) : authority
}

export function validateAiBaseUrl(rawUrl: string): { ok: boolean; error?: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { ok: true }
  if (trimmed.length > 1024) {
    return { ok: false, error: 'AI Base URL exceeds maximum length.' }
  }
  if (/[\u0000-\u001f\u007f\s\\]/.test(trimmed)) {
    return { ok: false, error: 'AI Base URL contains illegal characters.' }
  }
  if (trimmed.includes('@')) {
    return { ok: false, error: 'AI Base URL must not contain credentials.' }
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    return { ok: false, error: 'AI Base URL must not contain query parameters or fragments.' }
  }
  const rawAuthHost = extractRawAuthorityHost(trimmed).toLowerCase().replace(/\.+$/, '')
  if (rawAuthHost.includes('%')) {
    return { ok: false, error: 'IPv6 Zone IDs are not permitted in AI Base URL.' }
  }
  if (isNonStandardIpv4Literal(rawAuthHost)) {
    return { ok: false, error: 'Non-standard IPv4 host literals are blocked.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Invalid AI Base URL format.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'AI Base URL must not contain credentials.' }
  }
  if (parsed.port === '0') {
    return { ok: false, error: 'AI Base URL port must be between 1 and 65535.' }
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'AI Base URL must not contain query parameters or fragments.' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) {
    return { ok: false, error: 'AI Base URL is missing a valid host.' }
  }
  const isLocal = host === '127.0.0.1' || host === 'localhost'
  if (parsed.protocol === 'http:') {
    if (isLocal) return { ok: true }
    return {
      ok: false,
      error: 'AI Base URL must use https:// (only http://127.0.0.1 or http://localhost allowed locally).',
    }
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'AI Base URL must use https:// (only http://127.0.0.1 or http://localhost allowed locally).',
    }
  }
  if (!isLocal && isBlockedHostLiteral(host)) {
    return { ok: false, error: 'Private, internal, metadata, or link-local endpoints are blocked.' }
  }
  return { ok: true }
}

/**
 * Shared public HTTP(S) URL validator (Android VpnSettingsStore.isValidHttpUrl parity).
 * Strictly rejects localhost, loopback (including shorthand like 127.1), RFC1918, CGNAT/Tailscale
 * (100.64.0.0/10), cloud metadata, IPv6 private/link-local/zone IDs, `.local` / `.ts.net`,
 * credentials (`@`), fragments (`#`), and illegal characters.
 */
export function isPublicHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 512) return false
  if (/[\u0000-\u001f\u007f\s\\]/.test(trimmed)) return false
  if (trimmed.includes('@') || trimmed.includes('#')) return false
  const rawAuthHost = extractRawAuthorityHost(trimmed).toLowerCase().replace(/\.+$/, '')
  if (!rawAuthHost || rawAuthHost.includes('%') || isNonStandardIpv4Literal(rawAuthHost)) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password || parsed.hash) return false
  if (parsed.port === '0') return false
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host || host === 'localhost' || isBlockedHostLiteral(host)) {
    return false
  }
  return true
}

export interface ConcordCodedError extends Error {
  code?: string
}

export function isIpcConnectingError(err: unknown): boolean {
  if (!err) return false
  if (typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ipc_connecting') {
    return true
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  return /\bipc_connecting\b/i.test(msg)
}

function createAbortError(message = 'Request cancelled'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function isIpcConnectingPayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  const obj = parsed as Record<string, unknown>
  return (
    obj.code === 'ipc_connecting' ||
    obj.error === 'ipc_connecting' ||
    obj.kind === 'ipc_connecting' ||
    obj.state === 'ipc_connecting'
  )
}

function parseBridgeError(raw: string): ConcordCodedError {
  try {
    const parsed = JSON.parse(raw) as {
      error?: string
      message?: string
      code?: string
      kind?: string
      state?: string
    }
    const err: ConcordCodedError = new Error(parsed.message || parsed.error || raw)
    if (
      parsed.code === 'ipc_connecting' ||
      parsed.error === 'ipc_connecting' ||
      parsed.kind === 'ipc_connecting' ||
      parsed.state === 'ipc_connecting'
    ) {
      err.code = 'ipc_connecting'
    } else if (typeof parsed.code === 'string' && parsed.code) {
      err.code = parsed.code
    }
    return err
  } catch {
    const err: ConcordCodedError = new Error(raw)
    if (/\bipc_connecting\b/i.test(raw)) {
      err.code = 'ipc_connecting'
    }
    return err
  }
}

function parseDeepLinkPayload(raw: string | null | undefined): DeepLinkPayload | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as { url?: unknown; name?: unknown }
    if (parsed && typeof parsed === 'object' && typeof parsed.url === 'string' && parsed.url.trim()) {
      const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : undefined
      return { url: parsed.url.trim(), name }
    }
  } catch {
    // ignore malformed payload
  }
  return null
}

function parseNavTab(raw: string | null | undefined): NavTab | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return VALID_NAV_TABS.has(trimmed) ? (trimmed as NavTab) : null
}

function applySafeAreaInset(prop: '--safe-top' | '--safe-bottom', px: number): void {
  if (typeof document === 'undefined' || !Number.isFinite(px) || px < 0) return
  const next = `${Math.round(px)}px`
  const root = document.documentElement
  if (root.style.getPropertyValue(prop) !== next) {
    root.style.setProperty(prop, next)
  }
}

export class ConcordRpcClient {
  private _demo: DemoConcordEngine | null = null
  private nextRpcId = 100
  private nextBridgeReq = 1
  private pendingRpc = new Map<string, PendingRpc>()
  private pendingBridge = new Map<string, PendingBridgeCall>()
  private streamsBySub = new Map<number, StreamSub>()
  private activeStreamRestarters = new Set<(sendCancel: boolean) => void>()
  private vpnListeners = new Set<(status: VpnStatus) => void>()
  private reconnectListeners = new Set<() => void>()
  private deepLinkListeners = new Set<(payload: DeepLinkPayload) => void>()
  private openTabListeners = new Set<(tab: NavTab) => void>()
  private backHandler: (() => boolean) | null = null
  private pendingDeepLink: DeepLinkPayload | null = null
  private pendingOpenTab: NavTab | null = null
  private lastVpnStatus: VpnStatus | null = null
  private lastVpnSettings: VpnSettings | null = null
  private lastProfiles: { activeId: string | null; profiles: ProfileRecord[] } | null = null
  private lastBypassPackages: string[] | null = null
  private hasPushedVpnState = false
  private lastHandledGeneration = 0
  private pendingReconnectBeforeListener = false
  private helloPromise: Promise<void> | null = null
  private initializedWindowHooks = false
  private cancelledOpenReqIds = new Map<string, number>()

  private markCancelledOpenReq(idKey: string) {
    const existing = this.cancelledOpenReqIds.get(idKey)
    if (existing !== undefined) window.clearTimeout(existing)
    const ttlTimer = window.setTimeout(() => {
      this.cancelledOpenReqIds.delete(idKey)
    }, 30_000)
    this.cancelledOpenReqIds.set(idKey, ttlTimer)
  }

  private clearCancelledOpenReqIds() {
    for (const timer of this.cancelledOpenReqIds.values()) {
      window.clearTimeout(timer)
    }
    this.cancelledOpenReqIds.clear()
  }

  constructor() {
    this.installWindowHooks()
  }

  private get demo(): DemoConcordEngine {
    if (!this._demo) {
      this._demo = new DemoConcordEngine()
    }
    return this._demo
  }

  get isNative(): boolean {
    return typeof window !== 'undefined' && typeof window.PrismeConcordBridge?.sendRpc === 'function'
  }

  private installWindowHooks() {
    if (typeof window === 'undefined' || this.initializedWindowHooks) return
    this.initializedWindowHooks = true

    window.__prismeRpcMessage = (rawJson: string) => {
      try {
        const msg = JSON.parse(rawJson) as Record<string, unknown>
        if (typeof msg.method === 'string' && msg.method === '$/event') {
          this.handleStreamEvent(msg.params as Record<string, unknown>)
          return
        }
        if (msg.id !== undefined && msg.id !== null) {
          const idKey = String(msg.id)
          const pending = this.pendingRpc.get(idKey)
          if (!pending) {
            const cancelledTimer = this.cancelledOpenReqIds.get(idKey)
            if (cancelledTimer !== undefined) {
              window.clearTimeout(cancelledTimer)
              this.cancelledOpenReqIds.delete(idKey)
              const resObj = msg.result as { sub?: unknown } | undefined
              if (resObj && typeof resObj.sub === 'number') {
                this.sendRawFrame({
                  jsonrpc: '2.0',
                  method: '$/cancel',
                  params: { id: msg.id },
                })
              }
            }
            return
          }
          this.pendingRpc.delete(idKey)
          window.clearTimeout(pending.timer)
          if (msg.error && typeof msg.error === 'object') {
            const errObj = msg.error as {
              code?: string | number
              message?: string
              data?: { state?: string; kind?: string }
            }
            if (errObj.data?.state === 'hello_required' && !pending.retriedHello) {
              if (pending.isCancelled?.()) {
                pending.reject(createAbortError())
                return
              }
              this.ensureHello()
                .then(() => {
                  if (pending.isCancelled?.()) {
                    throw createAbortError()
                  }
                  return this.rpcRaw(
                    pending.method,
                    pending.params,
                    true,
                    pending.timeoutMs,
                    pending.onRetryId,
                    pending.isCancelled
                  )
                })
                .then(pending.resolve, pending.reject)
              return
            }
            const err: ConcordCodedError = new Error(errObj.message || 'Concord RPC error')
            if (
              errObj.code === 'ipc_connecting' ||
              errObj.data?.kind === 'ipc_connecting' ||
              errObj.data?.state === 'ipc_connecting' ||
              errObj.message === 'ipc_connecting'
            ) {
              err.code = 'ipc_connecting'
            }
            pending.reject(err)
            return
          }
          pending.resolve(msg.result)
        }
      } catch (err) {
        console.warn('[prisme-concord] failed to parse RPC frame:', err)
      }
    }

    window.__prismeVpnState = (stateJson: string) => {
      try {
        const parsed = JSON.parse(stateJson) as Partial<VpnStatus>
        const normalized: VpnStatus = {
          state: parsed.state ?? 'OFF',
          error: parsed.error ?? null,
          activeProfileId: parsed.activeProfileId ?? null,
          uptimeSec: typeof parsed.uptimeSec === 'number' ? parsed.uptimeSec : 0,
        }
        this.lastVpnStatus = normalized
        this.hasPushedVpnState = true
        for (const fn of this.vpnListeners) fn(normalized)
      } catch (err) {
        console.warn('[prisme-concord] failed to parse VPN state:', err)
      }
    }

    window.__prismeBridgeCallback = (reqId: string, ok: boolean, payloadJson: string) => {
      const pending = this.pendingBridge.get(reqId)
      if (!pending) return
      this.pendingBridge.delete(reqId)
      window.clearTimeout(pending.timer)
      try {
        const parsed = payloadJson ? JSON.parse(payloadJson) : {}
        if (ok) {
          pending.resolve(parsed)
        } else {
          const msg = (parsed as { error?: string })?.error || 'Native operation failed'
          pending.reject(new Error(msg))
        }
      } catch {
        if (ok) pending.resolve({})
        else pending.reject(new Error(payloadJson || 'Native operation failed'))
      }
    }

    window.__prismeInsets = (topPx: number, bottomPx: number) => {
      applySafeAreaInset('--safe-top', topPx)
      applySafeAreaInset('--safe-bottom', bottomPx)
    }

    window.__prismeDeepLink = (payloadJson: string) => {
      const parsed = parseDeepLinkPayload(payloadJson)
      if (!parsed) return
      if (this.deepLinkListeners.size === 0) {
        this.pendingDeepLink = parsed
        return
      }
      for (const fn of Array.from(this.deepLinkListeners)) {
        fn(parsed)
      }
    }

    window.__prismeOpenTab = (tabName: string) => {
      const parsed = parseNavTab(tabName)
      if (!parsed) return
      if (this.openTabListeners.size === 0) {
        this.pendingOpenTab = parsed
        return
      }
      for (const fn of Array.from(this.openTabListeners)) {
        fn(parsed)
      }
    }

    window.__prismeHandleBack = (): boolean => {
      if (!this.backHandler) return false
      try {
        return Boolean(this.backHandler())
      } catch {
        return false
      }
    }

    window.__prismeIpcReconnected = (infoJson?: string) => {
      let shouldResubscribe = true
      let generation: number | null = null
      if (infoJson && infoJson.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(infoJson) as {
            ready?: boolean
            reconnected?: boolean
            generation?: number
          }
          if (parsed.ready === false || parsed.reconnected === false) {
            shouldResubscribe = false
          }
          if (
            typeof parsed.generation === 'number' &&
            Number.isFinite(parsed.generation) &&
            parsed.generation > 0
          ) {
            generation = parsed.generation
          }
        } catch {
          // Treat plain string trigger as reconnect
        }
      }
      if (!shouldResubscribe) return
      if (generation !== null) {
        if (generation <= this.lastHandledGeneration) return
        this.lastHandledGeneration = generation
      }
      this.handleIpcReconnect()
    }
  }

  private handleIpcReconnect(): void {
    this.helloPromise = null
    this.streamsBySub.clear()
    this.clearCancelledOpenReqIds()

    // Drain all in-flight RPCs tied to the previous WebRpcSession so callers never hang 20s-120s.
    const stalePending = Array.from(this.pendingRpc.values())
    this.pendingRpc.clear()
    for (const p of stalePending) {
      window.clearTimeout(p.timer)
    }

    // Restart active persistent streams on the new session (do not send $/cancel for old-session reqIds).
    for (const restart of Array.from(this.activeStreamRestarters)) {
      restart(false)
    }

    const reconnectErr = new Error('IPC reconnected')
    for (const p of stalePending) {
      p.reject(reconnectErr)
    }

    if (this.reconnectListeners.size === 0) {
      this.pendingReconnectBeforeListener = true
      return
    }
    this.pendingReconnectBeforeListener = false
    for (const fn of Array.from(this.reconnectListeners)) {
      fn()
    }
  }

  onIpcReconnected(listener: () => void): () => void {
    this.reconnectListeners.add(listener)
    if (this.pendingReconnectBeforeListener) {
      this.pendingReconnectBeforeListener = false
      queueMicrotask(() => {
        if (this.reconnectListeners.has(listener)) {
          listener()
        }
      })
    }
    return () => this.reconnectListeners.delete(listener)
  }

  onDeepLink(cb: (payload: DeepLinkPayload) => void): () => void {
    this.deepLinkListeners.add(cb)
    if (this.pendingDeepLink) {
      const queued = this.pendingDeepLink
      this.pendingDeepLink = null
      queueMicrotask(() => {
        if (this.deepLinkListeners.has(cb)) {
          cb(queued)
        }
      })
    }
    return () => this.deepLinkListeners.delete(cb)
  }

  onOpenTab(cb: (tab: NavTab) => void): () => void {
    this.openTabListeners.add(cb)
    if (this.pendingOpenTab) {
      const queued = this.pendingOpenTab
      this.pendingOpenTab = null
      queueMicrotask(() => {
        if (this.openTabListeners.has(cb)) {
          cb(queued)
        }
      })
    }
    return () => this.openTabListeners.delete(cb)
  }

  consumePendingDeepLink(): DeepLinkPayload | null {
    if (this.pendingDeepLink) {
      const queued = this.pendingDeepLink
      this.pendingDeepLink = null
      return queued
    }
    const bridge = typeof window !== 'undefined' ? window.PrismeConcordBridge : undefined
    if (!bridge?.consumePendingDeepLink) return null
    try {
      return parseDeepLinkPayload(bridge.consumePendingDeepLink())
    } catch {
      return null
    }
  }

  consumePendingOpenTab(): NavTab | null {
    if (this.pendingOpenTab) {
      const queued = this.pendingOpenTab
      this.pendingOpenTab = null
      return queued
    }
    const bridge = typeof window !== 'undefined' ? window.PrismeConcordBridge : undefined
    if (!bridge?.consumePendingOpenTab) return null
    try {
      return parseNavTab(bridge.consumePendingOpenTab())
    } catch {
      return null
    }
  }

  setBackHandler(fn: (() => boolean) | null): () => void {
    this.backHandler = fn
    if (typeof window !== 'undefined') {
      window.__prismeHandleBack = (): boolean => {
        if (!this.backHandler) return false
        try {
          return Boolean(this.backHandler())
        } catch {
          return false
        }
      }
    }
    return () => {
      if (this.backHandler === fn) {
        this.backHandler = null
      }
    }
  }

  private handleStreamEvent(params: Record<string, unknown> | undefined) {
    if (!params) return
    const subId = Number(params.sub)
    if (!Number.isFinite(subId)) return
    const stream = this.streamsBySub.get(subId)
    if (!stream || !stream.active) return

    if (params.resync === true) {
      stream.onResync?.()
      return
    }

    const batch = Array.isArray(params.data) ? params.data : []
    if (batch.length === 0) return

    try {
      stream.onEvent(batch)
    } finally {
      // Replenish Concord stream credit (`$/credit` uses `{ sub, n }`) only while stream stays active.
      if (stream.active) {
        this.sendRawFrame({
          jsonrpc: '2.0',
          method: '$/credit',
          params: { sub: subId, n: 1 },
        })
      }
    }
  }

  private sendRawFrame(payload: Record<string, unknown>): string {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.sendRpc) return 'Native bridge unavailable'
    return bridge.sendRpc(JSON.stringify(payload)) || ''
  }

  private ensureHello(): Promise<void> {
    if (this.helloPromise) return this.helloPromise
    const p = this.rpcRaw(
      'core.hello',
      {
        protocol: { min: 1, max: 1 },
        client: { name: 'prisme-concord', version: '0.3.0' },
      },
      true,
      10_000
    )
      .then(() => undefined)
      .finally(() => {
        if (this.helloPromise === p) {
          this.helloPromise = null
        }
      })
    this.helloPromise = p
    return p
  }

  private rpcRaw<T>(
    method: string,
    params: unknown = {},
    retriedHello = false,
    timeoutMs = 20_000,
    onRetryId?: (newId: number) => void,
    isCancelled?: () => boolean,
    signal?: AbortSignal
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const bridge = window.PrismeConcordBridge
      if (!bridge?.sendRpc) {
        reject(new Error('Native bridge unavailable'))
        return
      }
      if (signal?.aborted || isCancelled?.()) {
        reject(createAbortError())
        return
      }
      let activeId = this.nextRpcId++
      let activeIdKey = String(activeId)
      const notifyId = (nextId: number) => {
        activeId = nextId
        activeIdKey = String(nextId)
        onRetryId?.(nextId)
      }
      onRetryId?.(activeId)

      let settled = false
      let onAbort: (() => void) | null = null
      const cleanupAbort = () => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort)
          onAbort = null
        }
      }
      const finishResolve = (value: unknown) => {
        if (settled) return
        settled = true
        cleanupAbort()
        resolve(value as T)
      }
      const finishReject = (err: Error) => {
        if (settled) return
        settled = true
        cleanupAbort()
        reject(err)
      }

      const timer = window.setTimeout(() => {
        if (this.pendingRpc.delete(activeIdKey)) {
          this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: activeId } })
          finishReject(new Error(`RPC timeout: ${method}`))
        }
      }, timeoutMs)

      if (signal) {
        onAbort = () => {
          const pending = this.pendingRpc.get(activeIdKey)
          if (pending) {
            this.pendingRpc.delete(activeIdKey)
            window.clearTimeout(pending.timer)
          } else {
            window.clearTimeout(timer)
          }
          this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: activeId } })
          finishReject(createAbortError())
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      const combinedIsCancelled = () => Boolean(signal?.aborted || isCancelled?.())

      this.pendingRpc.set(activeIdKey, {
        resolve: finishResolve,
        reject: finishReject,
        timer,
        method,
        params,
        timeoutMs,
        retriedHello,
        onRetryId: notifyId,
        isCancelled: combinedIsCancelled,
      })
      const syncErr = bridge.sendRpc(
        JSON.stringify({
          jsonrpc: '2.0',
          id: activeId,
          method,
          params: params ?? {},
        })
      )
      if (syncErr && syncErr.trim().length > 0) {
        this.pendingRpc.delete(activeIdKey)
        window.clearTimeout(timer)
        finishReject(parseBridgeError(syncErr))
      }
    })
  }

  private callBridgeAsync<T>(invoke: (reqId: string) => void, timeoutMs = 30_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const reqId = `br_${this.nextBridgeReq++}_${Date.now()}`
      const timer = window.setTimeout(() => {
        if (this.pendingBridge.delete(reqId)) {
          reject(new Error('Native bridge request timed out'))
        }
      }, timeoutMs)
      this.pendingBridge.set(reqId, {
        resolve: resolve as (p: unknown) => void,
        reject,
        timer,
      })
      try {
        invoke(reqId)
      } catch (err) {
        this.pendingBridge.delete(reqId)
        window.clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private subscribeNativeStream<TSnapshot, TEvent>(
    method: string,
    params: Record<string, unknown>,
    onSnapshot: (snapshot: TSnapshot) => void,
    onEvents: (events: TEvent[]) => void,
    options?: SubscribeStreamOptions
  ): () => void {
    const autoRestart = options?.autoRestart !== false
    const openTimeoutMs = options?.openTimeoutMs ?? 15_000
    let closed = false
    let currentSub: StreamSub | null = null
    let currentPendingKey: string | null = null
    let retryTimer: number | null = null
    let retryAttempt = 0

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
        retryTimer = null
      }
    }

    const scheduleAutoRetry = () => {
      if (closed || !autoRestart) return
      clearRetryTimer()
      const delayMs = Math.min(8_000, 1_500 * Math.pow(2, retryAttempt))
      retryAttempt = Math.min(retryAttempt + 1, 4)
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        if (!closed) {
          start()
        }
      }, delayMs)
    }

    const clearPendingOpen = (trackCancel = true) => {
      if (!currentPendingKey) return
      const key = currentPendingKey
      currentPendingKey = null
      const pending = this.pendingRpc.get(key)
      if (pending) {
        this.pendingRpc.delete(key)
        window.clearTimeout(pending.timer)
      }
      if (trackCancel) {
        this.markCancelledOpenReq(key)
      }
    }

    const failNonRestarting = (err: Error, sendCancel = true) => {
      if (closed) return
      closed = true
      clearRetryTimer()
      clearPendingOpen(sendCancel)
      this.activeStreamRestarters.delete(restart)
      if (currentSub) {
        const prev = currentSub
        prev.active = false
        if (prev.subId != null) {
          this.streamsBySub.delete(prev.subId)
        }
        if (sendCancel) {
          this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: prev.reqId } })
        }
      }
      options?.onError?.(err)
    }

    const start = () => {
      if (closed) return
      clearRetryTimer()
      clearPendingOpen(true)
      const reqId = this.nextRpcId++
      const idKey = String(reqId)
      const stream: StreamSub = {
        reqId,
        subId: null,
        method,
        params,
        onEvent: (events) => onEvents(events as TEvent[]),
        onResync: () => {
          if (closed) return
          if (!autoRestart) {
            failNonRestarting(new Error(`Stream resynced: ${method}`), true)
            return
          }
          restart(true)
        },
        active: true,
      }
      currentSub = stream
      currentPendingKey = idKey

      const timer = window.setTimeout(() => {
        if (this.pendingRpc.delete(idKey)) {
          if (currentPendingKey === idKey) currentPendingKey = null
          if (!closed && stream.active && currentSub === stream) {
            stream.active = false
            this.markCancelledOpenReq(idKey)
            this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: stream.reqId } })
            const err = new Error(`Stream open timeout: ${method}`)
            if (!autoRestart) {
              failNonRestarting(err, false)
            } else {
              options?.onError?.(err)
              scheduleAutoRetry()
            }
          }
        }
      }, openTimeoutMs)

      const streamParams = { credit: 4, ...params }

      this.pendingRpc.set(idKey, {
        resolve: (res) => {
          if (currentPendingKey === String(stream.reqId) || currentPendingKey === idKey) {
            currentPendingKey = null
          }
          if (closed || !stream.active || currentSub !== stream) {
            this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: stream.reqId } })
            return
          }
          const result = res as { sub?: number; snapshot?: TSnapshot } | undefined
          if (result && typeof result.sub === 'number') {
            retryAttempt = 0
            stream.subId = result.sub
            this.streamsBySub.set(result.sub, stream)
            if (result.snapshot !== undefined) {
              onSnapshot(result.snapshot)
            }
          } else if (!autoRestart) {
            failNonRestarting(new Error(`Invalid stream acknowledgement: ${method}`), true)
          } else {
            stream.active = false
            scheduleAutoRetry()
          }
        },
        reject: (err) => {
          if (currentPendingKey === String(stream.reqId) || currentPendingKey === idKey) {
            currentPendingKey = null
          }
          if (closed || !stream.active || currentSub !== stream) return
          stream.active = false
          if (!isIpcConnectingError(err)) {
            console.warn(`[prisme-concord] stream ${method} error:`, err.message)
          }
          if (!autoRestart) {
            failNonRestarting(err, false)
          } else {
            options?.onError?.(err)
            if (err.message !== 'IPC reconnected') {
              scheduleAutoRetry()
            }
          }
        },
        timer,
        method,
        params: streamParams,
        timeoutMs: openTimeoutMs,
        isCancelled: () => closed || !stream.active || currentSub !== stream,
        onRetryId: (newId) => {
          stream.reqId = newId
          if (!closed && stream.active && currentSub === stream) {
            currentPendingKey = String(newId)
          } else {
            this.markCancelledOpenReq(String(newId))
            this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id: newId } })
          }
        },
      })

      const syncErr = this.sendRawFrame({
        jsonrpc: '2.0',
        id: reqId,
        method,
        params: streamParams,
      })
      if (syncErr && syncErr.trim().length > 0) {
        this.pendingRpc.delete(idKey)
        window.clearTimeout(timer)
        if (currentPendingKey === idKey) currentPendingKey = null
        stream.active = false
        const err = parseBridgeError(syncErr)
        if (!isIpcConnectingError(err)) {
          console.warn(`[prisme-concord] stream ${method} sync send error:`, err.message)
        }
        if (!autoRestart) {
          failNonRestarting(err, false)
        } else {
          options?.onError?.(err)
          scheduleAutoRetry()
        }
      }
    }

    const restart = (sendCancel = false) => {
      if (closed) return
      clearRetryTimer()
      clearPendingOpen(sendCancel)
      if (currentSub) {
        const prev = currentSub
        prev.active = false
        if (prev.subId != null) {
          this.streamsBySub.delete(prev.subId)
        }
        if (sendCancel) {
          this.sendRawFrame({
            jsonrpc: '2.0',
            method: '$/cancel',
            params: { id: prev.reqId },
          })
        }
      }
      if (!autoRestart) {
        failNonRestarting(new Error('IPC reconnected'), false)
        return
      }
      retryAttempt = 0
      start()
    }

    this.activeStreamRestarters.add(restart)
    start()

    return () => {
      closed = true
      clearRetryTimer()
      clearPendingOpen(true)
      this.activeStreamRestarters.delete(restart)
      if (currentSub) {
        const prev = currentSub
        prev.active = false
        if (prev.subId != null) {
          this.streamsBySub.delete(prev.subId)
        }
        this.sendRawFrame({
          jsonrpc: '2.0',
          method: '$/cancel',
          params: { id: prev.reqId },
        })
      }
    }
  }

  getBridgeInfo(): BridgeInfo {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getBridgeInfo) {
      try {
        const parsed = JSON.parse(bridge.getBridgeInfo()) as Partial<BridgeInfo>
        if (
          typeof parsed.ipcGeneration === 'number' &&
          Number.isFinite(parsed.ipcGeneration) &&
          parsed.ipcGeneration > 0
        ) {
          if (parsed.ipcGeneration >= this.lastHandledGeneration) {
            this.lastHandledGeneration = parsed.ipcGeneration
            this.pendingReconnectBeforeListener = false
          }
        }
        if (typeof parsed.safeTop === 'number') {
          applySafeAreaInset('--safe-top', parsed.safeTop)
        }
        if (typeof parsed.safeBottom === 'number') {
          applySafeAreaInset('--safe-bottom', parsed.safeBottom)
        }
        return {
          platform: 'android',
          version: parsed.version || '0.3.0',
          rpcReady: parsed.rpcReady ?? true,
          vpnState: parsed.vpnState ?? 'OFF',
          vpnError: parsed.vpnError ?? null,
          activeProfileId: parsed.activeProfileId ?? null,
          ipcGeneration: parsed.ipcGeneration,
          safeTop: parsed.safeTop,
          safeBottom: parsed.safeBottom,
        }
      } catch {
        // fallback below
      }
    }
    if (this.isNative) {
      return {
        platform: 'android',
        version: '0.3.0',
        rpcReady: false,
        vpnState: this.lastVpnStatus?.state ?? 'OFF',
        vpnError: this.lastVpnStatus?.error ?? null,
        activeProfileId: this.lastVpnStatus?.activeProfileId ?? null,
      }
    }
    const vpn = this.demo.getVpnState()
    return {
      platform: 'demo',
      version: '0.3.0-demo',
      rpcReady: true,
      vpnState: vpn.state,
      vpnError: vpn.error,
      activeProfileId: vpn.activeProfileId,
    }
  }

  getVpnState(): VpnStatus {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getVpnState) {
      try {
        const parsed = JSON.parse(bridge.getVpnState()) as Partial<VpnStatus>
        const normalized: VpnStatus = {
          state: parsed.state ?? 'OFF',
          error: parsed.error ?? null,
          activeProfileId: parsed.activeProfileId ?? null,
          uptimeSec: typeof parsed.uptimeSec === 'number' ? parsed.uptimeSec : 0,
        }
        this.lastVpnStatus = normalized
        return normalized
      } catch {
        // fallback
      }
    }
    if (this.isNative) {
      return (
        this.lastVpnStatus ?? {
          state: 'OFF',
          error: null,
          activeProfileId: null,
          uptimeSec: 0,
        }
      )
    }
    return this.demo.getVpnState()
  }

  onVpnState(listener: (status: VpnStatus) => void): () => void {
    if (this.isNative) {
      this.vpnListeners.add(listener)
      if (this.hasPushedVpnState && this.lastVpnStatus) {
        listener(this.lastVpnStatus)
      }
      return () => this.vpnListeners.delete(listener)
    }
    return this.demo.onVpnState(listener)
  }

  async startVpn(): Promise<VpnStatus> {
    const bridge = window.PrismeConcordBridge
    const fallbackStatus: VpnStatus = this.lastVpnStatus ?? {
      state: 'OFF',
      error: null,
      activeProfileId: null,
      uptimeSec: 0,
    }
    if (bridge?.startVpn) {
      bridge.startVpn()
      return fallbackStatus
    }
    return this.demo.startVpn()
  }

  async stopVpn(): Promise<VpnStatus> {
    const bridge = window.PrismeConcordBridge
    const fallbackStatus: VpnStatus = this.lastVpnStatus ?? {
      state: 'OFF',
      error: null,
      activeProfileId: null,
      uptimeSec: 0,
    }
    if (bridge?.stopVpn) {
      bridge.stopVpn()
      return fallbackStatus
    }
    return this.demo.stopVpn()
  }

  async toggleVpn(): Promise<VpnStatus> {
    const bridge = window.PrismeConcordBridge
    const fallbackStatus: VpnStatus = this.lastVpnStatus ?? {
      state: 'OFF',
      error: null,
      activeProfileId: null,
      uptimeSec: 0,
    }
    if (bridge?.toggleVpn) {
      bridge.toggleVpn()
      return fallbackStatus
    }
    if (bridge?.startVpn && bridge?.stopVpn) {
      const cur = this.lastVpnStatus ?? this.getVpnState()
      if (cur.state === 'CONNECTED' || cur.state === 'STARTING') {
        bridge.stopVpn()
      } else {
        bridge.startVpn()
      }
      return cur
    }
    return this.demo.toggleVpn()
  }

  async restartVpn(): Promise<void> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.restartVpn) {
      bridge.restartVpn()
      return
    }
    if (this.isNative) {
      bridge?.stopVpn?.()
      await new Promise((r) => setTimeout(r, 350))
      bridge?.startVpn?.()
      return
    }
    await this.demo.stopVpn()
    await this.demo.startVpn()
  }

  setSystemBarStyle(isDark: boolean): void {
    window.PrismeConcordBridge?.setSystemBarStyle?.(isDark)
  }

  async readClipboardText(): Promise<string> {
    const bridge = typeof window !== 'undefined' ? window.PrismeConcordBridge : undefined
    if (typeof bridge?.readClipboardText === 'function') {
      return String(bridge.readClipboardText() ?? '')
    }
    if (this.isNative) {
      const err: ConcordCodedError = new Error('Clipboard bridge unavailable')
      err.code = 'clipboard_unavailable'
      throw err
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      const err: ConcordCodedError = new Error('Clipboard API unavailable')
      err.code = 'clipboard_unavailable'
      throw err
    }
    return await navigator.clipboard.readText()
  }

  // ---- v2 Bridge Contract (#109 / #111) ----

  private updateCachedVpnSettings(
    settings?: VpnSettings,
    fallbackPatch?: Partial<VpnSettings>
  ): void {
    if (settings) {
      const raw = settings as VpnSettings & Record<string, unknown>
      this.lastVpnSettings = {
        ...DEFAULT_VPN_SETTINGS,
        ...sanitizeVpnSettingsPatch(raw),
        tailscaleHasAuthKey: Boolean(raw.tailscaleHasAuthKey),
        aiHasApiKey: Boolean(raw.aiHasApiKey),
      }
      return
    }
    if (fallbackPatch && this.lastVpnSettings) {
      this.lastVpnSettings = {
        ...this.lastVpnSettings,
        ...fallbackPatch,
      }
    }
  }

  getVpnSettings(): VpnSettings {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getVpnSettings) {
      try {
        const parsed = JSON.parse(bridge.getVpnSettings()) as Partial<VpnSettings> &
          Record<string, unknown>
        if (isIpcConnectingPayload(parsed)) {
          return this.lastVpnSettings ? { ...this.lastVpnSettings } : { ...DEFAULT_VPN_SETTINGS }
        }
        const merged: VpnSettings = {
          ...DEFAULT_VPN_SETTINGS,
          ...sanitizeVpnSettingsPatch(parsed),
          tailscaleHasAuthKey: Boolean(parsed.tailscaleHasAuthKey),
          aiHasApiKey: Boolean(parsed.aiHasApiKey),
        }
        this.lastVpnSettings = merged
        return { ...merged }
      } catch {
        return this.lastVpnSettings ? { ...this.lastVpnSettings } : { ...DEFAULT_VPN_SETTINGS }
      }
    }
    return this.demo.getVpnSettings()
  }

  private validateAndSanitizeVpnPatch(
    partial: Partial<VpnSettings>
  ): { ok: true; safePartial: Partial<VpnSettings> } | { ok: false; error: string } {
    const baseCheck = validateVpnSettingsPatch(partial)
    if (!baseCheck.ok) {
      return { ok: false, error: baseCheck.error }
    }
    if (typeof partial.testUrl === 'string' && partial.testUrl.trim().length > 0) {
      if (!isPublicHttpUrl(partial.testUrl)) {
        return { ok: false, error: 'Delay test URL must be a valid public http:// or https:// URL.' }
      }
    }
    if (typeof partial.aiBaseUrl === 'string' && partial.aiBaseUrl.trim().length > 0) {
      const check = validateAiBaseUrl(partial.aiBaseUrl)
      if (!check.ok) return { ok: false, error: check.error || 'Invalid AI Base URL.' }
    }
    return { ok: true, safePartial: baseCheck.patch }
  }

  updateVpnSettings(
    partial: Partial<VpnSettings>
  ): { ok: boolean; settings?: VpnSettings; restartRequired?: boolean; error?: string } {
    const validated = this.validateAndSanitizeVpnPatch(partial)
    if (!validated.ok) return { ok: false, error: validated.error }
    const { safePartial } = validated

    const bridge = window.PrismeConcordBridge
    if (bridge?.updateVpnSettings) {
      try {
        const res = JSON.parse(bridge.updateVpnSettings(JSON.stringify(safePartial))) as {
          ok: boolean
          settings?: VpnSettings
          restartRequired?: boolean
          error?: string
        }
        if (res.ok) {
          this.updateCachedVpnSettings(res.settings, safePartial)
        }
        return res
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Update failed' }
      }
    }
    return this.demo.updateVpnSettings(safePartial)
  }

  async updateVpnSettingsAsync(
    partial: Partial<VpnSettings>
  ): Promise<{ ok: boolean; settings?: VpnSettings; restartRequired?: boolean; error?: string }> {
    const validated = this.validateAndSanitizeVpnPatch(partial)
    if (!validated.ok) return { ok: false, error: validated.error }
    const { safePartial } = validated

    const bridge = window.PrismeConcordBridge
    if (bridge?.updateVpnSettingsAsync) {
      try {
        const res = await this.callBridgeAsync<{
          ok?: boolean
          settings?: VpnSettings
          restartRequired?: boolean
          error?: string
        }>((reqId) => {
          bridge.updateVpnSettingsAsync!(reqId, JSON.stringify(safePartial))
        }, 190_000)
        const ok = res?.ok !== false
        if (ok) {
          this.updateCachedVpnSettings(res?.settings, safePartial)
        }
        return {
          ok,
          settings: res?.settings,
          restartRequired: res?.restartRequired,
          error: res?.error,
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Update failed' }
      }
    }
    return this.updateVpnSettings(safePartial)
  }

  async setTailscaleAuthKey(
    key: string
  ): Promise<{ ok: boolean; tailscaleHasAuthKey: boolean; error?: string }> {
    const cleanKey = key.trim()
    const bridge = window.PrismeConcordBridge
    if (bridge?.setTailscaleAuthKey) {
      try {
        const res = await this.callBridgeAsync<{
          ok?: boolean
          tailscaleHasAuthKey?: boolean
          hasAuthKey?: boolean
          error?: string
        }>((reqId) => {
          bridge.setTailscaleAuthKey!(reqId, cleanKey)
        }, 50_000)
        const ok = res.ok !== false
        const tailscaleHasAuthKey = Boolean(
          res.tailscaleHasAuthKey ?? res.hasAuthKey ?? cleanKey.length > 0
        )
        if (ok && this.lastVpnSettings) {
          this.lastVpnSettings = { ...this.lastVpnSettings, tailscaleHasAuthKey }
        }
        return {
          ok,
          tailscaleHasAuthKey,
          error: res.error,
        }
      } catch (err) {
        const currentHasKey = this.getVpnSettings().tailscaleHasAuthKey
        return {
          ok: false,
          tailscaleHasAuthKey: currentHasKey,
          error: err instanceof Error ? err.message : 'Failed to store auth key',
        }
      }
    }
    const demoRes = this.demo.setTailscaleAuthKey(cleanKey)
    return { ok: demoRes.ok, tailscaleHasAuthKey: demoRes.hasAuthKey }
  }

  async setAiApiKey(
    key: string
  ): Promise<{ ok: boolean; aiHasApiKey: boolean; error?: string }> {
    const cleanKey = key.trim()
    const bridge = window.PrismeConcordBridge
    if (bridge?.setAiApiKey) {
      try {
        const res = await this.callBridgeAsync<{
          ok?: boolean
          aiHasApiKey?: boolean
          hasApiKey?: boolean
          error?: string
        }>((reqId) => {
          bridge.setAiApiKey!(reqId, cleanKey)
        }, 15_000)
        const ok = res.ok !== false
        const aiHasApiKey = Boolean(res.aiHasApiKey ?? res.hasApiKey ?? cleanKey.length > 0)
        if (ok && this.lastVpnSettings) {
          this.lastVpnSettings = { ...this.lastVpnSettings, aiHasApiKey }
        }
        return {
          ok,
          aiHasApiKey,
          error: res.error,
        }
      } catch (err) {
        const currentHasKey = this.getVpnSettings().aiHasApiKey
        return {
          ok: false,
          aiHasApiKey: currentHasKey,
          error: err instanceof Error ? err.message : 'Failed to store AI API key',
        }
      }
    }
    return this.demo.setAiApiKey(cleanKey)
  }

  async aiCompanionChat(req: AiChatRequest): Promise<AiChatResponse> {
    if (req.baseUrl) {
      const check = validateAiBaseUrl(req.baseUrl)
      if (!check.ok) throw new Error(check.error || 'Invalid AI Base URL')
    }
    const bridge = window.PrismeConcordBridge
    if (bridge?.aiCompanionChatAsync) {
      const res = await this.callBridgeAsync<AiChatResponse & { text?: string }>((reqId) => {
        bridge.aiCompanionChatAsync!(reqId, JSON.stringify(req))
      }, 165_000)
      return {
        reply:
          typeof res?.text === 'string'
            ? res.text
            : typeof res?.reply === 'string'
              ? res.reply
              : '',
        model: res?.model,
        usage: res?.usage,
      }
    }
    return this.demo.aiCompanionChat(req)
  }

  async listAiModels(): Promise<AiModelsResult> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.listAiModelsAsync) {
      const res = await this.callBridgeAsync<{
        models?: string[]
        provider?: AiModelsResult['provider']
      }>((reqId) => {
        bridge.listAiModelsAsync!(reqId)
      }, 40_000)
      const models = Array.isArray(res?.models)
        ? res.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : []
      return {
        models,
        provider: res?.provider ?? this.getVpnSettings().aiProvider,
      }
    }
    return this.demo.listAiModels()
  }

  getProcessMemoryInfo(): ProcessMemoryInfo {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getProcessMemoryInfo) {
      try {
        return JSON.parse(bridge.getProcessMemoryInfo()) as ProcessMemoryInfo
      } catch {
        // fallback below
      }
    }
    if (this.isNative) {
      return {
        multiProcess: true,
        uiProcess: { pid: 0, totalPssKb: 0, nativePssKb: 0, dalvikPssKb: 0, graphicsPssKb: 0 },
        vpnProcess: { pid: 0, running: false, totalPssKb: 0, nativePssKb: 0, dalvikPssKb: 0, otherPssKb: 0 },
      }
    }
    return this.demo.getProcessMemoryInfo()
  }

  async getProcessMemoryInfoAsync(): Promise<ProcessMemoryInfo> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getProcessMemoryInfoAsync) {
      try {
        return await this.callBridgeAsync<ProcessMemoryInfo>((reqId) => {
          bridge.getProcessMemoryInfoAsync!(reqId)
        }, 10_000)
      } catch {
        return {
          multiProcess: true,
          uiProcess: { pid: 0, totalPssKb: 0, nativePssKb: 0, dalvikPssKb: 0, graphicsPssKb: 0 },
          vpnProcess: { pid: 0, running: false, totalPssKb: 0, nativePssKb: 0, dalvikPssKb: 0, otherPssKb: 0 },
        }
      }
    }
    return this.getProcessMemoryInfo()
  }

  // ---- v4 Bridge Contract (#157 / #159): App Meta, GitHub Update Check & Safe External Link ----

  getAppMeta(): AppMetaInfo {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getAppMeta) {
      try {
        const parsed = JSON.parse(bridge.getAppMeta()) as Partial<AppMetaInfo>
        return {
          versionName: parsed.versionName || '0.7.0',
          versionCode: typeof parsed.versionCode === 'number' ? parsed.versionCode : 19,
          githubRepo: parsed.githubRepo || '',
          githubUrl: parsed.githubUrl || '',
          releasesUrl: parsed.releasesUrl || '',
          concordCommit: parsed.concordCommit || '',
        }
      } catch {
        // fallback below
      }
    }
    return {
      versionName: '0.7.0',
      versionCode: 19,
      githubRepo: 'Prot0Type0/prisme-concord',
      githubUrl: 'https://github.com/Prot0Type0/prisme-concord',
      releasesUrl: 'https://github.com/Prot0Type0/prisme-concord/releases',
      concordCommit: 'demo',
    }
  }

  async checkForUpdatesAsync(): Promise<UpdateCheckResult> {
    const meta = this.getAppMeta()
    const bridge = window.PrismeConcordBridge
    if (bridge?.checkForUpdatesAsync) {
      try {
        return await this.callBridgeAsync<UpdateCheckResult>((reqId) => {
          bridge.checkForUpdatesAsync!(reqId)
        }, 48_000)
      } catch (err) {
        return {
          status: 'error',
          currentVersion: meta.versionName,
          repoUrl: meta.githubUrl,
          releasesUrl: meta.releasesUrl,
          error: err instanceof Error ? err.message : 'Update check failed',
        }
      }
    }
    await new Promise((r) => setTimeout(r, 260))
    return {
      status: 'up_to_date',
      currentVersion: meta.versionName,
      latestVersion: meta.versionName,
      releaseName: `v${meta.versionName}`,
      publishedAt: new Date().toISOString(),
      notes: 'Running the latest Prisme Concord build in offline browser preview mode.',
      repoUrl: meta.githubUrl,
      releasesUrl: meta.releasesUrl,
      releaseUrl: meta.releasesUrl,
      apkDownloadUrl: null,
    }
  }

  openExternalUrl(
    url: string,
    opts?: { customControlUrl?: string }
  ): { ok: boolean; kind?: ExternalUrlValidation['kind']; error?: string } {
    const savedCtrl = opts?.customControlUrl ?? this.getVpnSettings().tailscaleControlUrl
    const check = validateExternalUrl(url, savedCtrl)
    if (!check.ok || !check.normalizedUrl) {
      return { ok: false, error: check.error || 'Blocked external URL.' }
    }
    const bridge = window.PrismeConcordBridge
    if (bridge?.openExternalUrl) {
      try {
        const res = JSON.parse(bridge.openExternalUrl(check.normalizedUrl)) as {
          ok: boolean
          error?: string
        }
        return { ...res, kind: check.kind }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to open URL' }
      }
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(check.normalizedUrl, '_blank', 'noopener,noreferrer')
    }
    if (check.kind === 'tailscale-official' || check.kind === 'tailscale-custom') {
      // Simulate interactive OAuth completion in offline browser preview mode
      window.setTimeout(() => this.demo.completeDemoOAuthLogin(), 380)
    }
    return { ok: true, kind: check.kind }
  }

  exportMitmCertificate(pemText: string): { ok: boolean; path?: string; displayName?: string; error?: string } {
    const upper = pemText.toUpperCase()
    if (!upper.includes('BEGIN CERTIFICATE') || upper.includes('PRIVATE KEY')) {
      return { ok: false, error: 'Invalid public certificate PEM' }
    }
    const bridge = window.PrismeConcordBridge
    if (bridge?.exportMitmCertificate) {
      try {
        return JSON.parse(bridge.exportMitmCertificate(pemText)) as {
          ok: boolean
          path?: string
          displayName?: string
          error?: string
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Export failed' }
      }
    }
    // Browser demo download
    try {
      const blob = new Blob([pemText], { type: 'application/x-x509-ca-cert' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'prisme-concord-ca.crt'
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return { ok: true, displayName: 'prisme-concord-ca.crt' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Export failed' }
    }
  }

  exportPreferencesJson(
    jsonText: string
  ): { ok: boolean; path?: string; displayName?: string; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.exportPreferencesJson) {
      try {
        return JSON.parse(bridge.exportPreferencesJson(jsonText)) as {
          ok: boolean
          path?: string
          displayName?: string
          error?: string
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Export failed' }
      }
    }
    try {
      const blob = new Blob([jsonText], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'prisme-concord-preferences.json'
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return { ok: true, displayName: 'prisme-concord-preferences.json' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Export failed' }
    }
  }

  async pickNativePreferencesJson(): Promise<string | null> {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.pickPreferencesJson) return null
    try {
      const res = await this.callBridgeAsync<{ jsonText?: string; displayName?: string }>(
        (reqId) => {
          bridge.pickPreferencesJson!(reqId)
        },
        120_000
      )
      return typeof res?.jsonText === 'string' && res.jsonText.trim().length > 0 ? res.jsonText : null
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (/cancel/i.test(msg)) return null
      throw err
    }
  }

  openCaCertificateSettings(): { ok: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.openCaCertificateSettings) {
      try {
        return JSON.parse(bridge.openCaCertificateSettings()) as { ok: boolean; error?: string }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Unable to open settings' }
      }
    }
    return { ok: false, error: 'Available on Android devices only' }
  }

  // ---- Core, Config & Memory RPCs ----

  async getGeneralState(): Promise<GeneralState> {
    if (this.isNative) {
      return this.rpcRaw<GeneralState>('config.general', {})
    }
    return this.demo.getGeneralState()
  }

  async patchConfig(
    patch: Partial<{
      mode: TunnelMode
      ipv6: boolean
      allowLan: boolean
      unifiedDelay: boolean
      tcpConcurrent: boolean
      logLevel: LogLevel
      findProcessMode: FindProcessMode
    }>
  ): Promise<{ seq: number }> {
    if (this.isNative) {
      return this.rpcRaw<{ seq: number }>('config.patch', patch)
    }
    return this.demo.patchConfig(patch)
  }

  async getCoreStats(): Promise<CoreStats> {
    if (this.isNative) {
      return this.rpcRaw<CoreStats>('core.stats', { view: 'detail' })
    }
    return this.demo.getCoreStats()
  }

  async setPressure(level: 0 | 1 | 2 | 3): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('core.setPressure', { level })
    }
  }

  async releaseMemory(): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('core.releaseMemory', {})
    }
  }

  async getLastWarnings(): Promise<CoreWarning[]> {
    if (this.isNative) {
      const res = await this.rpcRaw<{ warnings?: CoreWarning[] }>('core.lastWarnings', {})
      return res.warnings ?? []
    }
    return this.demo.getWarnings()
  }

  // ---- DNS & GeoDB RPCs ----

  async dnsClearCache(): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('dns.clearCache', {})
      return
    }
    this.demo.clearDnsCache()
  }

  async dnsFlushFakeIp(): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('dns.flushFakeIp', {})
      return
    }
    this.demo.flushFakeIp()
  }

  async dnsQuery(name: string, qtype = 'A'): Promise<DnsQueryResult> {
    if (this.isNative) {
      return this.rpcRaw<DnsQueryResult>('dns.query', { name, qtype })
    }
    return this.demo.dnsQuery(name, qtype)
  }

  async geoUpdate(type: GeoDbType): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('geo.update', { type }, false, 120_000)
      return
    }
    await this.demo.geoUpdate(type)
  }

  // ---- Proxies & Latency RPCs ----

  async getProxyGroups(): Promise<ProxyGroups> {
    if (this.isNative) {
      return this.rpcRaw<ProxyGroups>('proxy.groups', {})
    }
    return this.demo.getProxyGroups()
  }

  async getProxyStates(names?: string[]): Promise<ProxyStates> {
    if (this.isNative) {
      return this.rpcRaw<ProxyStates>('proxy.states', names && names.length > 0 ? { names } : {})
    }
    return this.demo.getProxyStates(names)
  }

  async selectProxy(group: string, proxy: string): Promise<{ changed: boolean; seq: number }> {
    if (this.isNative) {
      return this.rpcRaw<{ changed: boolean; seq: number }>('proxy.select', { group, proxy })
    }
    return this.demo.selectProxy(group, proxy)
  }

  async testDelay(
    proxy: string,
    url?: string,
    timeoutMs = 8000,
    expected?: string | null
  ): Promise<DelayResult> {
    const cleanUrl = url?.trim() || ''
    const cleanExpected = expected?.trim() || ''
    if (this.isNative) {
      const params: Record<string, unknown> = { proxy }
      if (cleanUrl) params.url = cleanUrl
      if (timeoutMs > 0) params.timeout = timeoutMs
      if (cleanExpected) params.expected = cleanExpected
      const rpcTimeoutMs = Math.max(timeoutMs + 5_000, 15_000)
      return this.rpcRaw<DelayResult>('delay.test', params, false, rpcTimeoutMs)
    }
    return this.demo.testDelay(proxy, cleanUrl || undefined)
  }

  runDelayBatch(
    proxies: string[],
    onResult: (result: DelayResult) => void,
    onDone: () => void,
    url = '',
    timeoutMs = 8000,
    concurrency = 6,
    expected?: string | null,
    onError?: (err: Error) => void
  ): () => void {
    if (proxies.length === 0) {
      onDone()
      return () => {}
    }
    const cleanUrl = url.trim()
    const cleanExpected = expected?.trim() || ''
    if (this.isNative) {
      let finished = false
      let watchdogTimer: number | null = null
      const watchdogMs = Math.max(timeoutMs * 2, 20_000)
      const params: Record<string, unknown> = { proxies }
      if (cleanUrl) params.url = cleanUrl
      if (timeoutMs > 0) params.timeout = timeoutMs
      if (concurrency > 0) params.concurrency = concurrency
      if (cleanExpected) params.expected = cleanExpected

      const clearWatchdog = () => {
        if (watchdogTimer !== null) {
          window.clearTimeout(watchdogTimer)
          watchdogTimer = null
        }
      }

      let unsub = () => {}
      const armWatchdog = () => {
        clearWatchdog()
        if (finished) return
        watchdogTimer = window.setTimeout(() => {
          watchdogTimer = null
          if (finished) return
          finished = true
          unsub()
          onError?.(new Error('Delay batch timed out waiting for results'))
        }, watchdogMs)
      }

      unsub = this.subscribeNativeStream<Record<string, never>, DelayRunEvent>(
        'delay.run',
        params,
        () => {
          armWatchdog()
        },
        (events) => {
          if (events.length > 0 && !finished) {
            armWatchdog()
          }
          for (const ev of events) {
            if (ev.type === 'result') {
              onResult({ name: ev.name, url: ev.url, value: ev.value })
            } else if (ev.type === 'done' && !finished) {
              finished = true
              clearWatchdog()
              unsub()
              onDone()
            }
          }
        },
        {
          autoRestart: false,
          openTimeoutMs: Math.max(timeoutMs + 8_000, 20_000),
          onError: (err) => {
            if (finished) return
            finished = true
            clearWatchdog()
            onError?.(err)
          },
        }
      )
      armWatchdog()
      return () => {
        finished = true
        clearWatchdog()
        unsub()
      }
    }

    let cancelled = false
    Promise.all(
      proxies.map(async (name) => {
        const res = await this.demo.testDelay(name, cleanUrl || undefined)
        if (!cancelled) onResult(res)
      })
    )
      .then(() => {
        if (!cancelled) onDone()
      })
      .catch((err) => {
        if (!cancelled) onError?.(err instanceof Error ? err : new Error(String(err)))
      })
    return () => {
      cancelled = true
    }
  }

  // ---- Streams (Traffic, Proxies, Connections, Logs, DNS) ----

  subscribeTraffic(onSample: (sample: TrafficSample) => void): () => void {
    if (this.isNative) {
      return this.subscribeNativeStream<TrafficSample, TrafficSample>(
        'traffic.watch',
        { intervalMs: 1000, onlyProxy: false, changesOnly: false },
        (snap) => {
          if (snap) onSample(snap)
        },
        (events) => {
          const latest = events[events.length - 1]
          if (latest) onSample(latest)
        }
      )
    }
    onSample(this.demo.nextTrafficSample())
    const timer = window.setInterval(() => {
      onSample(this.demo.nextTrafficSample())
    }, 1000)
    return () => window.clearInterval(timer)
  }

  subscribeProxyGroups(onGroups: (groups: ProxyGroups) => void): () => void {
    if (this.isNative) {
      let current: ProxyGroups = { order: [], groups: [], nodes: [] }
      return this.subscribeNativeStream<ProxyGroups, ProxyDelta>(
        'proxy.watch',
        {},
        (snap) => {
          if (snap) {
            current = {
              order: Array.isArray(snap.order) ? snap.order : [],
              groups: Array.isArray(snap.groups) ? snap.groups : [],
              nodes: Array.isArray(snap.nodes) ? snap.nodes : [],
            }
            onGroups(current)
          }
        },
        (deltas) => {
          for (const d of deltas) {
            const groupMap = new Map(current.groups.map((g) => [g.name, g]))
            const nodeMap = new Map(current.nodes.map((n) => [n.name, n]))
            for (const g of d.groups ?? []) groupMap.set(g.name, g)
            for (const n of d.nodes ?? []) nodeMap.set(n.name, n)
            for (const r of d.removed ?? []) {
              groupMap.delete(r)
              nodeMap.delete(r)
            }
            current = {
              order: d.order ?? current.order,
              groups: Array.from(groupMap.values()),
              nodes: Array.from(nodeMap.values()),
            }
          }
          onGroups({ ...current })
        }
      )
    }
    onGroups(this.demo.getProxyGroups())
    return () => {}
  }

  subscribeConnections(onConnections: (conns: ConnectionInfo[]) => void): () => void {
    if (this.isNative) {
      const map = new Map<number, ConnectionInfo>()
      return this.subscribeNativeStream<{ connections: ConnectionInfo[] }, ConnectionDelta>(
        'connection.watch',
        { counters: true },
        (snap) => {
          map.clear()
          for (const c of snap?.connections ?? []) map.set(c.id, c)
          onConnections(Array.from(map.values()))
        },
        (deltas) => {
          for (const d of deltas) {
            for (const c of d.opened ?? []) map.set(c.id, c)
            for (const ctr of d.counters ?? []) {
              const existing = map.get(ctr.id)
              if (existing) {
                map.set(ctr.id, {
                  ...existing,
                  upload: ctr.upload,
                  download: ctr.download,
                })
              }
            }
            for (const id of d.closed ?? []) map.delete(id)
          }
          onConnections(Array.from(map.values()))
        }
      )
    }
    onConnections(this.demo.getConnections())
    const timer = window.setInterval(() => {
      onConnections(this.demo.getConnections())
    }, 1500)
    return () => window.clearInterval(timer)
  }

  subscribeLogs(minLevel: LogLevel, onBatch: (entries: LogEntry[]) => void): () => void {
    if (this.isNative) {
      return this.subscribeNativeStream<Record<string, never>, LogEntry>(
        'log.watch',
        { level: minLevel, ignoreLogLevel: true },
        () => {},
        (events) => {
          if (events.length > 0) onBatch(events)
        }
      )
    }
    const minSev = LOG_SEVERITY[minLevel]
    const emit = () => {
      const entry = this.demo.nextDemoLog()
      if (LOG_SEVERITY[entry.level] >= minSev) onBatch([entry])
    }
    emit()
    const timer = window.setInterval(emit, 2200)
    return () => window.clearInterval(timer)
  }

  subscribeDns(onBatch: (entries: DnsWatchEntry[]) => void): () => void {
    if (this.isNative) {
      return this.subscribeNativeStream<Record<string, never>, DnsWatchEntry>(
        'dns.watch',
        {},
        () => {},
        (events) => {
          if (events.length > 0) onBatch(events)
        }
      )
    }
    onBatch([this.demo.nextDemoDnsEntry()])
    const timer = window.setInterval(() => {
      onBatch([this.demo.nextDemoDnsEntry()])
    }, 2600)
    return () => window.clearInterval(timer)
  }

  async closeConnections(ids?: number[] | null, all = false): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('connection.close', all ? { all: true } : { ids: ids ?? [] })
      return
    }
    this.demo.closeConnections(ids, all)
  }

  async getRules(): Promise<RuleEntry[]> {
    if (this.isNative) {
      const res = await this.rpcRaw<{ rules?: RuleEntry[] }>('rule.list', {})
      return res.rules ?? []
    }
    return this.demo.getRules()
  }

  // ---- Tailscale / Concord Mesh (`mesh.*`, RPC_CONTRACT §4.9) ----

  async getMeshStatus(): Promise<MeshStatus> {
    if (this.isNative) {
      return this.rpcRaw<MeshStatus>('mesh.status', { network: 'tailscale' })
    }
    return this.demo.getMeshStatus()
  }

  subscribeMesh(onStatus: (status: MeshStatus) => void): () => void {
    if (this.isNative) {
      return this.subscribeNativeStream<MeshStatus, MeshStatus>(
        'mesh.watch',
        { network: 'tailscale' },
        (snap) => {
          if (snap) onStatus(snap)
        },
        (events) => {
          const latest = events[events.length - 1]
          if (latest) onStatus(latest)
        }
      )
    }
    return this.demo.subscribeMesh(onStatus)
  }

  async meshLogin(): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('mesh.login', { network: 'tailscale' })
      return
    }
    await this.demo.meshLogin()
  }

  async meshLogout(): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('mesh.logout', { network: 'tailscale' })
      return
    }
    await this.demo.meshLogout()
  }

  async meshPing(addr: string, timeoutMs = 3000): Promise<MeshPingResult> {
    const cleanAddr = addr.trim()
    const bounded = Math.max(500, Math.min(30_000, Math.round(timeoutMs)))
    if (this.isNative) {
      return this.rpcRaw<MeshPingResult>(
        'mesh.ping',
        { network: 'tailscale', addr: cleanAddr, timeoutMs: bounded },
        false,
        bounded + 4_000
      )
    }
    return this.demo.meshPing(cleanAddr)
  }

  // ---- MITM, Modules, Compose & Probes ----

  async getMitmModuleStatus(): Promise<MitmModuleStatus[]> {
    if (this.isNative) {
      try {
        const res = await this.rpcRaw<{ modules?: MitmModuleStatus[] }>('mitm.moduleStatus', {})
        return res.modules ?? []
      } catch {
        return []
      }
    }
    return this.demo.getModules()
  }

  async fetchMitmModule(name?: string | null): Promise<void> {
    if (this.isNative) {
      await this.rpcRaw('mitm.fetchModule', name ? { name } : {})
    }
  }

  async readMitmModule(text: string): Promise<MitmModuleView> {
    if (this.isNative) {
      return this.rpcRaw<MitmModuleView>('mitm.readModule', { text })
    }
    return this.demo.readMitmModule(text)
  }

  async getMitmCertificate(): Promise<MitmCertificateInfo | null> {
    if (this.isNative) {
      try {
        const res = await this.rpcRaw<{ certificate?: MitmCertificateInfo | null }>('mitm.certificate', {})
        return res.certificate ?? null
      } catch {
        return null
      }
    }
    return this.demo.getMitmCertificate()
  }

  async generateMitmCertificate(): Promise<MitmCertificateInfo | null> {
    if (this.isNative) {
      const res = await this.rpcRaw<{ certificate?: MitmCertificateInfo | null }>('mitm.generateCertificate', {})
      return res.certificate ?? null
    }
    return this.demo.generateMitmCertificate()
  }

  async queryMitmExchanges(text?: string, limit = 32): Promise<MitmQueryAnswer> {
    if (this.isNative) {
      return this.rpcRaw<MitmQueryAnswer>('mitm.query', {
        filter: text?.trim() ? { text: text.trim() } : {},
        limit: Math.max(1, Math.min(64, limit)),
      })
    }
    return this.demo.queryMitmExchanges(text)
  }

  async runMitmScript(name: string): Promise<MitmScriptOutput> {
    if (this.isNative) {
      const res = await this.rpcRaw<{ result: MitmScriptOutput }>('mitm.runScript', { name })
      return res.result
    }
    return this.demo.runMitmScript(name)
  }

  getDemoComposeReport(): ComposeReport {
    return this.demo.getLastCompose()
  }

  async applyComposeRecipe(
    recipeName: string,
    composePayload: Record<string, unknown>
  ): Promise<{ warnings: CoreWarning[]; compose?: ComposeReport | null }> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.applyCompose) {
      const raw = await this.callBridgeAsync<{
        warnings?: CoreWarning[]
        compose?: (Partial<ComposeReport> & { 'host-effects'?: string[] }) | null
      }>((reqId) => {
        bridge.applyCompose!(reqId, JSON.stringify(composePayload))
      }, 190_000)
      const c = raw?.compose
      return {
        warnings: raw?.warnings ?? [],
        compose: c
          ? {
              inbounds: Number(c.inbounds ?? 0),
              removed: Array.isArray(c.removed) ? c.removed : [],
              hostEffects: Array.isArray(c.hostEffects)
                ? c.hostEffects
                : Array.isArray(c['host-effects'])
                  ? c['host-effects']
                  : [],
              unresolved: Array.isArray(c.unresolved) ? c.unresolved : [],
            }
          : null,
      }
    }
    if (this.isNative) {
      return this.rpcRaw<{ warnings: CoreWarning[]; compose?: ComposeReport | null }>('config.compose', {
        compose: composePayload,
      })
    }
    return this.demo.composeOverride(recipeName)
  }

  async probeOutboundIp(
    proxy: string,
    reuse?: string | null,
    options?: { signal?: AbortSignal }
  ): Promise<OutboundIpResult> {
    const signal = options?.signal
    if (signal?.aborted) throw createAbortError()
    if (this.isNative) {
      return this.rpcRaw<OutboundIpResult>(
        'probe.outboundIp',
        {
          proxy,
          urls: [...OUTBOUND_IP_PROBE_URLS],
          timeout: 6000,
          reuse: reuse ?? null,
        },
        false,
        42_000,
        undefined,
        undefined,
        signal
      )
    }
    const res = await this.demo.probeOutboundIp(proxy)
    if (signal?.aborted) throw createAbortError()
    return res
  }

  async probeServices(
    proxy: string,
    names: string[] = [],
    options?: { signal?: AbortSignal }
  ): Promise<ServiceProbeItem[]> {
    const signal = options?.signal
    if (signal?.aborted) throw createAbortError()
    if (this.isNative) {
      const res = await this.rpcRaw<{ items?: ServiceProbeItem[] }>(
        'probe.services',
        {
          proxy,
          names,
          timeout: 10000,
        },
        false,
        30_000,
        undefined,
        undefined,
        signal
      )
      return res.items ?? []
    }
    const items = await this.demo.probeServices(proxy, names)
    if (signal?.aborted) throw createAbortError()
    return items
  }

  // ---- Profiles, Apps & Packs ----

  listProfiles(): { activeId: string | null; profiles: ProfileRecord[] } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.listProfiles) {
      try {
        const parsed = JSON.parse(bridge.listProfiles()) as
          | Array<ProfileRecord & { active?: boolean }>
          | ({ activeId?: string | null; profiles?: ProfileRecord[] } & Record<string, unknown>)
        if (isIpcConnectingPayload(parsed)) {
          return this.lastProfiles
            ? { activeId: this.lastProfiles.activeId, profiles: [...this.lastProfiles.profiles] }
            : { activeId: null, profiles: [] }
        }
        const out = Array.isArray(parsed)
          ? { activeId: parsed.find((p) => p.active)?.id ?? null, profiles: parsed }
          : { activeId: parsed.activeId ?? null, profiles: parsed.profiles ?? [] }
        this.lastProfiles = { activeId: out.activeId, profiles: [...out.profiles] }
        return out
      } catch {
        return this.lastProfiles
          ? { activeId: this.lastProfiles.activeId, profiles: [...this.lastProfiles.profiles] }
          : { activeId: null, profiles: [] }
      }
    }
    return this.demo.listProfiles()
  }

  async importProfileUrl(name: string, url: string): Promise<ProfileRecord> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.importProfileUrl) {
      const res = await this.callBridgeAsync<{ profile?: ProfileRecord } & ProfileRecord>((reqId) => {
        bridge.importProfileUrl!(reqId, name, url)
      }, 50_000)
      this.lastProfiles = null
      return res.profile ?? res
    }
    return this.demo.importProfileUrl(name, url)
  }

  importProfileYaml(
    name: string,
    yaml: string
  ): { ok: boolean; profile?: ProfileRecord; warnings?: CoreWarning[]; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.importProfileYaml) {
      try {
        const res = JSON.parse(bridge.importProfileYaml(name, yaml)) as {
          ok: boolean
          profile?: ProfileRecord
          warnings?: CoreWarning[]
          error?: string
        }
        if (res.ok) this.lastProfiles = null
        return res
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Import failed' }
      }
    }
    return this.demo.importProfileYaml(name, yaml)
  }

  async pickProfileFile(): Promise<ProfileRecord | null> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.pickProfileFile) {
      try {
        const res = await this.callBridgeAsync<{ profile?: ProfileRecord; cancelled?: boolean } | null>((reqId) => {
          bridge.pickProfileFile!(reqId)
        }, 120_000)
        if (res?.cancelled || !res?.profile) return null
        this.lastProfiles = null
        return res.profile
      } catch (err) {
        if (err instanceof Error && /cancel/i.test(err.message)) return null
        throw err
      }
    }
    return null
  }

  selectProfile(id: string): { ok: boolean; warnings?: CoreWarning[]; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.selectProfile) {
      try {
        const res = JSON.parse(bridge.selectProfile(id)) as {
          ok: boolean
          warnings?: CoreWarning[]
          error?: string
        }
        if (res.ok) this.lastProfiles = null
        return res
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Select failed' }
      }
    }
    return this.demo.selectProfile(id)
  }

  async refreshProfile(id: string): Promise<{ ok: boolean; profile?: ProfileRecord; error?: string }> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.refreshProfile) {
      try {
        const res = await this.callBridgeAsync<{ profile?: ProfileRecord }>((reqId) => {
          bridge.refreshProfile!(reqId, id)
        }, 50_000)
        this.lastProfiles = null
        return { ok: true, profile: res.profile }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Refresh failed',
        }
      }
    }
    return this.demo.refreshProfile(id)
  }

  deleteProfile(id: string): { ok: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.deleteProfile) {
      try {
        const res = JSON.parse(bridge.deleteProfile(id)) as { ok: boolean; error?: string }
        if (res.ok) this.lastProfiles = null
        return res
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' }
      }
    }
    return this.demo.deleteProfile(id)
  }

  async listInstalledApps(): Promise<InstalledAppInfo[]> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.listInstalledApps) {
      const res = await this.callBridgeAsync<{ apps?: InstalledAppInfo[] } | InstalledAppInfo[]>((reqId) => {
        bridge.listInstalledApps!(reqId)
      })
      return Array.isArray(res) ? res : (res.apps ?? [])
    }
    return this.demo.listInstalledApps()
  }

  resolveAppLabels(packages: string[]): Promise<Record<string, string>> {
    if (!Array.isArray(packages) || packages.length === 0) {
      return Promise.resolve({})
    }
    const unique: string[] = []
    const seen = new Set<string>()
    for (const raw of packages) {
      if (typeof raw !== 'string') continue
      const pkg = raw.trim()
      if (!pkg || pkg.length > 255 || !SAFE_PACKAGE_NAME_RE.test(pkg) || seen.has(pkg)) continue
      seen.add(pkg)
      unique.push(pkg)
      if (unique.length >= 64) break
    }
    if (unique.length === 0) {
      return Promise.resolve({})
    }
    const bridge = typeof window !== 'undefined' ? window.PrismeConcordBridge : undefined
    if (bridge?.resolveAppLabels) {
      try {
        const parsed = JSON.parse(bridge.resolveAppLabels(JSON.stringify(unique.slice(0, 64)))) as {
          labels?: Record<string, unknown>
        }
        const out: Record<string, string> = {}
        if (parsed?.labels && typeof parsed.labels === 'object') {
          for (const [k, v] of Object.entries(parsed.labels)) {
            if (typeof v === 'string' && v.trim()) {
              out[k] = v.trim()
            }
          }
        }
        return Promise.resolve(out)
      } catch {
        return Promise.resolve({})
      }
    }
    if (this.isNative) {
      return Promise.resolve({})
    }
    const out: Record<string, string> = {}
    for (const pkg of unique) {
      const label = DEMO_APP_LABELS[pkg]
      if (label) {
        out[pkg] = label
      }
    }
    return Promise.resolve(out)
  }

  getBypassPackages(): string[] {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getBypassPackages) {
      try {
        const parsed = JSON.parse(bridge.getBypassPackages()) as unknown
        if (isIpcConnectingPayload(parsed)) {
          return this.lastBypassPackages ? [...this.lastBypassPackages] : []
        }
        if (Array.isArray(parsed)) {
          const list = parsed.filter((p): p is string => typeof p === 'string')
          this.lastBypassPackages = [...list]
          return list
        }
        return this.lastBypassPackages ? [...this.lastBypassPackages] : []
      } catch {
        return this.lastBypassPackages ? [...this.lastBypassPackages] : []
      }
    }
    return this.demo.getBypassPackages()
  }

  setBypassPackages(packages: string[]): { ok: boolean; restartRequired?: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.setBypassPackages) {
      try {
        const res = JSON.parse(bridge.setBypassPackages(JSON.stringify(packages))) as {
          ok: boolean
          restartRequired?: boolean
          error?: string
        }
        if (res.ok) {
          this.lastBypassPackages = [...packages]
        }
        return res
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Save failed' }
      }
    }
    return this.demo.setBypassPackages(packages)
  }

  listNativePacks(): { activePackId: string | null; packs: InstalledPack[] } | null {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.listPacks) return null
    try {
      const parsed = JSON.parse(bridge.listPacks()) as {
        activePackId?: string | null
        packs?: Array<{
          id: string
          name: string
          author?: string
          accentHex?: string
          baseUrl: string
          manifest: InstalledPack['manifest']
        }>
      }
      return {
        activePackId: parsed.activePackId ?? null,
        packs: (parsed.packs ?? []).map((p) => ({
          ...p,
          source: 'native' as const,
        })),
      }
    } catch {
      return { activePackId: null, packs: [] }
    }
  }

  async pickNativePackZip(): Promise<InstalledPack | null> {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.pickPackZip) return null
    try {
      const res = await this.callBridgeAsync<{ pack?: Omit<InstalledPack, 'source'>; cancelled?: boolean }>((reqId) => {
        bridge.pickPackZip!(reqId)
      }, 120_000)
      if (res?.cancelled || !res?.pack) return null
      return { ...res.pack, source: 'native' }
    } catch (err) {
      if (err instanceof Error && /cancel/i.test(err.message)) return null
      throw err
    }
  }

  setNativeActivePack(packId: string): { ok: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.setActivePack) return { ok: true }
    try {
      return JSON.parse(bridge.setActivePack(packId)) as { ok: boolean; error?: string }
    } catch {
      return { ok: false, error: 'Failed to set active pack' }
    }
  }

  deleteNativePack(packId: string): { ok: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (!bridge?.deletePack) return { ok: true }
    try {
      return JSON.parse(bridge.deletePack(packId)) as { ok: boolean; error?: string }
    } catch {
      return { ok: false, error: 'Failed to delete pack' }
    }
  }
}

export interface DelayHistoryCarrier {
  name: string
  history?: DelayRecord[]
  extra?: UrlHealth[]
}

export interface ExtractedDelayEntry {
  value: number
  time: number
}

/**
 * Extracts latest per-node delay records ({ value, time }) from Concord `proxy.states`
 * (or any `GroupInfo`/`NodeInfo` carrying `history`/`extra`).
 * When `strictUrl` is true and `preferredUrl` is non-empty, only entries matching `preferredUrl`
 * in `extra` are returned (preventing stale cross-URL fallback when switching test endpoints).
 */
export function extractDelaysWithTimestamps(
  entries: ReadonlyArray<DelayHistoryCarrier>,
  preferredUrl?: string,
  strictUrl = false
): Record<string, ExtractedDelayEntry> {
  const out: Record<string, ExtractedDelayEntry> = {}
  const targetUrl = preferredUrl?.trim() || ''

  for (const entry of entries) {
    if (!entry?.name) continue
    let picked: DelayRecord | null = null

    if (targetUrl && Array.isArray(entry.extra)) {
      const matched = entry.extra.find(
        (item) => item?.url === targetUrl && Array.isArray(item.history) && item.history.length > 0
      )
      if (matched) {
        picked = matched.history[matched.history.length - 1] ?? null
      }
    }

    if (!picked && !(strictUrl && targetUrl) && Array.isArray(entry.history) && entry.history.length > 0) {
      picked = entry.history[entry.history.length - 1] ?? null
    }

    if (!picked && !(strictUrl && targetUrl) && Array.isArray(entry.extra)) {
      for (const item of entry.extra) {
        if (!Array.isArray(item?.history) || item.history.length === 0) continue
        const last = item.history[item.history.length - 1]
        if (last && (!picked || last.time > picked.time)) {
          picked = last
        }
      }
    }

    if (picked && typeof picked.delay === 'number' && Number.isFinite(picked.delay)) {
      out[entry.name] = {
        value: picked.delay > 0 ? picked.delay : -1,
        time: typeof picked.time === 'number' && Number.isFinite(picked.time) ? picked.time : 0,
      }
    }
  }

  return out
}

/**
 * Extracts latest per-node delay values (ms > 0, or -1 for failed/0ms records) from
 * Concord `proxy.states` (or any `GroupInfo`/`NodeInfo` carrying `history`/`extra`).
 * Prefers `extra` matching `preferredUrl` when present; otherwise falls back to `history` tail
 * unless `strictUrl` is true.
 */
export function extractDelaysFromHistory(
  entries: ReadonlyArray<DelayHistoryCarrier>,
  preferredUrl?: string,
  strictUrl = false
): Record<string, number> {
  const withTime = extractDelaysWithTimestamps(entries, preferredUrl, strictUrl)
  const out: Record<string, number> = {}
  for (const [name, rec] of Object.entries(withTime)) {
    out[name] = rec.value
  }
  return out
}

export const concordRpc = new ConcordRpcClient()
