import {
  scrubSensitiveText,
  validateProposalItem,
  type AiDiagnosticSnapshot,
} from './ai-actions'
import { validateAiBaseUrl } from './concord-rpc'
import { formatBytes, formatDuration, formatSpeed } from './format'
import { pickCompanionDialogue } from './pack-loader'
import type { ParsedOutboundIpSummary } from './proxy-selection'
import type {
  AiActionProposal,
  AiActionType,
  BypassMode,
  CompanionDialogueKey,
  CoreWarning,
  Live2dRigManifest,
  NavTab,
  TrafficSample,
  TunnelMode,
  VpnSettings,
} from './types'

export type CompanionEngineMode = 'local' | 'local-llm' | 'byok'

export type LocalSettingsCategory = 'general' | 'vpn' | 'core' | 'appearance'

export type LocalLabSubTab =
  | 'connections'
  | 'rules'
  | 'logs'
  | 'modules'
  | 'compose'
  | 'tailscale'

export interface LocalNavChip {
  label: string
  tab: NavTab
  settingsCategory?: LocalSettingsCategory
  labSubTab?: LocalLabSubTab
}

export type LocalStageMood = 'thinking' | 'interact' | 'happy' | 'alert' | 'calm'

export type LocalCompanionIntent =
  | 'help'
  | 'diagnose_health'
  | 'fastest_node'
  | 'set_mode'
  | 'vpn_control'
  | 'latency_test'
  | 'outbound_probe'
  | 'memory_trim'
  | 'tailscale_mesh'
  | 'traffic_connections'
  | 'dns_geodb'
  | 'feature_tips'
  | 'pack_info'
  | 'greeting_interact'
  | 'unknown_fallback'

export interface LocalCompanionPackSummary {
  id: string
  name: string
  displayName?: string
  personaHint?: string
  dialogues?: Live2dRigManifest['dialogues']
  hasVisual: boolean
  variantLabels?: string[]
}

export interface LocalRawProxyGroup {
  name: string
  type: string
  now: string
  candidates: Array<{ name: string; delayMs: number | null }>
}

export interface LocalCompanionContext {
  locale: 'en' | 'zh-CN' | 'ja'
  nowMs?: number
  snapshot: AiDiagnosticSnapshot
  /** Full unsanitized on-device proxy groups (zero 8-group / 16-member truncation, exact raw names for action params). */
  rawGroups?: LocalRawProxyGroup[]
  vpnError?: string | null
  uptimeSec?: number
  profilesCount?: number
  rulesCount?: number
  warnings?: CoreWarning[]
  traffic?: TrafficSample
  outboundIp?: ParsedOutboundIpSummary | null
  proxyChain?: string[]
  selectableGroupName?: string
  selectableGroupNow?: string | null
  fastestAltNode?: { name: string; delayMs: number } | null
  favoriteNodes?: string[]
  bypassMode?: BypassMode
  bypassCount?: number
  uiPssMb?: number | null
  backgroundMemoryTrim?: boolean
  unifiedDelay?: boolean
  tcpConcurrent?: boolean
  ipv6?: boolean
  allowLan?: boolean
  activePack?: LocalCompanionPackSummary | null
  hasApiKey?: boolean
  turnCount?: number
}

export interface LocalCompanionReply {
  intent: LocalCompanionIntent
  text: string
  actions: AiActionProposal[]
  navChips?: LocalNavChip[]
  followUps?: string[]
  stageMood: LocalStageMood
  stageReaction?: 'headPat' | 'poke' | null
}

type Locale = 'en' | 'zh-CN' | 'ja'

const LOCAL_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  '/help',
  '/diag',
  '/fastest',
  '/mode',
  '/vpn',
  '/test',
  '/probe',
  '/ip',
  '/memory',
  '/tailscale',
  '/traffic',
  '/dns',
  '/geodb',
  '/tips',
  '/pack',
])

const AUTO_MANAGED_GROUP_TYPES: ReadonlySet<string> = new Set([
  'urltest',
  'fallback',
  'loadbalance',
  'load-balance',
])

function loc<T>(locale: Locale, table: { en: T; 'zh-CN': T; ja: T }): T {
  return table[locale] ?? table.en
}

function stripUnsafeUiChars(raw: string, maxLen = 80): string {
  return raw
    .replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function sanitizeDisplayName(raw?: string | null): string {
  if (!raw) return ''
  return stripUnsafeUiChars(scrubSensitiveText(raw), 48)
}

function sanitizeUntrustedSnippet(raw?: string | null, maxLen = 140): string {
  if (!raw) return ''
  return stripUnsafeUiChars(scrubSensitiveText(raw), maxLen)
}

/**
 * Strictly checks whether an AI Base URL targets a valid local loopback endpoint
 * (`127.0.0.1` or `localhost`) passing the same `validateAiBaseUrl` rules enforced by
 * `concordRpc.aiCompanionChat` and Android `VpnSettingsStore`.
 */
export function isLoopbackAiBaseUrl(baseUrl: string): boolean {
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  if (!trimmed) return false
  if (!validateAiBaseUrl(trimmed).ok) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    return host === '127.0.0.1' || host === 'localhost'
  } catch {
    return false
  }
}

export function resolveCompanionEngineMode(
  vpnSettings: Pick<VpnSettings, 'aiHasApiKey' | 'aiBaseUrl'>,
  forceLocal = false
): CompanionEngineMode {
  if (forceLocal) return 'local'
  if (vpnSettings.aiHasApiKey) return 'byok'
  if (isLoopbackAiBaseUrl(vpnSettings.aiBaseUrl)) return 'local-llm'
  return 'local'
}

export function isLocalSlashCommand(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return false
  const cmd = trimmed.split(/\s+/, 1)[0]?.toLowerCase() ?? ''
  return LOCAL_SLASH_COMMANDS.has(cmd)
}

interface RawProposalCandidate {
  type: AiActionType
  label: string
  params: Record<string, unknown>
}

function buildValidatedProposals(
  candidates: RawProposalCandidate[],
  maxCount = 3
): AiActionProposal[] {
  const out: AiActionProposal[] = []
  const seenKey = new Set<string>()
  for (const item of candidates) {
    if (out.length >= maxCount) break
    const validated = validateProposalItem(item, out.length)
    if (!validated) continue
    const dedupeKey = `${validated.type}:${JSON.stringify(validated.params)}`
    if (seenKey.has(dedupeKey)) continue
    seenKey.add(dedupeKey)
    out.push(validated)
  }
  return out
}

