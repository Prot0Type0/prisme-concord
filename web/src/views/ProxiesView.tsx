import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownUp,
  Check,
  EyeOff,
  Gauge,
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
import { latencyTone } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import type { ProxyGroups, TunnelMode } from '@/lib/types'

interface ProxiesViewProps {
  proxyGroups: ProxyGroups
  mode: TunnelMode
  activeProfileId: string | null
  delays: Record<string, number>
  pinnedNodes: string[]
  accentHex: string
  batchTesting: boolean
  unifiedDelay: boolean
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

function detectRegion(name: string, type?: string): RegionCode {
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
  proxyGroups,
  mode,
  activeProfileId,
  delays,
  pinnedNodes,
  accentHex,
  batchTesting,
  unifiedDelay,
  onSelectProxy,
  onTestSingle,
  onTestGroup,
  onCancelTestGroup,
  onTogglePin,
}: ProxiesViewProps) {
  const { t } = useI18n()

  const visibleGroups = useMemo(() => {
    const map = new Map(proxyGroups.groups.map((g) => [g.name, g]))
    const ordered: typeof proxyGroups.groups = []
    const seen = new Set<string>()
    for (const name of proxyGroups.order) {
      const g = map.get(name)
      if (g && !seen.has(g.name)) {
        seen.add(g.name)
        ordered.push(g)
      }
    }
    for (const g of proxyGroups.groups) {
      if (!seen.has(g.name)) {
        seen.add(g.name)
        ordered.push(g)
      }
    }
    const visible = ordered.filter((g) => !g.hidden || (mode === 'global' && g.name === 'GLOBAL'))
    return visible.length > 0 ? visible : ordered
  }, [proxyGroups, mode])

  const defaultGroup =
    (mode === 'global' ? visibleGroups.find((g) => g.name === 'GLOBAL')?.name : undefined) ??
    visibleGroups.find((g) => g.name !== 'GLOBAL' && g.type === 'Selector')?.name ??
    visibleGroups.find((g) => g.name !== 'GLOBAL')?.name ??
    visibleGroups[0]?.name ??
    'GLOBAL'

  const userPickedGroupRef = useRef(false)
  const [selectedGroupName, setSelectedGroupName] = useState<string>(defaultGroup)
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState<'ALL' | 'PINNED' | RegionCode>('ALL')
  const [hideTimeout, setHideTimeout] = useState(false)
  const [density, setDensity] = useState<ProxyDensity>(loadDensity)
  const [sortMode, setSortMode] = useState<ProxySortMode>(loadSort)
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({})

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

  const sortLabel =
    sortMode === 'latency'
      ? t('proxies.sort.latency')
      : sortMode === 'name'
        ? t('proxies.sort.name')
        : t('proxies.sort.default')

  return (
    <div className="flex flex-col gap-3">
      {/* Slim High-Efficiency Control Bar (keeps 10-14 nodes visible on phones, 18-24 on Fold!) */}
      <section className="bento-panel flex flex-col gap-2.5 rounded-[22px] px-3.5 py-3">
        {/* Row 1: Horizontal scrollable policy group pills + single compact GlassActionButton */}
        <div className="flex items-center gap-3">
          <div
            role="tablist"
            aria-label={t('proxies.policyGroup')}
            className="no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-0.5 pr-1"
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
                  className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors"
                  style={
                    active
                      ? {
                          borderColor: accentHex,
                          backgroundColor: 'var(--prisme-accent-soft)',
                          color: accentHex,
                        }
                      : {
                          borderColor: 'var(--prisme-border)',
                          color: 'var(--prisme-ink-muted)',
                        }
                  }
                >
                  <span className="max-w-[120px] truncate">{g.name}</span>
                  <span className="font-mono text-[10px] opacity-70">{g.all?.length ?? 0}</span>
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
                  : 'min-h-[44px] bg-neutral-900 text-white dark:bg-[#EFE7DA] dark:text-neutral-950'
              }
              onClick={() => {
                if (batchTesting) {
                  onCancelTestGroup()
                } else {
                  onTestGroup(testableMembers, activeGroup?.testUrl, activeGroup?.expectedStatus)
                }
              }}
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
            title={sortLabel}
            data-sort-mode={sortMode}
            className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            style={
              sortMode !== 'default'
                ? {
                    borderColor: accentHex,
                    backgroundColor: 'var(--prisme-accent-soft)',
                    color: accentHex,
                  }
                : {
                    borderColor: 'var(--prisme-border)',
                    color: 'var(--prisme-ink)',
                  }
            }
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
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] px-2.5 text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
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
          <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
            <button
              type="button"
              aria-pressed={regionFilter === 'ALL'}
              onClick={() => setRegionFilter('ALL')}
              className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors"
              style={
                regionFilter === 'ALL'
                  ? {
                      borderColor: accentHex,
                      backgroundColor: 'var(--prisme-accent-soft)',
                      color: accentHex,
                    }
                  : {
                      borderColor: 'var(--prisme-border)',
                      color: 'var(--prisme-ink-muted)',
                    }
              }
            >
              {t('proxies.region.all')}
            </button>

            <button
              type="button"
              aria-pressed={regionFilter === 'PINNED'}
              onClick={() =>
                setRegionFilter((prev) => (prev === 'PINNED' ? 'ALL' : 'PINNED'))
              }
              className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors"
              style={
                regionFilter === 'PINNED'
                  ? {
                      borderColor: accentHex,
                      backgroundColor: 'var(--prisme-accent-soft)',
                      color: accentHex,
                    }
                  : {
                      borderColor: 'var(--prisme-border)',
                      color: 'var(--prisme-ink-muted)',
                    }
              }
            >
              <Star className="size-3 fill-current" />
              <span>{pinnedInGroupCount}</span>
            </button>

            {availableRegions.map(({ code, count }) => {
              const active = regionFilter === code
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setRegionFilter(active ? 'ALL' : code)}
                  className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 font-mono text-[11px] font-medium transition-colors"
                  style={
                    active
                      ? {
                          borderColor: accentHex,
                          backgroundColor: 'var(--prisme-accent-soft)',
                          color: accentHex,
                        }
                      : {
                          borderColor: 'var(--prisme-border)',
                          color: 'var(--prisme-ink-muted)',
                        }
                  }
                >
                  <span>{code === 'OTHER' ? t('proxies.region.other') : code}</span>
                  <span className="opacity-65">{count}</span>
                </button>
              )
            })}

            <button
              type="button"
              aria-pressed={hideTimeout}
              onClick={() => setHideTimeout((v) => !v)}
              className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors"
              style={
                hideTimeout
                  ? {
                      borderColor: accentHex,
                      backgroundColor: 'var(--prisme-accent-soft)',
                      color: accentHex,
                    }
                  : {
                      borderColor: 'var(--prisme-border)',
                      color: 'var(--prisme-ink-muted)',
                    }
              }
            >
              <EyeOff className="size-3 shrink-0" />
              <span>{t('proxies.hideTimeout')}</span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {unifiedDelay && (
              <span
                data-unified-delay-badge=""
                className="inline-flex items-center rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono text-[10px] font-medium"
                style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
              >
                {t('proxies.unifiedBadge')}
              </span>
            )}
            <span className="font-mono text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
              {filteredMembers.length}/{allMembers.length}
            </span>
          </div>
        </div>
      </section>

      {/* Node Cards: High-Density Multi-Column Grid (`compact`) OR Detailed List (`list`) */}
      {filteredMembers.length === 0 ? (
        <div className="bento-panel rounded-[22px] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
          {t('proxies.empty')}
        </div>
      ) : density === 'compact' ? (
        <div
          data-proxy-grid="compact"
          className="grid grid-cols-2 gap-2 min-[700px]:grid-cols-3 lg:grid-cols-4"
        >
          {filteredMembers.map(({ name: nodeName, info, region }) => {
            const isSelected = activeGroup?.now === nodeName
            const isPinned = pinnedSet.has(nodeName)
            const delayVal = delays[nodeName]
            const tone = latencyTone(delayVal)
            const toneLabel =
              delayVal === -1
                ? t('proxies.timeout')
                : typeof delayVal === 'number' && delayVal < 0
                  ? t('proxies.error')
                  : tone.label
            const isTesting = Boolean(testingNodes[nodeName])
            const badge = shortBadgeForNode(nodeName, region, info?.type)

            return (
              <div
                key={nodeName}
                data-proxy-card="compact"
                className="bento-panel prisme-cv-proxy relative flex min-h-[58px] flex-col justify-between rounded-[16px] px-2.5 py-2 transition-colors"
                style={
                  isSelected
                    ? {
                        borderColor: accentHex,
                        boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 50%, transparent)`,
                        backgroundColor: 'color-mix(in srgb, var(--prisme-accent-soft) 55%, var(--prisme-bg-panel))',
                      }
                    : undefined
                }
              >
                {/* Row 1: Region badge + 1-line truncated node name + ★ pin button */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canSelectInActiveGroup}
                    onClick={() => {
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
                        backgroundColor: isSelected
                          ? accentHex
                          : 'var(--prisme-accent-soft)',
                        color: isSelected ? '#ffffff' : accentHex,
                      }}
                    >
                      {badge}
                    </span>
                    <span className="truncate text-[12px] leading-tight font-semibold">
                      {nodeName}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-label={isPinned ? t('proxies.pinned') : t('proxies.pin')}
                    aria-pressed={isPinned}
                    onClick={(e) => {
                      e.stopPropagation()
                      onTogglePin(nodeName)
                    }}
                    className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
                    style={{
                      color: isPinned ? accentHex : 'var(--prisme-ink-subtle)',
                    }}
                  >
                    <Star className={`size-3.5 ${isPinned ? 'fill-current' : ''}`} />
                  </button>
                </div>

                {/* Row 2: Micro protocol + check indicator + right-aligned clickable latency pill */}
                <div className="mt-1 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    disabled={!canSelectInActiveGroup}
                    onClick={() => {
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
                      {info?.type ?? 'Proxy'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isTesting}
                    aria-label={`${t('proxies.ping')} ${nodeName}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleTestSingleNode(nodeName)
                    }}
                    className={`shrink-0 cursor-pointer rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums transition-opacity hover:opacity-80 ${tone.className}`}
                  >
                    {isTesting ? '…' : toneLabel}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div data-proxy-grid="list" className="grid grid-cols-1 gap-2 min-[960px]:grid-cols-2">
          {filteredMembers.map(({ name: nodeName, info, region }) => {
            const isSelected = activeGroup?.now === nodeName
            const isPinned = pinnedSet.has(nodeName)
            const delayVal = delays[nodeName]
            const tone = latencyTone(delayVal)
            const toneLabel =
              delayVal === -1
                ? t('proxies.timeout')
                : typeof delayVal === 'number' && delayVal < 0
                  ? t('proxies.error')
                  : tone.label
            const isTesting = Boolean(testingNodes[nodeName])
            const badge = shortBadgeForNode(nodeName, region, info?.type)

            return (
              <div
                key={nodeName}
                data-proxy-card="list"
                className="bento-panel prisme-cv-proxy flex items-center justify-between gap-2.5 rounded-[18px] px-3.5 py-2.5 transition-colors"
                style={
                  isSelected
                    ? {
                        borderColor: accentHex,
                        boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 45%, transparent)`,
                      }
                    : undefined
                }
              >
                <button
                  type="button"
                  disabled={!canSelectInActiveGroup}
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
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl font-mono text-[11px] font-bold"
                    style={{
                      backgroundColor: isSelected ? accentHex : 'var(--prisme-accent-soft)',
                      color: isSelected ? '#ffffff' : accentHex,
                    }}
                  >
                    {badge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold">{nodeName}</span>
                      {isSelected && (
                        <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      )}
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                      <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/[0.08]">
                        {info?.type ?? 'Proxy'}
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
                    className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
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
                    className={`inline-flex min-h-[44px] min-w-[64px] cursor-pointer items-center justify-center gap-1 rounded-full px-3 font-mono text-xs font-medium tabular-nums ${tone.className}`}
                  >
                    {isTesting ? (
                      '…'
                    ) : delayVal === undefined ? (
                      <>
                        <Gauge className="size-3.5" />
                        <span>{t('proxies.ping')}</span>
                      </>
                    ) : (
                      toneLabel
                    )}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})
