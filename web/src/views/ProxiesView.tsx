import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowUp,
  Check,
  EyeOff,
  Gauge,
  Info,
  LayoutGrid,
  List,
  Loader2,
  Search,
  Star,
  X,
  Zap,
} from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { useI18n } from '@/lib/i18n'
import { getOrderedProxyGroups, pickDefaultProxyGroup } from '@/lib/proxy-selection'
import type { ProxyGroups, TunnelMode } from '@/lib/types'

interface ProxiesViewProps {
  isActive?: boolean
  proxyGroups: ProxyGroups
  mode: TunnelMode
  activeProfileId: string | null
  delays: Record<string, number>
  pinnedNodes: string[]
  accentHex: string
  batchTesting: boolean
  unifiedDelay?: boolean
  onSelectProxy: (group: string, proxy: string) => Promise<void>
  onTestSingle: (
    proxy: string,
    groupTestUrl?: string,
    expectedStatus?: string | null
  ) => Promise<void>
  onTestGroup: (
    proxies: string[],
    groupTestUrl?: string,
    expectedStatus?: string | null
  ) => void
  onCancelTestGroup: () => void
  onTogglePin: (nodeName: string) => void
  onChangeMode?: (mode: TunnelMode) => Promise<void> | void
}

type ProxyDensity = 'compact' | 'list'
type ProxySortMode = 'default' | 'latency' | 'name'
type RegionCode = 'HK' | 'JP' | 'SG' | 'TW' | 'US' | 'EU' | 'KR' | 'OTHER'

const DENSITY_KEY = 'prisme-proxy-density-v1'
const SORT_KEY = 'prisme-proxy-sort-v1'

const REGION_ORDER: RegionCode[] = ['HK', 'JP', 'SG', 'TW', 'KR', 'US', 'EU', 'OTHER']

const REGION_PATTERNS: Array<{ code: RegionCode; re: RegExp }> = [
  { code: 'HK', re: /(?:🇭🇰|\bhk\b|hong\s*kong|香港|港)/i },
  { code: 'JP', re: /(?:🇯🇵|\bjp\b|japan|tokyo|osaka|saitama|日本|东京|東京|大阪)/i },
  { code: 'SG', re: /(?:🇸🇬|\bsg\b|singapore|新加坡|狮城|獅城|星)/i },
  { code: 'TW', re: /(?:🇹🇼|\btw\b|taiwan|taipei|台湾|台灣|台北|臺北)/i },
  { code: 'KR', re: /(?:🇰🇷|\bkr\b|korea|seoul|韩国|韓國|韓国|首尔|ソウル)/i },
  {
    code: 'US',
    re: /(?:🇺🇸|\bus\b|usa|united\s*states|america|san\s*jose|los\s*angeles|seattle|new\s*york|silicon|dallas|chicago|miami|美国|美國|米国|圣何塞|洛杉矶)/i,
  },
  {
    code: 'EU',
    re: /(?:🇩🇪|🇬🇧|🇨🇭|🇳🇱|🇫🇷|🇮🇪|🇸🇪|🇫🇮|🇮🇹|🇪🇸|\beu\b|\bde\b|\buk\b|\bgb\b|\bch\b|\bnl\b|\bfr\b|frankfurt|zurich|london|amsterdam|paris|germany|europe|英国|德国|瑞士|荷兰|法国|欧洲|欧州)/i,
  },
]

const LEADING_FLAGS_RE = /^(?:[\u{1F1E6}-\u{1F1FF}]{2}\s*)+/u

const PROTOCOL_TOKENS = [
  'shadowsocksr',
  'shadowsocks',
  'shadowtls',
  'hysteria2',
  'hysteria',
  'wireguard',
  'naiveproxy',
  'anytls',
  'socks5',
  'trojan',
  'vmess',
  'vless',
  'naive',
  'snell',
  'socks',
  'tuic',
  'http',
  'hy2',
  'ssr',
  'ssh',
  'wg',
  'ss',
] as const

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasBalancedBrackets(s: string): boolean {
  let paren = 0
  let square = 0
  for (const ch of s) {
    if (ch === '(') paren += 1
    else if (ch === ')') {
      paren -= 1
      if (paren < 0) return false
    } else if (ch === '[') square += 1
    else if (ch === ']') {
      square -= 1
      if (square < 0) return false
    }
  }
  return paren === 0 && square === 0
}

function parseProtocolTag(
  tagText: string,
  protocolType?: string
): { matched: boolean; variant: string | null } {
  const trimmed = tagText.trim()
  if (!trimmed) return { matched: false, variant: null }
  const candidates = new Set<string>(PROTOCOL_TOKENS)
  if (protocolType && protocolType !== 'Group' && protocolType !== 'Proxy') {
    candidates.add(protocolType.toLowerCase())
  }
  const sorted = Array.from(candidates).sort((a, b) => b.length - a.length)
  const protoAlternation = sorted.map(escapeRegExp).join('|')
  const re = new RegExp(`^(?:${protoAlternation})(?:$|[-\\s_]+([a-z0-9._+-]{1,18})$)`, 'i')
  const m = trimmed.match(re)
  if (!m) return { matched: false, variant: null }
  const variant = m[1]?.trim() || null
  return { matched: true, variant }
}

