import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  EyeOff,
  FolderPlus,
  Gauge,
  Info,
  LayoutGrid,
  List,
  Loader2,
  LocateFixed,
  Search,
  Star,
  X,
  Zap,
} from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import { GlassField } from '@/components/GlassField'
import { GlassPillButton } from '@/components/GlassPillButton'
import { getDelayTextClass } from '@/lib/format'
import { CRYSTAL_GLASS_OPTICS } from '@/lib/glass-optics'
import { useI18n } from '@/lib/i18n'
import { getOrderedProxyGroups, pickDefaultProxyGroup } from '@/lib/proxy-selection'
import type { GroupInfo, ProxyGroups, TunnelMode } from '@/lib/types'

interface ProxiesViewProps {
  isActive?: boolean
  tabSettled?: boolean
  appHidden?: boolean
  reducedEffects?: boolean
  batchProgress?: { done: number; total: number } | null
  onOpenProfiles?: () => void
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
  /** Registered whenever drilled into a nested child group so Android back pops parent group first. */
  backPopRef?: { current: (() => boolean) | null }
}

type ProxyDensity = 'compact' | 'list'
type ProxySortMode = 'default' | 'latency' | 'name'
type RegionCode = 'HK' | 'JP' | 'SG' | 'TW' | 'US' | 'EU' | 'KR' | 'OTHER'

const DENSITY_KEY = 'prisme-proxy-density-v1'
const SORT_KEY = 'prisme-proxy-sort-v1'
const HIDE_TIMEOUT_KEY = 'prisme-proxy-hide-timeout-v1'
const PROXY_PAGE_SIZE = 80

