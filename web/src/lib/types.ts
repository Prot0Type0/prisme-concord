export type TunnelMode = 'rule' | 'global' | 'direct'

export type VpnState = 'OFF' | 'STARTING' | 'CONNECTED' | 'STOPPING' | 'ERROR'

export type ThemeMode = 'light' | 'dark' | 'system'

export type NavTab = 'overview' | 'proxies' | 'profiles' | 'network' | 'companion' | 'settings'

export type TabTransitionStyle = 'slide' | 'fade'

export type LogLevel = 'debug' | 'info' | 'warning' | 'error' | 'silent'

export type FindProcessMode = 'always' | 'strict' | 'off'

export type BypassMode = 'blacklist' | 'whitelist'

export type GeoDbType = 'MMDB' | 'ASN' | 'GEOSITE'

export type ComposeOp = 'replace' | 'merge' | 'delete' | 'fill' | 'prepend' | 'append'

export interface ComposePatchEntry {
  op: ComposeOp
  path: string
  value?: unknown
}

export interface VpnStatus {
  state: VpnState
  error: string | null
  activeProfileId: string | null
  uptimeSec: number
}

export interface VpnSettings {
  bypassMode: BypassMode
  mtu: number
  ipv6: boolean
  bypassLan: boolean
  tunDns: string
  autoConnect: boolean
  testUrl: string
  testTimeoutMs: number
  testConcurrency: number
  logLevel: LogLevel
  findProcessMode: FindProcessMode
  unifiedDelay: boolean
  tcpConcurrent: boolean
  allowLan: boolean
  mixedPort: number
  backgroundMemoryTrim: boolean
  showNotificationSpeed: boolean
  // v5 Tailscale / Concord Mesh non-secret settings (#165 / #169)
  tailscaleEnabled: boolean
  tailscaleHostname: string
  tailscaleControlUrl: string
  tailscaleAcceptRoutes: boolean
  tailscaleExitNode: string
  tailscaleExitNodeAllowLan: boolean
  tailscaleEphemeral: boolean
  tailscaleDialerProxy: string
  tailscaleHasAuthKey: boolean
  // v6 Optional BYOK AI Companion non-secret settings (#187 / #189, default OFF)
  aiEnabled: boolean
  aiProvider: AiProvider
  aiBaseUrl: string
  aiModel: string
  aiSystemPrompt: string
  aiHasApiKey: boolean
}

export type AiProvider = 'openai' | 'gemini' | 'deepseek'

export interface AiModelsResult {
  models: string[]
  provider: AiProvider
}

export interface AiChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AiChatRequest {
  provider: AiProvider
  baseUrl: string
  model: string
  systemPrompt: string
  messages: AiChatMessage[]
  maxTokens?: number
  temperature?: number
}

export interface AiChatResponse {
  reply: string
  model?: string
  usage?: {
    promptTokens?: number
    completionTokens?: number
  }
}

export type AiActionType =
  | 'switch_proxy'
  | 'set_mode'
  | 'toggle_vpn'
  | 'run_latency_test'
  | 'probe_services'
  | 'toggle_bypass_app'
  | 'toggle_tailscale'
  | 'release_memory'
  | 'clear_dns_cache'
  | 'update_geodb'
  | 'propose_compose_patch'

export interface AiActionProposal {
  id: string
  type: AiActionType
  label: string
  params: Record<string, unknown>
}

export type MeshState =
  | 'running'
  | 'stopped'
  | 'starting'
  | 'needsLogin'
  | 'needsApproval'
  | 'failed'

export type MeshLoginState =
  | { state: 'idle' }
  | { state: 'fetching' }
  | { state: 'ready'; url: string }
  | { state: 'failed'; error: string }

export interface MeshPeer {
  id: string
  name: string
  dnsName: string
  addrs: string[]
  os: string
  online: boolean
  exitOption: boolean
  lastSeen: number
  keyExpiry: number
  routes: string[]
  rx: number
  tx: number
}

export interface MeshStatus {
  network: 'tailscale'
  state: MeshState
  login: MeshLoginState
  error?: string | null
  name: string
  own?: MeshPeer | null
  exitNode: string
  peers: MeshPeer[]
}

export interface MeshPingResult {
  latencyUs: number
  path: 'direct' | 'relay' | 'peer' | string
  via: string
}