export function detectRegion(name: string, type?: string): RegionCode {
  if (name === 'DIRECT' || name === 'REJECT' || type === 'Direct' || type === 'Reject') {
    return 'OTHER'
  }
  for (const rule of REGION_PATTERNS) {
    if (rule.re.test(name)) return rule.code
  }
  return 'OTHER'
}

function shortBadgeForNode(name: string, region: RegionCode, type?: string): string {
  if (name === 'DIRECT' || type === 'Direct') return 'DIR'
  if (name === 'REJECT' || type === 'Reject') return 'REJ'
  if (
    type === 'URLTest' ||
    type === 'Selector' ||
    type === 'Fallback' ||
    type === 'LoadBalance' ||
    type === 'Relay'
  ) {
    return 'GRP'
  }
  return region === 'OTHER' ? 'GLB' : region
}

export interface CleanNodeDisplay {
  name: string
  variant: string | null
  baseWithoutRegion: string
}

/**
 * Strips duplicated leading `{REGION}-` / flag prefixes and protocol-prefixed trailing suffixes
 * without corrupting balanced brackets (`(...)` / `[...]`), extracting protocol variants
 * (e.g. `VLESS-REALITY` -> variant `REALITY`, `TUIC v5` -> variant `v5`) for the 2nd row.
 */
export function parseCleanNodeName(
  rawName: string,
  region: RegionCode,
  protocolType?: string
): CleanNodeDisplay {
  if (rawName === 'DIRECT' || rawName === 'REJECT') {
    return { name: rawName, variant: null, baseWithoutRegion: rawName }
  }
  let base = rawName.trim().replace(LEADING_FLAGS_RE, '').trim()

  if (region !== 'OTHER') {
    const regionPrefixRe = new RegExp(`^(?:\\[${region}\\]|\\(${region}\\)|${region})[-_|·:\\s]+`, 'i')
    const stripped = base.replace(regionPrefixRe, '').trim()
    if (stripped.length > 0) base = stripped
  }
  if (!base) base = rawName.trim()

  let cleaned = base
  let variant: string | null = null

  // 1. Balanced trailing parenthetical / bracketed protocol tag: e.g. "(VLESS-REALITY)", "[TUIC v5]"
  const bracketMatch = cleaned.match(/(?:\(([^()]{1,64})\)|\[([^\[\]]{1,64})\])$/)
  if (bracketMatch && bracketMatch.index !== undefined) {
    const prefix = cleaned.slice(0, bracketMatch.index).trim()
    const inner = (bracketMatch[1] ?? bracketMatch[2] ?? '').trim()
    const parsed = parseProtocolTag(inner, protocolType)
    if (prefix.length > 0 && hasBalancedBrackets(prefix) && parsed.matched) {
      cleaned = prefix
      variant = parsed.variant
    }
  }

  // 2. Trailing delimited protocol suffix: e.g. "· VLESS-REALITY", "· TUIC v5", "| Hysteria2", " - Trojan"
  if (cleaned === base) {
    const delimMatch = cleaned.match(
      /(?:[·|/]|(?<=\s)-[ \t]+)[ \t]*([^\s()[\]·|/](?:(?!\s-)[^()[\]·|/]){0,63})$/
    )
    if (delimMatch && delimMatch.index !== undefined) {
      const prefix = cleaned.slice(0, delimMatch.index).trim()
      const tail = delimMatch[1].trim()
      const parsed = parseProtocolTag(tail, protocolType)
      if (prefix.length > 0 && hasBalancedBrackets(prefix) && parsed.matched) {
        cleaned = prefix
        variant = parsed.variant
      }
    }
  }

  // 3. Compact hyphenated exact protocol suffix (only when prefix brackets are balanced): e.g. "Tokyo-01-VLESS"
  if (cleaned === base) {
    const hyphenMatch = cleaned.match(/(?<=\S)-([a-z][a-z0-9]{1,15})$/i)
    if (hyphenMatch && hyphenMatch.index !== undefined) {
      const prefix = cleaned.slice(0, hyphenMatch.index).trim()
      const tail = hyphenMatch[1].trim()
      const parsed = parseProtocolTag(tail, protocolType)
      if (prefix.length > 0 && hasBalancedBrackets(prefix) && parsed.matched && !parsed.variant) {
        cleaned = prefix
      }
    }
  }

  return {
    name: cleaned.length > 0 ? cleaned : rawName,
    variant,
    baseWithoutRegion: base.length > 0 ? base : rawName,
  }
}

export function formatCleanNodeName(rawName: string, region: RegionCode, protocolType?: string): string {
  return parseCleanNodeName(rawName, region, protocolType).name
}

/**
 * Builds collision-free display labels + protocol variants for all members of a group.
 * If stripping protocol suffixes causes two nodes in the same group (with the same badge)
 * to share a display name (e.g. `HK-01 · Hysteria2` and `HK-01 · VLESS`), preserves their
 * original distinguishing suffix so cards never collapse into identical names.
 */
