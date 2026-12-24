import type {
  AiChatRequest,
  AiChatResponse,
  AiModelsResult,
  ComposeReport,
  ConnectionInfo,
  CoreStats,
  CoreWarning,
  DelayResult,
  DnsQueryResult,
  DnsWatchEntry,
  GeneralState,
  GeoDbType,
  InstalledAppInfo,
  LogEntry,
  LogLevel,
  MeshPingResult,
  MeshStatus,
  MitmCertificateInfo,
  MitmExchangeSummary,
  MitmModuleStatus,
  MitmModuleView,
  MitmQueryAnswer,
  MitmScriptOutput,
  OutboundIpResult,
  ProcessMemoryInfo,
  ProfileRecord,
  ProxyGroups,
  ProxyState,
  ProxyStates,
  RuleEntry,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  VpnSettings,
  VpnStatus,
} from './types'

const DEMO_STORAGE_PROFILES = 'prisme-demo-profiles-v1'
const DEMO_STORAGE_BYPASS = 'prisme-demo-bypass-v1'
const DEMO_STORAGE_ACTIVE = 'prisme-demo-active-profile-v1'
const DEMO_STORAGE_SETTINGS = 'prisme-demo-vpn-settings-v1'

export const DEFAULT_VPN_SETTINGS: VpnSettings = {
  bypassMode: 'blacklist',
  mtu: 1500,
  ipv6: false,
  bypassLan: true,
  tunDns: '172.19.0.2',
  autoConnect: false,
  testUrl: 'https://www.gstatic.com/generate_204',
  testTimeoutMs: 8000,
  testConcurrency: 6,
  logLevel: 'info',
  findProcessMode: 'strict',
  unifiedDelay: true,
  tcpConcurrent: true,
  allowLan: false,
  mixedPort: 0,
  backgroundMemoryTrim: true,
  showNotificationSpeed: true,
  tailscaleEnabled: false,
  tailscaleHostname: '',
  tailscaleControlUrl: '',
  tailscaleAcceptRoutes: false,
  tailscaleExitNode: '',
  tailscaleExitNodeAllowLan: false,
  tailscaleEphemeral: false,
  tailscaleDialerProxy: '',
  tailscaleHasAuthKey: false,
  aiEnabled: true,
  aiProvider: 'openai',
  aiBaseUrl: '',
  aiModel: '',
  aiSystemPrompt: '',
  aiHasApiKey: false,
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warning', 'error', 'silent'])
const VALID_FIND_PROCESS_MODES = new Set<VpnSettings['findProcessMode']>(['always', 'strict', 'off'])
const VALID_AI_PROVIDERS = new Set<VpnSettings['aiProvider']>(['openai', 'gemini', 'deepseek'])

/**
 * Strictly validates and strips untyped/secret fields from a partial VpnSettings payload
 * (used by preferences import, demo localStorage recovery, and updateVpnSettings).
 */
export function sanitizeVpnSettingsPatch(raw: unknown): Partial<VpnSettings> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: Partial<VpnSettings> = {}

  if (src.bypassMode === 'blacklist' || src.bypassMode === 'whitelist') {
    out.bypassMode = src.bypassMode
  }
  if (typeof src.mtu === 'number' && Number.isFinite(src.mtu)) {
    out.mtu = Math.max(1280, Math.min(9000, Math.round(src.mtu)))
  }
  if (typeof src.ipv6 === 'boolean') out.ipv6 = src.ipv6
  if (typeof src.bypassLan === 'boolean') out.bypassLan = src.bypassLan
  if (typeof src.tunDns === 'string') out.tunDns = src.tunDns.trim().slice(0, 64)
  if (typeof src.autoConnect === 'boolean') out.autoConnect = src.autoConnect
  if (typeof src.testUrl === 'string') out.testUrl = src.testUrl.trim().slice(0, 512)
  if (typeof src.testTimeoutMs === 'number' && Number.isFinite(src.testTimeoutMs)) {
    out.testTimeoutMs = Math.max(1000, Math.min(30_000, Math.round(src.testTimeoutMs)))
  }
  if (typeof src.testConcurrency === 'number' && Number.isFinite(src.testConcurrency)) {
    out.testConcurrency = Math.max(1, Math.min(32, Math.round(src.testConcurrency)))
  }
  if (typeof src.logLevel === 'string' && VALID_LOG_LEVELS.has(src.logLevel as LogLevel)) {
    out.logLevel = src.logLevel as LogLevel
  }
  if (
    typeof src.findProcessMode === 'string' &&
    VALID_FIND_PROCESS_MODES.has(src.findProcessMode as VpnSettings['findProcessMode'])
  ) {
    out.findProcessMode = src.findProcessMode as VpnSettings['findProcessMode']
  }
  if (typeof src.unifiedDelay === 'boolean') out.unifiedDelay = src.unifiedDelay
  if (typeof src.tcpConcurrent === 'boolean') out.tcpConcurrent = src.tcpConcurrent
  if (typeof src.allowLan === 'boolean') out.allowLan = src.allowLan
  if (typeof src.mixedPort === 'number' && Number.isFinite(src.mixedPort)) {
    const port = Math.round(src.mixedPort)
    if (port === 0 || (port >= 1024 && port <= 65535)) {
      out.mixedPort = port
    }
  }
  if (typeof src.backgroundMemoryTrim === 'boolean') {
    out.backgroundMemoryTrim = src.backgroundMemoryTrim
  }
  if (typeof src.showNotificationSpeed === 'boolean') {
    out.showNotificationSpeed = src.showNotificationSpeed
  }
  if (typeof src.tailscaleEnabled === 'boolean') out.tailscaleEnabled = src.tailscaleEnabled
  if (typeof src.tailscaleHostname === 'string') {
    out.tailscaleHostname = src.tailscaleHostname.trim().slice(0, 63)
  }
  if (typeof src.tailscaleControlUrl === 'string') {
    out.tailscaleControlUrl = src.tailscaleControlUrl.trim().slice(0, 512)
  }
  if (typeof src.tailscaleAcceptRoutes === 'boolean') {
    out.tailscaleAcceptRoutes = src.tailscaleAcceptRoutes
  }
  if (typeof src.tailscaleExitNode === 'string') {
    out.tailscaleExitNode = src.tailscaleExitNode.trim().slice(0, 128)
  }
  if (typeof src.tailscaleExitNodeAllowLan === 'boolean') {
    out.tailscaleExitNodeAllowLan = src.tailscaleExitNodeAllowLan
  }
  if (typeof src.tailscaleEphemeral === 'boolean') out.tailscaleEphemeral = src.tailscaleEphemeral
  if (typeof src.tailscaleDialerProxy === 'string') {
    out.tailscaleDialerProxy = src.tailscaleDialerProxy.trim().slice(0, 128)
  }
  if (typeof src.aiEnabled === 'boolean') out.aiEnabled = src.aiEnabled
  if (
    typeof src.aiProvider === 'string' &&
    VALID_AI_PROVIDERS.has(src.aiProvider as VpnSettings['aiProvider'])
  ) {
    out.aiProvider = src.aiProvider as VpnSettings['aiProvider']
  }
  if (typeof src.aiBaseUrl === 'string') out.aiBaseUrl = src.aiBaseUrl.trim().slice(0, 512)
  if (typeof src.aiModel === 'string') out.aiModel = src.aiModel.trim().slice(0, 128)
  if (typeof src.aiSystemPrompt === 'string') {
    out.aiSystemPrompt = src.aiSystemPrompt.slice(0, 800)
  }

  return out
}

/**
 * Validates and sanitizes an explicit user/RPC VpnSettings update patch.
 * Unlike `sanitizeVpnSettingsPatch` (which silently strips corrupted fields when recovering
 * persisted JSON), this rejects invalid `mixedPort` values (outside 0 or 1024..65535),
 * invalid Tailscale/AI fields, and empty patches so callers never receive a false-positive save.
 */