export interface ProcessMemoryInfo {
  multiProcess: boolean
  uiProcess: {
    pid: number
    totalPssKb: number
    nativePssKb: number
    dalvikPssKb: number
    graphicsPssKb: number
  }
  vpnProcess: {
    pid: number
    running: boolean
    totalPssKb: number
    nativePssKb: number
    dalvikPssKb: number
    otherPssKb: number
  }
}

export interface BridgeInfo {
  platform: 'android' | 'demo'
  version: string
  rpcReady: boolean
  vpnState: VpnState
  vpnError?: string | null
  activeProfileId?: string | null
  ipcGeneration?: number
  safeTop?: number
  safeBottom?: number
}

export interface GeneralState {
  seq: number
  mode: TunnelMode
  logLevel: LogLevel
  ipv6: boolean
  allowLan: boolean
  mixedPort: number
  unifiedDelay: boolean
  tcpConcurrent: boolean
  sniffing: boolean
  findProcessMode: FindProcessMode
  tun: {
    enable: boolean
    device: string
    autoRoute: boolean
    mtu: number
  }
  selections: Record<string, string>
  fellBack?: boolean
}

export interface CoreStats {
  rss: number
  process?: {
    rssAnonBytes?: number | null
    physicalFootprintBytes?: number | null
    nativeHeapInUseBytes?: number | null
  } | null
  connections?: {
    open: number
    udpFlows: number
    natSlots: number
  } | null
  dns?: {
    mainCache: { used: number; limit: number }
    cacheEntries?: number | null
  } | null
  rules?: {
    mainTableBytes: number
    mainCount?: number | null
  } | null
  tun?: {
    rxPackets: number
    rxDropped: number
    txErrors: number
    tcpActive: number
    udpSessions: number
    dnsHijacked: number
  } | null
  runtime?: {
    workers: number
    aliveTasks: number
    globalQueueDepth: number
  } | null
  tailscale?: {
    goBytes?: number | null
  } | null
}

export interface TrafficSample {
  up: number
  down: number
  totalUp: number
  totalDown: number
}

export interface DelayRecord {
  time: number
  delay: number
}

export interface UrlHealth {
  url: string
  alive: boolean
  history: DelayRecord[]
}

export interface ProxyState {
  name: string
  udp: boolean
  alive: boolean
  history: DelayRecord[]
  extra: UrlHealth[]
}

export interface ProxyStates {
  proxies: ProxyState[]
}

export interface GroupInfo {
  name: string
  type: string
  now?: string | null
  all?: string[] | null
  testUrl: string
  expectedStatus?: string | null
  fixed?: string | null
  hidden: boolean
  icon: string
  emptyFallback: string
  history?: DelayRecord[]
  extra?: UrlHealth[]
}

export interface NodeInfo {
  name: string
  type: string
  provider?: string | null
  history?: DelayRecord[]
  extra?: UrlHealth[]
}

export interface ProxyGroups {
  order: string[]
  groups: GroupInfo[]
  nodes: NodeInfo[]
}

export interface ProxyDelta {
  order?: string[] | null
  groups?: GroupInfo[]
  nodes?: NodeInfo[]
  removed?: string[]
}

export interface DelayResult {
  name: string
  url: string
  value: number
}

export type DelayRunEvent =
  | { type: 'result'; name: string; url: string; value: number }
  | { type: 'done' }

export interface ConnectionInfo {
  id: number
  start: number
  network: 'tcp' | 'udp'
  sourceIp: string
  sourcePort: number
  destinationIp?: string | null
  destinationPort: number
  host?: string | null
  sniffHost?: string | null
  inboundType: string
  dnsMode?: string | null
  uid?: number | null
  process?: string | null
  chains: string[]
  rule: string
  rulePayload?: string
  upload: number
  download: number
  mitm?: boolean
}

export interface ConnectionDelta {
  opened?: ConnectionInfo[]
  closed?: number[]
  counters?: Array<{ id: number; upload: number; download: number }>
}

export interface RuleEntry {
  type: string
  payload: string
  target: string
}

export interface CoreWarning {
  level: string
  code?: string | null
  path: string
  message: string
  key?: string | null
  subject?: { kind: string; name: string } | null
}

export interface ServiceProbeItem {
  name: string
  status: string
  region?: string
  ip?: string
  delay?: number
  chains?: string[]
  checkedAt: number
  epoch: number
  version: number
}

export interface OutboundIpResult {
  url: string
  body: string
  delay: number
  chains: string[]
  error?: string | null
  epoch: number
  version: number
  route?: string | null
  reused?: boolean
}