export function buildCleanNodeDisplayMap(
  entries: ReadonlyArray<{ name: string; region: RegionCode; type?: string }>
): Map<string, { displayName: string; protocolVariant: string | null }> {
  const parsed = entries.map((entry) => {
    const badge = shortBadgeForNode(entry.name, entry.region, entry.type)
    const clean = parseCleanNodeName(entry.name, entry.region, entry.type)
    return { entry, badge, clean }
  })

  const keyCounts = new Map<string, number>()
  for (const item of parsed) {
    const key = `${item.badge}::${item.clean.name.toLowerCase()}`
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
  }

  const baseCounts = new Map<string, number>()
  for (const item of parsed) {
    const bKey = `${item.badge}::${item.clean.baseWithoutRegion.toLowerCase()}`
    baseCounts.set(bKey, (baseCounts.get(bKey) ?? 0) + 1)
  }

  const out = new Map<string, { displayName: string; protocolVariant: string | null }>()
  for (const item of parsed) {
    const key = `${item.badge}::${item.clean.name.toLowerCase()}`
    if ((keyCounts.get(key) ?? 0) <= 1) {
      out.set(item.entry.name, {
        displayName: item.clean.name,
        protocolVariant: item.clean.variant,
      })
    } else {
      const bKey = `${item.badge}::${item.clean.baseWithoutRegion.toLowerCase()}`
      const fallbackName =
        (baseCounts.get(bKey) ?? 0) <= 1 ? item.clean.baseWithoutRegion : item.entry.name
      out.set(item.entry.name, {
        displayName: fallbackName,
        protocolVariant: null,
      })
    }
  }
  return out
}

function formatProxyLatency(
  ms: number | undefined,
  timeoutLabel: string,
  errorLabel: string
): { label: string; className: string } {
  if (ms === undefined) {
    return {
      label: '—',
      className: 'text-[var(--prisme-ink-subtle)]',
    }
  }
  if (ms === -1) {
    return {
      label: timeoutLabel,
      className: 'rounded-full bg-rose-500/14 px-1.5 py-0.5 text-rose-700 dark:text-rose-300',
    }
  }
  if (ms < 0) {
    return {
      label: errorLabel,
      className: 'rounded-full bg-rose-500/14 px-1.5 py-0.5 text-rose-700 dark:text-rose-300',
    }
  }
  if (ms < 85) {
    return {
      label: `${ms}ms`,
      className: 'text-emerald-700 dark:text-emerald-300',
    }
  }
  if (ms < 180) {
    return {
      label: `${ms}ms`,
      className: 'text-amber-700 dark:text-amber-300',
    }
  }
  return {
    label: `${ms}ms`,
    className: 'text-rose-700 dark:text-rose-300',
  }
}

function loadDensity(): ProxyDensity {
  try {
    const raw = localStorage.getItem(DENSITY_KEY)
    if (raw === 'compact' || raw === 'list') return raw
  } catch {
    // ignore
  }
  return 'compact'
}

function loadSort(): ProxySortMode {
  try {
    const raw = localStorage.getItem(SORT_KEY)
    if (raw === 'default' || raw === 'latency' || raw === 'name') return raw
  } catch {
    // ignore
  }
  return 'default'
}

const SORT_CYCLE: ProxySortMode[] = ['default', 'latency', 'name']