function dedupeNavChips(chips: LocalNavChip[], maxCount = 3): LocalNavChip[] {
  const out: LocalNavChip[] = []
  const seen = new Set<string>()
  for (const chip of chips) {
    if (out.length >= maxCount) break
    const key = `${chip.tab}:${chip.settingsCategory ?? ''}:${chip.labSubTab ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(chip)
  }
  return out
}

function modeLabel(mode: TunnelMode, locale: Locale): string {
  if (mode === 'rule') return loc(locale, { en: 'Rule', 'zh-CN': '规则', ja: 'ルール' })
  if (mode === 'global') return loc(locale, { en: 'Global', 'zh-CN': '全局', ja: 'グローバル' })
  return loc(locale, { en: 'Direct', 'zh-CN': '直连', ja: 'ダイレクト' })
}

function vpnStateLabel(state: AiDiagnosticSnapshot['vpnState'], locale: Locale): string {
  switch (state) {
    case 'CONNECTED':
      return loc(locale, { en: 'Connected', 'zh-CN': '已连接', ja: '接続中' })
    case 'STARTING':
      return loc(locale, { en: 'Starting', 'zh-CN': '启动中', ja: '起動中' })
    case 'STOPPING':
      return loc(locale, { en: 'Stopping', 'zh-CN': '停止中', ja: '停止中' })
    case 'ERROR':
      return loc(locale, { en: 'Error', 'zh-CN': '异常', ja: 'エラー' })
    default:
      return loc(locale, { en: 'Disconnected', 'zh-CN': '未连接', ja: '未接続' })
  }
}

function formatDelayLabel(delayMs: number | null | undefined, locale: Locale): string {
  if (delayMs === null || delayMs === undefined) {
    return loc(locale, { en: 'untested', 'zh-CN': '未测速', ja: '未計測' })
  }
  if (delayMs === -1) {
    return loc(locale, { en: 'timeout', 'zh-CN': '超时', ja: 'タイムアウト' })
  }
  if (delayMs < 0) {
    return loc(locale, { en: 'error', 'zh-CN': '测速失败', ja: 'エラー' })
  }
  return `${delayMs}ms`
}

function resolveHour(nowMs?: number): number {
  const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
  return new Date(ts).getHours()
}

function getTimeBucket(hour: number): 'morning' | 'afternoon' | 'evening' | 'night' {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 18) return 'afternoon'
  if (hour >= 18 && hour < 22) return 'evening'
  return 'night'
}

function pickPackMoodLine(ctx: LocalCompanionContext): string | null {
  const dialogues = ctx.activePack?.dialogues
  if (!dialogues) return null
  const hour = resolveHour(ctx.nowMs)
  const highSpeed =
    ctx.snapshot.vpnState === 'CONNECTED' && (ctx.traffic?.down ?? 0) >= 2_000_000
  const slow =
    ctx.snapshot.vpnState === 'CONNECTED' &&
    typeof ctx.snapshot.activeDelayMs === 'number' &&
    (ctx.snapshot.activeDelayMs < 0 || ctx.snapshot.activeDelayMs > 320)

  let key: CompanionDialogueKey = 'connected'
  if (ctx.snapshot.vpnState === 'OFF' || ctx.snapshot.vpnState === 'ERROR') {
    key = 'disconnected'
  } else if (highSpeed) {
    key = 'highSpeed'
  } else if (slow) {
    key = 'slow'
  } else if (hour >= 22 || hour < 6) {
    key = 'night'
  }

  const picked = pickCompanionDialogue(dialogues, key, ctx.locale, '', ctx.turnCount ?? 0)
  return picked ? stripUnsafeUiChars(picked, 120) : null
}

function getPackLabel(ctx: LocalCompanionContext): string {
  return (
    sanitizeDisplayName(ctx.activePack?.displayName) ||
    sanitizeDisplayName(ctx.activePack?.name)
  )
}

export function buildLocalGreeting(ctx: LocalCompanionContext): string {
  const { locale, snapshot } = ctx
  const bucket = getTimeBucket(resolveHour(ctx.nowMs))
  const name = getPackLabel(ctx)
  const namePrefix = name ? `${name} · ` : ''
  const packLine = pickPackMoodLine(ctx)

  const salutation =
    bucket === 'morning'
      ? loc(locale, { en: 'Good morning', 'zh-CN': '早上好', ja: 'おはようございます' })
      : bucket === 'afternoon'
        ? loc(locale, { en: 'Good afternoon', 'zh-CN': '下午好', ja: 'こんにちは' })
        : bucket === 'evening'
          ? loc(locale, { en: 'Good evening', 'zh-CN': '晚上好', ja: 'こんばんは' })
          : loc(locale, { en: 'Quiet night shift', 'zh-CN': '夜深了', ja: '静かな夜ですね' })

  if (ctx.profilesCount === 0) {
    return loc(locale, {
      en: `${namePrefix}${salutation}. No profile is imported yet — ask /diag or /tips to get started offline.`,
      'zh-CN': `${namePrefix}${salutation}。当前还没有导入订阅配置，发一句 /diag 或 /tips 即可离线引导配置。`,
      ja: `${namePrefix}${salutation}。プロファイルが未導入です。/diag や /tips でオフライン案内できます。`,
    })
  }

  const node = sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)
  const delayStr =
    typeof snapshot.activeDelayMs === 'number' && snapshot.activeDelayMs > 0
      ? ` (${snapshot.activeDelayMs}ms)`
      : ''

  if (packLine) {
    return `${namePrefix}${salutation}. ${packLine}`
  }

  if (snapshot.vpnState === 'CONNECTED') {
    return loc(locale, {
      en: `${namePrefix}${salutation}. Tunnel is live via ${node}${delayStr} (${modeLabel(snapshot.mode, locale)}). Try /diag or /fastest anytime.`,
      'zh-CN': `${namePrefix}${salutation}。当前已连接 ${node}${delayStr}（${modeLabel(snapshot.mode, locale)}模式），随时可以问我网络体检或推荐最快节点。`,
      ja: `${namePrefix}${salutation}。現在 ${node}${delayStr}（${modeLabel(snapshot.mode, locale)}）で接続中です。/diag や /fastest で確認できます。`,
    })
  }

  return loc(locale, {
    en: `${namePrefix}${salutation}. VPN is ${vpnStateLabel(snapshot.vpnState, locale)} (${modeLabel(snapshot.mode, locale)}). Ask /diag, /vpn on, or /help — 100% offline.`,
    'zh-CN': `${namePrefix}${salutation}。当前 VPN ${vpnStateLabel(snapshot.vpnState, locale)}（${modeLabel(snapshot.mode, locale)}模式），发 /diag、/vpn on 或 /help 即可完全离线诊断。`,
    ja: `${namePrefix}${salutation}。現在 VPN は${vpnStateLabel(snapshot.vpnState, locale)}です（${modeLabel(snapshot.mode, locale)}）。/diag や /vpn on、/help をオフラインで使えます。`,
  })
}

export function getAdaptiveQuickPrompts(
  ctx: LocalCompanionContext,
  _mode: CompanionEngineMode
): string[] {
  const { locale, snapshot } = ctx

  if (ctx.profilesCount === 0) {
    return loc(locale, {
      en: ['Run health check', 'Tips & commands', '/help'],
      'zh-CN': ['做一次网络体检', '功能技巧与指令', '/help'],
      ja: ['回線ヘルスチェック', 'ヒントとコマンド', '/help'],
    })
  }

  if (snapshot.vpnState === 'OFF' || snapshot.vpnState === 'ERROR') {
    return loc(locale, {
      en: ['Run health check', 'Connect VPN', 'Tips & commands'],
      'zh-CN': ['做一次网络体检', '连接 VPN', '功能技巧与指令'],
      ja: ['回線ヘルスチェック', 'VPN に接続', 'ヒントとコマンド'],
    })
  }

  if (snapshot.mode === 'direct') {
    return loc(locale, {
      en: ['Switch to Rule mode', 'Run health check', 'Pick fastest node'],
      'zh-CN': ['切换到规则模式', '做一次网络体检', '推荐最快节点'],
      ja: ['ルールモードに切替', '回線ヘルスチェック', '最速ノードを提案'],
    })
  }

  const isSlow =
    typeof snapshot.activeDelayMs === 'number' &&
    (snapshot.activeDelayMs < 0 || snapshot.activeDelayMs > 320)

  if (isSlow || ctx.fastestAltNode) {
    return loc(locale, {
      en: ['Why is it slow?', 'Pick fastest node', 'Check RAM & Tailscale'],
      'zh-CN': ['为什么变慢了？', '推荐最快节点', '查看内存与 Tailscale'],
      ja: ['なぜ遅いの？', '最速ノードを提案', 'メモリと Tailscale を確認'],
    })
  }

  return loc(locale, {
    en: ['Run health check', 'Pick fastest node', 'Check RAM & Tailscale', 'Tips & commands'],
    'zh-CN': ['做一次网络体检', '推荐最快节点', '查看内存与 Tailscale', '功能技巧与指令'],
    ja: ['回線ヘルスチェック', '最速ノードを提案', 'メモリと Tailscale を確認', 'ヒントとコマンド'],
  })
}

function resolveGroups(ctx: LocalCompanionContext): LocalRawProxyGroup[] {
  if (ctx.rawGroups && ctx.rawGroups.length > 0) {
    return ctx.rawGroups
  }
  return ctx.snapshot.groups.map((g) => ({
    name: g.name,
    type: g.type,
    now: g.now,
    candidates: g.topCandidates,
  }))
}

function findGroupByName(ctx: LocalCompanionContext, name?: string | null): LocalRawProxyGroup | null {
  if (!name) return null
  return resolveGroups(ctx).find((g) => g.name === name) ?? null
}

function getTargetGroup(ctx: LocalCompanionContext): LocalRawProxyGroup | null {
  const groups = resolveGroups(ctx)
  const preferred = ctx.selectableGroupName || ctx.snapshot.activeGroup
  if (preferred) {
    const exact = groups.find((g) => g.name === preferred)
    if (exact) return exact
  }
  const activeGrp = groups.find((g) => g.name === ctx.snapshot.activeGroup)
  if (activeGrp) return activeGrp
  return groups[0] ?? null
}

function handleHelp(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale } = ctx
  const text = loc(locale, {
    en: [
      'Offline Companion Commands (zero network · 100% on-device):',
      '• /diag — 7-point VPN, route, latency, RAM & GeoDB health check',
      '• /fastest — Rank tested nodes & suggest fastest switch',
      '• /mode [rule|global|direct] — Inspect or switch routing mode',
      '• /vpn [on|off|restart] — Connect, disconnect, or restart tunnel',
      '• /test — Run latency test on active group',
      '• /probe or /ip — Show outbound IP & 13-service unlock status',
      '• /memory — Check :vpn / UI PSS, connections & trim RAM',
      '• /tailscale — Check or toggle Tailscale mesh',
      '• /traffic — Live throughput & active flows summary',
      '• /dns · /geodb — Clear DNS cache or update GeoDB',
      '• /tips · /pack — Prisme Concord feature guide & active pack info',
    ].join('\n'),
    'zh-CN': [
      '本地离线伙伴指令（零外部请求 · 所有改动均需手动确认）：',
      '• /diag — 7 项网络、节点、延迟、内存与 GeoDB 一键体检',
      '• /fastest — 列出已测速最快的 5 个节点并给出切换建议',
      '• /mode [rule|global|direct] — 查看或切换规则 / 全局 / 直连模式',
      '• /vpn [on|off|restart] — 连接、断开或重启 VPN 隧道',
      '• /test — 对当前策略组执行延迟测试',
      '• /probe 或 /ip — 查看出口 IP 与 13 项流媒体/AI 解锁状态',
      '• /memory — 查看 :vpn / UI 进程内存、连接数并释放缓冲池',
      '• /tailscale — 查看或开关 Tailscale 组网',
      '• /traffic — 查看实时上下行速度与累计流量',
      '• /dns · /geodb — 清除 DNS 缓存或更新 GeoDB 规则库',
      '• /tips · /pack — 功能技巧指南与当前扩展包状态',
    ].join('\n'),
    ja: [
      'ローカル相棒コマンド（外部通信ゼロ・操作はすべて手動確認制）：',
      '• /diag — VPN・経路・遅延・メモリ・GeoDB の 7 項目ヘルスチェック',
      '• /fastest — 計測済みノードを速度順に並べ最速候補を提案',
      '• /mode [rule|global|direct] — ルール / グローバル / ダイレクトを確認・切替',
      '• /vpn [on|off|restart] — VPN の接続・切断・再起動',
      '• /test — 現在のグループの遅延を一括計測',
      '• /probe または /ip — 出口 IP と 13 サービスのアンロック状況',
      '• /memory — :vpn / UI の PSS・接続数を確認してメモリ解放',
      '• /tailscale — Tailscale メッシュの状態確認と切替',
      '• /traffic — リアルタイム通信速度と累計トラフィック',
      '• /dns · /geodb — DNS キャッシュ削除 / GeoDB 更新',
      '• /tips · /pack — 便利な使い方と現在の拡張パック情報',
    ].join('\n'),
  })

  return {
    intent: 'help',
    text,
    actions: [],
    followUps: ['/diag', '/fastest', '/tips'],
    stageMood: 'calm',
  }
}

function handleDiagnoseHealth(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const lines: string[] = []
  const rawProposals: RawProposalCandidate[] = []
  const navChips: LocalNavChip[] = []
  let hasAlert = false

  const targetGroup = getTargetGroup(ctx)
  const testGroupName =
    ctx.selectableGroupName || targetGroup?.name || snapshot.activeGroup || 'Proxy'

  // 1. Profile check
  if (ctx.profilesCount === 0) {
    hasAlert = true
    lines.push(
      loc(locale, {
        en: '1. Profiles: None installed yet. Import a Clash / Concord YAML subscription or local file first.',
        'zh-CN': '1. 配置文件：尚未导入任何配置，请先导入订阅链接或本地 YAML 文件。',
        ja: '1. プロファイル：未導入です。まずサブスクリプション URL またはローカル YAML を取り込んでください。',
      })
    )
    navChips.push({
      label: loc(locale, { en: 'Open Profiles', 'zh-CN': '前往配置页', ja: 'プロファイルを開く' }),
      tab: 'profiles',
    })
  } else {
    const profileLabel = sanitizeUntrustedSnippet(snapshot.activeProfile || 'Profile', 48)
    const countSuffix =
      typeof ctx.profilesCount === 'number' && ctx.profilesCount > 0
        ? ` (${ctx.profilesCount})`
        : ''
    lines.push(
      loc(locale, {
        en: `1. Profile: ${profileLabel}${countSuffix} active.`,
        'zh-CN': `1. 配置文件：当前激活「${profileLabel}」${countSuffix}。`,
        ja: `1. プロファイル：「${profileLabel}」${countSuffix} を使用中。`,
      })
    )
  }

  // 2. VPN state & scrubbed error
  const cleanErr = sanitizeUntrustedSnippet(ctx.vpnError, 120)
  if (snapshot.vpnState === 'ERROR') {
    hasAlert = true
    lines.push(
      loc(locale, {
        en: `2. VPN Tunnel: ERROR${cleanErr ? ` — ${cleanErr}` : ''}. Restarting the tunnel is recommended.`,
        'zh-CN': `2. VPN 隧道：异常${cleanErr ? `（${cleanErr}）` : ''}，建议重新启动隧道。`,
        ja: `2. VPN トンネル：エラー${cleanErr ? `（${cleanErr}）` : ''}。再起動をおすすめします。`,
      })
    )
    if (ctx.profilesCount !== 0) {
      rawProposals.push({
        type: 'toggle_vpn',
        label: loc(locale, { en: 'Restart VPN', 'zh-CN': '重启 VPN', ja: 'VPN を再起動' }),
        params: { target: 'restart' },
      })
    }
  } else if (snapshot.vpnState === 'OFF') {
    lines.push(
      loc(locale, {
        en: '2. VPN Tunnel: Disconnected.',
        'zh-CN': '2. VPN 隧道：未连接。',
        ja: '2. VPN トンネル：未接続です。',
      })
    )
    if (ctx.profilesCount !== 0) {
      rawProposals.push({
        type: 'toggle_vpn',
        label: loc(locale, { en: 'Connect VPN', 'zh-CN': '连接 VPN', ja: 'VPN に接続' }),
        params: { target: 'start' },
      })
    }
  } else {
    const upStr =
      typeof ctx.uptimeSec === 'number' && ctx.uptimeSec > 0
        ? ` · ${formatDuration(ctx.uptimeSec)}`
        : ''
    lines.push(
      loc(locale, {
        en: `2. VPN Tunnel: ${vpnStateLabel(snapshot.vpnState, locale)}${upStr}.`,
        'zh-CN': `2. VPN 隧道：${vpnStateLabel(snapshot.vpnState, locale)}${upStr}。`,
        ja: `2. VPN トンネル：${vpnStateLabel(snapshot.vpnState, locale)}${upStr}。`,
      })
    )
  }

  // 3. Direct-mode trap
  if (snapshot.mode === 'direct') {
    hasAlert = true
    lines.push(
      loc(locale, {
        en: '3. Routing Mode: Direct — all traffic bypasses proxy nodes! Switch to Rule mode to restore proxying.',
        'zh-CN': '3. 路由模式：当前处于「直连模式」，所有流量都会绕过代理节点！建议切回规则模式。',
        ja: '3. ルーティング：現在「ダイレクト」モードのため全通信がプロキシを迂回しています。ルールモードへの切替をおすすめします。',
      })
    )
    rawProposals.push({
      type: 'set_mode',
      label: loc(locale, { en: 'Switch to Rule Mode', 'zh-CN': '切换为规则模式', ja: 'ルールモードへ切替' }),
      params: { mode: 'rule' },
    })
  } else {
    lines.push(
      loc(locale, {
        en: `3. Routing Mode: ${modeLabel(snapshot.mode, locale)}${typeof ctx.rulesCount === 'number' ? ` (${ctx.rulesCount} rules)` : ''}.`,
        'zh-CN': `3. 路由模式：${modeLabel(snapshot.mode, locale)}模式${typeof ctx.rulesCount === 'number' ? `（${ctx.rulesCount} 条规则）` : ''}。`,
        ja: `3. ルーティング：${modeLabel(snapshot.mode, locale)}モード${typeof ctx.rulesCount === 'number' ? `（${ctx.rulesCount} ルール）` : ''}。`,
      })
    )
  }

  // 4. Active chain, delay & fastest alt
  const chainStr =
    ctx.proxyChain && ctx.proxyChain.length > 0
      ? ctx.proxyChain.map((s) => sanitizeUntrustedSnippet(s, 40)).join(' → ')
      : `${sanitizeUntrustedSnippet(snapshot.activeGroup || 'Proxy', 40)} → ${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)}`
  const delayText = formatDelayLabel(snapshot.activeDelayMs, locale)
  const isTimedOut = typeof snapshot.activeDelayMs === 'number' && snapshot.activeDelayMs < 0
  const isElevated = typeof snapshot.activeDelayMs === 'number' && snapshot.activeDelayMs > 320
  if (isTimedOut || isElevated) hasAlert = true

  const inferredAlt =
    ctx.fastestAltNode ??
    (() => {
      if (!targetGroup || AUTO_MANAGED_GROUP_TYPES.has(targetGroup.type.toLowerCase())) {
        return null
      }
      const best = targetGroup.candidates
        .filter(
          (c): c is { name: string; delayMs: number } =>
            c.name !== 'DIRECT' &&
            c.name !== 'REJECT' &&
            c.name !== snapshot.activeNode &&
            c.name !== targetGroup.now &&
            typeof c.delayMs === 'number' &&
            c.delayMs > 0
        )
        .sort((a, b) => a.delayMs - b.delayMs)[0]
      return best ?? null
    })()

  const switchGroup = (() => {
    if (ctx.fastestAltNode && ctx.selectableGroupName) {
      const sel = findGroupByName(ctx, ctx.selectableGroupName)
      if (!sel) return ctx.selectableGroupName
      if (
        !AUTO_MANAGED_GROUP_TYPES.has(sel.type.toLowerCase()) &&
        sel.candidates.some((c) => c.name === ctx.fastestAltNode?.name)
      ) {
        return sel.name
      }
      return ''
    }
    if (targetGroup && !AUTO_MANAGED_GROUP_TYPES.has(targetGroup.type.toLowerCase())) {
      return targetGroup.name
    }
    return ''
  })()

  let altNote = ''
  if (
    inferredAlt &&
    snapshot.mode !== 'direct' &&
    inferredAlt.name !== snapshot.activeNode &&
    (snapshot.activeDelayMs == null ||
      snapshot.activeDelayMs < 0 ||
      snapshot.activeDelayMs > inferredAlt.delayMs + 40)
  ) {
    const altName = sanitizeUntrustedSnippet(inferredAlt.name, 48)
    altNote = loc(locale, {
      en: ` Faster alternative available: ${altName} (${inferredAlt.delayMs}ms).`,
      'zh-CN': ` 发现更快的备用节点：${altName}（${inferredAlt.delayMs}ms）。`,
      ja: ` より高速な候補：${altName}（${inferredAlt.delayMs}ms）。`,
    })
    if (switchGroup) {
      rawProposals.push({
        type: 'switch_proxy',
        label: loc(locale, {
          en: `Switch to ${altName} (${inferredAlt.delayMs}ms)`,
          'zh-CN': `切换到 ${altName}（${inferredAlt.delayMs}ms）`,
          ja: `${altName}（${inferredAlt.delayMs}ms）へ切替`,
        }),
        params: { group: switchGroup, proxy: inferredAlt.name },
      })
    }
  } else if (
    snapshot.vpnState === 'CONNECTED' &&
    snapshot.mode !== 'direct' &&
    (snapshot.activeDelayMs == null || snapshot.activeDelayMs < 0)
  ) {
    const testGroupDisplay = sanitizeUntrustedSnippet(testGroupName, 48)
    rawProposals.push({
      type: 'run_latency_test',
      label: loc(locale, {
        en: `Test Latency (${testGroupDisplay})`,
        'zh-CN': `测试 ${testGroupDisplay} 节点延迟`,
        ja: `${testGroupDisplay} の遅延を計測`,
      }),
      params: { group: testGroupName },
    })
  }
  lines.push(
    loc(locale, {
      en: `4. Active Route: ${chainStr} · ${delayText}.${altNote}`,
      'zh-CN': `4. 当前链路：${chainStr} · ${delayText}。${altNote}`,
      ja: `4. 現在の経路：${chainStr} · ${delayText}。${altNote}`,
    })
  )

  // 5. Outbound IP & 13-service unlock summary
  const okServices = snapshot.services.filter((s) => s.status === 'available').length
  const totalServices = snapshot.services.length
  if (ctx.outboundIp?.error) {
    hasAlert = true
    const cleanIpErr = sanitizeUntrustedSnippet(ctx.outboundIp.error, 80)
    lines.push(
      loc(locale, {
        en: `5. Outbound & Unlock: IP probe failed (${cleanIpErr}).`,
        'zh-CN': `5. 出口与解锁：出口 IP 探测失败（${cleanIpErr}）。`,
        ja: `5. 出口・アンロック：出口 IP 確認に失敗しました（${cleanIpErr}）。`,
      })
    )
  } else if (ctx.outboundIp || totalServices > 0) {
    const ipPart = ctx.outboundIp
      ? [
          stripUnsafeUiChars(ctx.outboundIp.ip, 48),
          stripUnsafeUiChars(ctx.outboundIp.cc, 12),
          stripUnsafeUiChars(ctx.outboundIp.org, 40),
        ]
          .filter(Boolean)
          .join(' · ')
      : loc(locale, { en: 'IP not probed', 'zh-CN': '未探测出口 IP', ja: '出口 IP 未確認' })
    const svcPart =
      totalServices > 0
        ? loc(locale, {
            en: `${okServices}/${totalServices} services unlocked`,
            'zh-CN': `${okServices}/${totalServices} 项服务已解锁`,
            ja: `${okServices}/${totalServices} サービス利用可能`,
          })
        : loc(locale, { en: 'services not probed', 'zh-CN': '服务未探测', ja: 'サービス未計測' })
    lines.push(
      loc(locale, {
        en: `5. Outbound & Unlock: ${ipPart} · ${svcPart}.`,
        'zh-CN': `5. 出口与解锁：${ipPart} · ${svcPart}。`,
        ja: `5. 出口・アンロック：${ipPart} · ${svcPart}。`,
      })
    )
  } else {
    lines.push(
      loc(locale, {
        en: '5. Outbound & Unlock: Not probed yet.',
        'zh-CN': '5. 出口与解锁：尚未执行探测。',
        ja: '5. 出口・アンロック：未計測です。',
      })
    )
    if (snapshot.vpnState === 'CONNECTED') {
      rawProposals.push({
        type: 'probe_services',
        label: loc(locale, {
          en: 'Probe Outbound & Services',
          'zh-CN': '探测出口 IP 与服务解锁',
          ja: '出口 IP とアンロックを計測',
        }),
        params: {},
      })
    }
  }

  // 6. Memory, connections, DNS cache & whitelist-0 split-tunnel trap
  const memParts: string[] = []
  if (typeof snapshot.memory.vpnPssMb === 'number') {
    memParts.push(`:vpn ${snapshot.memory.vpnPssMb} MB`)
  } else if (typeof snapshot.memory.rssMb === 'number') {
    memParts.push(`RSS ${snapshot.memory.rssMb} MB`)
  }
  if (typeof ctx.uiPssMb === 'number') {
    memParts.push(`UI ${ctx.uiPssMb} MB`)
  }
  memParts.push(
    loc(locale, {
      en: `${snapshot.memory.openConnections} conns`,
      'zh-CN': `${snapshot.memory.openConnections} 活跃连接`,
      ja: `${snapshot.memory.openConnections} 接続`,
    })
  )
  memParts.push(`DNS ${snapshot.memory.dnsCacheUsed}`)

  const highRam =
    (typeof snapshot.memory.vpnPssMb === 'number' && snapshot.memory.vpnPssMb >= 100) ||
    (typeof ctx.uiPssMb === 'number' && ctx.uiPssMb >= 260) ||
    (typeof snapshot.memory.rssMb === 'number' && snapshot.memory.rssMb >= 120)
  if (highRam) {
    rawProposals.push({
      type: 'release_memory',
      label: loc(locale, {
        en: 'Trim Concord Memory Pool',
        'zh-CN': '释放内核内存缓冲池',
        ja: 'コアメモリを解放',
      }),
      params: {},
    })
  }
  if (snapshot.memory.dnsCacheUsed >= 800) {
    rawProposals.push({
      type: 'clear_dns_cache',
      label: loc(locale, {
        en: 'Clear DNS Cache',
        'zh-CN': '清除 DNS 缓存',
        ja: 'DNS キャッシュを削除',
      }),
      params: {},
    })
  }

  const whitelistTrap = ctx.bypassMode === 'whitelist' && (ctx.bypassCount ?? 0) === 0
  if (whitelistTrap) {
    hasAlert = true
    navChips.push({
      label: loc(locale, { en: 'Per-App Routing', 'zh-CN': '检查分应用代理', ja: 'アプリ別ルーティング' }),
      tab: 'profiles',
    })
  }
  const trapNote = whitelistTrap
    ? loc(locale, {
        en: ' Warning: Whitelist mode has 0 apps selected — all device traffic currently goes through VPN.',
        'zh-CN': ' 注意：分应用处于「白名单」但未选任何应用，当前整机流量都会走 VPN。',
        ja: ' 注意：ホワイトリストモードで選択アプリが 0 件のため、端末全体の通信が VPN 経由になっています。',
      })
    : ''
  lines.push(
    loc(locale, {
      en: `6. Memory & Split-Tunnel: ${memParts.join(' · ')}.${trapNote}`,
      'zh-CN': `6. 内存与分应用：${memParts.join(' · ')}。${trapNote}`,
      ja: `6. メモリ・アプリ別：${memParts.join(' · ')}。${trapNote}`,
    })
  )

  // 7. Tailscale & GeoDB / Core warnings
  const warnings = ctx.warnings ?? []
  const hasGeoWarning =
    warnings.some((w) => /geo|mmdb|geosite|geoip/i.test(`${w.code ?? ''} ${w.path} ${w.message}`)) ||
    snapshot.recentLogs.some((line) => /geoip|geosite|mmdb/i.test(line) && /fail|miss|error|warn/i.test(line))

  const tsStatus = snapshot.tailscale.enabled
    ? `Tailscale ${snapshot.tailscale.state}${snapshot.tailscale.exitNodeActive ? ' (Exit Node)' : ''}`
    : loc(locale, { en: 'Tailscale off (0 B)', 'zh-CN': 'Tailscale 关闭（0 B）', ja: 'Tailscale 無効（0 B）' })

  if (
    snapshot.tailscale.enabled &&
    (snapshot.tailscale.state === 'failed' ||
      snapshot.tailscale.state === 'needsLogin' ||
      snapshot.tailscale.state === 'needsApproval')
  ) {
    hasAlert = true
    navChips.push({
      label: loc(locale, { en: 'Open Tailscale', 'zh-CN': '查看 Tailscale', ja: 'Tailscale を開く' }),
      tab: 'network',
      labSubTab: 'tailscale',
    })
  }

  let warnNote = ''
  if (hasGeoWarning) {
    hasAlert = true
    warnNote = loc(locale, {
      en: ' · GeoDB warning detected — updating GeoIP/GeoSite is recommended.',
      'zh-CN': ' · 检测到 GeoDB 规则库告警，建议更新 GeoIP/GeoSite。',
      ja: ' · GeoDB の警告を検出しました。GeoDB の更新をおすすめします。',
    })
    rawProposals.push({
      type: 'update_geodb',
      label: loc(locale, { en: 'Update GeoDB', 'zh-CN': '更新 GeoDB 规则库', ja: 'GeoDB を更新' }),
      params: {},
    })
  } else if (warnings.length > 0) {
    const firstWarn = sanitizeUntrustedSnippet(warnings[0]?.message || warnings[0]?.path, 72)
    warnNote = loc(locale, {
      en: ` · ${warnings.length} core warning(s)${firstWarn ? ` (${firstWarn})` : ''}.`,
      'zh-CN': ` · ${warnings.length} 条内核配置提示${firstWarn ? `（${firstWarn}）` : ''}。`,
      ja: ` · コア警告 ${warnings.length} 件${firstWarn ? `（${firstWarn}）` : ''}。`,
    })
    navChips.push({
      label: loc(locale, { en: 'View Warnings', 'zh-CN': '查看配置提示', ja: '警告を確認' }),
      tab: 'profiles',
    })
  }

  lines.push(
    loc(locale, {
      en: `7. Mesh & Core: ${tsStatus}${warnNote || ' · No critical warnings.'}`,
      'zh-CN': `7. 组网与内核：${tsStatus}${warnNote || ' · 无严重告警。'}`,
      ja: `7. メッシュ・コア：${tsStatus}${warnNote || ' · 重大な警告なし。'}`,
    })
  )

  if (navChips.length === 0) {
    navChips.push({
      label: loc(locale, { en: 'Open Proxies', 'zh-CN': '节点列表', ja: 'ノード一覧' }),
      tab: 'proxies',
    })
  }

  const actions = buildValidatedProposals(rawProposals, 3)
  const header = loc(locale, {
    en: 'Health Check Scorecard:',
    'zh-CN': '7 项网络健康体检结果：',
    ja: '7 項目ヘルスチェック結果：',
  })

  return {
    intent: 'diagnose_health',
    text: `${header}\n${lines.join('\n')}`,
    actions,
    navChips: dedupeNavChips(navChips, 3),
    followUps: loc(locale, {
      en: ['/fastest', '/memory', '/probe'],
      'zh-CN': ['/fastest', '/memory', '/probe'],
      ja: ['/fastest', '/memory', '/probe'],
    }),
    stageMood: hasAlert
      ? 'alert'
      : snapshot.vpnState === 'CONNECTED'
        ? 'happy'
        : 'calm',
  }
}

function handleFastestNode(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const targetGroup = getTargetGroup(ctx)
  const rawProposals: RawProposalCandidate[] = []
  const notes: string[] = []
  let mood: LocalStageMood = 'happy'

  if (snapshot.mode === 'direct') {
    mood = 'alert'
    notes.push(
      loc(locale, {
        en: 'Direct mode is currently active — traffic bypasses proxy nodes. Switch back to Rule mode first.',
        'zh-CN': '当前为「直连模式」，代理节点不会生效。建议先切回规则模式。',
        ja: '現在「ダイレクト」モードのためノードは使用されません。先にルールモードへ切り替えてください。',
      })
    )
    rawProposals.push({
      type: 'set_mode',
      label: loc(locale, { en: 'Switch to Rule Mode', 'zh-CN': '切换为规则模式', ja: 'ルールモードへ切替' }),
      params: { mode: 'rule' },
    })
  }

  if (!targetGroup) {
    return {
      intent: 'fastest_node',
      text:
        notes.length > 0
          ? `${notes.join('\n')}\n${loc(locale, {
              en: 'No proxy groups are loaded yet. Import or activate a profile first.',
              'zh-CN': '当前未加载策略组，请先导入或启用配置文件。',
              ja: 'プロキシグループが読み込まれていません。プロファイルを有効にしてください。',
            })}`
          : loc(locale, {
              en: 'No proxy groups are loaded yet. Import or activate a profile first.',
              'zh-CN': '当前未加载策略组，请先导入或启用配置文件。',
              ja: 'プロキシグループが読み込まれていません。プロファイルを有効にしてください。',
            }),
      actions: buildValidatedProposals(rawProposals, 2),
      navChips: [
        {
          label: loc(locale, { en: 'Open Profiles', 'zh-CN': '前往配置页', ja: 'プロファイルを開く' }),
          tab: 'profiles',
        },
      ],
      followUps: ['/diag', '/help'],
      stageMood: 'alert',
    }
  }

  const groupTypeLower = targetGroup.type.toLowerCase()
  const isAutoManaged = AUTO_MANAGED_GROUP_TYPES.has(groupTypeLower)
  const targetGroupDisplay = sanitizeUntrustedSnippet(targetGroup.name, 48)
  if (isAutoManaged) {
    notes.push(
      loc(locale, {
        en: `Note: "${targetGroupDisplay}" is an auto-managed ${targetGroup.type} group — its active exit is picked automatically.`,
        'zh-CN': `提示：策略组「${targetGroupDisplay}」为自动测速组（${targetGroup.type}），会自动选择出口，不支持手动固定。`,
        ja: `補足：「${targetGroupDisplay}」は自動管理グループ（${targetGroup.type}）のため、出口は自動で選ばれます。`,
      })
    )
  }

  const realCandidates = targetGroup.candidates.filter(
    (c) => c.name !== 'DIRECT' && c.name !== 'REJECT'
  )
  const tested = realCandidates
    .filter((c): c is { name: string; delayMs: number } => typeof c.delayMs === 'number' && c.delayMs > 0)
    .sort((a, b) => a.delayMs - b.delayMs)
    .slice(0, 5)

  const currentNode =
    targetGroup.name === ctx.selectableGroupName
      ? ctx.selectableGroupNow || targetGroup.now || snapshot.activeNode
      : targetGroup.now || snapshot.activeNode
  const currentNodeDisplay = sanitizeUntrustedSnippet(currentNode || '', 48) || '—'

  if (tested.length === 0) {
    mood = snapshot.mode === 'direct' ? 'alert' : 'calm'
    notes.push(
      loc(locale, {
        en: `No tested latency data yet in "${targetGroupDisplay}" (current: ${currentNodeDisplay}). Run a latency test to measure real node delays.`,
        'zh-CN': `策略组「${targetGroupDisplay}」暂时还没有可用的延迟数据（当前：${currentNodeDisplay}），建议先执行一次测速再选节点。`,
        ja: `「${targetGroupDisplay}」には計測済みの遅延データがありません（現在：${currentNodeDisplay}）。先に遅延測定を実行してください。`,
      })
    )
    rawProposals.push({
      type: 'run_latency_test',
      label: loc(locale, {
        en: `Test Latency (${targetGroupDisplay})`,
        'zh-CN': `测试 ${targetGroupDisplay} 延迟`,
        ja: `${targetGroupDisplay} の遅延を測定`,
      }),
      params: { group: targetGroup.name },
    })
  } else {
    const rankLines = tested.map((item, idx) => {
      const marker = item.name === currentNode || item.name === snapshot.activeNode ? ' ★' : ''
      const displayName = stripUnsafeUiChars(item.name, 56)
      return `${idx + 1}. ${displayName} — ${item.delayMs}ms${marker}`
    })
    notes.push(
      loc(locale, {
        en: `Top tested nodes in "${targetGroupDisplay}" (current: ${currentNodeDisplay}):\n${rankLines.join('\n')}`,
        'zh-CN': `策略组「${targetGroupDisplay}」已测速最快节点（当前：${currentNodeDisplay}）：\n${rankLines.join('\n')}`,
        ja: `「${targetGroupDisplay}」の計測済み高速ノード（現在：${currentNodeDisplay}）：\n${rankLines.join('\n')}`,
      })
    )

    const best = tested[0]
    const switchableGroup = (() => {
      if (!best) return ''
      if (!isAutoManaged) return targetGroup.name
      if (ctx.selectableGroupName) {
        const sel = findGroupByName(ctx, ctx.selectableGroupName)
        if (
          sel &&
          !AUTO_MANAGED_GROUP_TYPES.has(sel.type.toLowerCase()) &&
          sel.candidates.some((c) => c.name === best.name)
        ) {
          return sel.name
        }
      }
      return ''
    })()

    if (
      switchableGroup &&
      snapshot.mode !== 'direct' &&
      best &&
      best.name !== currentNode &&
      best.name !== snapshot.activeNode
    ) {
      const bestDisplay = stripUnsafeUiChars(best.name, 48)
      rawProposals.push({
        type: 'switch_proxy',
        label: loc(locale, {
          en: `Switch to ${bestDisplay} (${best.delayMs}ms)`,
          'zh-CN': `切换到 ${bestDisplay}（${best.delayMs}ms）`,
          ja: `${bestDisplay}（${best.delayMs}ms）へ切替`,
        }),
        params: { group: switchableGroup, proxy: best.name },
      })
    } else if (best && (best.name === currentNode || best.name === snapshot.activeNode)) {
      notes.push(
        loc(locale, {
          en: 'You are already on the fastest tested node in this group.',
          'zh-CN': '你当前已经在该策略组已测速最快的节点上了。',
          ja: 'すでにこのグループ内で計測済みの最速ノードを使用中です。',
        })
      )
    }

    if (realCandidates.length > tested.length) {
      rawProposals.push({
        type: 'run_latency_test',
        label: loc(locale, {
          en: `Refresh Latency (${targetGroupDisplay})`,
          'zh-CN': `重新测速（${targetGroupDisplay}）`,
          ja: `遅延を再計測（${targetGroupDisplay}）`,
        }),
        params: { group: targetGroup.name },
      })
    }
  }

  return {
    intent: 'fastest_node',
    text: notes.join('\n\n'),
    actions: buildValidatedProposals(rawProposals, 3),
    navChips: [
      {
        label: loc(locale, { en: 'Open Proxies', 'zh-CN': '查看节点列表', ja: 'ノード一覧を開く' }),
        tab: 'proxies',
      },
    ],
    followUps: ['/test', '/diag', '/probe'],
    stageMood: mood,
  }
}

function handleSetMode(ctx: LocalCompanionContext, targetMode: TunnelMode | null): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const current = snapshot.mode

  if (!targetMode) {
    const rawProposals: RawProposalCandidate[] = []
    if (current !== 'rule') {
      rawProposals.push({
        type: 'set_mode',
        label: loc(locale, { en: 'Switch to Rule Mode', 'zh-CN': '切回规则模式', ja: 'ルールモードへ切替' }),
        params: { mode: 'rule' },
      })
    }
    const text = loc(locale, {
      en: `Current routing mode is ${modeLabel(current, locale)}.\n• Rule: matches profile rules (recommended daily)\n• Global: sends all traffic via proxy\n• Direct: bypasses proxy nodes`,
      'zh-CN': `当前路由模式为「${modeLabel(current, locale)}模式」。\n• 规则模式：按分流规则智能路由（日常推荐）\n• 全局模式：所有流量统一走代理出口\n• 直连模式：全部流量绕过代理节点`,
      ja: `現在のルーティングモードは「${modeLabel(current, locale)}」です。\n• ルール：プロファイルのルールに従って振り分け（通常推奨）\n• グローバル：全通信をプロキシ経由\n• ダイレクト：プロキシを迂回して直接接続`,
    })
    return {
      intent: 'set_mode',
      text,
      actions: buildValidatedProposals(rawProposals, 1),
      followUps: ['/mode rule', '/mode global', '/mode direct'],
      stageMood: current === 'direct' ? 'alert' : 'calm',
    }
  }

  if (targetMode === current) {
    return {
      intent: 'set_mode',
      text: loc(locale, {
        en: `Routing mode is already set to ${modeLabel(current, locale)}.`,
        'zh-CN': `当前已经是「${modeLabel(current, locale)}模式」，无需重复切换。`,
        ja: `すでに「${modeLabel(current, locale)}」モードになっています。`,
      }),
      actions: [],
      followUps:
        current === 'rule'
          ? ['/mode global', '/mode direct', '/diag']
          : ['/mode rule', '/diag', '/fastest'],
      stageMood: 'calm',
    }
  }

  const desc =
    targetMode === 'rule'
      ? loc(locale, {
          en: 'Rule mode routes domestic/LAN traffic directly and proxied domains through your active node.',
          'zh-CN': '规则模式会按配置分流：国内与局域网直连，海外与目标域名走代理节点。',
          ja: 'ルールモードでは設定ルールに基づき必要な通信のみプロキシ経由にします。',
        })
      : targetMode === 'global'
        ? loc(locale, {
            en: 'Global mode sends all non-bypassed traffic through your selected exit node.',
            'zh-CN': '全局模式会将所有未分应用绕过的流量全部送往代理出口。',
            ja: 'グローバルモードでは除外アプリ以外の全通信を選択ノード経由にします。',
          })
        : loc(locale, {
            en: 'Direct mode bypasses proxy nodes for all traffic (useful for local debugging).',
            'zh-CN': '直连模式会让全部流量绕过代理节点，适合排查本地网络问题。',
            ja: 'ダイレクトモードは全通信でプロキシを迂回します（ローカル確認向け）。',
          })

  return {
    intent: 'set_mode',
    text: loc(locale, {
      en: `Ready to switch routing mode from ${modeLabel(current, locale)} to ${modeLabel(targetMode, locale)}. ${desc}`,
      'zh-CN': `准备将路由模式从「${modeLabel(current, locale)}」切换为「${modeLabel(targetMode, locale)}」。${desc}`,
      ja: `ルーティングモードを「${modeLabel(current, locale)}」から「${modeLabel(targetMode, locale)}」へ変更できます。${desc}`,
    }),
    actions: buildValidatedProposals(
      [
        {
          type: 'set_mode',
          label: loc(locale, {
            en: `Mode → ${modeLabel(targetMode, locale)}`,
            'zh-CN': `切换为${modeLabel(targetMode, locale)}模式`,
            ja: `${modeLabel(targetMode, locale)}モードへ切替`,
          }),
          params: { mode: targetMode },
        },
      ],
      1
    ),
    followUps: ['/diag', '/fastest'],
    stageMood: targetMode === 'direct' ? 'alert' : 'interact',
  }
}

function handleVpnControl(
  ctx: LocalCompanionContext,
  target: 'start' | 'stop' | 'restart' | null
): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const state = snapshot.vpnState

  if (target === 'start' && ctx.profilesCount === 0) {
    return {
      intent: 'vpn_control',
      text: loc(locale, {
        en: 'Cannot start VPN yet because no profile is installed. Import a YAML profile first.',
        'zh-CN': '尚未导入配置文件，暂时无法启动 VPN。请先前往配置页导入订阅或本地 YAML。',
        ja: 'プロファイルが未導入のため VPN を開始できません。先にプロファイルを取り込んでください。',
      }),
      actions: [],
      navChips: [
        {
          label: loc(locale, { en: 'Open Profiles', 'zh-CN': '前往配置页', ja: 'プロファイルを開く' }),
          tab: 'profiles',
        },
      ],
      followUps: ['/tips', '/help'],
      stageMood: 'alert',
    }
  }

  if (target === 'start' && state === 'CONNECTED') {
    return {
      intent: 'vpn_control',
      text: loc(locale, {
        en: 'VPN tunnel is already connected. If traffic feels stuck, you can restart the tunnel cleanly.',
        'zh-CN': 'VPN 隧道已经处于连接状态。如果遇到网络异常，可以选择重启隧道刷新 TUN。',
        ja: 'VPN はすでに接続中です。通信が不安定な場合は再起動をお試しください。',
      }),
      actions: buildValidatedProposals(
        [
          {
            type: 'toggle_vpn',
            label: loc(locale, { en: 'Restart VPN', 'zh-CN': '重启 VPN', ja: 'VPN を再起動' }),
            params: { target: 'restart' },
          },
        ],
        1
      ),
      followUps: ['/diag', '/probe'],
      stageMood: 'happy',
    }
  }

  if (target === 'stop' && (state === 'OFF' || state === 'ERROR')) {
    return {
      intent: 'vpn_control',
      text: loc(locale, {
        en: 'VPN tunnel is already disconnected.',
        'zh-CN': 'VPN 隧道当前已处于断开状态。',
        ja: 'VPN トンネルはすでに切断されています。',
      }),
      actions: [],
      followUps: ['/vpn on', '/diag'],
      stageMood: 'calm',
    }
  }

  const effectiveTarget: 'start' | 'stop' | 'restart' =
    target ?? (state === 'CONNECTED' ? 'restart' : 'start')

  const rawProposals: RawProposalCandidate[] = []
  if (effectiveTarget === 'start') {
    rawProposals.push({
      type: 'toggle_vpn',
      label: loc(locale, { en: 'Connect VPN', 'zh-CN': '连接 VPN', ja: 'VPN に接続' }),
      params: { target: 'start' },
    })
  } else if (effectiveTarget === 'stop') {
    rawProposals.push({
      type: 'toggle_vpn',
      label: loc(locale, { en: 'Disconnect VPN', 'zh-CN': '断开 VPN', ja: 'VPN を切断' }),
      params: { target: 'stop' },
    })
  } else {
    rawProposals.push({
      type: 'toggle_vpn',
      label: loc(locale, { en: 'Restart VPN', 'zh-CN': '重启 VPN', ja: 'VPN を再起動' }),
      params: { target: 'restart' },
    })
    if (!target && state === 'CONNECTED') {
      rawProposals.push({
        type: 'toggle_vpn',
        label: loc(locale, { en: 'Disconnect VPN', 'zh-CN': '断开 VPN', ja: 'VPN を切断' }),
        params: { target: 'stop' },
      })
    }
  }

  const text =
    effectiveTarget === 'start'
      ? loc(locale, {
          en: `VPN is currently ${vpnStateLabel(state, locale)}. Confirm below to establish the TUN tunnel.`,
          'zh-CN': `当前 VPN 状态为「${vpnStateLabel(state, locale)}」，点击下方确认即可建立隧道连接。`,
          ja: `現在の VPN 状態は「${vpnStateLabel(state, locale)}」です。下のボタンで確認すると接続を開始します。`,
        })
      : effectiveTarget === 'stop'
        ? loc(locale, {
            en: 'Confirm below to disconnect the active VPN tunnel and release TUN handles.',
            'zh-CN': '点击下方确认即可断开当前 VPN 隧道并释放 TUN 句柄。',
            ja: '下のボタンで確認すると VPN トンネルを切断し TUN を解放します。',
          })
        : loc(locale, {
            en: 'Confirm below to restart the VPN tunnel cleanly (applies pending TUN / split-tunnel changes).',
            'zh-CN': '点击下方确认即可重启 VPN 隧道（同时应用待生效的 TUN / 分应用更改）。',
            ja: '下のボタンで確認すると VPN トンネルを再起動し、TUN・アプリ別設定を反映します。',
          })

  return {
    intent: 'vpn_control',
    text,
    actions: buildValidatedProposals(rawProposals, 2),
    followUps: ['/diag', '/fastest'],
    stageMood: effectiveTarget === 'stop' ? 'calm' : 'interact',
  }
}

function handleLatencyTest(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const targetGroup = getTargetGroup(ctx)
  const groupName = ctx.selectableGroupName || targetGroup?.name || snapshot.activeGroup || 'Proxy'
  const groupDisplay = sanitizeUntrustedSnippet(groupName, 48) || 'Proxy'

  const text = loc(locale, {
    en: `Active group "${groupDisplay}" (current exit: ${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)}, ${formatDelayLabel(snapshot.activeDelayMs, locale)}). Confirm below to measure real latency across nodes.`,
    'zh-CN': `当前策略组「${groupDisplay}」（出口：${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)}，${formatDelayLabel(snapshot.activeDelayMs, locale)}）。点击下方确认即可批量测速。`,
    ja: `対象グループ「${groupDisplay}」（現在：${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)}、${formatDelayLabel(snapshot.activeDelayMs, locale)}）。下のボタンで確認すると遅延を一括測定します。`,
  })

  return {
    intent: 'latency_test',
    text,
    actions: buildValidatedProposals(
      [
        {
          type: 'run_latency_test',
          label: loc(locale, {
            en: `Test Latency (${groupDisplay})`,
            'zh-CN': `测试 ${groupDisplay} 节点延迟`,
            ja: `${groupDisplay} の遅延を測定`,
          }),
          params: { group: groupName },
        },
      ],
      1
    ),
    navChips: [
      {
        label: loc(locale, { en: 'Open Proxies', 'zh-CN': '查看节点列表', ja: 'ノード一覧を開く' }),
        tab: 'proxies',
      },
    ],
    followUps: ['/fastest', '/diag'],
    stageMood: 'thinking',
  }
}

function handleOutboundProbe(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const lines: string[] = []

  if (ctx.outboundIp) {
    if (ctx.outboundIp.error) {
      lines.push(
        loc(locale, {
          en: `Outbound IP: Probe error (${sanitizeUntrustedSnippet(ctx.outboundIp.error, 96)}).`,
          'zh-CN': `出口 IP：探测异常（${sanitizeUntrustedSnippet(ctx.outboundIp.error, 96)}）。`,
          ja: `出口 IP：取得エラー（${sanitizeUntrustedSnippet(ctx.outboundIp.error, 96)}）。`,
        })
      )
    } else {
      const ip = stripUnsafeUiChars(ctx.outboundIp.ip, 48)
      const meta = stripUnsafeUiChars(ctx.outboundIp.meta, 80)
      lines.push(
        loc(locale, {
          en: `Outbound IP: ${ip}${meta ? ` (${meta})` : ''}`,
          'zh-CN': `出口 IP：${ip}${meta ? `（${meta}）` : ''}`,
          ja: `出口 IP：${ip}${meta ? `（${meta}）` : ''}`,
        })
      )
    }
  } else {
    lines.push(
      loc(locale, {
        en: 'Outbound IP: Not probed yet in this session.',
        'zh-CN': '出口 IP：本次会话尚未探测。',
        ja: '出口 IP：まだ計測されていません。',
      })
    )
  }

  if (snapshot.services.length > 0) {
    const unlocked = snapshot.services.filter((s) => s.status === 'available')
    const blocked = snapshot.services.filter((s) => s.status !== 'available')
    const unlockedNames = unlocked
      .slice(0, 6)
      .map((s) => (s.region ? `${s.name}(${s.region})` : s.name))
      .join(', ')
    lines.push(
      loc(locale, {
        en: `Services: ${unlocked.length}/${snapshot.services.length} unlocked${unlockedNames ? ` — ${unlockedNames}` : ''}${blocked.length > 0 ? ` · ${blocked.length} restricted/blocked` : ''}.`,
        'zh-CN': `服务解锁：${unlocked.length}/${snapshot.services.length} 可用${unlockedNames ? `（${unlockedNames}）` : ''}${blocked.length > 0 ? ` · ${blocked.length} 项受限` : ''}。`,
        ja: `サービス：${unlocked.length}/${snapshot.services.length} 利用可能${unlockedNames ? `（${unlockedNames}）` : ''}${blocked.length > 0 ? ` · ${blocked.length} 件制限あり` : ''}。`,
      })
    )
  } else {
    lines.push(
      loc(locale, {
        en: '13-service unlock matrix: Not probed yet.',
        'zh-CN': '13 项流媒体 / AI 解锁矩阵：尚未探测。',
        ja: '13 サービスアンロック判定：未計測です。',
      })
    )
  }

  const rawProposals: RawProposalCandidate[] = []
  if (snapshot.vpnState === 'CONNECTED') {
    rawProposals.push({
      type: 'probe_services',
      label: loc(locale, {
        en: 'Probe Outbound IP & 13 Services',
        'zh-CN': '探测出口 IP 与 13 项服务',
        ja: '出口 IP と 13 サービスを計測',
      }),
      params: {},
    })
  } else if (ctx.profilesCount !== 0) {
    rawProposals.push({
      type: 'toggle_vpn',
      label: loc(locale, { en: 'Connect VPN First', 'zh-CN': '先连接 VPN', ja: 'まず VPN に接続' }),
      params: { target: 'start' },
    })
  }

  return {
    intent: 'outbound_probe',
    text: lines.join('\n'),
    actions: buildValidatedProposals(rawProposals, 1),
    navChips: [
      {
        label: loc(locale, { en: 'Overview Details', 'zh-CN': '前往总览查看', ja: '概要で詳細を見る' }),
        tab: 'overview',
      },
    ],
    followUps: ['/fastest', '/diag'],
    stageMood: ctx.outboundIp?.error ? 'alert' : 'calm',
  }
}

function handleMemoryTrim(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const vpnPss =
    typeof snapshot.memory.vpnPssMb === 'number' ? `${snapshot.memory.vpnPssMb} MB` : '—'
  const rss = typeof snapshot.memory.rssMb === 'number' ? `${snapshot.memory.rssMb} MB` : '—'
  const uiPss = typeof ctx.uiPssMb === 'number' ? `${ctx.uiPssMb} MB` : '—'
  const trimNote =
    ctx.backgroundMemoryTrim === false
      ? loc(locale, {
          en: 'Background memory trim is currently off.',
          'zh-CN': '后台自动内存回收当前未开启。',
          ja: 'バックグラウンド自動メモリ解放は無効です。',
        })
      : loc(locale, {
          en: 'Isolated :vpn stays lean (~50–75 MB) even when the UI closes.',
          'zh-CN': '独立 :vpn 进程在关闭 UI 后也能保持低占用（约 50–75 MB）。',
          ja: '独立 :vpn プロセスは UI を閉じても軽量（約 50–75 MB）を維持します。',
        })

  const text = loc(locale, {
    en: `Memory Snapshot:\n• :vpn PSS: ${vpnPss} · Core RSS: ${rss}\n• UI PSS: ${uiPss}\n• Open flows: ${snapshot.memory.openConnections} · DNS cache: ${snapshot.memory.dnsCacheUsed}\n${trimNote}`,
    'zh-CN': `当前内存快照：\n• :vpn 进程 PSS：${vpnPss} · 内核 RSS：${rss}\n• UI 进程 PSS：${uiPss}\n• 活跃连接：${snapshot.memory.openConnections} · DNS 缓存：${snapshot.memory.dnsCacheUsed}\n${trimNote}`,
    ja: `メモリ状況：\n• :vpn PSS：${vpnPss} · コア RSS：${rss}\n• UI PSS：${uiPss}\n• アクティブ接続：${snapshot.memory.openConnections} · DNS キャッシュ：${snapshot.memory.dnsCacheUsed}\n${trimNote}`,
  })

  const highRam =
    (typeof snapshot.memory.vpnPssMb === 'number' && snapshot.memory.vpnPssMb >= 100) ||
    (typeof ctx.uiPssMb === 'number' && ctx.uiPssMb >= 260)

  return {
    intent: 'memory_trim',
    text,
    actions: buildValidatedProposals(
      [
        {
          type: 'release_memory',
          label: loc(locale, {
            en: 'Release Concord Buffer Pool',
            'zh-CN': '释放内核内存缓冲池',
            ja: 'コアメモリを解放',
          }),
          params: {},
        },
      ],
      1
    ),
    navChips: [
      {
        label: loc(locale, { en: 'Core & RAM Settings', 'zh-CN': '内核与内存设置', ja: 'コア・メモリ設定' }),
        tab: 'settings',
        settingsCategory: 'core',
      },
    ],
    followUps: ['/dns', '/traffic', '/diag'],
    stageMood: highRam ? 'alert' : 'calm',
  }
}

function handleTailscaleMesh(ctx: LocalCompanionContext, inputLower: string): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const ts = snapshot.tailscale

  const wantsEnable =
    /\b(enable|turn on|start|open)\b/.test(inputLower) ||
    inputLower.includes('开启') ||
    inputLower.includes('打开') ||
    inputLower.includes('启用') ||
    inputLower.includes('有効')
  const wantsDisable =
    /\b(disable|turn off|stop|close)\b/.test(inputLower) ||
    inputLower.includes('关闭') ||
    inputLower.includes('停用') ||
    inputLower.includes('禁用') ||
    inputLower.includes('無効')

  const nextEnabled = wantsEnable ? true : wantsDisable ? false : !ts.enabled

  const statusLine = ts.enabled
    ? loc(locale, {
        en: `Tailscale Mesh is enabled (state: ${ts.state}${ts.exitNodeActive ? ', Exit Node active' : ''}).`,
        'zh-CN': `Tailscale 组网已开启（状态：${ts.state}${ts.exitNodeActive ? '，已启用出口节点' : ''}）。`,
        ja: `Tailscale メッシュは有効です（状態：${ts.state}${ts.exitNodeActive ? '、Exit Node 使用中' : ''}）。`,
      })
    : loc(locale, {
        en: 'Tailscale Mesh is disabled (on-demand unloaded · 0 B Go runtime RAM).',
        'zh-CN': 'Tailscale 组网当前关闭（按需加载，关闭时 Go 运行时零内存占用）。',
        ja: 'Tailscale メッシュは無効です（オンデマンド未読込・0 B）。',
      })

  const rawProposals: RawProposalCandidate[] = []
  if (nextEnabled !== ts.enabled) {
    rawProposals.push({
      type: 'toggle_tailscale',
      label: nextEnabled
        ? loc(locale, { en: 'Enable Tailscale Mesh', 'zh-CN': '开启 Tailscale 组网', ja: 'Tailscale を有効化' })
        : loc(locale, { en: 'Disable Tailscale Mesh', 'zh-CN': '关闭 Tailscale 组网', ja: 'Tailscale を無効化' }),
      params: { enabled: nextEnabled },
    })
  }

  return {
    intent: 'tailscale_mesh',
    text: `${statusLine}\n${loc(locale, {
      en: 'Manage peers, OAuth login, and Exit Nodes inside Concord Lab → Tailscale Mesh.',
      'zh-CN': '可在「Concord 实验室 → Tailscale 组网」中查看节点列表、OAuth 登录与出口节点。',
      ja: 'ピア一覧・OAuth ログイン・Exit Node は「Concord ラボ → Tailscale」で管理できます。',
    })}`,
    actions: buildValidatedProposals(rawProposals, 1),
    navChips: [
      {
        label: loc(locale, { en: 'Open Concord Lab', 'zh-CN': '打开 Concord 实验室', ja: 'Concord ラボを開く' }),
        tab: 'network',
        labSubTab: 'tailscale',
      },
    ],
    followUps: ['/memory', '/diag'],
    stageMood: ts.state === 'failed' || ts.state === 'needsLogin' ? 'alert' : 'calm',
  }
}

function handleTrafficConnections(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const tr = ctx.traffic ?? { up: 0, down: 0, totalUp: 0, totalDown: 0 }
  const uptimePart =
    typeof ctx.uptimeSec === 'number' && ctx.uptimeSec > 0
      ? ` · ${formatDuration(ctx.uptimeSec)}`
      : ''

  const text = loc(locale, {
    en: [
      `Live Traffic & Flows (${vpnStateLabel(snapshot.vpnState, locale)}${uptimePart}):`,
      `• Speed: ↓ ${formatSpeed(tr.down)} · ↑ ${formatSpeed(tr.up)}`,
      `• Session Total: ↓ ${formatBytes(tr.totalDown)} · ↑ ${formatBytes(tr.totalUp)}`,
      `• Active Connections: ${snapshot.memory.openConnections} · TUN RX packets: ${snapshot.memory.tunRxPackets}`,
    ].join('\n'),
    'zh-CN': [
      `实时流量与连接概览（${vpnStateLabel(snapshot.vpnState, locale)}${uptimePart}）：`,
      `• 当前速率：↓ ${formatSpeed(tr.down)} · ↑ ${formatSpeed(tr.up)}`,
      `• 本次累计：↓ ${formatBytes(tr.totalDown)} · ↑ ${formatBytes(tr.totalUp)}`,
      `• 活跃连接数：${snapshot.memory.openConnections} · TUN 收包数：${snapshot.memory.tunRxPackets}`,
    ].join('\n'),
    ja: [
      `リアルタイム通信と接続（${vpnStateLabel(snapshot.vpnState, locale)}${uptimePart}）：`,
      `• 現在の速度：↓ ${formatSpeed(tr.down)} · ↑ ${formatSpeed(tr.up)}`,
      `• セッション累計：↓ ${formatBytes(tr.totalDown)} · ↑ ${formatBytes(tr.totalUp)}`,
      `• アクティブ接続：${snapshot.memory.openConnections} · TUN 受信パケット：${snapshot.memory.tunRxPackets}`,
    ].join('\n'),
  })

  return {
    intent: 'traffic_connections',
    text,
    actions: [],
    navChips: [
      {
        label: loc(locale, { en: 'Inspect Flows', 'zh-CN': '查看实时连接', ja: '接続フローを確認' }),
        tab: 'network',
        labSubTab: 'connections',
      },
      {
        label: loc(locale, { en: 'Overview', 'zh-CN': '返回总览', ja: '概要へ' }),
        tab: 'overview',
      },
    ],
    followUps: ['/diag', '/memory', '/fastest'],
    stageMood: tr.down >= 2_000_000 ? 'happy' : 'calm',
  }
}

function handleDnsGeodb(
  ctx: LocalCompanionContext,
  focus: 'dns' | 'geodb' | 'both'
): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const rawProposals: RawProposalCandidate[] = []
  const lines: string[] = []

  if (focus === 'dns' || focus === 'both') {
    lines.push(
      loc(locale, {
        en: `• DNS Cache: ${snapshot.memory.dnsCacheUsed} entries used. Clearing the cache helps when domains resolve to stale IPs.`,
        'zh-CN': `• DNS 缓存：已使用 ${snapshot.memory.dnsCacheUsed} 条。域名解析陈旧或切换节点后异常时，可清除 DNS 缓存。`,
        ja: `• DNS キャッシュ：${snapshot.memory.dnsCacheUsed} 件使用中。古い名前解決が残る場合は削除すると改善します。`,
      })
    )
    rawProposals.push({
      type: 'clear_dns_cache',
      label: loc(locale, {
        en: 'Clear DNS Cache',
        'zh-CN': '清除 DNS 缓存',
        ja: 'DNS キャッシュを削除',
      }),
      params: {},
    })
  }

  if (focus === 'geodb' || focus === 'both') {
    const geoWarns = (ctx.warnings ?? []).filter((w) =>
      /geo|mmdb|geosite|geoip/i.test(`${w.code ?? ''} ${w.path} ${w.message}`)
    )
    lines.push(
      loc(locale, {
        en: `• GeoDB (GeoIP / GeoSite): ${geoWarns.length > 0 ? `${geoWarns.length} warning(s) detected` : 'Ready'}. Updating keeps country & domain rule matching accurate.`,
        'zh-CN': `• GeoDB（GeoIP / GeoSite）：${geoWarns.length > 0 ? `检测到 ${geoWarns.length} 条告警` : '状态正常'}。定期更新可保持规则分流准确。`,
        ja: `• GeoDB（GeoIP / GeoSite）：${geoWarns.length > 0 ? `警告 ${geoWarns.length} 件あり` : '正常'}。更新すると国・ドメイン判定を最新に保てます。`,
      })
    )
    rawProposals.push({
      type: 'update_geodb',
      label: loc(locale, {
        en: 'Update GeoDB',
        'zh-CN': '更新 GeoDB 规则库',
        ja: 'GeoDB を更新',
      }),
      params: {},
    })
  }

  return {
    intent: 'dns_geodb',
    text: lines.join('\n'),
    actions: buildValidatedProposals(rawProposals, 2),
    navChips: [
      {
        label: loc(locale, { en: 'VPN & Net Settings', 'zh-CN': 'VPN 与网络设置', ja: 'VPN・ネットワーク設定' }),
        tab: 'settings',
        settingsCategory: 'vpn',
      },
      {
        label: loc(locale, { en: 'DNS Tools (Lab)', 'zh-CN': 'DNS 诊断工具', ja: 'DNS ツール（ラボ）' }),
        tab: 'network',
        labSubTab: 'logs',
      },
    ],
    followUps: ['/diag', '/memory'],
    stageMood: 'calm',
  }
}

function handleFeatureTips(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale } = ctx
  const text = loc(locale, {
    en: [
      'Prisme Concord Quick Tips:',
      '• Liquid Glass & Wallpaper Sliders: Tune Card Glass Opacity (18%–92%), Glass Blur (0–12px), Wallpaper Visibility, and Tab Motion in Settings → Appearance.',
      '• Per-App Split Tunneling: Switch Blacklist/Whitelist and batch-select, invert, or copy/paste package lists in Profiles & Bypass.',
      '• Deep Links: Open clash://install-config?url=... links directly from browsers — Prisme always asks for explicit confirmation first.',
      '• On-Demand Tailscale: Enable Concord Mesh in Concord Lab without editing YAML; stays at 0 B RAM when off.',
      '• Companion Packs: Import open .zip wallpaper & Live2D packs in Settings → Appearance; tap the companion head/body or speech bubble to interact offline.',
    ].join('\n'),
    'zh-CN': [
      'Prisme Concord 实用技巧：',
      '• 液态玻璃与壁纸微调：在「设置 → 外观」可实时调节卡片通透度（18%–92%）、毛玻璃模糊（0–12px）、壁纸显露度与标签切换动效。',
      '• 分应用代理：在「配置与分应用」支持黑/白名单切换，以及批量全选、反选与包名列表复制粘贴。',
      '• 订阅深链：浏览器点击 clash://install-config?url=... 会自动唤起导入确认弹窗，绝不静默覆盖。',
      '• 按需 Tailscale 组网：在「Concord 实验室」一键开启，无需修改 YAML，关闭时零内存占用。',
      '• 主题与 Live2D 扩展包：在「设置 → 外观」导入开源 .zip 包，离线也能摸头/戳一戳或点气泡互动。',
    ].join('\n'),
    ja: [
      'Prisme Concord の便利な使い方：',
      '• リキッドグラス調整：「設定 → 外観」でカード透過度（18%–92%）、ぼかし（0–12px）、壁紙表示、タブ切替モーションをリアルタイム調整できます。',
      '• アプリ別ルーティング：「プロファイル」でブラック／ホワイトリスト切替、一括選択・反転・パッケージ一覧のコピー貼付が可能です。',
      '• ディープリンク：ブラウザから clash://install-config?url=... を開くと必ず確認ダイアログを挟んで安全に取り込みます。',
      '• オンデマンド Tailscale：「Concord ラボ」で YAML 編集なしに有効化でき、オフ時は 0 B のままです。',
      '• コンパニオンパック：「設定 → 外観」で .zip パックを導入でき、オフラインでも頭なで・タップ・吹き出し切替が楽しめます。',
    ].join('\n'),
  })

  return {
    intent: 'feature_tips',
    text,
    actions: [],
    navChips: [
      {
        label: loc(locale, { en: 'Appearance Studio', 'zh-CN': '外观与扩展包', ja: '外観スタジオ' }),
        tab: 'settings',
        settingsCategory: 'appearance',
      },
      {
        label: loc(locale, { en: 'Profiles & Bypass', 'zh-CN': '配置与分应用', ja: 'プロファイル' }),
        tab: 'profiles',
      },
    ],
    followUps: ['/pack', '/diag', '/help'],
    stageMood: 'happy',
  }
}

function handlePackInfo(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale } = ctx
  const pack = ctx.activePack
  if (!pack) {
    return {
      intent: 'pack_info',
      text: loc(locale, {
        en: 'Built-in Neutral Optical Theme (Champagne Pearl / Obsidian Prism) is active — zero external images and fastest startup. Import a .zip Companion Pack in Settings → Appearance to add wallpapers or a Live2D stage.',
        'zh-CN': '当前使用内置纯净光学主题（香槟珍珠 / 曜石棱镜），零外部图片、启动最快。可在「设置 → 外观」导入 .zip 主题或 Live2D 扩展包。',
        ja: '現在は標準の光学テーマ（シャンパンパール／オブシディアンプリズム）を使用中です。外部画像ゼロで最速起動します。設定 → 外観から .zip パックを導入できます。',
      }),
      actions: [],
      navChips: [
        {
          label: loc(locale, { en: 'Open Appearance', 'zh-CN': '前往外观设置', ja: '外観設定を開く' }),
          tab: 'settings',
          settingsCategory: 'appearance',
        },
      ],
      followUps: ['/tips', '/diag'],
      stageMood: 'calm',
    }
  }

  const name = sanitizeDisplayName(pack.displayName) || sanitizeDisplayName(pack.name) || 'Companion Pack'
  const variants = (pack.variantLabels ?? [])
    .map((v) => stripUnsafeUiChars(v, 32))
    .filter(Boolean)
  const variantLine =
    variants.length > 0
      ? loc(locale, {
          en: `• Outfits: ${variants.join(', ')}`,
          'zh-CN': `• 可选装扮：${variants.join('、')}`,
          ja: `• 衣装バリエーション：${variants.join('・')}`,
        })
      : ''
  const text = [
    loc(locale, {
      en: `Active Companion Pack: ${name}`,
      'zh-CN': `当前已启用扩展包：${name}`,
      ja: `使用中のパック：${name}`,
    }),
    loc(locale, {
      en: pack.hasVisual
        ? '• Stage: Interactive visual active — tap head (top 38%) for head-pat, body for poke, or speech bubble to cycle lines.'
        : '• Stage: Wallpaper / palette pack active.',
      'zh-CN': pack.hasVisual
        ? '• 舞台互动：点击头部（上方 38%）可摸头，点击身体可戳一戳，点击气泡可切换台词。'
        : '• 舞台状态：当前为壁纸 / 配色主题包。',
      ja: pack.hasVisual
        ? '• ステージ：上部 38% をタップで頭なで、下部でつつく、吹き出しタップで台詞切替ができます。'
        : '• ステージ：壁紙／カラーテーマパックが有効です。',
    }),
    variantLine,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    intent: 'pack_info',
    text,
    actions: [],
    navChips: [
      {
        label: loc(locale, { en: 'Manage Packs', 'zh-CN': '管理扩展包', ja: 'パックを管理' }),
        tab: 'settings',
        settingsCategory: 'appearance',
      },
    ],
    followUps: ['/tips', '/diag'],
    stageMood: 'happy',
  }
}

function handleGreetingInteract(
  ctx: LocalCompanionContext,
  reaction: 'headPat' | 'poke' | null
): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const packName = getPackLabel(ctx)
  const prefix = packName ? `${packName}: ` : ''

  if (reaction === 'headPat') {
    const customLine = ctx.activePack?.dialogues
      ? pickCompanionDialogue(
          ctx.activePack.dialogues,
          'headPat',
          locale,
          '',
          (ctx.turnCount ?? 0) + 1
        )
      : ''
    const line = customLine
      ? stripUnsafeUiChars(customLine, 120)
      : loc(locale, {
          en: 'Warm breeze detected — thanks for checking in! Everything is ready whenever you need a health check.',
          'zh-CN': '收到你的摸头啦，状态满满！随时叫我做网络体检或挑最快节点。',
          ja: 'なでなでありがとう。準備はばっちりだよ、いつでも回線チェックを頼んでね。',
        })
    return {
      intent: 'greeting_interact',
      text: `${prefix}${line}`,
      actions: [],
      followUps: ['/diag', '/fastest', '/tips'],
      stageMood: 'happy',
      stageReaction: 'headPat',
    }
  }

  if (reaction === 'poke') {
    const customLine = ctx.activePack?.dialogues
      ? pickCompanionDialogue(
          ctx.activePack.dialogues,
          'poke',
          locale,
          '',
          (ctx.turnCount ?? 0) + 1
        )
      : ''
    const line = customLine
      ? stripUnsafeUiChars(customLine, 120)
      : loc(locale, {
          en: `Hey, all layers are synced and wide awake! VPN is ${vpnStateLabel(snapshot.vpnState, locale)} on ${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 40)}.`,
          'zh-CN': `在呢在呢，所有图层都很精神！当前 VPN ${vpnStateLabel(snapshot.vpnState, locale)}（${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 40)}）。`,
          ja: `はーい、ちゃんと起きてるよ！今の VPN は${vpnStateLabel(snapshot.vpnState, locale)}（${sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 40)}）だよ。`,
        })
    return {
      intent: 'greeting_interact',
      text: `${prefix}${line}`,
      actions: [],
      followUps: ['/diag', '/fastest', '/traffic'],
      stageMood: 'interact',
      stageReaction: 'poke',
    }
  }

  const greeting = buildLocalGreeting(ctx)
  const bucket = getTimeBucket(resolveHour(ctx.nowMs))
  return {
    intent: 'greeting_interact',
    text: greeting,
    actions: [],
    followUps: getAdaptiveQuickPrompts(ctx, 'local').slice(0, 3),
    stageMood: bucket === 'night' ? 'calm' : 'happy',
    stageReaction: null,
  }
}

function handleUnknownFallback(ctx: LocalCompanionContext): LocalCompanionReply {
  const { locale, snapshot } = ctx
  const node = sanitizeUntrustedSnippet(snapshot.activeNode || 'DIRECT', 48)
  const delayStr = formatDelayLabel(snapshot.activeDelayMs, locale)
  const statusLine = loc(locale, {
    en: `Offline status: VPN ${vpnStateLabel(snapshot.vpnState, locale)} · ${modeLabel(snapshot.mode, locale)} · ${node} (${delayStr}).`,
    'zh-CN': `当前离线状态：VPN ${vpnStateLabel(snapshot.vpnState, locale)} · ${modeLabel(snapshot.mode, locale)}模式 · ${node}（${delayStr}）。`,
    ja: `現在のオフライン状態：VPN ${vpnStateLabel(snapshot.vpnState, locale)} · ${modeLabel(snapshot.mode, locale)} · ${node}（${delayStr}）。`,
  })
  const hintLine = ctx.hasApiKey
    ? loc(locale, {
        en: 'I can run offline checks with /diag, /fastest, /memory, or /help — or switch to Cloud AI for open-ended questions.',
        'zh-CN': '离线模式支持 /diag 体检、/fastest 选节点、/memory 查内存或 /help 查看全部指令；自由问答可切换上方「云端 AI」。',
        ja: 'オフラインでは /diag・/fastest・/memory・/help が使えます。自由会話は上の「クラウド AI」へ切り替えられます。',
      })
    : loc(locale, {
        en: 'In Offline mode I handle diagnostics, fastest-node picks, mode/VPN controls, memory, and tips (try /help). Add an optional API key in Settings for open-ended LLM chat.',
        'zh-CN': '当前为本地离线引擎，擅长网络体检、推荐最快节点、切换模式、内存排查与功能技巧（输入 /help 查看指令）。如需自由对话，可在设置中选填 API Key。',
        ja: '現在はローカルオフライン動作です。回線診断・最速ノード・モード切替・メモリ確認に対応しています（/help）。自由会話は設定で API キーを追加すると使えます。',
      })

  const navChips: LocalNavChip[] = !ctx.hasApiKey
    ? [
        {
          label: loc(locale, { en: 'AI Settings', 'zh-CN': 'AI 设置', ja: 'AI 設定' }),
          tab: 'settings',
          settingsCategory: 'general',
        },
      ]
    : []

  return {
    intent: 'unknown_fallback',
    text: `${statusLine}\n${hintLine}`,
    actions: [],
    navChips,
    followUps: ['/diag', '/fastest', '/help'],
    stageMood: 'calm',
  }
}

function includesAny(haystack: string, needles: readonly string[]): boolean {
  for (const n of needles) {
    if (haystack.includes(n)) return true
  }
  return false
}

function parseModeArg(text: string): TunnelMode | null {
  if (
    /\brule\b/.test(text) ||
    text.includes('规则') ||
    text.includes('ルール')
  ) {
    return 'rule'
  }
  if (
    /\bglobal\b/.test(text) ||
    text.includes('全局') ||
    text.includes('グローバル')
  ) {
    return 'global'
  }
  if (
    /\bdirect\b/.test(text) ||
    text.includes('直连') ||
    text.includes('ダイレクト')
  ) {
    return 'direct'
  }
  return null
}

function parseVpnTarget(text: string): 'start' | 'stop' | 'restart' | null {
  if (
    /\b(restart|reconnect|reload|reboot)\b/.test(text) ||
    includesAny(text, ['重启', '重连', '重新连接', '再接続', '再起動'])
  ) {
    return 'restart'
  }
  if (
    /\b(off|stop|disconnect|disable|close)\b/.test(text) ||
    includesAny(text, ['断开', '关闭', '停止', '切断', 'オフ'])
  ) {
    return 'stop'
  }
  if (
    /\b(on|start|connect|enable|open)\b/.test(text) ||
    includesAny(text, ['连接', '开启', '启动', '打开', '接続', '開始', 'オン'])
  ) {
    return 'start'
  }
  return null
}

export function runLocalCompanionTurn(
  input: string,
  ctx: LocalCompanionContext
): LocalCompanionReply {
  const trimmed = input.trim()
  const lower = trimmed.toLowerCase()

  // 1. Explicit slash commands (15 commands)
  if (trimmed.startsWith('/')) {
    const [rawCmd, ...restParts] = lower.split(/\s+/)
    const argStr = restParts.join(' ')
    switch (rawCmd) {
      case '/help':
        return handleHelp(ctx)
      case '/diag':
        return handleDiagnoseHealth(ctx)
      case '/fastest':
        return handleFastestNode(ctx)
      case '/mode':
        return handleSetMode(ctx, parseModeArg(argStr))
      case '/vpn':
        return handleVpnControl(ctx, parseVpnTarget(argStr))
      case '/test':
        return handleLatencyTest(ctx)
      case '/probe':
      case '/ip':
        return handleOutboundProbe(ctx)
      case '/memory':
        return handleMemoryTrim(ctx)
      case '/tailscale':
        return handleTailscaleMesh(ctx, argStr)
      case '/traffic':
        return handleTrafficConnections(ctx)
      case '/dns':
        return handleDnsGeodb(ctx, 'dns')
      case '/geodb':
        return handleDnsGeodb(ctx, 'geodb')
      case '/tips':
        return handleFeatureTips(ctx)
      case '/pack':
        return handlePackInfo(ctx)
      default:
        break
    }
  }

  // 2. Natural-language trilingual intent routing (linear O(N) checks)
  if (
    includesAny(lower, [
      'help',
      'command',
      'what can you do',
      '帮助',
      '指令',
      '命令',
      '你能做什么',
      '功能列表',
      'ヘルプ',
      'コマンド',
      '何ができる',
    ]) &&
    !includesAny(lower, ['tips', '技巧', 'ヒント'])
  ) {
    return handleHelp(ctx)
  }

  if (
    includesAny(lower, [
      'diagnos',
      'health',
      'checkup',
      'why is it slow',
      'why slow',
      'too slow',
      'so slow',
      'lag',
      "can't connect",
      'cannot connect',
      'no internet',
      'not working',
      'troubleshoot',
      '体检',
      '诊断',
      '为什么慢',
      '变慢',
      '好慢',
      '很慢',
      '卡顿',
      '连不上',
      '打不开',
      '断网',
      '报错',
      '排查',
      '診断',
      'ヘルスチェック',
      'なぜ遅い',
      '遅い',
      '重い',
      '繋がらない',
      'つながらない',
    ])
  ) {
    return handleDiagnoseHealth(ctx)
  }

  if (
    includesAny(lower, [
      'fastest',
      'best node',
      'faster node',
      'pick node',
      'recommend node',
      'switch node',
      '最快',
      '推荐节点',
      '换节点',
      '选节点',
      '节点推荐',
      '最速',
      'おすすめノード',
      '速いノード',
      'ノード切替',
      'ノード切り替え',
    ])
  ) {
    return handleFastestNode(ctx)
  }

  // Routing mode check (rule / global / direct)
  const detectedMode = parseModeArg(lower)
  const mentionsMode =
    includesAny(lower, ['mode', '模式', 'モード', 'routing', '路由', '経路']) ||
    (detectedMode !== null && trimmed.length <= 20)
  if (mentionsMode && (detectedMode !== null || includesAny(lower, ['mode', '模式', 'モード']))) {
    return handleSetMode(ctx, detectedMode)
  }

  // VPN power control
  const mentionsVpn = includesAny(lower, ['vpn', 'tunnel', '隧道', 'トンネル'])
  if (
    mentionsVpn ||
    includesAny(lower, [
      'reconnect',
      '重连',
      '重启隧道',
      '再接続',
      '连接vpn',
      '断开vpn',
      '重启vpn',
    ])
  ) {
    const target = parseVpnTarget(lower)
    if (target) return handleVpnControl(ctx, target)
    if (mentionsVpn) return handleVpnControl(ctx, null)
  }

  // Latency test
  if (
    includesAny(lower, [
      'latency',
      'ping',
      'test delay',
      'speed test',
      'test nodes',
      '测速',
      '测延迟',
      '测试延迟',
      '延迟测试',
      '遅延測定',
      '遅延テスト',
      'レイテンシ',
    ])
  ) {
    return handleLatencyTest(ctx)
  }

  // Outbound IP & service unlock probe
  if (
    includesAny(lower, [
      'outbound',
      'exit ip',
      'my ip',
      'what ip',
      'check ip',
      'unlock',
      'netflix',
      'chatgpt',
      'disney',
      'probe',
      '出口ip',
      'ip地址',
      '出口',
      '解锁',
      '流媒体',
      '探测',
      '出口アドレス',
      'ip確認',
      'アンロック',
      'プローブ',
    ])
  ) {
    return handleOutboundProbe(ctx)
  }

  // Tailscale (check before memory when user asks specifically about Tailscale unless asking about RAM too)
  const mentionsMemory = includesAny(lower, [
    'memory',
    'ram',
    'pss',
    'rss',
    'trim',
    '内存',
    '释放内存',
    '清理内存',
    'メモリ',
  ])
  const mentionsTailscale = includesAny(lower, [
    'tailscale',
    'tsnet',
    'tailnet',
    'mesh',
    '组网',
    'メッシュ',
    'テールスケール',
  ])

  if (mentionsMemory && mentionsTailscale) {
    // Combined quick prompt like "Check RAM & Tailscale": return memory summary + Tailscale state clearly
    const memReply = handleMemoryTrim(ctx)
    const ts = ctx.snapshot.tailscale
    const tsExtra = loc(ctx.locale, {
      en: `\n• Tailscale Mesh: ${ts.enabled ? `${ts.state}${ts.exitNodeActive ? ' (Exit Node)' : ''}` : 'Disabled (0 B Go runtime)'}.`,
      'zh-CN': `\n• Tailscale 组网：${ts.enabled ? `${ts.state}${ts.exitNodeActive ? '（已启出口节点）' : ''}` : '关闭（0 B 零占用）'}。`,
      ja: `\n• Tailscale メッシュ：${ts.enabled ? `${ts.state}${ts.exitNodeActive ? '（Exit Node 使用中）' : ''}` : '無効（0 B）'}。`,
    })
    return {
      ...memReply,
      text: `${memReply.text}${tsExtra}`,
      navChips: dedupeNavChips([
        ...(memReply.navChips ?? []),
        {
          label: loc(ctx.locale, { en: 'Tailscale Mesh', 'zh-CN': 'Tailscale 组网', ja: 'Tailscale' }),
          tab: 'network',
          labSubTab: 'tailscale',
        },
      ]),
    }
  }

  if (mentionsMemory) {
    return handleMemoryTrim(ctx)
  }

  if (mentionsTailscale) {
    return handleTailscaleMesh(ctx, lower)
  }

  // Traffic & Connections
  if (
    includesAny(lower, [
      'traffic',
      'bandwidth',
      'throughput',
      'connections',
      'flows',
      'speed',
      '流量',
      '网速',
      '连接数',
      '活跃连接',
      '通信量',
      'トラフィック',
      '接続数',
    ])
  ) {
    return handleTrafficConnections(ctx)
  }

  // DNS & GeoDB
  const mentionsDns = includesAny(lower, ['dns', 'fake-ip', 'fakeip', 'キャッシュ'])
  const mentionsGeo = includesAny(lower, ['geodb', 'geoip', 'geosite', 'mmdb', '规则库'])
  if (mentionsDns || mentionsGeo) {
    return handleDnsGeodb(
      ctx,
      mentionsDns && mentionsGeo ? 'both' : mentionsGeo ? 'geodb' : 'dns'
    )
  }

  // Companion Pack / Outfit
  if (
    includesAny(lower, [
      'pack',
      'live2d',
      'outfit',
      'variant',
      '扩展包',
      '主题包',
      '换装',
      'パック',
      '衣装',
    ])
  ) {
    return handlePackInfo(ctx)
  }

  // Feature tips
  if (
    includesAny(lower, [
      'tip',
      'guide',
      'liquid glass',
      'glass',
      'slider',
      'wallpaper',
      'split tunnel',
      'bypass',
      'per-app',
      'deep link',
      '技巧',
      '攻略',
      '液态玻璃',
      '毛玻璃',
      '壁纸',
      '分应用',
      '白名单',
      '黑名单',
      '深链',
      'ヒント',
      '使い方',
      'リキッドグラス',
      'スプリットトンネル',
      'ディープリンク',
    ])
  ) {
    return handleFeatureTips(ctx)
  }

  // Head-pat / poke / greetings
  if (
    includesAny(lower, [
      'head pat',
      'headpat',
      'pat pat',
      'good job',
      '摸头',
      '摸摸头',
      '揉头',
      '辛苦了',
      'なで',
      '撫で',
      'よしよし',
    ]) ||
    /\b(pat|pet)\b/.test(lower)
  ) {
    return handleGreetingInteract(ctx, 'headPat')
  }

  if (
    includesAny(lower, ['poke', 'boop', '戳', '戳一戳', 'つんつん', 'つつく'])
  ) {
    return handleGreetingInteract(ctx, 'poke')
  }

  if (
    /\b(hi|hello|hey|morning|afternoon|evening|good night|thanks|thank you)\b/.test(lower) ||
    includesAny(lower, [
      '你好',
      '嗨',
      '早安',
      '早上好',
      '中午好',
      '下午好',
      '晚上好',
      '晚安',
      '谢谢',
      'おはよう',
      'こんにちは',
      'こんばんは',
      'おやすみ',
      'ありがとう',
    ])
  ) {
    return handleGreetingInteract(ctx, null)
  }

  return handleUnknownFallback(ctx)
}