export interface MitmCertificateInfo {
  pem: string
  fingerprint: string
  subject: string
  'not-before': string
  'not-after': string
}

export interface MitmModuleResourceStatus {
  url: string
  kind: 'script' | 'map-local' | 'jq'
  lines: number[]
  file?: string | null
  state: 'ok' | 'fetching' | 'failed' | 'missing'
  error?: { reason: string; detail: string } | null
}

export interface MitmModuleStatus {
  name: string
  enabled: boolean
  inForce: boolean
  problem?: { reason: string; detail?: string } | null
  off?: { reason: string } | null
  resources: MitmModuleResourceStatus[]
  refusedRules: Array<{ line: number; detail: string }>
  hostNetwork: {
    routeAddress?: string[]
    lines?: number[]
  }
}

export interface MitmModuleView {
  format: 'surge' | 'loon' | 'quantumult-x' | 'stash'
  meta: {
    name?: string | null
    desc?: string | null
    author?: string | null
  }
  off?: { reason: string } | null
  resources: Array<{ url: string; kind: string; lines: number[] }>
  declaredScripts: number[]
  asksConsent: boolean
  issues: Record<string, Array<{ index: number; kind: string; message: string }>>
  views: Record<string, Array<{ index: number; view: Record<string, unknown> }>>
  rules: Array<{ line: number; rule: string }>
  ignored: Array<{ line: number; text: string; reason: string }>
}

export interface MitmExchangeSummary {
  id: number
  start: string
  pending?: boolean
  duration: number
  method: string
  url: string
  status: number
  'request-size': number
  'response-size': number
  error?: string
  host: string
  path: string
  'content-type'?: string
  'status-class': string
  kind: string
  rewritten?: boolean
  'action-kinds'?: string[]
  answer?: string | null
  'connection-id'?: number | null
  app?: { process: string; 'process-path'?: string; uid?: number | null } | null
}

export interface MitmQueryAnswer {
  capturing: boolean
  since?: string | null
  version: number
  oldest: number
  held: number
  matched: number
  exchanges: MitmExchangeSummary[]
  next?: number | null
  'median-duration'?: number | null
}

export interface MitmScriptOutput {
  logs: string[]
  result?: string
  error?: string
}

export interface LogEntry {
  level: LogLevel
  time: number
  text: string
}

export interface DnsQueryAnswer {
  name: string
  rtype: number
  ttl: number
  data: string
}

export interface DnsQueryResult {
  rcode: number
  answers: DnsQueryAnswer[]
  authorities: DnsQueryAnswer[]
  additionals: DnsQueryAnswer[]
}

export interface DnsWatchEntry {
  id?: number
  domain: string
  type: string
  initiator: string
  upstream?: string
  cached?: boolean
  answers: string[]
  rcode?: string
  error?: string
  delay: number
  time: number
}

export interface ComposeReport {
  inbounds: number
  removed: string[]
  hostEffects: string[]
  unresolved: string[]
}

export interface ProfileRecord {
  id: string
  name: string
  sourceUrl?: string | null
  updatedAt: number
  sizeBytes: number
  nodeCount?: number
  yamlPreview?: string
  subscriptionUpload?: number | null
  subscriptionDownload?: number | null
  subscriptionTotal?: number | null
  subscriptionExpire?: number | null
  updateIntervalHours?: number | null
}

export interface InstalledAppInfo {
  packageName: string
  label: string
  isSystem: boolean
  iconUrl?: string | null
}

export interface CompanionPackManifest {
  schemaVersion: number
  id: string
  name: string
  version?: string
  author?: string
  license?: string
  accentHex?: string
  wallpapers?: {
    desktopDay?: string
    desktopNight?: string
    foldDay?: string
    foldNight?: string
    mobileDay?: string
    mobileNight?: string
  }
  companion?: {
    displayName?: string
    live2dManifest?: string
    fallbackSprite?: string
    moodSprites?: Record<string, string>
    defaultVariant?: string
    personaHint?: string
    dialogues?: Partial<Record<CompanionDialogueKey, CompanionDialogueValue>>
    interaction?: Live2dInteractionConfig
    variants?: Array<{
      id: string
      label: string
      themeHint?: 'light' | 'dark' | 'any'
      manifest?: string
      live2dManifest?: string
      fallbackSprite?: string
    }>
  }
}