export const ProxiesView = memo(function ProxiesView({
  isActive = true,
  proxyGroups,
  mode,
  activeProfileId,
  delays,
  pinnedNodes,
  accentHex,
  batchTesting,
  onSelectProxy,
  onTestSingle,
  onTestGroup,
  onCancelTestGroup,
  onTogglePin,
  onChangeMode,
}: ProxiesViewProps) {
  const { t } = useI18n()

  const visibleGroups = useMemo(() => {
    const ordered = getOrderedProxyGroups(proxyGroups)
    const visible = ordered.filter((g) => !g.hidden || (mode === 'global' && g.name === 'GLOBAL'))
    return visible.length > 0 ? visible : ordered
  }, [proxyGroups, mode])

  const defaultGroup = useMemo(() => {
    const picked = pickDefaultProxyGroup(proxyGroups, mode)
    if (picked && visibleGroups.some((g) => g.name === picked.name)) {
      return picked.name
    }
    return visibleGroups[0]?.name ?? 'GLOBAL'
  }, [proxyGroups, mode, visibleGroups])

  const userPickedGroupRef = useRef(false)
  const [selectedGroupName, setSelectedGroupName] = useState<string>(defaultGroup)
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState<'ALL' | 'PINNED' | RegionCode>('ALL')
  const [hideTimeout, setHideTimeout] = useState(false)
  const [density, setDensity] = useState<ProxyDensity>(loadDensity)
  const [sortMode, setSortMode] = useState<ProxySortMode>(loadSort)
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({})
  const [showScrollTop, setShowScrollTop] = useState(false)

  // Long-press on compact cards toggles pin (cancels on >8px move or scroll, resets click-guard reliably)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressPointerRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null)
  const longPressTriggeredRef = useRef(false)
  const longPressResetTimerRef = useRef<number | null>(null)

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
    longPressPointerRef.current = null
  }, [])

  const finishLongPressPointer = useCallback(() => {
    clearLongPress()
    if (longPressTriggeredRef.current) {
      if (longPressResetTimerRef.current !== null) {
        window.clearTimeout(longPressResetTimerRef.current)
      }
      longPressResetTimerRef.current = window.setTimeout(() => {
        longPressResetTimerRef.current = null
        longPressTriggeredRef.current = false
      }, 0)
    }
  }, [clearLongPress])

  useEffect(() => {
    if (!isActive) {
      clearLongPress()
      longPressTriggeredRef.current = false
      return
    }
    const onScrollCancel = () => clearLongPress()
    window.addEventListener('scroll', onScrollCancel, { passive: true, capture: true })
    return () => {
      window.removeEventListener('scroll', onScrollCancel, true)
      clearLongPress()
      if (longPressResetTimerRef.current !== null) {
        window.clearTimeout(longPressResetTimerRef.current)
        longPressResetTimerRef.current = null
      }
    }
  }, [isActive, clearLongPress])

  // Track scroll depth ONLY while Proxies tab is active for one-handed floating quick-actions
  useEffect(() => {
    if (!isActive || typeof window === 'undefined') {
      setShowScrollTop(false)
      return
    }
    const update = () => {
      setShowScrollTop(window.scrollY > 260)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [isActive])

  useEffect(() => {
    userPickedGroupRef.current = false
  }, [activeProfileId, mode])

  useEffect(() => {
    if (visibleGroups.length === 0) return
    const exists = visibleGroups.some((g) => g.name === selectedGroupName)
    if (!exists || (!userPickedGroupRef.current && selectedGroupName !== defaultGroup)) {
      setSelectedGroupName(defaultGroup)
      setRegionFilter('ALL')
    }
  }, [visibleGroups, selectedGroupName, defaultGroup])

  const activeGroup =
    visibleGroups.find((g) => g.name === selectedGroupName) ?? visibleGroups[0] ?? null
  const canSelectInActiveGroup = activeGroup?.type === 'Selector'

  const nodeTypeMap = useMemo(() => {
    const map = new Map<string, { type: string; provider?: string | null }>()
    for (const n of proxyGroups.nodes) {
      map.set(n.name, { type: n.type, provider: n.provider })
    }
    for (const g of proxyGroups.groups) {
      if (!map.has(g.name)) {
        map.set(g.name, { type: g.type, provider: 'Group' })
      }
    }
    return map
  }, [proxyGroups])

  const pinnedSet = useMemo(() => new Set(pinnedNodes), [pinnedNodes])

  const allMembers = useMemo(() => activeGroup?.all ?? [], [activeGroup])

  const cleanNodeDisplayMap = useMemo(() => {
    const entries = allMembers.map((name) => {
      const type = nodeTypeMap.get(name)?.type
      return { name, region: detectRegion(name, type), type }
    })
    return buildCleanNodeDisplayMap(entries)
  }, [allMembers, nodeTypeMap])

  // Dynamically extract ONLY regions present in the active group
  const availableRegions = useMemo(() => {
    const counts = new Map<RegionCode, number>()
    for (const name of allMembers) {
      const reg = detectRegion(name, nodeTypeMap.get(name)?.type)
      counts.set(reg, (counts.get(reg) ?? 0) + 1)
    }
    return REGION_ORDER.filter((code) => (counts.get(code) ?? 0) > 0).map((code) => ({
      code,
      count: counts.get(code) ?? 0,
    }))
  }, [allMembers, nodeTypeMap])

  useEffect(() => {
    if (
      regionFilter !== 'ALL' &&
      regionFilter !== 'PINNED' &&
      !availableRegions.some((r) => r.code === regionFilter)
    ) {
      setRegionFilter('ALL')
    }
  }, [regionFilter, availableRegions])

  const pinnedInGroupCount = useMemo(
    () => allMembers.filter((n) => pinnedSet.has(n)).length,
    [allMembers, pinnedSet]
  )

  const filteredMembers = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = allMembers
      .map((name, origIndex) => {
        const info = nodeTypeMap.get(name)
        const region = detectRegion(name, info?.type)
        return { name, origIndex, info, region }
      })
      .filter(({ name, info, region }) => {
        if (regionFilter === 'PINNED' && !pinnedSet.has(name)) return false
        if (regionFilter !== 'ALL' && regionFilter !== 'PINNED' && region !== regionFilter) {
          return false
        }
        if (hideTimeout) {
          const d = delays[name]
          if (typeof d === 'number' && d < 0) return false
        }
        if (!q) return true
        return (
          name.toLowerCase().includes(q) ||
          region.toLowerCase().includes(q) ||
          (info?.type.toLowerCase().includes(q) ?? false) ||
          (info?.provider?.toLowerCase().includes(q) ?? false)
        )
      })

    list.sort((a, b) => {
      // Pinned nodes always stay anchored at the top regardless of sort mode
      const aPin = pinnedSet.has(a.name) ? 0 : 1
      const bPin = pinnedSet.has(b.name) ? 0 : 1
      if (aPin !== bPin) return aPin - bPin

      if (sortMode === 'latency') {
        const da = delays[a.name]
        const db = delays[b.name]
        const score = (v: number | undefined) => {
          if (typeof v === 'number' && v > 0) return v
          if (v === undefined) return 50_000
          return 100_000 // timeout (-1) or failure (-2) at the tail
        }
        const diff = score(da) - score(db)
        if (diff !== 0) return diff
      } else if (sortMode === 'name') {
        const cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        if (cmp !== 0) return cmp
      }
      return a.origIndex - b.origIndex
    })

    return list
  }, [allMembers, nodeTypeMap, regionFilter, pinnedSet, hideTimeout, delays, query, sortMode])

  const testableMembers = useMemo(
    () => allMembers.filter((n) => n !== 'REJECT'),
    [allMembers]
  )

  const handleTestSingleNode = async (nodeName: string) => {
    setTestingNodes((prev) => ({ ...prev, [nodeName]: true }))
    try {
      await onTestSingle(nodeName, activeGroup?.testUrl, activeGroup?.expectedStatus)
    } catch {
      // Error feedback is handled by caller
    } finally {
      setTestingNodes((prev) => {
        if (!prev[nodeName]) return prev
        const next = { ...prev }
        delete next[nodeName]
        return next
      })
    }
  }

  const handleSetDensity = (next: ProxyDensity) => {
    setDensity(next)
    try {
      localStorage.setItem(DENSITY_KEY, next)
    } catch {
      // ignore
    }
  }

  const handleCycleSort = () => {
    const next = SORT_CYCLE[(SORT_CYCLE.indexOf(sortMode) + 1) % SORT_CYCLE.length]
    setSortMode(next)
    try {
      localStorage.setItem(SORT_KEY, next)
    } catch {
      // ignore
    }
  }

  const triggerBatchToggle = () => {
    if (batchTesting) {
      onCancelTestGroup()
    } else {
      onTestGroup(testableMembers, activeGroup?.testUrl, activeGroup?.expectedStatus)
    }
  }

  const sortLabel =
    sortMode === 'latency'
      ? t('proxies.sort.latency')
      : sortMode === 'name'
        ? t('proxies.sort.name')
        : t('proxies.sort.default')

  return (
    <div className="flex flex-col gap-3">
      {/* Direct Mode One-Tap Recovery Banner */}
      {mode === 'direct' && (
        <div
          data-proxies-direct-banner=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="leading-snug">{t('proxies.directModeBanner')}</span>
          </span>
          {onChangeMode && (
            <button
              type="button"
              data-proxies-switch-rule=""
              onClick={() => void onChangeMode('rule')}
              className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center rounded-full border border-amber-500/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-900 transition-[transform,colors] duration-150 hover:bg-amber-500/25 active:scale-[0.97] dark:text-amber-100"
            >
              {t('proxies.switchToRule')}
            </button>
          )}
        </div>
      )}

      {/* Slim High-Efficiency Control Bar (sole .bento-panel; all node cards below use zero-blur .bento-tile) */}
      <section className="bento-panel flex flex-col gap-2.5 rounded-[var(--r-panel)] px-3.5 py-3">
        {/* Row 1: Horizontal scrollable policy group pills + single compact GlassButton */}
        <div className="flex items-center gap-2.5">
          <div
            role="tablist"
            aria-label={t('proxies.policyGroup')}
            className="prisme-scroll-tabs min-w-0 flex-1 gap-2 py-0.5 pr-8"
          >
            {visibleGroups.map((g) => {
              const active = g.name === activeGroup?.name
              return (
                <button
                  key={g.name}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    userPickedGroupRef.current = true
                    setSelectedGroupName(g.name)
                    setRegionFilter('ALL')
                  }}
                  className="prisme-chip min-h-[40px] shrink-0"
                >
                  <span className="max-w-[128px] truncate">{g.name}</span>
                  <span className="text-[10px] tabular-nums opacity-70">{g.all?.length ?? 0}</span>
                </button>
              )
            })}
          </div>

          <div className="shrink-0">
            <GlassButton
              size="md"
              material="tinted"
              data-proxy-batch-btn={batchTesting ? 'running' : 'idle'}
              aria-label={batchTesting ? t('proxies.cancelTest') : t('proxies.testLatency')}
              className={
                batchTesting
                  ? 'min-h-[44px] bg-rose-600 text-white dark:bg-rose-500 dark:text-neutral-950'
                  : 'min-h-[44px] bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
              }
              onClick={triggerBatchToggle}
            >
              <span className="inline-flex items-center gap-1.5">
                {batchTesting ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{t('proxies.cancelTest')}</span>
                    <X className="size-3.5" />
                  </>
                ) : (
                  <>
                    <Zap className="size-3.5" />
                    <span>{t('proxies.testShort')}</span>
                  </>
                )}
              </span>
            </GlassButton>
          </div>
        </div>

        {/* Row 2: Compact Search + Sort + Density Toggle (1 clean line) */}
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <GlassInput
              id="proxy-search-input"
              size="md"
              className="w-full"
              inputClassName="text-ellipsis"
              placeholder={t('proxies.searchPlaceholder')}
              start={<Search className="size-3.5 opacity-60" />}
              value={query}
              onValueChange={setQuery}
            />
          </div>

          <button
            type="button"
            onClick={handleCycleSort}
            aria-label={sortLabel}
            aria-pressed={sortMode !== 'default'}
            title={sortLabel}
            data-sort-mode={sortMode}
            className="prisme-chip min-h-[44px] shrink-0"
          >
            <ArrowDownUp className="size-3.5 shrink-0" style={{ color: accentHex }} />
            <span className="hidden sm:inline">{sortLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => handleSetDensity(density === 'compact' ? 'list' : 'compact')}
            aria-label={
              density === 'compact' ? t('proxies.view.list') : t('proxies.view.compact')
            }
            title={density === 'compact' ? t('proxies.view.list') : t('proxies.view.compact')}
            data-density={density}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] px-2.5 text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
          >
            {density === 'compact' ? (
              <List className="size-4" />
            ) : (
              <LayoutGrid className="size-4" />
            )}
          </button>
        </div>

        {/* Row 3: Dynamic Region Chips + ★ Pinned + Hide Timeout + Active Exit Counter */}
        <div className="flex items-center justify-between gap-2">
          <div className="prisme-scroll-tabs min-w-0 flex-1 gap-1.5 pr-10">
            <button
              type="button"
              aria-pressed={regionFilter === 'ALL'}
              onClick={() => setRegionFilter('ALL')}
              className="prisme-chip shrink-0 px-2.5 text-[11px]"
            >
              {t('proxies.region.all')}
            </button>

            <button
              type="button"
              aria-pressed={regionFilter === 'PINNED'}
              onClick={() =>
                setRegionFilter((prev) => (prev === 'PINNED' ? 'ALL' : 'PINNED'))
              }
              className="prisme-chip shrink-0 px-2.5 text-[11px]"
            >
              <Star className="size-3 fill-current" />
              <span className="tabular-nums">{pinnedInGroupCount}</span>
            </button>

            {availableRegions.map(({ code, count }) => {
              const active = regionFilter === code
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setRegionFilter(active ? 'ALL' : code)}
                  className="prisme-chip shrink-0 px-2.5 text-[11px]"
                >
                  <span className={code === 'OTHER' ? '' : 'font-mono'}>
                    {code === 'OTHER' ? t('proxies.region.other') : code}
                  </span>
                  <span className="tabular-nums opacity-65">{count}</span>
                </button>
              )
            })}

            <button
              type="button"
              aria-pressed={hideTimeout}
              onClick={() => setHideTimeout((v) => !v)}
              className="prisme-chip shrink-0 px-2.5 text-[11px]"
            >
              <EyeOff className="size-3 shrink-0" />
              <span>{t('proxies.hideTimeout')}</span>
            </button>
          </div>

          <span className="shrink-0 text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
            {filteredMembers.length}/{allMembers.length}
          </span>
        </div>
      </section>

      {/* Auto-Managed Policy Group Notice (URLTest / Fallback / LoadBalance) */}
      {activeGroup && !canSelectInActiveGroup && (
        <div
          data-proxies-auto-group-banner=""
          className="bento-panel flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] px-3.5 py-2 text-xs text-[var(--prisme-ink-muted)]"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Info className="size-3.5 shrink-0" style={{ color: accentHex }} />
            <span className="truncate">{t('proxies.autoGroupHint')}</span>
          </span>
          {activeGroup.now && (
            <span
              className="inline-flex max-w-[200px] shrink-0 items-center gap-1 rounded-full border border-[var(--prisme-border)] px-2.5 py-0.5 text-[11px] font-semibold"
              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
            >
              <span className="opacity-75">{t('proxies.current')}:</span>
              <span className="truncate">{activeGroup.now}</span>
            </span>
          )}
        </div>
      )}

      {/* Node Cards: High-Density Multi-Column Frosted Glass `.bento-panel` Grid OR Detailed List */}
      {filteredMembers.length === 0 ? (
        <div className="bento-panel rounded-[var(--r-panel)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
          {t('proxies.empty')}
        </div>
      ) : density === 'compact' ? (
        <div
          data-proxy-grid="compact"
          className="grid grid-cols-2 gap-2 pb-16 min-[700px]:grid-cols-3 lg:grid-cols-4"
        >
          {filteredMembers.map(({ name: nodeName, info, region }) => {
            const isSelected = activeGroup?.now === nodeName
            const isPinned = pinnedSet.has(nodeName)
            const delayVal = delays[nodeName]
            const latency = formatProxyLatency(delayVal, t('proxies.timeout'), t('proxies.error'))
            const isTesting = Boolean(testingNodes[nodeName])
            const badge = shortBadgeForNode(nodeName, region, info?.type)
            const display = cleanNodeDisplayMap.get(nodeName)
            const displayName = display?.displayName ?? formatCleanNodeName(nodeName, region, info?.type)
            const protocolLabel = display?.protocolVariant
              ? `${info?.type ?? 'Proxy'} · ${display.protocolVariant}`
              : (info?.type ?? 'Proxy')

            return (
              <div
                key={nodeName}
                data-proxy-card="compact"
                className="bento-panel group prisme-cv-proxy relative flex min-h-[58px] select-none flex-col justify-between rounded-[var(--r-tile)] px-2.5 py-2 transition-[transform,border-color,background-color] duration-150 active:scale-[0.97]"
                style={
                  isSelected
                    ? {
                        borderWidth: '1.5px',
                        borderColor: accentHex,
                        backgroundColor: 'var(--prisme-accent-soft)',
                      }
                    : undefined
                }
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' && e.button !== 0) return
                  const target = e.target as HTMLElement | null
                  if (target?.closest('[data-card-aux-btn]')) return
                  longPressTriggeredRef.current = false
                  clearLongPress()
                  longPressPointerRef.current = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                  }
                  longPressTimerRef.current = window.setTimeout(() => {
                    longPressTimerRef.current = null
                    longPressPointerRef.current = null
                    longPressTriggeredRef.current = true
                    try {
                      navigator.vibrate?.(10)
                    } catch {
                      // ignore unsupported vibration
                    }
                    onTogglePin(nodeName)
                  }, 460)
                }}
                onPointerMove={(e) => {
                  const lp = longPressPointerRef.current
                  if (!lp || lp.pointerId !== e.pointerId) return
                  if (Math.hypot(e.clientX - lp.startX, e.clientY - lp.startY) > 8) {
                    clearLongPress()
                  }
                }}
                onPointerUp={finishLongPressPointer}
                onPointerLeave={finishLongPressPointer}
                onPointerCancel={finishLongPressPointer}
              >
                {/* Row 1: Region badge + clean 1-line truncated node name + ★ pin (only shown when pinned or hovered/focused) */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canSelectInActiveGroup}
                    title={nodeName}
                    aria-label={nodeName}
                    onClick={() => {
                      if (longPressTriggeredRef.current) {
                        longPressTriggeredRef.current = false
                        return
                      }
                      if (activeGroup && canSelectInActiveGroup) {
                        void onSelectProxy(activeGroup.name, nodeName)
                      }
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                      canSelectInActiveGroup ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <span
                      className="inline-flex shrink-0 items-center justify-center rounded px-1 py-0.5 font-mono text-[9.5px] font-bold tracking-tight"
                      style={{
                        backgroundColor: isSelected ? accentHex : 'var(--prisme-accent-soft)',
                        color: isSelected ? '#ffffff' : accentHex,
                      }}
                    >
                      {badge}
                    </span>
                    <span className="truncate text-[12px] leading-tight font-semibold">
                      {displayName}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-card-aux-btn=""
                    aria-label={isPinned ? t('proxies.pinned') : t('proxies.pin')}
                    aria-pressed={isPinned}
                    onClick={(e) => {
                      e.stopPropagation()
                      onTogglePin(nodeName)
                    }}
                    className={`-m-1.5 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full p-1.5 transition-[opacity,transform,colors] duration-150 hover:bg-black/[0.06] active:scale-[0.97] dark:hover:bg-white/[0.1] ${
                      isPinned
                        ? 'opacity-100'
                        : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'
                    }`}
                    style={{
                      color: isPinned ? accentHex : 'var(--prisme-ink-subtle)',
                    }}
                  >
                    <Star className={`size-3.5 ${isPinned ? 'fill-current' : ''}`} />
                  </button>
                </div>

                {/* Row 2: Micro protocol + check indicator + right-aligned colored latency text (expanded touch target) */}
                <div className="mt-1 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    disabled={!canSelectInActiveGroup}
                    title={nodeName}
                    aria-label={nodeName}
                    onClick={() => {
                      if (longPressTriggeredRef.current) {
                        longPressTriggeredRef.current = false
                        return
                      }
                      if (activeGroup && canSelectInActiveGroup) {
                        void onSelectProxy(activeGroup.name, nodeName)
                      }
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-1 text-left ${
                      canSelectInActiveGroup ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    {isSelected && (
                      <Check
                        className="size-3 shrink-0"
                        style={{ color: accentHex }}
                        aria-label={t('proxies.current')}
                      />
                    )}
                    <span className="truncate font-mono text-[10px] uppercase text-[var(--prisme-ink-muted)]">
                      {protocolLabel}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-card-aux-btn=""
                    disabled={isTesting}
                    aria-label={`${t('proxies.ping')} ${nodeName}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleTestSingleNode(nodeName)
                    }}
                    className="-m-1.5 inline-flex min-h-[36px] shrink-0 cursor-pointer items-center justify-end px-2 py-1.5 text-[11px] font-semibold tabular-nums transition-opacity hover:opacity-80"
                  >
                    <span className={latency.className}>{isTesting ? '…' : latency.label}</span>
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div data-proxy-grid="list" className="grid grid-cols-1 gap-2 pb-16 min-[960px]:grid-cols-2">
          {filteredMembers.map(({ name: nodeName, info, region }) => {
            const isSelected = activeGroup?.now === nodeName
            const isPinned = pinnedSet.has(nodeName)
            const delayVal = delays[nodeName]
            const latency = formatProxyLatency(delayVal, t('proxies.timeout'), t('proxies.error'))
            const isTesting = Boolean(testingNodes[nodeName])
            const badge = shortBadgeForNode(nodeName, region, info?.type)
            const display = cleanNodeDisplayMap.get(nodeName)
            const displayName = display?.displayName ?? formatCleanNodeName(nodeName, region, info?.type)
            const protocolLabel = display?.protocolVariant
              ? `${info?.type ?? 'Proxy'} · ${display.protocolVariant}`
              : (info?.type ?? 'Proxy')

            return (
              <div
                key={nodeName}
                data-proxy-card="list"
                className="bento-panel prisme-cv-proxy flex items-center justify-between gap-2.5 rounded-[var(--r-tile)] px-3.5 py-2.5 transition-[transform,border-color,background-color] duration-150 active:scale-[0.97]"
                style={
                  isSelected
                    ? {
                        borderWidth: '1.5px',
                        borderColor: accentHex,
                        backgroundColor: 'var(--prisme-accent-soft)',
                      }
                    : undefined
                }
              >
                <button
                  type="button"
                  disabled={!canSelectInActiveGroup}
                  title={nodeName}
                  aria-label={nodeName}
                  onClick={() => {
                    if (activeGroup && canSelectInActiveGroup) {
                      void onSelectProxy(activeGroup.name, nodeName)
                    }
                  }}
                  className={`flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left ${
                    canSelectInActiveGroup ? 'cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--r-inset)] font-mono text-[11px] font-bold"
                    style={{
                      backgroundColor: isSelected ? accentHex : 'var(--prisme-accent-soft)',
                      color: isSelected ? '#ffffff' : accentHex,
                    }}
                  >
                    {badge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold">{displayName}</span>
                      {isSelected && (
                        <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      )}
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                      <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/[0.08]">
                        {protocolLabel}
                      </span>
                      {info?.provider && <span className="truncate">{info.provider}</span>}
                    </p>
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={isPinned ? t('proxies.pinned') : t('proxies.pin')}
                    aria-pressed={isPinned}
                    onClick={() => onTogglePin(nodeName)}
                    className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                    style={{ color: isPinned ? accentHex : 'var(--prisme-ink-muted)' }}
                  >
                    <Star className={`size-4 ${isPinned ? 'fill-current' : ''}`} />
                  </button>

                  <button
                    type="button"
                    disabled={isTesting}
                    aria-label={`${t('proxies.ping')} ${nodeName}`}
                    onClick={() => {
                      void handleTestSingleNode(nodeName)
                    }}
                    className="inline-flex min-h-[44px] min-w-[60px] cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-xs font-semibold tabular-nums transition-[transform,opacity] duration-150 hover:opacity-80 active:scale-[0.97]"
                  >
                    {isTesting ? (
                      <span className="text-[var(--prisme-ink-muted)]">…</span>
                    ) : delayVal === undefined ? (
                      <span className="inline-flex items-center gap-1 text-[var(--prisme-ink-muted)]">
                        <Gauge className="size-3.5" />
                        <span>{t('proxies.ping')}</span>
                      </span>
                    ) : (
                      <span className={latency.className}>{latency.label}</span>
                    )}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* One-handed Tall Screen Quick Actions (Quick Test + Scroll Back to Top) */}
      {showScrollTop && (
        <div
          data-glass-skip=""
          data-proxies-floating-actions=""
          className="fixed right-4 bottom-[calc(var(--safe-bottom)+78px)] z-20 flex items-center gap-2 min-[720px]:bottom-6"
        >
          <button
            type="button"
            aria-label={batchTesting ? t('proxies.cancelTest') : t('proxies.testLatency')}
            onClick={triggerBatchToggle}
            className={`inline-flex size-11 cursor-pointer items-center justify-center rounded-full border shadow-lg transition-transform duration-150 active:scale-[0.97] ${
              batchTesting
                ? 'border-rose-500/40 bg-rose-600 text-white dark:bg-rose-500 dark:text-neutral-950'
                : 'border-[var(--prisme-border-strong)] bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
            }`}
          >
            {batchTesting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Zap className="size-4" />
            )}
          </button>

          <button
            type="button"
            aria-label={t('proxies.scrollTop')}
            title={t('proxies.scrollTop')}
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="bento-panel inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] shadow-lg transition-transform duration-150 active:scale-[0.97]"
          >
            <ArrowUp className="size-4" />
          </button>
        </div>
      )}
    </div>
  )
})
