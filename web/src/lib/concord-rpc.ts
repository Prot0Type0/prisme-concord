import { DEFAULT_VPN_SETTINGS, DemoConcordEngine, sanitizeVpnSettingsPatch } from './demo-engine'
export { sanitizeVpnSettingsPatch }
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

function isBlockedMetadataOrLinkLocalHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return true
  if (
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal') ||
    host === 'fd00:ec2::254' ||
    host === '0.0.0.0' ||
    host === '::'
  ) {
    return true
  }
  if (/^169\.254\./.test(host) || /^198\.1[89]\./.test(host)) {
    return true
  }
  // WHATWG URL normalizes IPv4-mapped IPv6 to hex (e.g. [::ffff:169.254.169.254] -> ::ffff:a9fe:a9fe)
  if (
    /^::ffff:a9fe:[0-9a-f]{1,4}$/.test(host) ||
    /^::ffff:0:a9fe:[0-9a-f]{1,4}$/.test(host) ||
    /^::a9fe:[0-9a-f]{1,4}$/.test(host) ||
    /^64:ff9b::a9fe:[0-9a-f]{1,4}$/.test(host) ||
    /^::ffff:169\.254\./.test(host) ||
    /^::ffff:c61[23]:[0-9a-f]{1,4}$/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return true
  }
  return false
}

export function validateAiBaseUrl(rawUrl: string): { ok: boolean; error?: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { ok: true }
  if (trimmed.includes('@')) {
    return { ok: false, error: 'AI Base URL must not contain credentials.' }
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
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (isBlockedMetadataOrLinkLocalHost(host)) {
    return { ok: false, error: 'Metadata or link-local IP endpoints are blocked.' }
  }
  if (parsed.protocol === 'https:') {
    return { ok: true }
  }
  if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    return { ok: true }
  }
  return {
    ok: false,
    error: 'AI Base URL must use https:// (only http://127.0.0.1 or http://localhost allowed locally).',
  }
}