export interface Live2dSwayConfig {
  amp?: number
  waveAmp?: number
  burstAmp?: number
  tipLag?: number
  springAmp?: number
  speed?: number
  dir?: number
  reachSpan?: number
  dropStart?: number
  dropSpan?: number
  stiffness?: number
  damping?: number
  breatheAmp?: number
  bodyFollowX?: number
  neckDecayU?: number
  neckDecayV?: number
  parallaxX?: number
  parallaxY?: number
}

export interface Live2dNeckFollowConfig {
  cutoffV?: number
  fadeSpanV?: number
  radiusU?: number
  radiusV?: number
  followX?: number
  followY?: number
}

export interface Live2dLayerSpec {
  id: string
  file?: string
  src?: string
  z: number
  uv?: [number, number, number, number]
  boxPx?: [number, number, number, number]
  texW?: number
  texH?: number
  grid?: [number, number]
  rig?:
    | 'body'
    | 'head'
    | 'arm'
    | 'skirt'
    | 'flex-appendage'
    | 'hair-back'
    | 'hair-front'
    | 'float'
    | 'ornament'
    | 'rigid'
    | string
  anchor?: 'root' | 'body' | 'neck' | 'head' | string
  pivot?: string | [number, number]
  neckFollow?: Live2dNeckFollowConfig
  zDepth?: number
  role?:
    | 'standard'
    | 'face-base'
    | 'eye-mask'
    | 'iris'
    | 'blink-half'
    | 'blink-closed'
    | 'blink-smile'
    | 'mouth'
    | string
  maskLayer?: string
  sway?: Live2dSwayConfig
  iris?: { maxShiftX?: number; maxShiftY?: number; sparkle?: number }
  blink?: { stage?: 'half' | 'closed' | string; fadeInStart?: number; fadeOutEnd?: number }
  mouth?: { channel?: 'open' | 'round' | 'smile' | string; weight?: number }
  opacity?: number
}

export interface Live2dVariantOverride {
  file?: string
  src?: string
  uv?: [number, number, number, number]
  texW?: number
  texH?: number
  opacity?: number
}

export interface Live2dVariantDef {
  label: string
  themeHint?: 'light' | 'dark' | 'any'
  overrides?: Record<string, string | null | Live2dVariantOverride>
}

export type CompanionDialogueKey =
  | 'connected'
  | 'highSpeed'
  | 'slow'
  | 'disconnected'
  | 'probePass'
  | 'headPat'
  | 'cheekTouch'
  | 'armTap'
  | 'poke'
  | 'night'

export type CompanionDialogueValue =
  | string[]
  | Partial<Record<'en' | 'zh-CN' | 'ja' | 'default', string[]>>

export interface Live2dInteractionConfig {
  headZoneV?: [number, number]
  faceZoneV?: [number, number]
  armZoneU?: number
  gyroScale?: number
}

export interface Live2dMoodConfig {
  blush?: number
  lidFloor?: number
  smileLid?: number
  mouthOpen?: number
  mouthRound?: number
  breathSpeed?: number
  headTiltZ?: number
  gazeBiasX?: number
  gazeBiasY?: number
  hipSwayScale?: number
  armLift?: number
  bounceAmp?: number
}

export interface Live2dRigManifest {
  schemaVersion?: number
  renderer?: 'soft-mesh-v1' | 'parallax-2d' | string
  canvasWidth?: number
  canvasHeight?: number
  width?: number
  height?: number
  camera?: {
    fovDeg?: number
    focusCenterY?: number
    halfSpanX?: number
    halfSpanY?: number
    maxYawDeg?: number
    maxPitchDeg?: number
  }
  anchors?: Record<string, [number, number]>
  layers: Live2dLayerSpec[]
  variants?: Record<string, Live2dVariantDef>
  moods?: Record<string, Live2dMoodConfig>
  personaHint?: string
  dialogues?: Partial<Record<CompanionDialogueKey, CompanionDialogueValue>>
  interaction?: Live2dInteractionConfig
}

export interface AppMetaInfo {
  versionName: string
  versionCode: number
  githubRepo: string
  githubUrl: string
  releasesUrl: string
  concordCommit: string
}

export interface UpdateCheckResult {
  status: 'unconfigured' | 'no_release' | 'up_to_date' | 'update_available' | 'error'
  currentVersion: string
  latestVersion?: string | null
  releaseName?: string | null
  publishedAt?: string | null
  notes?: string | null
  repoUrl?: string | null
  releasesUrl?: string | null
  releaseUrl?: string | null
  apkDownloadUrl?: string | null
  error?: string | null
}