const NESTED_GROUP_TYPES = new Set(['URLTest', 'Selector', 'Fallback', 'LoadBalance', 'Relay'])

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
      className: getDelayTextClass(undefined),
    }
  }
  if (ms === -1) {
    return {
      label: timeoutLabel,
      className: getDelayTextClass(-1),
    }
  }
  if (ms < 0) {
    return {
      label: errorLabel,
      className: getDelayTextClass(ms),
    }
  }
  return {
    label: `${ms}ms`,
    className: getDelayTextClass(ms),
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

function loadHideTimeout(): boolean {
  try {
    return localStorage.getItem(HIDE_TIMEOUT_KEY) === 'true'
  } catch {
    return false
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function updatePressLightCoords(e: ReactPointerEvent<HTMLElement>): void {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return
  el.style.setProperty('--px', `${Math.round(e.clientX - r.left)}px`)
  el.style.setProperty('--py', `${Math.round(e.clientY - r.top)}px`)
}

const SORT_CYCLE: ProxySortMode[] = ['default', 'latency', 'name']

export const ProxiesView = memo(function ProxiesView({
  isActive = true,
  tabSettled = true,
  appHidden = false,
  reducedEffects = false,
  batchProgress = null,
  onOpenProfiles,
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
  backPopRef,
}: ProxiesViewProps) {
  const { t } = useI18n()
  const glassActive = isActive && !appHidden
  const staticGlassLive = glassActive && !reducedEffects
  const glassLive = staticGlassLive && tabSettled
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive
  const activeGroupPillOptics = useMemo<GlassOptics>(
    () => ({
      ...CRYSTAL_GLASS_OPTICS,
      shadow: 0,
      borderColor: accentHex,
      borderAlpha: 0.52,
      borderWidth: 1,
      dark: {
        ...CRYSTAL_GLASS_OPTICS.dark,
        borderColor: accentHex,
        borderAlpha: 0.52,
      },
    }),
    [accentHex]
  )

  const visibleGroups = useMemo(() => {
    const ordered = getOrderedProxyGroups(proxyGroups)
    const visible = ordered.filter((g) => !g.hidden || (mode === 'global' && g.name === 'GLOBAL'))
    return visible.length > 0 ? visible : ordered
  }, [proxyGroups, mode])

  const groupByName = useMemo(() => {
    const map = new Map<string, GroupInfo>()
    for (const g of proxyGroups.groups) {
      map.set(g.name, g)
    }
    return map
  }, [proxyGroups.groups])

  const defaultGroup = useMemo(() => {
    const picked = pickDefaultProxyGroup(proxyGroups, mode)
    if (picked && visibleGroups.some((g) => g.name === picked.name)) {
      return picked.name
    }
    return visibleGroups[0]?.name ?? 'GLOBAL'
  }, [proxyGroups, mode, visibleGroups])

  const userPickedGroupRef = useRef(false)
  const [selectedGroupName, setSelectedGroupName] = useState<string>(defaultGroup)
  const [groupBackStack, setGroupBackStack] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState<'ALL' | 'PINNED' | RegionCode>('ALL')
  const [hideTimeout, setHideTimeout] = useState<boolean>(loadHideTimeout)
  const [density, setDensity] = useState<ProxyDensity>(loadDensity)
  const [sortMode, setSortMode] = useState<ProxySortMode>(loadSort)
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({})
  const [showScrollTop, setShowScrollTop] = useState(false)
  const [locatedNodeName, setLocatedNodeName] = useState<string | null>(null)
  const [visibleNodeCount, setVisibleNodeCount] = useState(PROXY_PAGE_SIZE)

  const nodeCardRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const groupTabRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const loadMoreNodesRef = useRef<HTMLDivElement | null>(null)
  const pendingLocateNodeRef = useRef<string | null>(null)
  const locateTimerRef = useRef<number | null>(null)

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

  const clearLocateHighlight = useCallback(() => {
    if (locateTimerRef.current !== null) {
      window.clearTimeout(locateTimerRef.current)
      locateTimerRef.current = null
    }
    pendingLocateNodeRef.current = null
    setLocatedNodeName(null)
  }, [])

  const centerGroupTab = useCallback((groupName: string) => {
    const el = groupTabRefs.current.get(groupName)
    if (!el || typeof el.scrollIntoView !== 'function') return
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      inline: 'center',
      block: 'nearest',
    })
  }, [])

  useEffect(() => {
    if (!isActive) {
      clearLongPress()
      clearLocateHighlight()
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
      if (locateTimerRef.current !== null) {
        window.clearTimeout(locateTimerRef.current)
        locateTimerRef.current = null
      }
    }
  }, [isActive, clearLongPress, clearLocateHighlight])

  // Trim rendered proxy window only on explicit memory trim while off-tab (preserves saved scrollY across routine tab switches)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMemoryTrim = () => {
      if (!isActiveRef.current) {
        setVisibleNodeCount(PROXY_PAGE_SIZE)
      }
    }
    window.addEventListener('prisme-memory-trim', onMemoryTrim)
    return () => window.removeEventListener('prisme-memory-trim', onMemoryTrim)
  }, [])

  useEffect(() => {
    setVisibleNodeCount(PROXY_PAGE_SIZE)
  }, [selectedGroupName, query, regionFilter, hideTimeout, sortMode])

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
    setGroupBackStack([])
  }, [activeProfileId, mode])

  useEffect(() => {
    if (visibleGroups.length === 0) return
    const exists =
      visibleGroups.some((g) => g.name === selectedGroupName) ||
      (groupBackStack.length > 0 && groupByName.has(selectedGroupName))
    if (!exists || (!userPickedGroupRef.current && selectedGroupName !== defaultGroup)) {
      setSelectedGroupName(defaultGroup)
      setGroupBackStack([])
      setRegionFilter('ALL')
    }
  }, [visibleGroups, selectedGroupName, defaultGroup, groupBackStack.length, groupByName])

  const activeGroup =
    visibleGroups.find((g) => g.name === selectedGroupName) ??
    groupByName.get(selectedGroupName) ??
    visibleGroups[0] ??
    null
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

  const { filteredMembers, hiddenTimeoutCount } = useMemo(() => {
    const q = query.trim().toLowerCase()
    let timeoutHidden = 0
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
        if (q) {
          const matchesQuery =
            name.toLowerCase().includes(q) ||
            region.toLowerCase().includes(q) ||
            (info?.type.toLowerCase().includes(q) ?? false) ||
            (info?.provider?.toLowerCase().includes(q) ?? false)
          if (!matchesQuery) return false
        }
        const d = delays[name]
        if (typeof d === 'number' && d < 0) {
          if (hideTimeout) {
            timeoutHidden += 1
            return false
          }
        }
        return true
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

    return { filteredMembers: list, hiddenTimeoutCount: timeoutHidden }
  }, [allMembers, nodeTypeMap, regionFilter, pinnedSet, hideTimeout, delays, query, sortMode])

  const visibleMembers = useMemo(
    () => filteredMembers.slice(0, visibleNodeCount),
    [filteredMembers, visibleNodeCount]
  )
  const hasMoreNodes = visibleNodeCount < filteredMembers.length

  useEffect(() => {
    if (!isActive || appHidden || !hasMoreNodes) return
    const sentinel = loadMoreNodesRef.current
    if (!sentinel || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleNodeCount((prev) => Math.min(filteredMembers.length, prev + PROXY_PAGE_SIZE))
        }
      },
      { rootMargin: '400px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [isActive, appHidden, hasMoreNodes, filteredMembers.length, visibleNodeCount])

  const testableMembers = useMemo(
    () => allMembers.filter((n) => n !== 'REJECT'),
    [allMembers]
  )

  const scrollAndHighlightNode = useCallback((nodeName: string): boolean => {
    const el = nodeCardRefs.current.get(nodeName)
    if (!el) return false
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      })
    }
    setLocatedNodeName(nodeName)
    if (locateTimerRef.current !== null) {
      window.clearTimeout(locateTimerRef.current)
    }
    locateTimerRef.current = window.setTimeout(() => {
      locateTimerRef.current = null
      setLocatedNodeName(null)
    }, 1200)
    return true
  }, [])

  // Finish deferred locate after conflicting search/region/hideTimeout filters clear or window expands
  useEffect(() => {
    const pending = pendingLocateNodeRef.current
    if (!pending) return
    const idx = filteredMembers.findIndex((m) => m.name === pending)
    if (idx < 0) {
      if (!query && regionFilter === 'ALL' && !hideTimeout) {
        pendingLocateNodeRef.current = null
      }
      return
    }
    if (idx >= visibleNodeCount) {
      setVisibleNodeCount(Math.min(filteredMembers.length, idx + PROXY_PAGE_SIZE))
      return
    }
    if (scrollAndHighlightNode(pending)) {
      pendingLocateNodeRef.current = null
    }
  }, [filteredMembers, visibleNodeCount, density, selectedGroupName, query, regionFilter, hideTimeout, scrollAndHighlightNode])

  const handleSetHideTimeout = useCallback((next: boolean) => {
    setHideTimeout(next)
    try {
      localStorage.setItem(HIDE_TIMEOUT_KEY, next ? 'true' : 'false')
    } catch {
      // ignore
    }
  }, [])

  const handleLocateActive = useCallback(() => {
    const target = activeGroup?.now
    if (!target) return
    const idx = filteredMembers.findIndex((m) => m.name === target)
    if (idx >= 0) {
      if (idx >= visibleNodeCount) {
        pendingLocateNodeRef.current = target
        setVisibleNodeCount(Math.min(filteredMembers.length, idx + PROXY_PAGE_SIZE))
        return
      }
      if (scrollAndHighlightNode(target)) {
        pendingLocateNodeRef.current = null
        return
      }
    }
    // Clear conflicting filters so the active node becomes visible and centered; abort if none apply
    const d = delays[target]
    const shouldClearTimeout = hideTimeout && typeof d === 'number' && d < 0
    if (!query && regionFilter === 'ALL' && !shouldClearTimeout) {
      pendingLocateNodeRef.current = null
      return
    }
    pendingLocateNodeRef.current = target
    if (query) setQuery('')
    if (regionFilter !== 'ALL') setRegionFilter('ALL')
    if (shouldClearTimeout) {
      handleSetHideTimeout(false)
    }
  }, [activeGroup?.now, filteredMembers, visibleNodeCount, scrollAndHighlightNode, query, regionFilter, delays, hideTimeout, handleSetHideTimeout])

  const drillIntoGroup = useCallback(
    (childGroupName: string) => {
      if (!activeGroup || childGroupName === activeGroup.name || !groupByName.has(childGroupName)) {
        return
      }
      userPickedGroupRef.current = true
      setGroupBackStack((prev) => [...prev, activeGroup.name])
      setSelectedGroupName(childGroupName)
      setRegionFilter('ALL')
      centerGroupTab(childGroupName)
    },
    [activeGroup, groupByName, centerGroupTab]
  )

  const popGroupBackStack = useCallback(() => {
    if (groupBackStack.length === 0) return
    const parent = groupBackStack[groupBackStack.length - 1]
    userPickedGroupRef.current = true
    setGroupBackStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev))
    setSelectedGroupName(parent)
    setRegionFilter('ALL')
    centerGroupTab(parent)
  }, [groupBackStack, centerGroupTab])

  useEffect(() => {
    if (!backPopRef) return
    if (groupBackStack.length > 0) {
      backPopRef.current = () => {
        popGroupBackStack()
        return true
      }
    } else {
      backPopRef.current = null
    }
    return () => {
      backPopRef.current = null
    }
  }, [backPopRef, groupBackStack.length, popGroupBackStack])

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

  const batchLabel =
    batchTesting && batchProgress && batchProgress.total > 0
      ? `${batchProgress.done}/${batchProgress.total}`
      : batchTesting
        ? t('proxies.cancelTest')
        : t('proxies.testShort')

  const parentGroupName =
    groupBackStack.length > 0 ? groupBackStack[groupBackStack.length - 1] : null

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
              className="lg-press inline-flex min-h-[36px] shrink-0 cursor-pointer items-center rounded-full border border-amber-500/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-900 transition-[transform,color,background-color,border-color] duration-150 hover:bg-amber-500/25 active:scale-[0.97] dark:text-amber-100"
            >
              {t('proxies.switchToRule')}
            </button>
          )}
        </div>
      )}

      {/* Actionable Empty State when no profile/groups are loaded */}
      {visibleGroups.length === 0 ? (
        <section
          data-proxies-empty-no-profile=""
          className="bento-panel flex flex-col items-center justify-center gap-3.5 rounded-[var(--r-panel)] px-6 py-10 text-center"
        >
          <div
            className="grid size-12 place-items-center rounded-[var(--r-tile)] border border-[var(--prisme-border)]"
            style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
          >
            <FolderPlus className="size-5" />
          </div>
          <div className="max-w-sm">
            <h2 className="text-sm font-semibold tracking-tight text-[var(--prisme-ink)]">
              {t('proxies.none')}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
              {t('proxies.emptyNoProfile')}
            </p>
          </div>
          {onOpenProfiles && (
            <button
              type="button"
              data-proxies-go-profiles=""
              onClick={onOpenProfiles}
              className="lg-press inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full bg-[var(--prisme-primary-fill)] px-5 text-xs font-semibold text-[var(--prisme-on-primary)] transition-transform duration-150 active:scale-[0.97]"
            >
              <FolderPlus className="size-4 shrink-0" />
              <span>{t('proxies.goToProfiles')}</span>
            </button>
          )}
        </section>
      ) : (
        <>
          {/* Elevated L3 Liquid Glass Control Bar (sticky on >=720px; offscreen & Lite WebGL gated cleanly) */}
          <section
            data-glass-skip=""
            data-blur-chrome=""
            className="prisme-chrome flex flex-col gap-2.5 rounded-[var(--r-panel)] px-3.5 py-3 min-[720px]:sticky min-[720px]:top-[calc(var(--safe-top)+74px)] min-[720px]:z-20"
          >
            {/* Row 1: Horizontal scrollable policy group pills (active tab gets 1 bounded WebGL2 GlassLayer) + Batch Test */}
            <div className="flex items-center gap-2.5">
              <div
                role="tablist"
                aria-label={t('proxies.policyGroup')}
                className="prisme-scroll-tabs -ml-2.5 min-w-0 flex-1 gap-2 py-2.5 pr-8 pl-2.5"
              >
                {visibleGroups.map((g) => {
                  const active = g.name === activeGroup?.name
                  const useGlassPill = active && glassLive
                  return (
                    <button
                      key={g.name}
                      ref={(node) => {
                        if (node) groupTabRefs.current.set(g.name, node)
                        else groupTabRefs.current.delete(g.name)
                      }}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-glass-host={useGlassPill ? '' : undefined}
                      onPointerDown={updatePressLightCoords}
                      onClick={() => {
                        userPickedGroupRef.current = true
                        setGroupBackStack([])
                        setSelectedGroupName(g.name)
                        setRegionFilter('ALL')
                        centerGroupTab(g.name)
                      }}
                      className={
                        useGlassPill
                          ? 'relative isolate inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center gap-1.5 overflow-visible rounded-full border border-[color-mix(in_srgb,var(--prisme-accent)_52%,transparent)] bg-[var(--prisme-accent-soft)] px-3 text-xs font-semibold whitespace-nowrap text-[var(--prisme-accent-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_68%,transparent)] transition-colors duration-150 select-none'
                          : 'prisme-chip lg-press min-h-[40px] shrink-0'
                      }
                    >
                      {useGlassPill && (
                        <GlassLayer
                          material="clear"
                          pull={false}
                          optics={activeGroupPillOptics}
                        />
                      )}
                      <span className="max-w-[128px] truncate">{g.name}</span>
                      <span className="text-[10px] tabular-nums opacity-70">{g.all?.length ?? 0}</span>
                    </button>
                  )
                })}
              </div>

              <div className="shrink-0">
                {glassLive ? (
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
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      {batchTesting ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" />
                          <span>{batchLabel}</span>
                          <X className="size-3.5" />
                        </>
                      ) : (
                        <>
                          <Zap className="size-3.5" />
                          <span>{batchLabel}</span>
                        </>
                      )}
                    </span>
                  </GlassButton>
                ) : (
                  <button
                    type="button"
                    data-proxy-batch-btn={batchTesting ? 'running' : 'idle'}
                    aria-label={batchTesting ? t('proxies.cancelTest') : t('proxies.testLatency')}
                    onClick={triggerBatchToggle}
                    className={`lg-press inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-full px-5 text-sm font-semibold whitespace-nowrap shadow-sm transition-[transform,color,background-color,opacity] duration-150 select-none active:scale-[0.97] ${
                      batchTesting
                        ? 'bg-rose-600 text-white dark:bg-rose-500 dark:text-neutral-950'
                        : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      {batchTesting ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" />
                          <span>{batchLabel}</span>
                          <X className="size-3.5" />
                        </>
                      ) : (
                        <>
                          <Zap className="size-3.5" />
                          <span>{batchLabel}</span>
                        </>
                      )}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Row 2: Compact WebGL2 GlassInput (or 0-WebGL GlassField in Lite Mode) + Locate Active + Sort + Density */}
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                {staticGlassLive ? (
                  <GlassInput
                    id="proxy-search-input"
                    size="md"
                    className="w-full"
                    inputClassName="text-ellipsis"
                    aria-label={t('proxies.filterNodes')}
                    placeholder={t('proxies.searchPlaceholder')}
                    start={<Search className="size-3.5 opacity-60" />}
                    value={query}
                    onValueChange={setQuery}
                  />
                ) : isActive ? (
                  <GlassField
                    id="proxy-search-input"
                    size="md"
                    className="w-full"
                    aria-label={t('proxies.filterNodes')}
                    placeholder={t('proxies.searchPlaceholder')}
                    start={<Search className="size-3.5 opacity-60" />}
                    value={query}
                    onValueChange={setQuery}
                    clearable
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="h-10 w-full rounded-full border border-[var(--prisme-border)] bg-[var(--prisme-bg-subpanel)]"
                  />
                )}
              </div>

              <button
                type="button"
                data-proxy-locate-active=""
                disabled={!activeGroup?.now}
                onPointerDown={updatePressLightCoords}
                onClick={handleLocateActive}
                aria-label={t('proxies.locateActive')}
                title={t('proxies.locateActive')}
                className="lg-press inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] px-2.5 text-[var(--prisme-ink)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.08]"
              >
                <LocateFixed className="size-4" style={{ color: accentHex }} />
              </button>

              <button
                type="button"
                onPointerDown={updatePressLightCoords}
                onClick={handleCycleSort}
                aria-label={sortLabel}
                aria-pressed={sortMode !== 'default'}
                title={sortLabel}
                data-sort-mode={sortMode}
                className="prisme-chip lg-press min-h-[44px] shrink-0"
              >
                <ArrowDownUp className="size-3.5 shrink-0" style={{ color: accentHex }} />
                <span className="hidden sm:inline">{sortLabel}</span>
              </button>

              <button
                type="button"
                onPointerDown={updatePressLightCoords}
                onClick={() => handleSetDensity(density === 'compact' ? 'list' : 'compact')}
                aria-label={
                  density === 'compact' ? t('proxies.view.list') : t('proxies.view.compact')
                }
                title={density === 'compact' ? t('proxies.view.list') : t('proxies.view.compact')}
                data-density={density}
                className="lg-press inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] px-2.5 text-[var(--prisme-ink)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
              >
                {density === 'compact' ? (
                  <List className="size-4" />
                ) : (
                  <LayoutGrid className="size-4" />
                )}
              </button>
            </div>

            {/* Row 3: Dynamic Region Chips + ★ Pinned + Persistent Hide Timeout + Active Exit Counter */}
            <div className="flex items-center justify-between gap-2.5">
              <div className="prisme-scroll-tabs min-w-0 flex-1 gap-1.5 pr-8">
                <button
                  type="button"
                  aria-pressed={regionFilter === 'ALL'}
                  onPointerDown={updatePressLightCoords}
                  onClick={() => setRegionFilter('ALL')}
                  className="prisme-chip lg-press shrink-0 px-2.5 text-[11px]"
                >
                  {t('proxies.region.all')}
                </button>

                <button
                  type="button"
                  aria-pressed={regionFilter === 'PINNED'}
                  onPointerDown={updatePressLightCoords}
                  onClick={() =>
                    setRegionFilter((prev) => (prev === 'PINNED' ? 'ALL' : 'PINNED'))
                  }
                  className="prisme-chip lg-press shrink-0 px-2.5 text-[11px]"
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
                      onPointerDown={updatePressLightCoords}
                      onClick={() => setRegionFilter(active ? 'ALL' : code)}
                      className="prisme-chip lg-press shrink-0 px-2.5 text-[11px]"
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
                  onPointerDown={updatePressLightCoords}
                  onClick={() => handleSetHideTimeout(!hideTimeout)}
                  className="prisme-chip lg-press shrink-0 px-2.5 text-[11px]"
                >
                  <EyeOff className="size-3 shrink-0" />
                  <span>{t('proxies.hideTimeout')}</span>
                  {hideTimeout && hiddenTimeoutCount > 0 && (
                    <span
                      data-proxy-hidden-timeout-count=""
                      className="tabular-nums opacity-80"
                    >
                      ({hiddenTimeoutCount})
                    </span>
                  )}
                </button>
              </div>

              <div className="flex shrink-0 items-center gap-1.5 border-l border-[var(--prisme-border)] pl-2.5 text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
                {hideTimeout && hiddenTimeoutCount > 0 && (
                  <span className="hidden text-[10px] text-[var(--prisme-ink-subtle)] sm:inline">
                    {hiddenTimeoutCount} {t('proxies.hiddenTimeoutCount')}
                  </span>
                )}
                <span>
                  {filteredMembers.length}/{allMembers.length}
                </span>
              </div>
            </div>
          </section>

          {/* Nested Group Drill-Down Breadcrumb */}
          {parentGroupName && activeGroup && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-proxy-back-parent=""
                onPointerDown={updatePressLightCoords}
                onClick={popGroupBackStack}
                className="prisme-chip lg-press min-h-[38px]"
                style={{
                  borderColor: accentHex,
                  backgroundColor: 'var(--prisme-accent-soft)',
                  color: accentHex,
                }}
              >
                <ArrowLeft className="size-3.5 shrink-0" />
                <span>
                  {t('proxies.backToParent')} {parentGroupName}
                </span>
              </button>

              <span className="truncate text-xs font-semibold text-[var(--prisme-ink-muted)]">
                {activeGroup.name}
              </span>
            </div>
          )}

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

          {/* Node Cards: High-Density Multi-Column Crystal `.bento-tile` Grid OR Detailed List (incremental 80+80 windowing) */}
          {filteredMembers.length === 0 ? (
            <div className="bento-panel rounded-[var(--r-panel)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
              {t('proxies.empty')}
            </div>
          ) : (
            <div className="flex flex-col gap-3 pb-16">
              {density === 'compact' ? (
                <div
                  data-proxy-grid="compact"
                  data-total-filtered={filteredMembers.length}
                  data-rendered-nodes={visibleMembers.length}
                  className="grid grid-cols-2 gap-2 min-[700px]:grid-cols-3 lg:grid-cols-4"
                >
                  {visibleMembers.map(({ name: nodeName, info, region }) => {
                    const isSelected = activeGroup?.now === nodeName
                    const isLocated = locatedNodeName === nodeName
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
                    const rawChild = groupByName.get(nodeName)
                    const childGroup =
                      rawChild &&
                      rawChild.name !== activeGroup?.name &&
                      NESTED_GROUP_TYPES.has(rawChild.type)
                        ? rawChild
                        : null

                    return (
                      <div
                        key={nodeName}
                        ref={(node) => {
                          if (node) nodeCardRefs.current.set(nodeName, node)
                          else nodeCardRefs.current.delete(nodeName)
                        }}
                        data-proxy-card="compact"
                        data-proxy-selected={isSelected ? 'true' : undefined}
                        className={`bento-tile lg-press group prisme-cv-proxy relative flex min-h-[58px] select-none flex-col justify-between rounded-[var(--r-tile)] !bg-[var(--prisme-bg-panel)] px-2.5 py-2 transition-[transform,border-color,background-color,box-shadow] duration-150 active:scale-[0.97] ${
                          isLocated
                            ? 'ring-2 ring-[var(--prisme-accent)] ring-offset-2 ring-offset-transparent'
                            : ''
                        }`}
                        style={
                          isSelected
                            ? {
                                borderColor: accentHex,
                                backgroundColor: 'var(--prisme-accent-soft)',
                                boxShadow:
                                  'inset 0 0 0 1.5px var(--prisme-accent), 0 6px 18px -10px var(--prisme-accent)',
                              }
                            : undefined
                        }
                        onContextMenu={(e) => e.preventDefault()}
                        onPointerDown={(e) => {
                          updatePressLightCoords(e)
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
                            className={`-m-1.5 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full p-1.5 transition-[opacity,transform,color,background-color,border-color] duration-150 hover:bg-black/[0.06] active:scale-[0.97] dark:hover:bg-white/[0.1] ${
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

                        {/* Row 2: Micro protocol + nested group target + drill-down chevron + calibrated latency */}
                        <div className="mt-1 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            disabled={!canSelectInActiveGroup}
                            title={childGroup?.now ? `${nodeName} → ${childGroup.now}` : nodeName}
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
                              {childGroup?.now ? `→ ${childGroup.now}` : protocolLabel}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5">
                            {childGroup && (
                              <button
                                type="button"
                                data-card-aux-btn=""
                                data-proxy-open-group={childGroup.name}
                                aria-label={`${t('proxies.openGroup')}: ${childGroup.name}`}
                                title={t('proxies.openGroup')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  drillIntoGroup(childGroup.name)
                                }}
                                className="-my-1.5 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.06] hover:text-[var(--prisme-ink)] dark:hover:bg-white/[0.1]"
                              >
                                <ChevronRight className="size-3.5" />
                              </button>
                            )}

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
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div
                  data-proxy-grid="list"
                  data-total-filtered={filteredMembers.length}
                  data-rendered-nodes={visibleMembers.length}
                  className="grid grid-cols-1 gap-2 min-[960px]:grid-cols-2"
                >
                  {visibleMembers.map(({ name: nodeName, info, region }) => {
                    const isSelected = activeGroup?.now === nodeName
                    const isLocated = locatedNodeName === nodeName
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
                    const rawChild = groupByName.get(nodeName)
                    const childGroup =
                      rawChild &&
                      rawChild.name !== activeGroup?.name &&
                      NESTED_GROUP_TYPES.has(rawChild.type)
                        ? rawChild
                        : null

                    return (
                      <div
                        key={nodeName}
                        ref={(node) => {
                          if (node) nodeCardRefs.current.set(nodeName, node)
                          else nodeCardRefs.current.delete(nodeName)
                        }}
                        data-proxy-card="list"
                        data-proxy-selected={isSelected ? 'true' : undefined}
                        onPointerDown={updatePressLightCoords}
                        className={`bento-tile lg-press prisme-cv-proxy flex items-center justify-between gap-2.5 rounded-[var(--r-tile)] !bg-[var(--prisme-bg-panel)] px-3.5 py-2.5 transition-[transform,border-color,background-color,box-shadow] duration-150 active:scale-[0.97] ${
                          isLocated
                            ? 'ring-2 ring-[var(--prisme-accent)] ring-offset-2 ring-offset-transparent'
                            : ''
                        }`}
                        style={
                          isSelected
                            ? {
                                borderColor: accentHex,
                                backgroundColor: 'var(--prisme-accent-soft)',
                                boxShadow:
                                  'inset 0 0 0 1.5px var(--prisme-accent), 0 6px 18px -10px var(--prisme-accent)',
                              }
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          disabled={!canSelectInActiveGroup}
                          title={childGroup?.now ? `${nodeName} → ${childGroup.now}` : nodeName}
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
                              <span className="shrink-0 rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/[0.08]">
                                {protocolLabel}
                              </span>
                              {childGroup?.now ? (
                                <span
                                  data-proxy-nested-target=""
                                  className="truncate font-medium text-[var(--prisme-accent-ink)]"
                                >
                                  → {childGroup.now}
                                </span>
                              ) : info?.provider ? (
                                <span className="truncate">{info.provider}</span>
                              ) : null}
                            </p>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {childGroup && (
                            <button
                              type="button"
                              data-proxy-open-group={childGroup.name}
                              aria-label={`${t('proxies.openGroup')}: ${childGroup.name}`}
                              title={t('proxies.openGroup')}
                              onClick={() => drillIntoGroup(childGroup.name)}
                              className="lg-press inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                            >
                              <ChevronRight className="size-4" />
                            </button>
                          )}

                          <button
                            type="button"
                            aria-label={isPinned ? t('proxies.pinned') : t('proxies.pin')}
                            aria-pressed={isPinned}
                            onClick={() => onTogglePin(nodeName)}
                            className="lg-press inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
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

              {hasMoreNodes && (
                <div
                  ref={loadMoreNodesRef}
                  data-proxy-load-more=""
                  className="flex justify-center pt-1"
                >
                  <GlassPillButton
                    size="sm"
                    onClick={() =>
                      setVisibleNodeCount((prev) => Math.min(filteredMembers.length, prev + PROXY_PAGE_SIZE))
                    }
                    className="tabular-nums"
                  >
                    +{Math.min(PROXY_PAGE_SIZE, filteredMembers.length - visibleNodeCount)} (
                    {visibleMembers.length}/{filteredMembers.length})
                  </GlassPillButton>
                </div>
              )}
            </div>
          )}

          {/* One-handed Tall Screen Quick Actions (Quick Test + Locate Active + Scroll Back to Top) */}
          {showScrollTop && (
            <div
              data-glass-skip=""
              data-proxies-floating-actions=""
              className="fixed right-4 bottom-[calc(var(--safe-bottom)+84px)] z-20 flex items-center gap-2 min-[720px]:bottom-6"
            >
              <button
                type="button"
                aria-label={batchTesting ? t('proxies.cancelTest') : t('proxies.testLatency')}
                onClick={triggerBatchToggle}
                className={`lg-press inline-flex size-11 cursor-pointer items-center justify-center rounded-full border shadow-lg transition-transform duration-150 active:scale-[0.97] ${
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

              {activeGroup?.now && (
                <button
                  type="button"
                  data-proxy-locate-active=""
                  aria-label={t('proxies.locateActive')}
                  title={t('proxies.locateActive')}
                  onClick={handleLocateActive}
                  className="bento-panel lg-press inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] shadow-lg transition-transform duration-150 active:scale-[0.97]"
                >
                  <LocateFixed className="size-4" style={{ color: accentHex }} />
                </button>
              )}

              <button
                type="button"
                aria-label={t('proxies.scrollTop')}
                title={t('proxies.scrollTop')}
                onClick={() => window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}
                className="bento-panel lg-press inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] shadow-lg transition-transform duration-150 active:scale-[0.97]"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
})