function parseBridgeError(raw: string): Error {
  try {
    const parsed = JSON.parse(raw) as { error?: string; message?: string }
    return new Error(parsed.error || parsed.message || raw)
  } catch {
    return new Error(raw)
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
  private lastVpnStatus: VpnStatus | null = null
  private hasPushedVpnState = false
  private lastHandledGeneration = 0
  private pendingReconnectBeforeListener = false
  private helloPromise: Promise<void> | null = null
  private initializedWindowHooks = false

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
          if (!pending) return
          this.pendingRpc.delete(idKey)
          window.clearTimeout(pending.timer)
          if (msg.error && typeof msg.error === 'object') {
            const errObj = msg.error as { message?: string; data?: { state?: string; kind?: string } }
            if (errObj.data?.state === 'hello_required' && !pending.retriedHello) {
              if (pending.isCancelled?.()) {
                pending.reject(new Error('Request cancelled'))
                return
              }
              this.ensureHello()
                .then(() => {
                  if (pending.isCancelled?.()) {
                    throw new Error('Request cancelled')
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
            pending.reject(new Error(errObj.message || 'Concord RPC error'))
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
      if (typeof document === 'undefined') return
      const root = document.documentElement
      if (Number.isFinite(topPx) && topPx >= 0) {
        root.style.setProperty('--safe-top', `${Math.round(topPx)}px`)
      }
      if (Number.isFinite(bottomPx) && bottomPx >= 0) {
        root.style.setProperty('--safe-bottom', `${Math.round(bottomPx)}px`)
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
        client: { name: 'prisme-concord', version: '0.2.10' },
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
    isCancelled?: () => boolean
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const bridge = window.PrismeConcordBridge
      if (!bridge?.sendRpc) {
        reject(new Error('Native bridge unavailable'))
        return
      }
      if (isCancelled?.()) {
        reject(new Error('Request cancelled'))
        return
      }
      const id = this.nextRpcId++
      onRetryId?.(id)
      const idKey = String(id)
      const timer = window.setTimeout(() => {
        if (this.pendingRpc.delete(idKey)) {
          this.sendRawFrame({ jsonrpc: '2.0', method: '$/cancel', params: { id } })
          reject(new Error(`RPC timeout: ${method}`))
        }
      }, timeoutMs)
      this.pendingRpc.set(idKey, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        method,
        params,
        timeoutMs,
        retriedHello,
        onRetryId,
        isCancelled,
      })
      const syncErr = bridge.sendRpc(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method,
          params: params ?? {},
        })
      )
      if (syncErr && syncErr.trim().length > 0) {
        this.pendingRpc.delete(idKey)
        window.clearTimeout(timer)
        reject(parseBridgeError(syncErr))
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

    const clearPendingOpen = () => {
      if (!currentPendingKey) return
      const pending = this.pendingRpc.get(currentPendingKey)
      if (pending) {
        this.pendingRpc.delete(currentPendingKey)
        window.clearTimeout(pending.timer)
      }
      currentPendingKey = null
    }

    const failNonRestarting = (err: Error, sendCancel = true) => {
      if (closed) return
      closed = true
      clearRetryTimer()
      clearPendingOpen()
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
      clearPendingOpen()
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
          console.warn(`[prisme-concord] stream ${method} error:`, err.message)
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
        console.warn(`[prisme-concord] stream ${method} sync send error:`, err.message)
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
      clearPendingOpen()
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
      clearPendingOpen()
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
          parsed.ipcGeneration > this.lastHandledGeneration
        ) {
          this.lastHandledGeneration = parsed.ipcGeneration
        }
        if (typeof parsed.safeTop === 'number') {
          document.documentElement.style.setProperty('--safe-top', `${Math.round(parsed.safeTop)}px`)
        }
        if (typeof parsed.safeBottom === 'number') {
          document.documentElement.style.setProperty('--safe-bottom', `${Math.round(parsed.safeBottom)}px`)
        }
        return {
          platform: 'android',
          version: parsed.version || '0.2.10',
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
        version: '0.2.10',
        rpcReady: false,
        vpnState: this.lastVpnStatus?.state ?? 'OFF',
        vpnError: this.lastVpnStatus?.error ?? null,
        activeProfileId: this.lastVpnStatus?.activeProfileId ?? null,
      }
    }
    const vpn = this.demo.getVpnState()
    return {
      platform: 'demo',
      version: '0.2.10-demo',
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

  // ---- v2 Bridge Contract (#109 / #111) ----

  getVpnSettings(): VpnSettings {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getVpnSettings) {
      try {
        const parsed = JSON.parse(bridge.getVpnSettings()) as Partial<VpnSettings>
        return {
          ...DEFAULT_VPN_SETTINGS,
          ...sanitizeVpnSettingsPatch(parsed),
          tailscaleHasAuthKey: Boolean(parsed.tailscaleHasAuthKey),
          aiHasApiKey: Boolean(parsed.aiHasApiKey),
        }
      } catch {
        return { ...DEFAULT_VPN_SETTINGS }
      }
    }
    return this.demo.getVpnSettings()
  }

  private validateAndSanitizeVpnPatch(
    partial: Partial<VpnSettings>
  ): { ok: true; safePartial: Partial<VpnSettings> } | { ok: false; error: string } {
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
      return { ok: false, error: 'Invalid settings patch.' }
    }
    if (
      typeof partial.tailscaleDialerProxy === 'string' &&
      partial.tailscaleDialerProxy.trim().toUpperCase() === 'TAILSCALE'
    ) {
      return { ok: false, error: 'TAILSCALE cannot be used as its own dialer proxy.' }
    }
    if (typeof partial.tailscaleHostname === 'string' && partial.tailscaleHostname.trim().length > 63) {
      return { ok: false, error: 'Tailscale hostname must be 63 characters or fewer.' }
    }
    if (typeof partial.tailscaleControlUrl === 'string' && partial.tailscaleControlUrl.trim().length > 0) {
      const ctrl = partial.tailscaleControlUrl.trim()
      if (ctrl.includes('@')) {
        return { ok: false, error: 'Control URL must not contain credentials.' }
      }
      try {
        const u = new URL(ctrl)
        if (u.protocol !== 'https:' || u.username || u.password) {
          return { ok: false, error: 'Custom control URL must use https:// without userinfo.' }
        }
      } catch {
        return { ok: false, error: 'Invalid custom control URL.' }
      }
    }
    if (typeof partial.aiSystemPrompt === 'string' && partial.aiSystemPrompt.length > 800) {
      return { ok: false, error: 'AI system prompt must be 800 characters or fewer.' }
    }
    if (typeof partial.aiBaseUrl === 'string' && partial.aiBaseUrl.trim().length > 0) {
      const check = validateAiBaseUrl(partial.aiBaseUrl)
      if (!check.ok) return { ok: false, error: check.error || 'Invalid AI Base URL.' }
    }
    return { ok: true, safePartial: sanitizeVpnSettingsPatch(partial) }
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
        return JSON.parse(bridge.updateVpnSettings(JSON.stringify(safePartial))) as {
          ok: boolean
          settings?: VpnSettings
          restartRequired?: boolean
          error?: string
        }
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
        return {
          ok: res?.ok !== false,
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
        return {
          ok: res.ok !== false,
          tailscaleHasAuthKey: Boolean(res.tailscaleHasAuthKey ?? res.hasAuthKey ?? cleanKey.length > 0),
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
        return {
          ok: res.ok !== false,
          aiHasApiKey: Boolean(res.aiHasApiKey ?? res.hasApiKey ?? cleanKey.length > 0),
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
          versionName: parsed.versionName || '0.2.10',
          versionCode: typeof parsed.versionCode === 'number' ? parsed.versionCode : 11,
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
      versionName: '0.2.10',
      versionCode: 11,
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
      const params: Record<string, unknown> = { proxies }
      if (cleanUrl) params.url = cleanUrl
      if (timeoutMs > 0) params.timeout = timeoutMs
      if (concurrency > 0) params.concurrency = concurrency
      if (cleanExpected) params.expected = cleanExpected
      const unsub = this.subscribeNativeStream<Record<string, never>, DelayRunEvent>(
        'delay.run',
        params,
        () => {},
        (events) => {
          for (const ev of events) {
            if (ev.type === 'result') {
              onResult({ name: ev.name, url: ev.url, value: ev.value })
            } else if (ev.type === 'done' && !finished) {
              finished = true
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
            onError?.(err)
          },
        }
      )
      return () => {
        finished = true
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

  async probeOutboundIp(proxy: string, reuse?: string | null): Promise<OutboundIpResult> {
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
        42_000
      )
    }
    return this.demo.probeOutboundIp(proxy)
  }

  async probeServices(proxy: string, names: string[] = []): Promise<ServiceProbeItem[]> {
    if (this.isNative) {
      const res = await this.rpcRaw<{ items?: ServiceProbeItem[] }>(
        'probe.services',
        {
          proxy,
          names,
          timeout: 10000,
        },
        false,
        30_000
      )
      return res.items ?? []
    }
    return this.demo.probeServices(proxy, names)
  }

  // ---- Profiles, Apps & Packs ----

  listProfiles(): { activeId: string | null; profiles: ProfileRecord[] } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.listProfiles) {
      try {
        const parsed = JSON.parse(bridge.listProfiles()) as
          | Array<ProfileRecord & { active?: boolean }>
          | { activeId?: string | null; profiles?: ProfileRecord[] }
        if (Array.isArray(parsed)) {
          const active = parsed.find((p) => p.active)?.id ?? null
          return { activeId: active, profiles: parsed }
        }
        return {
          activeId: parsed.activeId ?? null,
          profiles: parsed.profiles ?? [],
        }
      } catch {
        return { activeId: null, profiles: [] }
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
        return JSON.parse(bridge.importProfileYaml(name, yaml)) as {
          ok: boolean
          profile?: ProfileRecord
          warnings?: CoreWarning[]
          error?: string
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Import failed' }
      }
    }
    return this.demo.importProfileYaml(name, yaml)
  }

  async pickProfileFile(): Promise<ProfileRecord | null> {
    const bridge = window.PrismeConcordBridge
    if (bridge?.pickProfileFile) {
      const res = await this.callBridgeAsync<{ profile?: ProfileRecord } | null>((reqId) => {
        bridge.pickProfileFile!(reqId)
      }, 120_000)
      return res?.profile ?? null
    }
    return null
  }

  selectProfile(id: string): { ok: boolean; warnings?: CoreWarning[]; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.selectProfile) {
      try {
        return JSON.parse(bridge.selectProfile(id)) as { ok: boolean; warnings?: CoreWarning[]; error?: string }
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
        return JSON.parse(bridge.deleteProfile(id)) as { ok: boolean; error?: string }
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

  getBypassPackages(): string[] {
    const bridge = window.PrismeConcordBridge
    if (bridge?.getBypassPackages) {
      try {
        const parsed = JSON.parse(bridge.getBypassPackages()) as string[]
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }
    return this.demo.getBypassPackages()
  }

  setBypassPackages(packages: string[]): { ok: boolean; restartRequired?: boolean; error?: string } {
    const bridge = window.PrismeConcordBridge
    if (bridge?.setBypassPackages) {
      try {
        return JSON.parse(bridge.setBypassPackages(JSON.stringify(packages))) as {
          ok: boolean
          restartRequired?: boolean
          error?: string
        }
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
    const res = await this.callBridgeAsync<{ pack?: Omit<InstalledPack, 'source'> }>((reqId) => {
      bridge.pickPackZip!(reqId)
    }, 120_000)
    if (!res?.pack) return null
    return { ...res.pack, source: 'native' }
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