export function validateVpnSettingsPatch(
  raw: unknown
): { ok: true; patch: Partial<VpnSettings> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid settings patch.' }
  }
  const src = raw as Record<string, unknown>

  if (Object.prototype.hasOwnProperty.call(src, 'mixedPort') && src.mixedPort !== undefined) {
    if (typeof src.mixedPort !== 'number' || !Number.isFinite(src.mixedPort)) {
      return { ok: false, error: 'Mixed port must be 0 or between 1024 and 65535.' }
    }
    const port = Math.round(src.mixedPort)
    if (port !== 0 && (port < 1024 || port > 65535)) {
      return { ok: false, error: 'Mixed port must be 0 or between 1024 and 65535.' }
    }
  }

  if (
    typeof src.tailscaleDialerProxy === 'string' &&
    src.tailscaleDialerProxy.trim().toUpperCase() === 'TAILSCALE'
  ) {
    return { ok: false, error: 'TAILSCALE cannot be used as its own dialer proxy.' }
  }
  if (typeof src.tailscaleHostname === 'string' && src.tailscaleHostname.trim().length > 63) {
    return { ok: false, error: 'Tailscale hostname must be 63 characters or fewer.' }
  }
  if (typeof src.tailscaleControlUrl === 'string' && src.tailscaleControlUrl.trim().length > 0) {
    const ctrl = src.tailscaleControlUrl.trim()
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
  if (typeof src.aiSystemPrompt === 'string' && src.aiSystemPrompt.length > 800) {
    return { ok: false, error: 'AI system prompt must be 800 characters or fewer.' }
  }

  const sanitized = sanitizeVpnSettingsPatch(src)
  if (Object.keys(sanitized).length === 0) {
    return { ok: false, error: 'Settings patch contains no valid fields.' }
  }
  return { ok: true, patch: sanitized }
}

const INITIAL_PROFILES: ProfileRecord[] = [
  {
    id: 'demo-global',
    name: 'Concord Reference Mesh',
    sourceUrl: 'https://example.com/profiles/concord-reference.yaml',
    updatedAt: Date.now() - 1000 * 60 * 35,
    sizeBytes: 42860,
    nodeCount: 52,
  },
  {
    id: 'demo-minimal',
    name: 'Minimal Direct + LAN',
    sourceUrl: null,
    updatedAt: Date.now() - 1000 * 60 * 60 * 14,
    sizeBytes: 3120,
    nodeCount: 2,
  },
]

interface DemoNodeSpec {
  name: string
  type: string
  provider: string
  latency: number
}