export interface InstalledPack {
  id: string
  name: string
  author?: string
  accentHex?: string
  baseUrl?: string
  manifest: CompanionPackManifest
  /** Resolved blob/http URLs keyed by relative zip path */
  resolvedAssets?: Record<string, string>
  live2dRig?: Live2dRigManifest | null
  source: 'native' | 'browser' | 'preset'
}

export interface OpticalPreferences {
  themeMode: ThemeMode
  accentId: string
  glassTint: number
  glassBlur: number
  backdropIntensity: number
  reducedEffects: boolean
  tabTransition?: TabTransitionStyle
  labEnabled?: boolean
}

export interface NativePrismeBridge {
  getBridgeInfo?: () => string
  sendRpc?: (rawJson: string) => string
  getVpnState?: () => string
  startVpn?: () => void
  stopVpn?: () => void
  toggleVpn?: () => void
  restartVpn?: () => void
  setSystemBarStyle?: (isDark: boolean) => void
  listProfiles?: () => string
  importProfileUrl?: (reqId: string, name: string, url: string) => void
  importProfileYaml?: (name: string, yaml: string) => string
  pickProfileFile?: (reqId: string) => void
  selectProfile?: (id: string) => string
  refreshProfile?: (reqId: string, id: string) => void
  deleteProfile?: (id: string) => string
  listInstalledApps?: (reqId: string) => void
  getBypassPackages?: () => string
  setBypassPackages?: (packagesJson: string) => string
  listPacks?: () => string
  pickPackZip?: (reqId: string) => void
  setActivePack?: (packId: string) => string
  deletePack?: (packId: string) => string
  // v2 Bridge Contract (#109 / #111)
  getVpnSettings?: () => string
  updateVpnSettings?: (partialJson: string) => string
  getProcessMemoryInfo?: () => string
  exportMitmCertificate?: (pemText: string) => string
  openCaCertificateSettings?: () => string
  // v3 Bridge Contract (#147)
  applyCompose?: (reqId: string, payloadJson: string) => void
  getProcessMemoryInfoAsync?: (reqId: string) => void
  // v4 Bridge Contract (#157)
  getAppMeta?: () => string
  checkForUpdatesAsync?: (reqId: string) => void
  openExternalUrl?: (url: string) => string
  // v5 Bridge Contract (#169): Write-only Tailscale Auth Key
  setTailscaleAuthKey?: (reqId: string, key: string) => void
  // v6 Bridge Contract (#189 / #208): Optional BYOK AI Companion (default OFF)
  setAiApiKey?: (reqId: string, key: string) => void
  aiCompanionChatAsync?: (reqId: string, payloadJson: string) => void
  listAiModelsAsync?: (reqId: string) => void
  // v7 Bridge Contract: Native preferences JSON export & async settings apply
  exportPreferencesJson?: (jsonText: string) => string
  updateVpnSettingsAsync?: (reqId: string, partialJson: string) => void
  // v8 Bridge Contract: Deep Link & Open Tab pending queues
  consumePendingDeepLink?: () => string
  consumePendingOpenTab?: () => string
  // v9 Bridge Contract: Foreground-only native clipboard read
  readClipboardText?: () => string
  // v10 Bridge Contract: Native preferences JSON import via Android SAF
  pickPreferencesJson?: (reqId: string) => void
  // v11 Bridge Contract: Bounded LRU package label lookup
  resolveAppLabels?: (packagesJson: string) => string
}

export interface DeepLinkPayload {
  url: string
  name?: string
}

declare global {
  interface Window {
    PrismeConcordBridge?: NativePrismeBridge
    __prismeRpcMessage?: (rawJson: string) => void
    __prismeVpnState?: (stateJson: string) => void
    __prismeBridgeCallback?: (reqId: string, ok: boolean, payloadJson: string) => void
    __prismeInsets?: (topPx: number, bottomPx: number) => void
    __prismeIpcReconnected?: (infoJson: string) => void
    __prismeDeepLink?: (payloadJson: string) => void
    __prismeOpenTab?: (tabName: string) => void
    __prismeHandleBack?: () => boolean
    __prismeMemoryTrim?: (level: number) => void
    __prismeProgrammaticScrollAt?: number
  }
}