const DEMO_REGIONAL_NODES: DemoNodeSpec[] = [
  // Hong Kong (10)
  { name: 'HK-Central-01 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 21 },
  { name: 'HK-Central-02 · Hysteria2', type: 'Hysteria2', provider: 'CorePool', latency: 18 },
  { name: 'HK-Kowloon-03 · AnyTLS', type: 'AnyTLS', provider: 'CorePool', latency: 24 },
  { name: 'HK-Kowloon-04 · TUIC v5', type: 'TUIC', provider: 'CorePool', latency: 27 },
  { name: 'HK-TsuenWan-05 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 23 },
  { name: 'HK-TsuenWan-06 · WireGuard', type: 'WireGuard', provider: 'CorePool', latency: 31 },
  { name: 'HK-Shatin-07 · ShadowTLS', type: 'ShadowTLS', provider: 'CorePool', latency: 29 },
  { name: 'HK-Shatin-08 · Hysteria2', type: 'Hysteria2', provider: 'CorePool', latency: 22 },
  { name: 'HK-Edge-09 · Trojan', type: 'Trojan', provider: 'EdgePool', latency: 36 },
  { name: 'HK-Edge-10 · VLESS', type: 'VLESS', provider: 'EdgePool', latency: -1 },
  // Japan (10)
  { name: 'JP-Tokyo-01 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 39 },
  { name: 'JP-Tokyo-02 · Hysteria2', type: 'Hysteria2', provider: 'CorePool', latency: 34 },
  { name: 'JP-Tokyo-03 · AnyTLS', type: 'AnyTLS', provider: 'CorePool', latency: 41 },
  { name: 'JP-Tokyo-04 · TUIC v5', type: 'TUIC', provider: 'CorePool', latency: 44 },
  { name: 'JP-Tokyo-05 · WireGuard', type: 'WireGuard', provider: 'CorePool', latency: 47 },
  { name: 'JP-Osaka-01 · AnyTLS', type: 'AnyTLS', provider: 'CorePool', latency: 45 },
  { name: 'JP-Osaka-02 · WireGuard', type: 'WireGuard', provider: 'CorePool', latency: 49 },
  { name: 'JP-Osaka-03 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 42 },
  { name: 'JP-Saitama-01 · Hysteria2', type: 'Hysteria2', provider: 'EdgePool', latency: 53 },
  { name: 'JP-Saitama-02 · ShadowTLS', type: 'ShadowTLS', provider: 'EdgePool', latency: 58 },
  // Singapore (8)
  { name: 'SG-Marina-01 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 62 },
  { name: 'SG-Marina-02 · TUIC v5', type: 'TUIC', provider: 'CorePool', latency: 66 },
  { name: 'SG-Jurong-03 · Hysteria2', type: 'Hysteria2', provider: 'CorePool', latency: 59 },
  { name: 'SG-Jurong-04 · AnyTLS', type: 'AnyTLS', provider: 'CorePool', latency: 68 },
  { name: 'SG-Changi-05 · WireGuard', type: 'WireGuard', provider: 'CorePool', latency: 73 },
  { name: 'SG-Changi-06 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 64 },
  { name: 'SG-Edge-07 · ShadowTLS', type: 'ShadowTLS', provider: 'EdgePool', latency: 78 },
  { name: 'SG-Edge-08 · NaiveProxy', type: 'Naive', provider: 'EdgePool', latency: 82 },
  // Taiwan (6)
  { name: 'TW-Taipei-01 · VLESS-REALITY', type: 'VLESS', provider: 'CorePool', latency: 36 },
  { name: 'TW-Taipei-02 · AnyTLS', type: 'AnyTLS', provider: 'CorePool', latency: 40 },
  { name: 'TW-Taipei-03 · Hysteria2', type: 'Hysteria2', provider: 'CorePool', latency: 33 },
  { name: 'TW-Taichung-04 · TUIC v5', type: 'TUIC', provider: 'CorePool', latency: 43 },
  { name: 'TW-Kaohsiung-05 · WireGuard', type: 'WireGuard', provider: 'EdgePool', latency: 48 },
  { name: 'TW-Edge-06 · Trojan', type: 'Trojan', provider: 'EdgePool', latency: 51 },
  // Korea (4)
  { name: 'KR-Seoul-01 · ShadowTLS', type: 'ShadowTLS', provider: 'EdgePool', latency: 54 },
  { name: 'KR-Seoul-02 · Hysteria2', type: 'Hysteria2', provider: 'EdgePool', latency: 49 },
  { name: 'KR-Seoul-03 · VLESS-REALITY', type: 'VLESS', provider: 'EdgePool', latency: 57 },
  { name: 'KR-Busan-04 · AnyTLS', type: 'AnyTLS', provider: 'EdgePool', latency: 63 },
  // United States (8)
  { name: 'US-SanJose-01 · NaiveProxy', type: 'Naive', provider: 'EdgePool', latency: 128 },
  { name: 'US-SanJose-02 · VLESS-REALITY', type: 'VLESS', provider: 'EdgePool', latency: 122 },
  { name: 'US-LosAngeles-01 · VLESS-REALITY', type: 'VLESS', provider: 'EdgePool', latency: 119 },
  { name: 'US-LosAngeles-02 · Hysteria2', type: 'Hysteria2', provider: 'EdgePool', latency: 114 },
  { name: 'US-Seattle-01 · TUIC v5', type: 'TUIC', provider: 'EdgePool', latency: 136 },
  { name: 'US-Dallas-01 · WireGuard', type: 'WireGuard', provider: 'EdgePool', latency: 152 },
  { name: 'US-NewYork-01 · AnyTLS', type: 'AnyTLS', provider: 'EdgePool', latency: 166 },
  { name: 'US-Miami-01 · VLESS', type: 'VLESS', provider: 'EdgePool', latency: -1 },
  // Europe (6)
  { name: 'EU-Frankfurt-01 · WireGuard', type: 'WireGuard', provider: 'EdgePool', latency: 164 },
  { name: 'EU-Frankfurt-02 · VLESS-REALITY', type: 'VLESS', provider: 'EdgePool', latency: 158 },
  { name: 'EU-Zurich-01 · ShadowTLS', type: 'ShadowTLS', provider: 'EdgePool', latency: 172 },
  { name: 'EU-London-01 · AnyTLS', type: 'AnyTLS', provider: 'EdgePool', latency: 179 },
  { name: 'EU-Paris-01 · Hysteria2', type: 'Hysteria2', provider: 'EdgePool', latency: 184 },
  { name: 'EU-Amsterdam-01 · VLESS', type: 'VLESS', provider: 'EdgePool', latency: -1 },
]

const INITIAL_GROUPS: ProxyGroups = {
  order: ['GLOBAL', 'Proxy', 'Auto Select', 'Streaming', 'Fallback'],
  groups: [
    {
      name: 'GLOBAL',
      type: 'Selector',
      now: 'Proxy',
      all: [
        'Proxy',
        'Auto Select',
        'HK-Central-02 · Hysteria2',
        'JP-Tokyo-01 · VLESS-REALITY',
        'SG-Marina-01 · VLESS-REALITY',
        'EU-Frankfurt-01 · WireGuard',
        'DIRECT',
      ],
      testUrl: 'https://www.gstatic.com/generate_204',
      hidden: false,
      icon: '',
      emptyFallback: 'DIRECT',
    },
    {
      name: 'Proxy',
      type: 'Selector',
      now: 'JP-Tokyo-01 · VLESS-REALITY',
      all: ['Auto Select', ...DEMO_REGIONAL_NODES.map((n) => n.name), 'DIRECT'],
      testUrl: 'https://www.gstatic.com/generate_204',
      hidden: false,
      icon: '',
      emptyFallback: 'DIRECT',
    },
    {
      name: 'Auto Select',
      type: 'URLTest',
      now: 'HK-Central-02 · Hysteria2',
      all: [
        'HK-Central-01 · VLESS-REALITY',
        'HK-Central-02 · Hysteria2',
        'JP-Tokyo-01 · VLESS-REALITY',
        'JP-Tokyo-02 · Hysteria2',
        'SG-Marina-01 · VLESS-REALITY',
        'TW-Taipei-01 · VLESS-REALITY',
      ],
      testUrl: 'https://www.gstatic.com/generate_204',
      hidden: false,
      icon: '',
      emptyFallback: 'DIRECT',
    },
    {
      name: 'Streaming',
      type: 'Selector',
      now: 'SG-Marina-01 · VLESS-REALITY',
      all: [
        'HK-Central-01 · VLESS-REALITY',
        'JP-Tokyo-01 · VLESS-REALITY',
        'JP-Osaka-01 · AnyTLS',
        'SG-Marina-01 · VLESS-REALITY',
        'TW-Taipei-01 · VLESS-REALITY',
        'US-SanJose-01 · NaiveProxy',
        'US-LosAngeles-01 · VLESS-REALITY',
      ],
      testUrl: 'https://www.gstatic.com/generate_204',
      hidden: false,
      icon: '',
      emptyFallback: 'Proxy',
    },
    {
      name: 'Fallback',
      type: 'Fallback',
      now: 'EU-Zurich-01 · ShadowTLS',
      all: [
        'EU-Frankfurt-01 · WireGuard',
        'EU-Zurich-01 · ShadowTLS',
        'EU-London-01 · AnyTLS',
        'US-Seattle-01 · TUIC v5',
        'DIRECT',
      ],
      testUrl: 'https://www.gstatic.com/generate_204',
      hidden: false,
      icon: '',
      emptyFallback: 'DIRECT',
    },
  ],
  nodes: [
    ...DEMO_REGIONAL_NODES.map(({ name, type, provider }) => ({ name, type, provider })),
    { name: 'DIRECT', type: 'Direct', provider: null },
    { name: 'REJECT', type: 'Reject', provider: null },
  ],
}

const DEMO_BASE_LATENCY: Record<string, number> = {
  ...Object.fromEntries(DEMO_REGIONAL_NODES.map((n) => [n.name, n.latency])),
  'Auto Select': 18,
  Proxy: 39,
  Streaming: 62,
  Fallback: 172,
  DIRECT: 4,
  REJECT: -1,
}

const INITIAL_RULES: RuleEntry[] = [
  { type: 'DOMAIN-SUFFIX', payload: 'github.com', target: 'Proxy' },
  { type: 'DOMAIN-SUFFIX', payload: 'crates.io', target: 'Proxy' },
  { type: 'DOMAIN-SUFFIX', payload: 'rust-lang.org', target: 'Proxy' },
  { type: 'DOMAIN-SUFFIX', payload: 'googleapis.com', target: 'Proxy' },
  { type: 'DOMAIN-SUFFIX', payload: 'youtube.com', target: 'Streaming' },
  { type: 'DOMAIN-SUFFIX', payload: 'netflix.com', target: 'Streaming' },
  { type: 'DOMAIN-KEYWORD', payload: 'telemetry', target: 'REJECT' },
  { type: 'IP-CIDR', payload: '10.0.0.0/8', target: 'DIRECT' },
  { type: 'IP-CIDR', payload: '192.168.0.0/16', target: 'DIRECT' },
  { type: 'GEOIP', payload: 'LAN', target: 'DIRECT' },
  { type: 'GEOIP', payload: 'LOCAL', target: 'DIRECT' },
  { type: 'MATCH', payload: '', target: 'Proxy' },
]

const INITIAL_MODULES: MitmModuleStatus[] = [
  {
    name: 'HTTP3-Guard.sgmodule',
    enabled: true,
    inForce: true,
    problem: null,
    off: null,
    resources: [
      {
        url: 'https://example.com/modules/http3-guard.js',
        kind: 'script',
        lines: [14, 29],
        file: 'http3-guard.js',
        state: 'ok',
        error: null,
      },
    ],
    refusedRules: [],
    hostNetwork: { routeAddress: ['198.51.100.0/24'], lines: [8] },
  },
  {
    name: 'Clean-Headers.sgmodule',
    enabled: true,
    inForce: true,
    problem: null,
    off: null,
    resources: [
      {
        url: 'https://example.com/modules/header-filter.jq',
        kind: 'jq',
        lines: [21],
        file: 'header-filter.jq',
        state: 'ok',
        error: null,
      },
    ],
    refusedRules: [],
    hostNetwork: { routeAddress: [], lines: [] },
  },
  {
    name: 'DNS-Fastpath.stash',
    enabled: false,
    inForce: false,
    problem: null,
    off: null,
    resources: [],
    refusedRules: [{ line: 42, detail: 'Unmapped policy: CustomPool -> fallback skipped' }],
    hostNetwork: { routeAddress: [], lines: [] },
  },
]

const DEMO_APPS: InstalledAppInfo[] = [
  { packageName: 'org.mozilla.firefox', label: 'Firefox', isSystem: false },
  { packageName: 'com.android.chrome', label: 'Chrome', isSystem: false },
  { packageName: 'com.termux', label: 'Termux', isSystem: false },
  { packageName: 'com.github.android', label: 'GitHub', isSystem: false },
  { packageName: 'com.google.android.youtube', label: 'YouTube', isSystem: false },
  { packageName: 'com.spotify.music', label: 'Spotify', isSystem: false },
  { packageName: 'org.telegram.messenger', label: 'Telegram', isSystem: false },
  { packageName: 'com.whatsapp', label: 'WhatsApp', isSystem: false },
  { packageName: 'com.Slack', label: 'Slack', isSystem: false },
  { packageName: 'com.android.vending', label: 'Play Store', isSystem: true },
  { packageName: 'com.android.settings', label: 'Settings', isSystem: true },
  { packageName: 'com.google.android.gms', label: 'Google Play Services', isSystem: true },
]

export class DemoConcordEngine {
  private seq = 1
  private vpnTransitionSeq = 0
  private vpnState: VpnStatus = {
    state: 'CONNECTED',
    error: null,
    activeProfileId: 'demo-global',
    uptimeSec: 1842,
  }
  private vpnSettings: VpnSettings = this.loadVpnSettings()
  private general: GeneralState = {
    seq: 1,
    mode: 'rule',
    logLevel: 'info',
    ipv6: false,
    allowLan: false,
    mixedPort: 7890,
    unifiedDelay: true,
    tcpConcurrent: true,
    sniffing: true,
    findProcessMode: 'strict',
    tun: {
      enable: true,
      device: 'tun0',
      autoRoute: true,
      mtu: 1500,
    },
    selections: {
      GLOBAL: 'Proxy',
      Proxy: 'JP-Tokyo-01 · VLESS-REALITY',
      'Auto Select': 'HK-Central-02 · Hysteria2',
      Streaming: 'SG-Marina-01 · VLESS-REALITY',
      Fallback: 'EU-Zurich-01 · ShadowTLS',
    },
    fellBack: false,
  }

  private groups: ProxyGroups = structuredClone(INITIAL_GROUPS)
  private connections: ConnectionInfo[] = []
  private rules: RuleEntry[] = structuredClone(INITIAL_RULES)
  private modules: MitmModuleStatus[] = structuredClone(INITIAL_MODULES)
  private mitmCert: MitmCertificateInfo | null = null
  private mitmExchanges: MitmExchangeSummary[] = [
    {
      id: 101,
      start: new Date(Date.now() - 45_000).toISOString(),
      duration: 64,
      method: 'GET',
      url: 'https://api.github.com/repos/concord-net/concord',
      status: 200,
      'request-size': 412,
      'response-size': 8420,
      host: 'api.github.com',
      path: '/repos/concord-net/concord',
      'content-type': 'application/json',
      'status-class': '2xx',
      kind: 'json',
      rewritten: true,
      'action-kinds': ['header-rewrite'],
      app: { process: 'com.github.android', uid: 10240 },
    },
    {
      id: 102,
      start: new Date(Date.now() - 18_000).toISOString(),
      duration: 28,
      method: 'GET',
      url: 'https://crates.io/api/v1/crates/tokio',
      status: 200,
      'request-size': 318,
      'response-size': 15240,
      host: 'crates.io',
      path: '/api/v1/crates/tokio',
      'content-type': 'application/json',
      'status-class': '2xx',
      kind: 'json',
      rewritten: false,
      app: { process: 'org.mozilla.firefox', uid: 10218 },
    },
  ]
  private warnings: CoreWarning[] = [
    {
      level: 'warning',
      code: 'optional_key',
      path: 'dns.enhanced-mode',
      message: 'Fake-IP pool trimmed to mobile memory budget (4096 entries)',
      key: 'enhanced-mode',
    },
  ]
  private lastCompose: ComposeReport = {
    inbounds: 1,
    removed: ['legacy-redir-port'],
    hostEffects: ['tun.inherited:fd', 'dns.hijack:53'],
    unresolved: [],
  }
  private totalUp = 48_320_000
  private totalDown = 312_840_000
  private nextConnId = 4100
  private nextDnsId = 900
  private profiles: ProfileRecord[]
  private bypassPackages: string[]
  private vpnListeners = new Set<(status: VpnStatus) => void>()
  private meshListeners = new Set<(status: MeshStatus) => void>()
  private demoTailscaleAuthKey = ''
  private demoTailscaleAuthed = false
  private demoTailscaleOauthSeq = 1
  private demoAiApiKey = ''
  private tickTimer: number | null = null
  private dnsCacheCount = 412

  constructor() {
    this.profiles = this.loadProfiles()
    this.bypassPackages = this.loadBypass()
    const savedActive = this.loadActiveProfileId()
    if (savedActive && this.profiles.some((p) => p.id === savedActive)) {
      this.vpnState.activeProfileId = savedActive
    }
    this.general.ipv6 = this.vpnSettings.ipv6
    this.general.allowLan = this.vpnSettings.allowLan
    if (this.vpnSettings.mixedPort > 0) {
      this.general.mixedPort = this.vpnSettings.mixedPort
    }
    this.general.logLevel = this.vpnSettings.logLevel
    this.general.findProcessMode = this.vpnSettings.findProcessMode
    this.general.unifiedDelay = this.vpnSettings.unifiedDelay
    this.general.tcpConcurrent = this.vpnSettings.tcpConcurrent
    this.general.tun.mtu = this.vpnSettings.mtu
    this.seedConnections()
    this.startClock()
  }

  private loadVpnSettings(): VpnSettings {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_SETTINGS)
      if (raw) {
        return {
          ...DEFAULT_VPN_SETTINGS,
          ...sanitizeVpnSettingsPatch(JSON.parse(raw)),
          tailscaleHasAuthKey: false,
          aiHasApiKey: false,
        }
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_VPN_SETTINGS }
  }

  private saveVpnSettings() {
    try {
      const safe = { ...this.vpnSettings }
      // Never persist secret auth key into demo settings JSON
      localStorage.setItem(DEMO_STORAGE_SETTINGS, JSON.stringify(safe))
    } catch {
      // ignore
    }
  }

  private loadProfiles(): ProfileRecord[] {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_PROFILES)
      if (raw) {
        const parsed = JSON.parse(raw) as ProfileRecord[]
        if (Array.isArray(parsed) && parsed.length > 0) return parsed
      }
    } catch {
      // ignore storage errors
    }
    return structuredClone(INITIAL_PROFILES)
  }

  private saveProfiles() {
    try {
      localStorage.setItem(DEMO_STORAGE_PROFILES, JSON.stringify(this.profiles))
    } catch {
      // ignore
    }
  }

  private loadBypass(): string[] {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_BYPASS)
      if (raw) {
        const parsed = JSON.parse(raw) as string[]
        if (Array.isArray(parsed)) return parsed
      }
    } catch {
      // ignore
    }
    return ['com.android.settings', 'com.termux']
  }

  private saveBypass() {
    try {
      localStorage.setItem(DEMO_STORAGE_BYPASS, JSON.stringify(this.bypassPackages))
    } catch {
      // ignore
    }
  }

  private loadActiveProfileId(): string | null {
    try {
      return localStorage.getItem(DEMO_STORAGE_ACTIVE)
    } catch {
      return null
    }
  }

  private seedConnections() {
    const now = Date.now()
    const activeNode = this.general.selections.Proxy || 'JP-Tokyo-01 · VLESS-REALITY'
    this.connections = [
      {
        id: this.nextConnId++,
        start: now - 48_000,
        network: 'tcp',
        sourceIp: '172.19.0.1',
        sourcePort: 51422,
        destinationIp: '198.51.100.14',
        destinationPort: 443,
        host: 'api.github.com',
        sniffHost: 'api.github.com',
        inboundType: 'tun',
        dnsMode: 'fake-ip',
        process: 'com.github.android',
        chains: [activeNode, 'Proxy'],
        rule: 'DOMAIN-SUFFIX',
        rulePayload: 'github.com',
        upload: 42_180,
        download: 628_900,
        mitm: false,
      },
      {
        id: this.nextConnId++,
        start: now - 23_000,
        network: 'udp',
        sourceIp: '172.19.0.1',
        sourcePort: 58901,
        destinationIp: '203.0.113.42',
        destinationPort: 443,
        host: 'rr1.googlevideo.com',
        sniffHost: 'youtube.com',
        inboundType: 'tun',
        dnsMode: 'fake-ip',
        process: 'com.google.android.youtube',
        chains: [this.general.selections.Streaming || 'SG-Marina-01 · VLESS-REALITY', 'Streaming'],
        rule: 'DOMAIN-SUFFIX',
        rulePayload: 'youtube.com',
        upload: 118_400,
        download: 4_920_300,
        mitm: false,
      },
      {
        id: this.nextConnId++,
        start: now - 9_500,
        network: 'tcp',
        sourceIp: '172.19.0.1',
        sourcePort: 49312,
        destinationIp: '198.51.100.88',
        destinationPort: 443,
        host: 'crates.io',
        sniffHost: 'crates.io',
        inboundType: 'tun',
        dnsMode: 'fake-ip',
        process: 'org.mozilla.firefox',
        chains: [activeNode, 'Proxy'],
        rule: 'DOMAIN-SUFFIX',
        rulePayload: 'crates.io',
        upload: 14_200,
        download: 289_120,
        mitm: true,
      },
      {
        id: this.nextConnId++,
        start: now - 62_000,
        network: 'tcp',
        sourceIp: '172.19.0.1',
        sourcePort: 44810,
        destinationIp: '192.168.1.1',
        destinationPort: 53,
        host: 'lan.gateway',
        sniffHost: null,
        inboundType: 'tun',
        dnsMode: 'normal',
        process: 'com.android.chrome',
        chains: ['DIRECT'],
        rule: 'GEOIP',
        rulePayload: 'LAN',
        upload: 4_820,
        download: 12_400,
        mitm: false,
      },
    ]
  }

  private startClock() {
    if (typeof window === 'undefined' || this.tickTimer !== null) return
    this.tickTimer = window.setInterval(() => {
      if (this.vpnState.state === 'CONNECTED') {
        this.vpnState = { ...this.vpnState, uptimeSec: this.vpnState.uptimeSec + 1 }
      }
    }, 1000)
  }

  onVpnState(listener: (status: VpnStatus) => void): () => void {
    this.vpnListeners.add(listener)
    return () => this.vpnListeners.delete(listener)
  }

  private emitVpnState() {
    const snap = { ...this.vpnState }
    for (const fn of this.vpnListeners) fn(snap)
  }

  getVpnState(): VpnStatus {
    return { ...this.vpnState }
  }

  getVpnSettings(): VpnSettings {
    return { ...this.vpnSettings }
  }

  updateVpnSettings(patch: Partial<VpnSettings>): { ok: boolean; settings: VpnSettings; restartRequired: boolean; error?: string } {
    const validated = validateVpnSettingsPatch(patch)
    if (!validated.ok) {
      return {
        ok: false,
        settings: { ...this.vpnSettings },
        restartRequired: false,
        error: validated.error,
      }
    }
    const sanitizedPatch = validated.patch
    const providerChanged =
      sanitizedPatch.aiProvider !== undefined &&
      sanitizedPatch.aiProvider !== this.vpnSettings.aiProvider
    if (providerChanged && sanitizedPatch.aiModel === undefined) {
      sanitizedPatch.aiModel = ''
    }
    const clearedTestUrl =
      this.vpnSettings.testUrl.length > 0 &&
      sanitizedPatch.testUrl !== undefined &&
      sanitizedPatch.testUrl.length === 0
    const tunKeys: Array<keyof VpnSettings> = ['bypassMode', 'mtu', 'ipv6', 'bypassLan', 'tunDns', 'tailscaleEnabled']
    const restartRequired =
      this.vpnState.state === 'CONNECTED' &&
      (clearedTestUrl ||
        tunKeys.some(
          (k) => sanitizedPatch[k] !== undefined && sanitizedPatch[k] !== this.vpnSettings[k]
        ))
    this.vpnSettings = {
      ...this.vpnSettings,
      ...sanitizedPatch,
      tailscaleHasAuthKey: this.demoTailscaleAuthKey.length > 0,
      aiHasApiKey: this.demoAiApiKey.length > 0,
    }
    if (sanitizedPatch.ipv6 !== undefined) this.general.ipv6 = sanitizedPatch.ipv6
    if (sanitizedPatch.allowLan !== undefined) this.general.allowLan = sanitizedPatch.allowLan
    if (sanitizedPatch.mixedPort !== undefined) {
      this.general.mixedPort = sanitizedPatch.mixedPort > 0 ? sanitizedPatch.mixedPort : 7890
    }
    if (sanitizedPatch.logLevel !== undefined) this.general.logLevel = sanitizedPatch.logLevel
    if (sanitizedPatch.findProcessMode !== undefined) {
      this.general.findProcessMode = sanitizedPatch.findProcessMode
    }
    if (sanitizedPatch.unifiedDelay !== undefined) {
      this.general.unifiedDelay = sanitizedPatch.unifiedDelay
    }
    if (sanitizedPatch.tcpConcurrent !== undefined) {
      this.general.tcpConcurrent = sanitizedPatch.tcpConcurrent
    }
    if (sanitizedPatch.mtu !== undefined) this.general.tun.mtu = sanitizedPatch.mtu
    if (sanitizedPatch.tailscaleEnabled === true && this.demoTailscaleAuthKey.length > 0) {
      this.demoTailscaleAuthed = true
    }
    this.saveVpnSettings()
    this.emitMeshStatus()
    return { ok: true, settings: { ...this.vpnSettings }, restartRequired }
  }

  setTailscaleAuthKey(key: string): { ok: boolean; hasAuthKey: boolean } {
    this.demoTailscaleAuthKey = key.trim()
    const hasAuthKey = this.demoTailscaleAuthKey.length > 0
    this.vpnSettings = { ...this.vpnSettings, tailscaleHasAuthKey: hasAuthKey }
    if (hasAuthKey && this.vpnSettings.tailscaleEnabled) {
      this.demoTailscaleAuthed = true
    }
    this.saveVpnSettings()
    this.emitMeshStatus()
    return { ok: true, hasAuthKey }
  }

  setAiApiKey(key: string): { ok: boolean; aiHasApiKey: boolean } {
    this.demoAiApiKey = key.trim()
    const aiHasApiKey = this.demoAiApiKey.length > 0
    this.vpnSettings = { ...this.vpnSettings, aiHasApiKey }
    this.saveVpnSettings()
    return { ok: true, aiHasApiKey }
  }

  async listAiModels(): Promise<AiModelsResult> {
    await new Promise((r) => setTimeout(r, 220))
    const provider = this.vpnSettings.aiProvider
    if (provider === 'deepseek') {
      return {
        provider: 'deepseek',
        models: ['deepseek-chat', 'deepseek-reasoner'],
      }
    }
    if (provider === 'gemini') {
      return {
        provider: 'gemini',
        models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
      }
    }
    return {
      provider: 'openai',
      models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
    }
  }

  async aiCompanionChat(req: AiChatRequest): Promise<AiChatResponse> {
    await new Promise((r) => setTimeout(r, 260))
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content || ''
    const lower = lastUser.toLowerCase()
    const proxyGroup = this.groups.groups.find((g) => g.name === 'Proxy')
    const currentProxy = proxyGroup?.now || 'JP-Tokyo-01 · VLESS-REALITY'
    const fastestNode = 'HK-Central-02 · Hysteria2'

    if (/memory|ram|pss|内存|メモリ/.test(lower)) {
      return {
        model: req.model || `${req.provider}-demo`,
        reply:
          'Isolated :vpn process is running smoothly (~56 MB PSS). You can trim Concord shared buffer pools losslessly without dropping active flows.\n\n```prisme-actions\n[{"type":"release_memory","label":"Trim Concord Buffer Pool","params":{}}]\n```',
      }
    }

    if (/global|direct|rule|全局|直连|规则|ルール|グローバル/.test(lower)) {
      const targetMode = /global|全局|グローバル/.test(lower)
        ? 'global'
        : /direct|直连|直連/.test(lower)
          ? 'direct'
          : 'rule'
      return {
        model: req.model || `${req.provider}-demo`,
        reply: `I can prepare a switch to **${targetMode.toUpperCase()}** routing mode via Concord config.patch. Confirm below to apply.\n\n\`\`\`prisme-actions\n[{"type":"set_mode","label":"Switch mode to ${targetMode.toUpperCase()}","params":{"mode":"${targetMode}"}}]\n\`\`\``,
      }
    }

    if (/tailscale|mesh|组网|メッシュ/.test(lower)) {
      const nextEnabled = !this.vpnSettings.tailscaleEnabled
      return {
        model: req.model || `${req.provider}-demo`,
        reply: nextEnabled
          ? 'Tailscale Mesh is currently disabled (0 B RAM). Confirm below to load libconcord_tsnet.so on demand.\n\n```prisme-actions\n[{"type":"toggle_tailscale","label":"Enable Tailscale Mesh","params":{"enabled":true}}]\n```'
          : 'Tailscale Mesh is currently enabled. Confirm below if you want to disable it.\n\n```prisme-actions\n[{"type":"toggle_tailscale","label":"Disable Tailscale Mesh","params":{"enabled":false}}]\n```',
      }
    }

    return {
      model: req.model || `${req.provider}-demo`,
      reply: `Current Proxy exit is **${currentProxy}**. Based on recent telemetry, **${fastestNode}** (~18 ms) is the lowest-latency alternative, or we can run a fresh batch latency check first. Confirm any action below:\n\n\`\`\`prisme-actions\n[{"type":"switch_proxy","label":"Switch Proxy → ${fastestNode}","params":{"group":"Proxy","proxy":"${fastestNode}"}},{"type":"run_latency_test","label":"Run Latency Test (Proxy)","params":{"group":"Proxy"}}]\n\`\`\``,
    }
  }

  private emitMeshStatus() {
    const snap = this.getMeshStatus()
    for (const fn of this.meshListeners) fn(snap)
  }

  subscribeMesh(listener: (status: MeshStatus) => void): () => void {
    this.meshListeners.add(listener)
    listener(this.getMeshStatus())
    return () => this.meshListeners.delete(listener)
  }

  getMeshStatus(): MeshStatus {
    const enabled = this.vpnSettings.tailscaleEnabled
    if (!enabled) {
      return {
        network: 'tailscale',
        state: 'stopped',
        login: { state: 'idle' },
        error: null,
        name: '',
        own: null,
        exitNode: '',
        peers: [],
      }
    }
    const hostname = this.vpnSettings.tailscaleHostname.trim() || 'prisme-mobile'
    if (!this.demoTailscaleAuthed && this.demoTailscaleAuthKey.length === 0) {
      const baseOrigin = (() => {
        const raw = this.vpnSettings.tailscaleControlUrl.trim()
        if (raw.startsWith('https://')) {
          try {
            return new URL(raw).origin
          } catch {
            // fallback
          }
        }
        return 'https://login.tailscale.com'
      })()
      return {
        network: 'tailscale',
        state: 'needsLogin',
        login: {
          state: 'ready',
          url: `${baseOrigin}/a/demo-session-${this.demoTailscaleOauthSeq}`,
        },
        error: null,
        name: '',
        own: null,
        exitNode: '',
        peers: [],
      }
    }

    const now = Date.now()
    const peers = [
      {
        id: 'peer-lab-01',
        name: 'lab-workstation',
        dnsName: 'lab-workstation.example-tailnet.ts.net.',
        addrs: ['100.64.0.21', 'fd7a:115c:a1e0::21'],
        os: 'linux',
        online: true,
        exitOption: true,
        lastSeen: now - 4_000,
        keyExpiry: 0,
        routes: this.vpnSettings.tailscaleAcceptRoutes ? ['10.24.0.0/16'] : [],
        rx: 4_820_400,
        tx: 1_940_200,
      },
      {
        id: 'peer-edge-02',
        name: 'edge-exit-node',
        dnsName: 'edge-exit-node.example-tailnet.ts.net.',
        addrs: ['100.64.0.34', 'fd7a:115c:a1e0::34'],
        os: 'linux',
        online: true,
        exitOption: true,
        lastSeen: now - 11_000,
        keyExpiry: now + 1000 * 3600 * 24 * 120,
        routes: [],
        rx: 928_100,
        tx: 312_600,
      },
      {
        id: 'peer-nas-03',
        name: 'archive-node',
        dnsName: 'archive-node.example-tailnet.ts.net.',
        addrs: ['100.64.0.48', 'fd7a:115c:a1e0::48'],
        os: 'freebsd',
        online: false,
        exitOption: false,
        lastSeen: now - 1000 * 3600 * 5,
        keyExpiry: 0,
        routes: [],
        rx: 0,
        tx: 0,
      },
    ]

    const targetExit = this.vpnSettings.tailscaleExitNode.trim()
    const matchedExit = targetExit
      ? peers.find(
          (p) =>
            p.id === targetExit ||
            p.name === targetExit ||
            p.addrs.includes(targetExit)
        )?.id ?? (targetExit === 'auto:any' ? peers[0].id : '')
      : ''

    return {
      network: 'tailscale',
      state: 'running',
      login: { state: 'idle' },
      error: null,
      name: 'example-tailnet.ts.net',
      own: {
        id: 'peer-self',
        name: hostname,
        dnsName: `${hostname}.example-tailnet.ts.net.`,
        addrs: ['100.64.0.10', 'fd7a:115c:a1e0::10'],
        os: 'android',
        online: true,
        exitOption: false,
        lastSeen: now,
        keyExpiry: 0,
        routes: [],
        rx: 5_748_500,
        tx: 2_252_800,
      },
      exitNode: matchedExit,
      peers,
    }
  }

  async meshLogin(): Promise<void> {
    await new Promise((r) => setTimeout(r, 140))
    this.demoTailscaleOauthSeq += 1
    this.emitMeshStatus()
  }

  completeDemoOAuthLogin(): void {
    if (!this.vpnSettings.tailscaleEnabled) return
    this.demoTailscaleAuthed = true
    this.emitMeshStatus()
  }

  async meshLogout(): Promise<void> {
    await new Promise((r) => setTimeout(r, 150))
    this.demoTailscaleAuthed = false
    this.demoTailscaleAuthKey = ''
    this.vpnSettings = {
      ...this.vpnSettings,
      tailscaleHasAuthKey: false,
      tailscaleExitNode: '',
    }
    this.saveVpnSettings()
    this.emitMeshStatus()
  }

  async meshPing(addr: string): Promise<MeshPingResult> {
    await new Promise((r) => setTimeout(r, 180))
    if (addr === '100.64.0.21' || addr === 'fd7a:115c:a1e0::21') {
      return {
        latencyUs: 18_400 + Math.round(Math.random() * 4_000),
        path: 'direct',
        via: '198.51.100.21:41641',
      }
    }
    if (addr === '100.64.0.34' || addr === 'fd7a:115c:a1e0::34') {
      return {
        latencyUs: 62_800 + Math.round(Math.random() * 8_000),
        path: 'relay',
        via: 'derp-tyo',
      }
    }
    return {
      latencyUs: 44_200 + Math.round(Math.random() * 6_000),
      path: 'peer',
      via: '203.0.113.10:41641:vni:1',
    }
  }

  getProcessMemoryInfo(): ProcessMemoryInfo {
    const connected = this.vpnState.state === 'CONNECTED'
    return {
      multiProcess: true,
      uiProcess: {
        pid: 12040,
        totalPssKb: 188_400,
        nativePssKb: 34_200,
        dalvikPssKb: 8_600,
        graphicsPssKb: 112_800,
      },
      vpnProcess: {
        pid: 12088,
        running: connected,
        totalPssKb: connected ? 56_800 : 18_400,
        nativePssKb: connected ? 46_200 : 11_200,
        dalvikPssKb: 4_800,
        otherPssKb: connected ? 5_800 : 2_400,
      },
    }
  }

  async startVpn(): Promise<VpnStatus> {
    if (this.vpnState.state === 'CONNECTED' || this.vpnState.state === 'STARTING') {
      return this.getVpnState()
    }
    const seq = ++this.vpnTransitionSeq
    this.vpnState = { ...this.vpnState, state: 'STARTING', error: null }
    this.emitVpnState()
    await new Promise((r) => setTimeout(r, 340))
    if (seq !== this.vpnTransitionSeq) return this.getVpnState()
    this.vpnState = { ...this.vpnState, state: 'CONNECTED', error: null, uptimeSec: 1 }
    this.general.tun.enable = true
    if (this.connections.length === 0) this.seedConnections()
    this.emitVpnState()
    return this.getVpnState()
  }

  async stopVpn(): Promise<VpnStatus> {
    if (this.vpnState.state === 'OFF' || this.vpnState.state === 'STOPPING') {
      return this.getVpnState()
    }
    const seq = ++this.vpnTransitionSeq
    this.vpnState = { ...this.vpnState, state: 'STOPPING', error: null }
    this.emitVpnState()
    await new Promise((r) => setTimeout(r, 240))
    if (seq !== this.vpnTransitionSeq) return this.getVpnState()
    this.vpnState = { ...this.vpnState, state: 'OFF', error: null, uptimeSec: 0 }
    this.general.tun.enable = false
    this.connections = []
    this.emitVpnState()
    return this.getVpnState()
  }

  async toggleVpn(): Promise<VpnStatus> {
    return this.vpnState.state === 'CONNECTED' || this.vpnState.state === 'STARTING'
      ? this.stopVpn()
      : this.startVpn()
  }

  getGeneralState(): GeneralState {
    return structuredClone(this.general)
  }

  patchConfig(
    patch: Partial<{
      mode: TunnelMode
      ipv6: boolean
      allowLan: boolean
      unifiedDelay: boolean
      tcpConcurrent: boolean
      logLevel: LogLevel
      findProcessMode: 'always' | 'strict' | 'off'
    }>
  ): { seq: number } {
    if (patch.mode) this.general.mode = patch.mode
    if (typeof patch.ipv6 === 'boolean') this.general.ipv6 = patch.ipv6
    if (typeof patch.allowLan === 'boolean') this.general.allowLan = patch.allowLan
    if (typeof patch.unifiedDelay === 'boolean') this.general.unifiedDelay = patch.unifiedDelay
    if (typeof patch.tcpConcurrent === 'boolean') this.general.tcpConcurrent = patch.tcpConcurrent
    if (patch.logLevel) this.general.logLevel = patch.logLevel
    if (patch.findProcessMode) this.general.findProcessMode = patch.findProcessMode
    this.seq += 1
    this.general.seq = this.seq
    return { seq: this.seq }
  }

  getCoreStats(): CoreStats {
    const active = this.vpnState.state === 'CONNECTED'
    const rss = active ? 52_400_000 + Math.round(Math.sin(Date.now() / 4000) * 680_000) : 16_200_000
    return {
      rss,
      process: {
        rssAnonBytes: Math.round(rss * 0.72),
        physicalFootprintBytes: rss,
        nativeHeapInUseBytes: Math.round(rss * 0.62),
      },
      connections: {
        open: active ? this.connections.length : 0,
        udpFlows: active ? this.connections.filter((c) => c.network === 'udp').length : 0,
        natSlots: active ? this.connections.length * 2 : 0,
      },
      dns: {
        mainCache: { used: active ? this.dnsCacheCount : 0, limit: 4096 },
        cacheEntries: active ? this.dnsCacheCount : 0,
      },
      rules: {
        mainTableBytes: 184_320,
        mainCount: this.rules.length,
      },
      tun: {
        rxPackets: active ? 142_800 + this.vpnState.uptimeSec * 14 : 0,
        rxDropped: 0,
        txErrors: 0,
        tcpActive: active ? this.connections.filter((c) => c.network === 'tcp').length : 0,
        udpSessions: active ? this.connections.filter((c) => c.network === 'udp').length : 0,
        dnsHijacked: active ? 892 + Math.floor(this.vpnState.uptimeSec / 3) : 0,
      },
      runtime: {
        workers: 4,
        aliveTasks: active ? 28 : 9,
        globalQueueDepth: 0,
      },
      tailscale: this.vpnSettings.tailscaleEnabled
        ? { goBytes: 14_680_064 }
        : null,
    }
  }

  clearDnsCache(): void {
    this.dnsCacheCount = 0
  }

  flushFakeIp(): void {
    this.dnsCacheCount = Math.max(0, Math.floor(this.dnsCacheCount / 4))
  }

  async geoUpdate(_type: GeoDbType): Promise<void> {
    await new Promise((r) => setTimeout(r, 320))
  }

  nextTrafficSample(): TrafficSample {
    if (this.vpnState.state !== 'CONNECTED') {
      return { up: 0, down: 0, totalUp: this.totalUp, totalDown: this.totalDown }
    }
    const t = Date.now() / 1000
    const down = Math.max(
      12_000,
      Math.round(420_000 + Math.sin(t * 0.9) * 280_000 + Math.cos(t * 2.1) * 140_000)
    )
    const up = Math.max(
      4_000,
      Math.round(78_000 + Math.cos(t * 0.7) * 42_000 + Math.sin(t * 1.7) * 24_000)
    )
    this.totalUp += up
    this.totalDown += down
    for (const c of this.connections) {
      c.upload += Math.round(up / Math.max(1, this.connections.length))
      c.download += Math.round(down / Math.max(1, this.connections.length))
    }
    return { up, down, totalUp: this.totalUp, totalDown: this.totalDown }
  }

  getProxyGroups(): ProxyGroups {
    return structuredClone(this.groups)
  }

  getProxyStates(names?: string[]): ProxyStates {
    const now = Date.now()
    const defaultUrl = this.vpnSettings.testUrl || 'https://www.gstatic.com/generate_204'
    const allNames =
      names && names.length > 0
        ? names
        : [
            ...this.groups.groups.map((g) => g.name),
            ...this.groups.nodes.map((n) => n.name),
          ]
    const seen = new Set<string>()
    const proxies: ProxyState[] = []
    for (const name of allNames) {
      if (seen.has(name)) continue
      seen.add(name)
      const base = DEMO_BASE_LATENCY[name]
      if (typeof base !== 'number') continue
      const delay = base > 0 ? base : 0
      const history = [{ time: now - 15_000, delay }]
      proxies.push({
        name,
        udp: name !== 'REJECT',
        alive: base > 0,
        history,
        extra: [{ url: defaultUrl, alive: base > 0, history }],
      })
    }
    return { proxies }
  }

  selectProxy(group: string, proxy: string): { changed: boolean; seq: number } {
    const target = this.groups.groups.find((g) => g.name === group)
    if (!target) return { changed: false, seq: this.seq }
    const changed = target.now !== proxy
    target.now = proxy
    this.general.selections[group] = proxy
    if (changed) this.seq += 1
    return { changed, seq: this.seq }
  }

  async testDelay(proxy: string, url = this.vpnSettings.testUrl): Promise<DelayResult> {
    await new Promise((r) => setTimeout(r, 110 + Math.random() * 140))
    const base = DEMO_BASE_LATENCY[proxy] ?? 95
    const jitter = base > 0 ? Math.round((Math.random() - 0.5) * 14) : 0
    return {
      name: proxy,
      url,
      value: base > 0 ? Math.max(4, base + jitter) : base,
    }
  }

  getConnections(): ConnectionInfo[] {
    return structuredClone(this.connections)
  }

  closeConnections(ids?: number[] | null, all?: boolean): void {
    if (all) {
      this.connections = []
      return
    }
    if (ids && ids.length > 0) {
      const set = new Set(ids)
      this.connections = this.connections.filter((c) => !set.has(c.id))
    }
  }

  getRules(): RuleEntry[] {
    return structuredClone(this.rules)
  }

  getWarnings(): CoreWarning[] {
    return structuredClone(this.warnings)
  }

  getModules(): MitmModuleStatus[] {
    return structuredClone(this.modules)
  }

  getMitmCertificate(): MitmCertificateInfo | null {
    return this.mitmCert ? { ...this.mitmCert } : null
  }

  async generateMitmCertificate(): Promise<MitmCertificateInfo> {
    await new Promise((r) => setTimeout(r, 200))
    const now = new Date()
    const expiry = new Date(now.getTime() + 365 * 24 * 3600 * 1000)
    this.mitmCert = {
      pem: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0DemoPrismeConcordCA\n-----END CERTIFICATE-----',
      fingerprint: '9F4A2C81E0B73D55C108A2F4B97E6D1204C38A1F5B7E9D2C4A60F138E72B4C90',
      subject: 'CN=Prisme Concord Local MITM CA',
      'not-before': now.toISOString(),
      'not-after': expiry.toISOString(),
    }
    return { ...this.mitmCert }
  }

  async readMitmModule(text: string): Promise<MitmModuleView> {
    await new Promise((r) => setTimeout(r, 150))
    const nameMatch = text.match(/#!name\s*=\s*(.+)/i)
    const descMatch = text.match(/#!desc\s*=\s*(.+)/i)
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0 && !l.trim().startsWith('#'))
    return {
      format: text.includes('[rewrite_local]') ? 'quantumult-x' : 'surge',
      meta: {
        name: nameMatch?.[1]?.trim() || 'Untitled Module',
        desc: descMatch?.[1]?.trim() || 'Parsed via Concord mitm.readModule',
      },
      off: null,
      resources: [],
      declaredScripts: [],
      asksConsent: text.toLowerCase().includes('hostname'),
      issues: {},
      views: {
        'url-rewrite': lines.slice(0, 4).map((l, idx) => ({
          index: idx + 1,
          view: { type: 'urlRewrite', pattern: l },
        })),
      },
      rules: lines.slice(0, 3).map((l, idx) => ({ line: idx + 1, rule: l })),
      ignored: [],
    }
  }

  queryMitmExchanges(text?: string): MitmQueryAnswer {
    const q = (text || '').trim().toLowerCase()
    const items = q
      ? this.mitmExchanges.filter(
          (e) =>
            e.url.toLowerCase().includes(q) ||
            e.host.toLowerCase().includes(q) ||
            e.method.toLowerCase().includes(q)
        )
      : this.mitmExchanges
    return {
      capturing: true,
      since: new Date(Date.now() - 120_000).toISOString(),
      version: this.seq,
      oldest: 101,
      held: this.mitmExchanges.length,
      matched: items.length,
      exchanges: structuredClone(items),
      next: null,
      'median-duration': 46,
    }
  }

  async runMitmScript(name: string): Promise<MitmScriptOutput> {
    await new Promise((r) => setTimeout(r, 180))
    return {
      logs: [
        `[QuickJS] Loaded script "${name}"`,
        '[QuickJS] Execution budget: 250ms · memory 4 MiB',
        '[QuickJS] $done({ status: "ok", rewritten: true })',
      ],
      result: JSON.stringify({ status: 'ok', rewritten: true }),
    }
  }

  getLastCompose(): ComposeReport {
    return structuredClone(this.lastCompose)
  }

  async composeOverride(recipeName: string): Promise<{ warnings: CoreWarning[]; compose: ComposeReport }> {
    await new Promise((r) => setTimeout(r, 220))
    this.lastCompose = {
      inbounds: 1,
      removed: ['legacy-redir-port'],
      hostEffects: ['tun.inherited:fd', 'dns.hijack:53', `compose:${recipeName}`],
      unresolved: [],
    }
    return { warnings: this.getWarnings(), compose: this.getLastCompose() }
  }

  private resolveDemoRegion(proxy: string): { ip: string; country: string; asn: string } {
    if (/tokyo|osaka|saitama|\bjp\b|^jp-/i.test(proxy)) {
      return { ip: '198.51.100.24', country: 'JP', asn: 'AS64512 Example Telecom JP' }
    }
    if (/hong\s*kong|central|kowloon|tsuen|shatin|\bhk\b|^hk-/i.test(proxy)) {
      return { ip: '198.51.100.12', country: 'HK', asn: 'AS64511 Example Edge HK' }
    }
    if (/singapore|marina|jurong|changi|\bsg\b|^sg-/i.test(proxy)) {
      return { ip: '203.0.113.52', country: 'SG', asn: 'AS64513 Example Cloud SG' }
    }
    if (/taipei|taichung|kaohsiung|\btw\b|^tw-/i.test(proxy)) {
      return { ip: '203.0.113.64', country: 'TW', asn: 'AS64515 Example Fiber TW' }
    }
    if (/seoul|busan|\bkr\b|^kr-/i.test(proxy)) {
      return { ip: '203.0.113.76', country: 'KR', asn: 'AS64516 Example Net KR' }
    }
    if (/zurich|\bch\b/i.test(proxy)) {
      return { ip: '198.51.100.91', country: 'CH', asn: 'AS64517 Example Alpine CH' }
    }
    if (/frankfurt|london|paris|amsterdam|\beu\b|^eu-/i.test(proxy)) {
      return { ip: '198.51.100.88', country: 'DE', asn: 'AS64514 Example Edge EU' }
    }
    return { ip: '203.0.113.104', country: 'US', asn: 'AS64518 Example Transit US' }
  }

  async probeOutboundIp(proxy: string): Promise<OutboundIpResult> {
    await new Promise((r) => setTimeout(r, 220))
    const region = this.resolveDemoRegion(proxy)
    return {
      url: 'https://api.ip.sb/geoip',
      body: JSON.stringify({
        ip: region.ip,
        country_code: region.country,
        organization: region.asn,
      }),
      delay: (DEMO_BASE_LATENCY[proxy] ?? 65) + 18,
      chains: [proxy, 'Proxy'],
      error: null,
      epoch: 1,
      version: this.seq,
      route: `demo-route-${proxy}`,
      reused: false,
    }
  }

  async probeServices(proxy: string, names: string[]): Promise<ServiceProbeItem[]> {
    await new Promise((r) => setTimeout(r, 240))
    const all13 = [
      'google',
      'github',
      'youtube',
      'chatgpt',
      'claude',
      'gemini',
      'netflix',
      'disney-plus',
      'prime-video',
      'spotify',
      'tiktok',
      'discord',
      'bilibili',
    ]
    const targetNames = names.length > 0 ? names : all13
    const region = this.resolveDemoRegion(proxy).country
    const baseDelay = Math.max(18, DEMO_BASE_LATENCY[proxy] ?? 64)
    const now = Date.now()
    return targetNames.map((name, idx) => ({
      name,
      status:
        name === 'bilibili' && region !== 'SG' && region !== 'HK' && region !== 'TW'
          ? 'restricted'
          : name === 'tiktok' && (region === 'CH' || region === 'HK')
            ? 'unsupported-region'
            : 'available',
      region,
      delay: baseDelay + 10 + idx * 5,
      chains: [proxy, 'Proxy'],
      checkedAt: now,
      epoch: 1,
      version: this.seq,
    }))
  }

  async dnsQuery(name: string, qtype = 'A'): Promise<DnsQueryResult> {
    await new Promise((r) => setTimeout(r, 120))
    const clean = name.trim() || 'example.com'
    return {
      rcode: 0,
      answers: [
        {
          name: clean,
          rtype: qtype === 'AAAA' ? 28 : qtype === 'TXT' ? 16 : 1,
          ttl: 299,
          data:
            qtype === 'AAAA'
              ? '2001:db8::198:51:100:14'
              : qtype === 'TXT'
                ? '"v=spf1 -all"'
                : '198.51.100.14',
        },
      ],
      authorities: [],
      additionals: [],
    }
  }

  nextDemoLog(): LogEntry {
    const samples: Array<{ level: LogLevel; text: string }> = [
      { level: 'info', text: '[TCP] 172.19.0.1:51422 --> api.github.com:443 match DOMAIN-SUFFIX(github.com) using Proxy' },
      { level: 'debug', text: '[TUN] userspace stack rx=142840 txErr=0 active_tcp=3 active_udp=1' },
      { level: 'info', text: '[DNS] fake-ip resolved crates.io (A) in 12ms via DoH upstream' },
      { level: 'warning', text: '[OOM] memory watchdog report-only tick: rss=52.4 MiB / budget=90.0 MiB' },
    ]
    const pick = samples[Math.floor(Math.random() * samples.length)]
    return { level: pick.level, time: Date.now(), text: pick.text }
  }

  nextDemoDnsEntry(): DnsWatchEntry {
    const domains = ['api.github.com', 'crates.io', 'youtube.com', 'rust-lang.org', 'example.com']
    const domain = domains[this.nextDnsId % domains.length]
    this.nextDnsId += 1
    return {
      id: this.nextDnsId,
      domain,
      type: this.nextDnsId % 3 === 0 ? 'AAAA' : 'A',
      initiator: this.nextDnsId % 2 === 0 ? 'app' : 'rule',
      upstream: 'https://dns.google/dns-query',
      cached: this.nextDnsId % 3 === 1,
      answers: [this.nextDnsId % 3 === 0 ? '2001:db8::14' : '198.51.100.14'],
      rcode: 'NOERROR',
      delay: 8 + (this.nextDnsId % 24),
      time: Date.now(),
    }
  }

  listProfiles(): { activeId: string | null; profiles: ProfileRecord[] } {
    return {
      activeId: this.vpnState.activeProfileId,
      profiles: structuredClone(this.profiles),
    }
  }

  async importProfileUrl(name: string, url: string): Promise<ProfileRecord> {
    await new Promise((r) => setTimeout(r, 300))
    const trimmedName = name.trim() || new URL(url).hostname
    const record: ProfileRecord = {
      id: `prof-${Date.now()}`,
      name: trimmedName,
      sourceUrl: url.trim(),
      updatedAt: Date.now(),
      sizeBytes: 12_800 + Math.floor(Math.random() * 6000),
      nodeCount: 8,
    }
    this.profiles = [record, ...this.profiles]
    if (!this.vpnState.activeProfileId) {
      this.vpnState = { ...this.vpnState, activeProfileId: record.id }
      try {
        localStorage.setItem(DEMO_STORAGE_ACTIVE, record.id)
      } catch {
        // ignore
      }
      this.emitVpnState()
    }
    this.saveProfiles()
    return record
  }

  importProfileYaml(name: string, yaml: string): { ok: boolean; profile?: ProfileRecord; warnings?: CoreWarning[]; error?: string } {
    if (!yaml.trim()) return { ok: false, error: 'YAML content is empty.' }
    const nodeMatches = yaml.match(/^\s*-\s*name\s*:/gm)
    const record: ProfileRecord = {
      id: `yaml-${Date.now()}`,
      name: name.trim() || 'Local YAML Profile',
      sourceUrl: null,
      updatedAt: Date.now(),
      sizeBytes: new Blob([yaml]).size,
      nodeCount: nodeMatches ? nodeMatches.length : 4,
    }
    this.profiles = [record, ...this.profiles]
    if (!this.vpnState.activeProfileId) {
      this.vpnState = { ...this.vpnState, activeProfileId: record.id }
      try {
        localStorage.setItem(DEMO_STORAGE_ACTIVE, record.id)
      } catch {
        // ignore
      }
      this.emitVpnState()
    }
    this.saveProfiles()
    const warnings: CoreWarning[] = []
    if (!yaml.includes('proxies:') && !yaml.includes('proxy-providers:')) {
      warnings.push({
        level: 'warning',
        code: 'missing_proxies',
        path: 'proxies',
        message: 'No top-level proxies section detected; DIRECT fallback will remain active.',
      })
    }
    this.warnings = warnings
    return { ok: true, profile: record, warnings }
  }

  selectProfile(id: string): { ok: boolean; warnings: CoreWarning[]; error?: string } {
    const found = this.profiles.find((p) => p.id === id)
    if (!found) return { ok: false, warnings: [], error: 'Profile not found.' }
    this.vpnState = { ...this.vpnState, activeProfileId: found.id }
    try {
      localStorage.setItem(DEMO_STORAGE_ACTIVE, found.id)
    } catch {
      // ignore
    }
    this.emitVpnState()
    return { ok: true, warnings: this.getWarnings() }
  }

  async refreshProfile(id: string): Promise<{ ok: boolean; profile?: ProfileRecord; error?: string }> {
    await new Promise((r) => setTimeout(r, 260))
    const found = this.profiles.find((p) => p.id === id)
    if (!found) return { ok: false, error: 'Profile not found.' }
    found.updatedAt = Date.now()
    this.saveProfiles()
    return { ok: true, profile: structuredClone(found) }
  }

  deleteProfile(id: string): { ok: boolean; error?: string } {
    const existed = this.profiles.some((p) => p.id === id)
    if (!existed) {
      return { ok: false, error: 'Profile not found.' }
    }
    this.profiles = this.profiles.filter((p) => p.id !== id)
    if (this.vpnState.activeProfileId === id) {
      this.vpnState.activeProfileId = this.profiles[0]?.id ?? null
      if (!this.vpnState.activeProfileId && this.vpnState.state === 'CONNECTED') {
        this.vpnState = { ...this.vpnState, state: 'OFF', error: null, uptimeSec: 0 }
        this.general.tun.enable = false
        this.connections = []
      }
      try {
        if (this.vpnState.activeProfileId) {
          localStorage.setItem(DEMO_STORAGE_ACTIVE, this.vpnState.activeProfileId)
        } else {
          localStorage.removeItem(DEMO_STORAGE_ACTIVE)
        }
      } catch {
        // ignore
      }
    }
    this.saveProfiles()
    this.emitVpnState()
    return { ok: true }
  }

  listInstalledApps(): InstalledAppInfo[] {
    return structuredClone(DEMO_APPS)
  }

  getBypassPackages(): string[] {
    return [...this.bypassPackages]
  }

  setBypassPackages(packages: string[]): { ok: boolean; restartRequired: boolean } {
    this.bypassPackages = Array.from(new Set(packages))
    this.saveBypass()
    return { ok: true, restartRequired: this.vpnState.state === 'CONNECTED' }
  }
}
