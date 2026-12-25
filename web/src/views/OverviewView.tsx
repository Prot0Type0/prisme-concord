import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Cpu,
  Database,
  FolderPlus,
  Globe,
  Globe2,
  GripHorizontal,
  HardDrive,
  Loader2,
  MemoryStick,
  Network,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  X,
  XCircle,
  Zap,
} from 'lucide-react'
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass/glass-button-group'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from '@/components/liquid-glass/glass-dropdown-menu'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import { CompanionStage } from '@/components/CompanionStage'
import { GlassPillButton } from '@/components/GlassPillButton'
import { GlassPopoverMenu, type GlassPopoverOption } from '@/components/GlassPopoverSelect'
import { TrafficSparkline } from '@/components/TrafficSparkline'
import { concordRpc } from '@/lib/concord-rpc'
import { formatBytes, formatDuration, formatSubscriptionExpiry, getDelayTextClass } from '@/lib/format'
import {
  GLASS_SPRING_SETTLE_EASING,
  GLASS_SPRING_SETTLE_FALLBACK,
  GLASS_TAB_HIGHLIGHT,
  MODAL_OPTICS,
} from '@/lib/glass-optics'
import {
  findBestDropTargetByOverlap,
  moveVisibleWidget,
  reorderWidget,
  setWidgetSize,
  setWidgetVisible,
  toggleWidgetSize,
  type HomeWidgetConfig,
  type HomeWidgetId,
  type HomeWidgetSize,
} from '@/lib/home-layout'
import { useI18n, type MessageKey } from '@/lib/i18n'
import type { LocalLabSubTab } from '@/lib/local-companion'
import { packHasCompanionVisual } from '@/lib/pack-loader'
import { parseOutboundIpSummary } from '@/lib/proxy-selection'
import type {
  CoreStats,
  GeneralState,
  InstalledPack,
  OpticalPreferences,
  OutboundIpResult,
  ProcessMemoryInfo,
  ProfileRecord,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  VpnStatus,
} from '@/lib/types'

interface OverviewViewProps {
  isActive?: boolean
  tabSettled?: boolean
  appHidden?: boolean
  suspendLive2d?: boolean
  activeChainLabel?: string
  onEnableLocalCompanion?: () => void
  vpn: VpnStatus
  vpnSyncedAtMs?: number
  general: GeneralState
  tunMtu: number
  stats: CoreStats | null
  rulesCount: number
  processMem: ProcessMemoryInfo | null
  outboundIp: OutboundIpResult | null
  probingIp: boolean
  traffic?: TrafficSample
  trafficHistory?: TrafficSample[]
  profilesCount?: number
  profiles?: ProfileRecord[]
  activeProfileId?: string | null
  switchingProfileId?: string | null
  refreshingProfileId?: string | null
  activeProfileName: string
  activeNodeName: string
  selectableGroupNow?: string
  activeDelayMs?: number | null
  favoriteNodes?: string[]
  fastestAltNode?: { name: string; delayMs: number } | null
  aiEnabled?: boolean
  activePack: InstalledPack | null
  accentHex: string
  isDark: boolean
  prefs: OpticalPreferences
  services: ServiceProbeItem[]
  probingServices: boolean
  isNative: boolean
  homeLayout: HomeWidgetConfig[]
  editing?: boolean
  onEditingChange?: (editing: boolean) => void
  onChangeHomeLayout: (
    next: HomeWidgetConfig[] | ((prev: HomeWidgetConfig[]) => HomeWidgetConfig[]),
    options?: { persist?: boolean }
  ) => void
  onCommitHomeLayout?: () => void
  onResetHomeLayout: () => void
  onToggleVpn: () => Promise<void>
  onChangeMode: (mode: TunnelMode) => Promise<void>
  onProbeServices: () => Promise<void> | void
  onProbeOutboundIp: () => Promise<void> | void
  onQuickProbe?: () => Promise<void> | void
  onReleaseMemory: () => Promise<void>
  onOpenStudio: () => void
  onOpenProxies?: () => void
  onOpenProfiles?: () => void
  onSelectProfile?: (id: string) => void | Promise<void>
  onRefreshProfile?: (id: string) => void | Promise<void>
  onManageProfiles?: () => void
  onOpenNetworkInspector?: (subTab: LocalLabSubTab) => void
  onSwitchNode?: (nodeName: string) => void
  onOpenAiChat?: () => void
}

const ZERO_TRAFFIC: TrafficSample = { up: 0, down: 0, totalUp: 0, totalDown: 0 }

interface TrafficFeedState {
  current: TrafficSample
  history: TrafficSample[]
}

const trafficListeners = new Set<() => void>()
let trafficUnsub: (() => void) | null = null
let trafficFeedSnapshot: TrafficFeedState = { current: ZERO_TRAFFIC, history: [] }

function subscribeTrafficFeed(listener: () => void): () => void {
  trafficListeners.add(listener)
  if (!trafficUnsub) {
    trafficUnsub = concordRpc.subscribeTraffic((sample) => {
      trafficFeedSnapshot = {
        current: sample,
        history: [...trafficFeedSnapshot.history.slice(-29), sample],
      }
      for (const fn of trafficListeners) fn()
    })
  }
  return () => {
    trafficListeners.delete(listener)
    if (trafficListeners.size === 0 && trafficUnsub) {
      trafficUnsub()
      trafficUnsub = null
    }
  }
}

export function getLiveTrafficFeedSnapshot(): TrafficFeedState {
  return trafficFeedSnapshot
}

export function resetLiveTrafficFeed(): void {
  if (
    trafficFeedSnapshot.history.length === 0 &&
    trafficFeedSnapshot.current.up === 0 &&
    trafficFeedSnapshot.current.down === 0 &&
    trafficFeedSnapshot.current.totalUp === 0 &&
    trafficFeedSnapshot.current.totalDown === 0
  ) {
    return
  }
  trafficFeedSnapshot = { current: ZERO_TRAFFIC, history: [] }
  for (const fn of trafficListeners) fn()
}

function noopSubscribe(): () => void {
  return () => {}
}

export function useLiveTrafficFeed(enabled: boolean): TrafficFeedState {
  return useSyncExternalStore(
    enabled ? subscribeTrafficFeed : noopSubscribe,
    getLiveTrafficFeedSnapshot,
    getLiveTrafficFeedSnapshot
  )
}

function LiveUptimeText({
  connected,
  active = true,
  baseUptimeSec,
  syncedAtMs,
  prefix = '',
  className = '',
}: {
  connected: boolean
  active?: boolean
  baseUptimeSec: number
  syncedAtMs: number
  prefix?: string
  className?: string
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!connected || !active) return
    setNowMs(Date.now())
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now())
    }
    const timer = window.setInterval(tick, 1000)
    const onVis = () => {
      if (!document.hidden) setNowMs(Date.now())
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [connected, active, baseUptimeSec, syncedAtMs])

  if (!connected) return null
  const totalSec = Math.max(0, baseUptimeSec + Math.floor(Math.max(0, nowMs - syncedAtMs) / 1000))
  const cleanPrefix = prefix.trim()
  if (cleanPrefix) {
    return (
      <span className={`inline-flex items-center gap-1.5 tabular-nums ${className}`}>
        <span aria-hidden="true">{cleanPrefix}</span>
        <span>{formatDuration(totalSec)}</span>
      </span>
    )
  }
  return <span className={`tabular-nums ${className}`}>{formatDuration(totalSec)}</span>
}

function useIsWideViewport(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 720px)').matches
      : false
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(min-width: 720px)')
    const sync = () => setWide(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  return wide
}

function LiveThroughputSlot({
  accentHex,
  compact,
  embedded,
  active = true,
  fallbackTraffic,
  fallbackHistory,
}: {
  accentHex: string
  compact?: boolean
  embedded?: boolean
  active?: boolean
  fallbackTraffic?: TrafficSample
  fallbackHistory?: TrafficSample[]
}) {
  const useExternal = fallbackTraffic !== undefined && fallbackHistory !== undefined
  const live = useLiveTrafficFeed(active && !useExternal)
  return (
    <TrafficSparkline
      history={useExternal ? fallbackHistory : live.history}
      current={useExternal ? fallbackTraffic : live.current}
      accentHex={accentHex}
      compact={compact}
      embedded={embedded}
    />
  )
}

function LiveCompanionStageSlot({
  fallbackTraffic,
  isActive = true,
  ...stageProps
}: Omit<Parameters<typeof CompanionStage>[0], 'traffic'> & { fallbackTraffic?: TrafficSample }) {
  const useExternal = fallbackTraffic !== undefined
  const live = useLiveTrafficFeed(isActive && !useExternal)
  return (
    <CompanionStage
      {...stageProps}
      isActive={isActive}
      traffic={useExternal ? fallbackTraffic : live.current}
    />
  )
}

function formatProbeStatusLabel(status: string, t: (key: MessageKey) => string): string {
  switch (status) {
    case 'available':
      return t('status.available')
    case 'blocked':
      return t('status.blocked')
    case 'restricted':
      return t('status.restricted')
    case 'unsupported-region':
    case 'unsupported_region':
    case 'unsupportedRegion':
      return t('status.unsupportedRegion')
    case 'error':
      return t('status.error')
    case 'pending':
      return t('overview.probePending')
    default:
      return status
  }
}

function isReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function resolveSpringSettleEasing(): string {
  if (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('animation-timing-function', GLASS_SPRING_SETTLE_EASING)
  ) {
    return GLASS_SPRING_SETTLE_EASING
  }
  return GLASS_SPRING_SETTLE_FALLBACK
}

const VPN_STATE_STYLE: Record<VpnStatus['state'], { dot: string; tone: string }> = {
  OFF: { dot: 'bg-neutral-400', tone: 'text-[var(--prisme-ink-muted)]' },
  STARTING: { dot: 'bg-amber-500 animate-pulse', tone: 'text-amber-700 dark:text-amber-300' },
  CONNECTED: { dot: 'bg-emerald-500', tone: 'text-emerald-700 dark:text-emerald-300' },
  STOPPING: { dot: 'bg-amber-500 animate-pulse', tone: 'text-amber-700 dark:text-amber-300' },
  ERROR: { dot: 'bg-rose-500', tone: 'text-rose-700 dark:text-rose-300' },
}

const WIDGET_ICONS: Record<HomeWidgetId, typeof Power> = {
  vpn: Power,
  throughput: Activity,
  probe: Globe2,
  companion: Compass,
  telemetry: Cpu,
}

const CANONICAL_SERVICE_KEYS = [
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
] as const

const SERVICE_LABELS: Record<string, string> = {
  google: 'Google',
  github: 'GitHub',
  youtube: 'YouTube',
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  netflix: 'Netflix',
  'disney-plus': 'Disney+',
  'prime-video': 'Prime Video',
  spotify: 'Spotify',
  tiktok: 'TikTok',
  discord: 'Discord',
  bilibili: 'Bilibili',
}

const EDGE_SCROLL_TOP_ZONE = 96
const EDGE_SCROLL_BOTTOM_ZONE = 110
const DWELL_MAKE_WAY_MS = 140
const TOUCH_HOLD_DRAG_MS = 110
const HIDE_EXIT_MS = 160
const RESTORE_COOLDOWN_MS = 220

const ACTION_UPDATE_PROFILE = '__prisme_action_update_profile__'
const ACTION_MANAGE_PROFILES = '__prisme_action_manage_profiles__'

function formatServiceName(raw: string): string {
  return SERVICE_LABELS[raw] ?? raw
}

const parseIpSummary = parseOutboundIpSummary

export const OverviewView = memo(function OverviewView({
  isActive = true,
  tabSettled = true,
  appHidden = false,
  suspendLive2d = false,
  activeChainLabel,
  onEnableLocalCompanion,
  vpn,
  vpnSyncedAtMs,
  general,
  tunMtu,
  stats,
  rulesCount,
  processMem,
  outboundIp,
  probingIp,
  traffic,
  trafficHistory,
  profilesCount,
  profiles,
  activeProfileId,
  switchingProfileId,
  refreshingProfileId,
  activeProfileName,
  activeNodeName,
  selectableGroupNow,
  activeDelayMs,
  favoriteNodes,
  fastestAltNode,
  aiEnabled,
  activePack,
  accentHex,
  isDark,
  prefs,
  services,
  probingServices,
  homeLayout,
  editing: controlledEditing,
  onEditingChange,
  onChangeHomeLayout,
  onCommitHomeLayout,
  onResetHomeLayout,
  onToggleVpn,
  onChangeMode,
  onProbeServices,
  onProbeOutboundIp,
  onQuickProbe,
  onReleaseMemory,
  onOpenStudio,
  onOpenProxies,
  onOpenProfiles,
  onSelectProfile,
  onRefreshProfile,
  onManageProfiles,
  onOpenNetworkInspector,
  onSwitchNode,
  onOpenAiChat,
}: OverviewViewProps) {
  const { t, locale } = useI18n()
  const liveActive = isActive && !appHidden
  const staticGlassLive = liveActive && !prefs.reducedEffects
  const glassLive = staticGlassLive && tabSettled
  const [internalEditing, setInternalEditing] = useState(false)
  const editing = controlledEditing !== undefined ? controlledEditing : internalEditing
  const setEditing = (next: boolean) => {
    if (controlledEditing === undefined) setInternalEditing(next)
    onEditingChange?.(next)
  }
  const [probeDialogOpen, setProbeDialogOpen] = useState(false)
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false)
  const [liteProfileMenuOpen, setLiteProfileMenuOpen] = useState(false)
  const profilePillAnchorRef = useRef<HTMLButtonElement | null>(null)
  const dialogGlassLive = probeDialogOpen && !prefs.reducedEffects && !appHidden
  const fallbackAnchorRef = useRef<number>(Date.now())
  const lastUptimeSyncKeyRef = useRef<string>(`${vpn.state}:${vpn.uptimeSec}`)
  const currentUptimeKey = `${vpn.state}:${vpn.uptimeSec}`
  if (lastUptimeSyncKeyRef.current !== currentUptimeKey) {
    lastUptimeSyncKeyRef.current = currentUptimeKey
    fallbackAnchorRef.current = Date.now()
  }
  const effectiveSyncedAtMs = vpnSyncedAtMs ?? fallbackAnchorRef.current
  const gridRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef<Map<HomeWidgetId, HTMLDivElement>>(new Map())

  // 60fps GPU magnetic FLIP drag state (0 React re-renders during pointermove, window-level listeners prevent WebView pointer-capture loss!)
  const [draggingId, setDraggingId] = useState<HomeWidgetId | null>(null)
  const [restoreCoolingDown, setRestoreCoolingDown] = useState(false)
  const [releasingMem, setReleasingMem] = useState(false)
  const mountedRef = useRef(true)
  const handleSafeReleaseMemory = async () => {
    if (releasingMem) return
    setReleasingMem(true)
    try {
      await onReleaseMemory()
    } catch {
      // Error toast is already handled by App.handleReleaseMemory.
    } finally {
      if (mountedRef.current) setReleasingMem(false)
    }
  }
  const activeDragRef = useRef<{
    id: HomeWidgetId
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    dx: number
    dy: number
    dirty: boolean
    didReorder: boolean
    aimedId: HomeWidgetId | null
    liftAnim: Animation | null
    lastSwapAt: number
    lastSwapId: HomeWidgetId | null
    lastSwapPointerX: number
    lastSwapPointerY: number
  } | null>(null)
  const makeWayTimerRef = useRef<number | null>(null)
  const pendingHoldRef = useRef<{
    id: HomeWidgetId
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    timerId: number
    cleanup: () => void
  } | null>(null)
  const dragRafRef = useRef<number | null>(null)
  const dragListenersCleanupRef = useRef<(() => void) | null>(null)
  const editingRef = useRef(editing)
  editingRef.current = editing
  const hidingWidgetsRef = useRef<Set<HomeWidgetId>>(new Set())
  const hideTimersRef = useRef<Map<HomeWidgetId, number>>(new Map())
  const hideAnimsRef = useRef<Map<HomeWidgetId, Animation>>(new Map())
  const editSessionGenRef = useRef(0)
  const restoreCooldownUntilRef = useRef(0)
  const restoreCooldownTimerRef = useRef<number | null>(null)
  const pendingScrollWidgetRef = useRef<HomeWidgetId | null>(null)
  const pendingFlipRef = useRef<{
    before: Map<HomeWidgetId, DOMRect>
    draggedId?: HomeWidgetId
    settleDrop?: {
      id: HomeWidgetId
      visualLeft: number
      visualTop: number
    }
  } | null>(null)

  // Direct bottom-right corner drag-resize state (offset tracked in ref; React state updates ONLY when previewSize flips!)
  const [resizeState, setResizeState] = useState<{
    id: HomeWidgetId
    pointerId: number
    initialSize: HomeWidgetSize
    previewSize: HomeWidgetSize
  } | null>(null)
  const resizeRef = useRef<{
    id: HomeWidgetId
    pointerId: number
    startX: number
    startY: number
    initialSize: HomeWidgetSize
    previewSize: HomeWidgetSize
    moved: boolean
  } | null>(null)

  const style = VPN_STATE_STYLE[vpn.state]
  const isConnected = vpn.state === 'CONNECTED'
  const isBusy = vpn.state === 'STARTING' || vpn.state === 'STOPPING'
  const rssBytes = stats?.rss ?? 0
  const openConns = stats?.connections?.open ?? 0
  const dnsUsed = stats?.dns?.mainCache?.used ?? 0
  const dnsLimit = stats?.dns?.mainCache?.limit ?? 4096
  const tunPackets = stats?.tun?.rxPackets ?? 0
  const ipSummary = parseIpSummary(outboundIp)

  const displayServices = useMemo<
    Array<Pick<ServiceProbeItem, 'name' | 'status' | 'region' | 'delay'> & { probed: boolean }>
  >(() => {
    const byName = new Map<string, ServiceProbeItem>()
    for (const item of services) byName.set(item.name, item)
    const out: Array<
      Pick<ServiceProbeItem, 'name' | 'status' | 'region' | 'delay'> & { probed: boolean }
    > = []
    for (const key of CANONICAL_SERVICE_KEYS) {
      const hit = byName.get(key)
      if (hit) {
        out.push({ ...hit, probed: true })
        byName.delete(key)
      } else {
        out.push({ name: key, status: 'pending', probed: false })
      }
    }
    for (const extra of byName.values()) {
      out.push({ ...extra, probed: true })
    }
    return out
  }, [services])

  const probedCount = displayServices.filter((s) => s.probed).length
  const unlockedCount = displayServices.filter((s) => s.probed && s.status === 'available').length

  const vpnPssBytes = processMem?.vpnProcess ? processMem.vpnProcess.totalPssKb * 1024 : rssBytes
  const uiPssBytes = processMem?.uiProcess ? processMem.uiProcess.totalPssKb * 1024 : 0

  const isWideViewport = useIsWideViewport()
  const visibleWidgets = homeLayout.filter((w) => w.visible)
  const hiddenWidgets = homeLayout.filter((w) => !w.visible)
  const vpnWidget = visibleWidgets.find((w) => w.id === 'vpn')
  const embedThroughputInHero = Boolean(
    !editing &&
      vpnWidget?.size === 'full' &&
      visibleWidgets.some((w) => w.id === 'throughput')
  )
  const promotedWideHalfIds = useMemo(() => {
    const promoted = new Set<HomeWidgetId>()
    if (!embedThroughputInHero) return promoted
    let run: HomeWidgetId[] = []
    const flush = () => {
      if (run.length % 2 === 1) {
        promoted.add(run[run.length - 1])
      }
      run = []
    }
    for (const w of visibleWidgets) {
      if (w.id === 'throughput') continue
      const size = resizeState?.id === w.id ? resizeState.previewSize : w.size
      if (size === 'half') {
        run.push(w.id)
      } else {
        flush()
      }
    }
    flush()
    return promoted
  }, [embedThroughputInHero, visibleWidgets, resizeState])
  const handleManageProfiles = onManageProfiles ?? onOpenProfiles
  const profileList = profiles ?? []
  const canQuickSwitchProfiles = profileList.length >= 2

  const formatProfileQuotaSubline = (profile: ProfileRecord): string => {
    const parts: string[] = []
    if (typeof profile.subscriptionTotal === 'number' && profile.subscriptionTotal > 0) {
      const usedBytes = Math.max(
        0,
        (profile.subscriptionUpload ?? 0) + (profile.subscriptionDownload ?? 0)
      )
      parts.push(`${formatBytes(usedBytes)} / ${formatBytes(profile.subscriptionTotal)}`)
    }
    const expiry = formatSubscriptionExpiry(profile.subscriptionExpire, locale)
    if (expiry) {
      parts.push(
        expiry.expired ? `${t('profiles.quotaExpired')} · ${expiry.label}` : expiry.label
      )
    }
    return parts.join(' · ')
  }

  const activeProfile = useMemo(
    () => profileList.find((p) => p.id === activeProfileId) ?? null,
    [profileList, activeProfileId]
  )
  const canUpdateActiveProfile = Boolean(activeProfileId && activeProfile?.sourceUrl)
  const isAnyProfileRefreshing = Boolean(refreshingProfileId)

  const liteProfileOptions = useMemo<GlassPopoverOption[]>(() => {
    if (!canQuickSwitchProfiles) return []
    const items: GlassPopoverOption[] = profileList.map((profile) => {
      const subline = formatProfileQuotaSubline(profile)
      return {
        value: profile.id,
        label: subline ? `${profile.name} · ${subline}` : profile.name,
      }
    })
    if (canUpdateActiveProfile) {
      items.push({ value: ACTION_UPDATE_PROFILE, label: t('overview.profileUpdateCurrent') })
    }
    items.push({ value: ACTION_MANAGE_PROFILES, label: t('overview.profileManageAll') })
    return items
  }, [canQuickSwitchProfiles, profileList, canUpdateActiveProfile, locale, t])

  useEffect(() => {
    if (editing || !isActive || appHidden || !canQuickSwitchProfiles) {
      setProfileDropdownOpen(false)
      setLiteProfileMenuOpen(false)
      return
    }
    if (glassLive) {
      setLiteProfileMenuOpen(false)
    } else {
      setProfileDropdownOpen(false)
    }
  }, [editing, isActive, appHidden, canQuickSwitchProfiles, glassLive])

  const renderProfileSwitcherPill = (compact: boolean): ReactNode => {
    const label = activeProfileName || t('vpn.noProfile')
    const pillClass = compact
      ? 'inline-flex min-h-[30px] max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] bg-black/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,color,background-color,border-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:bg-white/[0.08]'
      : 'inline-flex min-h-[32px] max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border)] bg-black/[0.04] px-2.5 py-1 text-xs font-medium text-[var(--prisme-ink-muted)] transition-[transform,color,background-color,border-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:bg-white/[0.08]'

    if (canQuickSwitchProfiles && glassLive) {
      const refreshingCurrent = Boolean(
        activeProfileId && refreshingProfileId === activeProfileId
      )
      return (
        <GlassDropdownMenu
          open={profileDropdownOpen}
          onOpenChange={setProfileDropdownOpen}
        >
          <GlassDropdownMenuTrigger
            data-overview-profile-switcher=""
            aria-label={`${t('overview.profileSwitchTitle')}: ${label}`}
            className={`!h-auto !justify-start !rounded-full !border-[var(--prisme-border)] !bg-black/[0.04] !text-[var(--prisme-ink-muted)] hover:!border-[var(--prisme-border-strong)] hover:!text-[var(--prisme-ink)] dark:!bg-white/[0.08] max-w-full min-w-0 [&>span]:min-w-0 [&>span]:max-w-full ${
              compact
                ? '!min-h-[30px] !gap-1 !px-2.5 !py-0.5 !text-[11px] !font-medium'
                : '!min-h-[32px] !gap-1.5 !px-2.5 !py-1 !text-xs !font-medium'
            }`}
          >
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" />
          </GlassDropdownMenuTrigger>
          <GlassDropdownMenuContent
            align="center"
            sideOffset={10}
            aria-label={t('overview.profileSwitchTitle')}
            className="!min-w-[236px] max-w-[300px]"
          >
            <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide opacity-55">
              {t('overview.profileSwitchTitle')}
            </div>
            {profileList.map((profile) => {
              const isSelected = Boolean(activeProfileId && profile.id === activeProfileId)
              const isBusy =
                switchingProfileId === profile.id || refreshingProfileId === profile.id
              const subline = formatProfileQuotaSubline(profile)
              return (
                <GlassDropdownMenuItem
                  key={profile.id}
                  disabled={isBusy}
                  onSelect={() => {
                    if (profile.id !== activeProfileId) {
                      void onSelectProfile?.(profile.id)
                    }
                  }}
                  className="!h-auto !min-h-[40px] !whitespace-normal !py-1.5"
                >
                  <div className="flex w-full min-w-0 items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">
                        {profile.name}
                      </span>
                      {subline && (
                        <span className="block truncate text-[11px] font-normal tabular-nums opacity-65">
                          {subline}
                        </span>
                      )}
                    </div>
                    {isBusy ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin" />
                    ) : isSelected ? (
                      <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    ) : null}
                  </div>
                </GlassDropdownMenuItem>
              )
            })}
            <GlassDropdownMenuSeparator />
            {canUpdateActiveProfile && activeProfileId && (
              <GlassDropdownMenuItem
                disabled={isAnyProfileRefreshing}
                onSelect={() => {
                  void onRefreshProfile?.(activeProfileId)
                }}
              >
                <RefreshCw
                  className={`size-3.5 shrink-0 ${refreshingCurrent ? 'animate-spin' : ''}`}
                />
                <span className="truncate">{t('overview.profileUpdateCurrent')}</span>
              </GlassDropdownMenuItem>
            )}
            <GlassDropdownMenuItem onSelect={() => handleManageProfiles?.()}>
              <SlidersHorizontal className="size-3.5 shrink-0" />
              <span className="truncate">{t('overview.profileManageAll')}</span>
            </GlassDropdownMenuItem>
          </GlassDropdownMenuContent>
        </GlassDropdownMenu>
      )
    }

    if (canQuickSwitchProfiles) {
      return (
        <>
          <button
            ref={profilePillAnchorRef}
            type="button"
            data-overview-profile-switcher=""
            aria-label={`${t('overview.profileSwitchTitle')}: ${label}`}
            aria-haspopup="listbox"
            aria-expanded={liteProfileMenuOpen}
            onClick={() => setLiteProfileMenuOpen((v) => !v)}
            className={pillClass}
          >
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown
              className={`size-3 shrink-0 opacity-70 transition-transform duration-150 ${
                liteProfileMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
          <GlassPopoverMenu
            open={liteProfileMenuOpen}
            onOpenChange={setLiteProfileMenuOpen}
            anchorRef={profilePillAnchorRef}
            ariaLabel={t('overview.profileSwitchTitle')}
            align="start"
            minWidth={236}
            glassLive={false}
            value={activeProfileId ?? ''}
            options={liteProfileOptions}
            onValueChange={(picked) => {
              const matched = profileList.find((p) => p.id === picked)
              if (matched) {
                if (matched.id !== activeProfileId) void onSelectProfile?.(matched.id)
                return
              }
              if (picked === ACTION_UPDATE_PROFILE) {
                if (canUpdateActiveProfile && activeProfileId && !isAnyProfileRefreshing) {
                  void onRefreshProfile?.(activeProfileId)
                }
                return
              }
              if (picked === ACTION_MANAGE_PROFILES) {
                handleManageProfiles?.()
              }
            }}
          />
        </>
      )
    }

    return (
      <button
        type="button"
        data-overview-profile-switcher=""
        onClick={() => handleManageProfiles?.()}
        className={pillClass}
      >
        <span className="min-w-0 truncate">{label}</span>
        <ChevronRight className="size-3 shrink-0 opacity-60" />
      </button>
    )
  }

  const needsProfile =
    !activeProfileName && (profilesCount ?? 1) === 0 && !isConnected && !isBusy
  const hasPackVisual = packHasCompanionVisual(activePack)
  const layoutSignature = `${editing ? 'edit' : 'view'}|${visibleWidgets
    .map((w) => `${w.id}:${resizeState?.id === w.id ? resizeState.previewSize : w.size}`)
    .join('|')}`

  const widgetLabel = (id: HomeWidgetId): string => t(`overview.widget.${id}` as MessageKey)

  const captureAllCardRects = (
    draggedId?: HomeWidgetId,
    dragDx = 0,
    dragDy = 0
  ): Map<HomeWidgetId, DOMRect> => {
    const rects = new Map<HomeWidgetId, DOMRect>()
    for (const [wid, el] of cardRefs.current.entries()) {
      const r = el.getBoundingClientRect()
      if (wid === draggedId) {
        // Scale-compensated un-transformed slot position eliminates 5-12px jump on every swap!
        const unscaledW = el.offsetWidth || r.width
        const unscaledH = el.offsetHeight || r.height
        const left = r.left - dragDx + (r.width - unscaledW) / 2
        const top = r.top - dragDy + (r.height - unscaledH) / 2
        rects.set(wid, new DOMRect(left, top, unscaledW, unscaledH))
      } else {
        rects.set(wid, r)
      }
    }
    return rects
  }

  const cancelAnimationSafe = (anim: Animation | null | undefined) => {
    if (!anim) return
    anim.onfinish = null
    anim.oncancel = null
    anim.cancel()
  }

  const cancelElementAnimations = (el: Element | null | undefined) => {
    if (!el || typeof el.getAnimations !== 'function') return
    for (const anim of el.getAnimations()) {
      cancelAnimationSafe(anim)
    }
  }

  const animateCardDropSettle = (el: HTMLDivElement, fromDx: number, fromDy: number) => {
    const reduced = isReducedMotion()
    cancelElementAnimations(el)
    if (reduced || typeof el.animate !== 'function') {
      el.style.transform = ''
      el.style.zIndex = ''
      el.style.willChange = ''
      return
    }
    el.style.transform = ''
    el.style.zIndex = '30'
    el.style.willChange = 'transform'
    const easing = resolveSpringSettleEasing()
    const anim = el.animate(
      [
        { transform: `translate3d(${fromDx}px, ${fromDy}px, 0) scale(1.03)` },
        { transform: 'translate3d(0, 0, 0) scale(1)' },
      ],
      {
        duration: 380,
        easing,
      }
    )
    const cleanup = () => {
      anim.onfinish = null
      anim.oncancel = null
      el.style.transform = ''
      el.style.zIndex = ''
      el.style.willChange = ''
    }
    anim.onfinish = cleanup
    anim.oncancel = cleanup
  }

  // FLIP (First -> Last -> Invert -> Play) synchronous layout effect before paint
  useLayoutEffect(() => {
    const flip = pendingFlipRef.current
    if (!flip) return
    pendingFlipRef.current = null
    const reduced = isReducedMotion()

    for (const [wid, el] of cardRefs.current.entries()) {
      const before = flip.before.get(wid)

      const drag = activeDragRef.current
      if (drag && drag.id === wid && before) {
        // Rebase dragged card's pointer origin accurately using unscaled slot rect
        cancelAnimationSafe(drag.liftAnim)
        drag.liftAnim = null
        el.style.transform = ''
        const afterSlot = el.getBoundingClientRect()
        drag.startX += afterSlot.left - before.left
        drag.startY += afterSlot.top - before.top
        drag.dx = drag.lastX - drag.startX
        drag.dy = drag.lastY - drag.startY
        el.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0) scale(1.03)`
        continue
      }

      if (flip.settleDrop && wid === flip.settleDrop.id) {
        cancelElementAnimations(el)
        el.style.transform = ''
        const after = el.getBoundingClientRect()
        const fromDx = flip.settleDrop.visualLeft - after.left
        const fromDy = flip.settleDrop.visualTop - after.top
        animateCardDropSettle(el, fromDx, fromDy)
        continue
      }

      if (!before || before.width <= 0 || before.height <= 0) {
        if (!reduced && typeof el.animate === 'function') {
          const afterCheck = el.getBoundingClientRect()
          if (afterCheck.width > 0 && afterCheck.height > 0) {
            el.animate(
              [
                { opacity: 0.01, transform: 'translate3d(0, 8px, 0) scale(0.97)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
              ],
              {
                duration: 220,
                easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
              }
            )
          }
        }
        continue
      }

      // Interruptible WAAPI retargeting: cancel active animations BEFORE reading final slot rect
      cancelElementAnimations(el)
      const after = el.getBoundingClientRect()
      if (after.width <= 0 || after.height <= 0) continue
      const invX = before.left - after.left
      const invY = before.top - after.top
      if (!reduced && (Math.abs(invX) > 0.5 || Math.abs(invY) > 0.5) && typeof el.animate === 'function') {
        el.animate(
          [
            { transform: `translate3d(${invX}px, ${invY}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          {
            duration: 280,
            easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
          }
        )
      }
    }
  }, [layoutSignature])

  // Smoothly scroll newly restored widget into view after layout settles
  useEffect(() => {
    const targetId = pendingScrollWidgetRef.current
    if (!targetId) return
    const el = cardRefs.current.get(targetId)
    if (!el) return
    pendingScrollWidgetRef.current = null
    el.scrollIntoView({
      behavior: isReducedMotion() ? 'auto' : 'smooth',
      block: 'nearest',
    })
  }, [layoutSignature])

  const clearMakeWayTimer = () => {
    if (makeWayTimerRef.current !== null) {
      window.clearTimeout(makeWayTimerRef.current)
      makeWayTimerRef.current = null
    }
    if (activeDragRef.current) {
      activeDragRef.current.aimedId = null
    }
  }

  const clearHideTimers = () => {
    editSessionGenRef.current += 1
    for (const timerId of hideTimersRef.current.values()) {
      window.clearTimeout(timerId)
    }
    hideTimersRef.current.clear()
    for (const anim of hideAnimsRef.current.values()) {
      cancelAnimationSafe(anim)
    }
    hideAnimsRef.current.clear()
    hidingWidgetsRef.current.clear()
  }

  const flushPendingHides = () => {
    if (hidingWidgetsRef.current.size === 0) return
    const toHide = Array.from(hidingWidgetsRef.current)
    clearHideTimers()
    const drag = activeDragRef.current
    pendingFlipRef.current = drag
      ? { before: captureAllCardRects(drag.id, drag.dx, drag.dy), draggedId: drag.id }
      : { before: captureAllCardRects() }
    onChangeHomeLayout((prev) => {
      let next = prev
      for (const hid of toHide) {
        next = setWidgetVisible(next, hid, false)
      }
      return next
    })
  }

  const cancelPendingHold = () => {
    const pending = pendingHoldRef.current
    if (!pending) return
    window.clearTimeout(pending.timerId)
    pending.cleanup()
    pendingHoldRef.current = null
  }

  const detachDragListeners = () => {
    dragListenersCleanupRef.current?.()
    dragListenersCleanupRef.current = null
  }

  const resetAllCardDragStyles = (preserveAnimations = false) => {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    for (const el of cardRefs.current.values()) {
      if (!preserveAnimations) {
        cancelElementAnimations(el)
      }
      el.style.transform = ''
      el.style.zIndex = ''
      el.style.willChange = ''
      delete el.dataset.dropTarget
      delete el.dataset.dragging
    }
  }

  // Structurally guarantee 0 stuck floating cards whenever leaving edit mode or unmounting
  useEffect(() => {
    if (editing) {
      setProbeDialogOpen(false)
      return
    }
    const hadActiveDrag = activeDragRef.current !== null
    const didReorder = activeDragRef.current?.didReorder ?? false
    clearMakeWayTimer()
    flushPendingHides()
    cancelPendingHold()
    detachDragListeners()
    if (activeDragRef.current) {
      cancelAnimationSafe(activeDragRef.current.liftAnim)
      activeDragRef.current = null
    }
    resizeRef.current = null
    setDraggingId(null)
    setResizeState(null)
    // Preserve FLIP animations started synchronously by toggleEditMode(false) unless an active drag was aborted
    resetAllCardDragStyles(!hadActiveDrag)
    if (didReorder) onCommitHomeLayout?.()
  }, [editing, onCommitHomeLayout])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const didReorder = activeDragRef.current?.didReorder ?? false
      clearMakeWayTimer()
      clearHideTimers()
      cancelPendingHold()
      detachDragListeners()
      if (restoreCooldownTimerRef.current !== null) {
        window.clearTimeout(restoreCooldownTimerRef.current)
        restoreCooldownTimerRef.current = null
      }
      cancelAnimationSafe(activeDragRef.current?.liftAnim)
      activeDragRef.current = null
      pendingFlipRef.current = null
      resetAllCardDragStyles(false)
      if (didReorder) onCommitHomeLayout?.()
    }
  }, [onCommitHomeLayout])

  const commitDragSwap = (
    drag: NonNullable<typeof activeDragRef.current>,
    targetId: HomeWidgetId
  ) => {
    drag.didReorder = true
    drag.aimedId = null
    drag.lastSwapAt = performance.now()
    drag.lastSwapId = targetId
    drag.lastSwapPointerX = drag.lastX
    drag.lastSwapPointerY = drag.lastY
    pendingFlipRef.current = {
      before: captureAllCardRects(drag.id, drag.dx, drag.dy),
      draggedId: drag.id,
    }
    try {
      navigator.vibrate?.(10)
    } catch {
      // ignore unsupported vibration
    }
    // Defer localStorage write until drop for stutter-free 60fps dragging
    onChangeHomeLayout((prev) => reorderWidget(prev, drag.id, targetId), { persist: false })
  }

  const evaluateOverlapTarget = (drag: NonNullable<typeof activeDragRef.current>) => {
    const draggedEl = cardRefs.current.get(drag.id)
    if (!draggedEl) return

    const dr = draggedEl.getBoundingClientRect()
    const floatingRect = {
      left: dr.left,
      top: dr.top,
      width: dr.width,
      height: dr.height,
    }

    const candidateRects = new Map<
      HomeWidgetId,
      { left: number; top: number; width: number; height: number }
    >()
    for (const [wid, el] of cardRefs.current.entries()) {
      if (wid === drag.id) continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        candidateRects.set(wid, { left: r.left, top: r.top, width: r.width, height: r.height })
      }
    }

    const candidateId = findBestDropTargetByOverlap(drag.id, floatingRect, candidateRects, 0.22)

    // Highlight hovered drop target directly on DOM (0 React re-renders!)
    for (const [wid, el] of cardRefs.current.entries()) {
      if (wid === candidateId) el.dataset.dropTarget = 'true'
      else delete el.dataset.dropTarget
    }

    if (!candidateId) {
      clearMakeWayTimer()
      return
    }

    // Resist immediate ping-pong back to the just-swapped neighbor until pointer moves meaningfully
    const now = performance.now()
    if (candidateId === drag.lastSwapId) {
      const distSinceSwap = Math.hypot(
        drag.lastX - drag.lastSwapPointerX,
        drag.lastY - drag.lastSwapPointerY
      )
      if (distSinceSwap < 28 && now - drag.lastSwapAt < 320) {
        clearMakeWayTimer()
        return
      }
    }

    if (candidateId === drag.aimedId) {
      return
    }

    // 140ms dwell intent timer prevents chaotic cascading swaps when crossing rows
    clearMakeWayTimer()
    drag.aimedId = candidateId
    makeWayTimerRef.current = window.setTimeout(() => {
      makeWayTimerRef.current = null
      const current = activeDragRef.current
      if (!current || current !== drag || current.aimedId !== candidateId) return
      commitDragSwap(current, candidateId)
    }, DWELL_MAKE_WAY_MS)
  }

  const computeEdgeScrollStep = (clientY: number): number => {
    if (typeof window === 'undefined') return 0
    const vh = window.innerHeight
    if (clientY < EDGE_SCROLL_TOP_ZONE) {
      const ratio = Math.max(0, Math.min(1, (EDGE_SCROLL_TOP_ZONE - clientY) / EDGE_SCROLL_TOP_ZONE))
      return -Math.round(4 + ratio * 11)
    }
    if (clientY > vh - EDGE_SCROLL_BOTTOM_ZONE) {
      const ratio = Math.max(
        0,
        Math.min(1, (clientY - (vh - EDGE_SCROLL_BOTTOM_ZONE)) / EDGE_SCROLL_BOTTOM_ZONE)
      )
      return Math.round(4 + ratio * 11)
    }
    return 0
  }

  const flushDragFrame = () => {
    dragRafRef.current = null
    const drag = activeDragRef.current
    if (!drag) return

    // Smooth edge auto-scroll when dragging near top (<96px) or bottom (>innerHeight-110px) viewport edges
    const scrollStep = computeEdgeScrollStep(drag.lastY)
    if (scrollStep !== 0) {
      const beforeScrollY = window.scrollY
      window.scrollBy(0, scrollStep)
      const actualScrollDeltaY = window.scrollY - beforeScrollY
      if (actualScrollDeltaY !== 0) {
        drag.startY -= actualScrollDeltaY
        drag.lastSwapPointerY -= actualScrollDeltaY
        drag.dirty = true
      }
    }

    if (drag.dirty) {
      drag.dirty = false
      drag.dx = drag.lastX - drag.startX
      drag.dy = drag.lastY - drag.startY

      const el = cardRefs.current.get(drag.id)
      if (el) {
        if (drag.liftAnim) {
          cancelAnimationSafe(drag.liftAnim)
          drag.liftAnim = null
        }
        el.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0) scale(1.03)`
      }

      evaluateOverlapTarget(drag)
    }

    // Keep rAF ticking only while pointer stays inside an edge zone with remaining scroll headroom
    if (activeDragRef.current && scrollStep !== 0) {
      const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      const canScrollFurther =
        (scrollStep < 0 && window.scrollY > 0) || (scrollStep > 0 && window.scrollY < maxScrollY)
      if (canScrollFurther) {
        dragRafRef.current = requestAnimationFrame(flushDragFrame)
      }
    }
  }

  const scheduleDragFrame = () => {
    if (dragRafRef.current === null && activeDragRef.current) {
      dragRafRef.current = requestAnimationFrame(flushDragFrame)
    }
  }

  const finishCardDrag = (animateSpring: boolean) => {
    cancelPendingHold()
    const drag = activeDragRef.current
    const pendingAimedId = drag?.aimedId ?? null
    clearMakeWayTimer()
    detachDragListeners()
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    if (!drag) {
      resetAllCardDragStyles(true)
      setDraggingId(null)
      return
    }
    cancelAnimationSafe(drag.liftAnim)
    drag.liftAnim = null

    const finalId = drag.id
    const finalDx = drag.lastX - drag.startX
    const finalDy = drag.lastY - drag.startY
    const didReorder = drag.didReorder
    const el = cardRefs.current.get(finalId)

    for (const cardEl of cardRefs.current.values()) {
      delete cardEl.dataset.dropTarget
      delete cardEl.dataset.dragging
    }

    // Commit any pending dwell-aimed swap on early pointer-up so fast drops land where intended!
    if (animateSpring && pendingAimedId && pendingAimedId !== finalId && el) {
      const r = el.getBoundingClientRect()
      const unscaledW = el.offsetWidth || r.width
      const unscaledH = el.offsetHeight || r.height
      const visualLeft = r.left + (r.width - unscaledW) / 2
      const visualTop = r.top + (r.height - unscaledH) / 2
      el.style.transform = ''
      el.style.zIndex = '30'
      el.style.willChange = 'transform'
      pendingFlipRef.current = {
        before: captureAllCardRects(),
        settleDrop: { id: finalId, visualLeft, visualTop },
      }
      activeDragRef.current = null
      setDraggingId(null)
      onChangeHomeLayout((prev) => reorderWidget(prev, finalId, pendingAimedId), { persist: true })
      return
    }

    activeDragRef.current = null
    pendingFlipRef.current = null
    setDraggingId(null)

    for (const [wid, cardEl] of cardRefs.current.entries()) {
      if (wid === finalId && animateSpring) continue
      cardEl.style.transform = ''
      cardEl.style.zIndex = ''
      cardEl.style.willChange = ''
    }

    if (didReorder) {
      onCommitHomeLayout?.()
    }

    if (el) {
      if (animateSpring) {
        animateCardDropSettle(el, finalDx, finalDy)
      } else {
        el.style.transform = ''
        el.style.zIndex = ''
        el.style.willChange = ''
      }
    }
  }

  const beginCardDrag = (
    id: HomeWidgetId,
    pointerId: number,
    clientX: number,
    clientY: number
  ) => {
    cancelPendingHold()
    clearMakeWayTimer()
    flushPendingHides()
    detachDragListeners()
    resetAllCardDragStyles(false)

    const el = cardRefs.current.get(id)
    let liftAnim: Animation | null = null
    if (el) {
      el.dataset.dragging = 'true'
      el.style.willChange = 'transform'
      el.style.zIndex = '30'
      el.style.transform = 'translate3d(0px, 0px, 0) scale(1.03)'
      if (!isReducedMotion() && typeof el.animate === 'function') {
        liftAnim = el.animate(
          [
            { transform: 'translate3d(0px, 0px, 0) scale(1)' },
            { transform: 'translate3d(0px, 0px, 0) scale(1.03)' },
          ],
          {
            duration: 130,
            easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
          }
        )
        liftAnim.onfinish = () => {
          if (activeDragRef.current?.liftAnim === liftAnim) {
            activeDragRef.current.liftAnim = null
          }
        }
      }
    }

    activeDragRef.current = {
      id,
      pointerId,
      startX: clientX,
      startY: clientY,
      lastX: clientX,
      lastY: clientY,
      dx: 0,
      dy: 0,
      dirty: false,
      didReorder: false,
      aimedId: null,
      liftAnim,
      lastSwapAt: 0,
      lastSwapId: null,
      lastSwapPointerX: clientX,
      lastSwapPointerY: clientY,
    }
    setDraggingId(id)

    // Window-level tracking guarantees drag NEVER strands when DOM reorders under Android WebView!
    const onWinPointerMove = (ev: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      drag.lastX = ev.clientX
      drag.lastY = ev.clientY
      drag.dirty = true
      scheduleDragFrame()
    }
    const onWinTouchMove = (ev: TouchEvent) => {
      if (activeDragRef.current && ev.cancelable) {
        ev.preventDefault()
      }
    }
    const onWinPointerUp = (ev: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      drag.lastX = ev.clientX
      drag.lastY = ev.clientY
      finishCardDrag(true)
    }
    const onWinPointerCancel = (ev: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || (ev.pointerId !== undefined && ev.pointerId !== drag.pointerId)) return
      finishCardDrag(false)
    }
    const onWinBlur = () => finishCardDrag(false)
    const onVisChange = () => {
      if (document.hidden) finishCardDrag(false)
    }

    window.addEventListener('pointermove', onWinPointerMove, { passive: true })
    window.addEventListener('touchmove', onWinTouchMove, { passive: false })
    window.addEventListener('pointerup', onWinPointerUp)
    window.addEventListener('pointercancel', onWinPointerCancel)
    window.addEventListener('blur', onWinBlur)
    document.addEventListener('visibilitychange', onVisChange)
    dragListenersCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWinPointerMove)
      window.removeEventListener('touchmove', onWinTouchMove)
      window.removeEventListener('pointerup', onWinPointerUp)
      window.removeEventListener('pointercancel', onWinPointerCancel)
      window.removeEventListener('blur', onWinBlur)
      document.removeEventListener('visibilitychange', onVisChange)
    }

    scheduleDragFrame()
  }

  const startCardDrag = (e: React.PointerEvent<HTMLElement>, id: HomeWidgetId) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (resizeRef.current) return
    e.stopPropagation()
    e.preventDefault()
    beginCardDrag(id, e.pointerId, e.clientX, e.clientY)
  }

  const handleCardSurfacePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    id: HomeWidgetId
  ) => {
    if (!editing) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (activeDragRef.current || resizeRef.current) return
    const targetEl = e.target as HTMLElement | null
    if (targetEl?.closest('[data-edit-control]')) return

    // 0ms immediate drag on mouse/pen; 110ms hold-to-drag on touch so normal page scrolling stays effortless
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
      e.preventDefault()
      beginCardDrag(id, e.pointerId, e.clientX, e.clientY)
      return
    }

    cancelPendingHold()
    const pointerId = e.pointerId
    const startX = e.clientX
    const startY = e.clientY

    const onHoldMove = (ev: PointerEvent) => {
      const pending = pendingHoldRef.current
      if (!pending || ev.pointerId !== pending.pointerId) return
      pending.lastX = ev.clientX
      pending.lastY = ev.clientY
      // Allow normal vertical scrolling when finger moves > 8px before hold completes
      if (Math.hypot(ev.clientX - pending.startX, ev.clientY - pending.startY) > 8) {
        cancelPendingHold()
      }
    }
    const onHoldCancel = (ev: PointerEvent) => {
      const pending = pendingHoldRef.current
      if (!pending || (ev.pointerId !== undefined && ev.pointerId !== pending.pointerId)) return
      cancelPendingHold()
    }
    const onHoldAbort = () => cancelPendingHold()

    window.addEventListener('pointermove', onHoldMove, { passive: true })
    window.addEventListener('pointerup', onHoldCancel)
    window.addEventListener('pointercancel', onHoldCancel)
    window.addEventListener('blur', onHoldAbort)
    window.addEventListener('scroll', onHoldAbort, { passive: true })

    const cleanup = () => {
      window.removeEventListener('pointermove', onHoldMove)
      window.removeEventListener('pointerup', onHoldCancel)
      window.removeEventListener('pointercancel', onHoldCancel)
      window.removeEventListener('blur', onHoldAbort)
      window.removeEventListener('scroll', onHoldAbort)
    }

    const timerId = window.setTimeout(() => {
      const pending = pendingHoldRef.current
      if (!pending) return
      if (resizeRef.current) {
        cancelPendingHold()
        return
      }
      const { lastX, lastY } = pending
      cancelPendingHold()
      try {
        navigator.vibrate?.(10)
      } catch {
        // ignore unsupported vibration
      }
      beginCardDrag(id, pointerId, lastX, lastY)
    }, TOUCH_HOLD_DRAG_MS)

    pendingHoldRef.current = {
      id,
      pointerId,
      startX,
      startY,
      lastX: startX,
      lastY: startY,
      timerId,
      cleanup,
    }
  }

  const startCornerResize = (
    e: React.PointerEvent<HTMLElement>,
    id: HomeWidgetId,
    initialSize: HomeWidgetSize
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (activeDragRef.current || pendingHoldRef.current || resizeRef.current) return
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore synthetic events
    }
    resizeRef.current = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      initialSize,
      previewSize: initialSize,
      moved: false,
    }
    setResizeState({
      id,
      pointerId: e.pointerId,
      initialSize,
      previewSize: initialSize,
    })
  }

  const moveCornerResize = (e: React.PointerEvent<HTMLElement>) => {
    const cur = resizeRef.current
    if (!cur || cur.pointerId !== e.pointerId) return
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      cancelCornerResize(e)
      return
    }
    const dx = e.clientX - cur.startX
    const dy = e.clientY - cur.startY
    const moved = cur.moved || Math.hypot(dx, dy) >= 10
    const gridW = gridRef.current?.getBoundingClientRect().width ?? 360
    const threshold = Math.max(24, Math.min(44, gridW * 0.1))
    // Support expanding right-column half cards by dragging inward (left) as well as left-column cards right
    const previewSize: HomeWidgetSize =
      cur.initialSize === 'half'
        ? Math.abs(dx) >= threshold
          ? 'full'
          : 'half'
        : dx <= -threshold
          ? 'half'
          : 'full'

    const sizeChanged = previewSize !== cur.previewSize
    cur.moved = moved
    cur.previewSize = previewSize

    // Only trigger React state + FLIP when previewSize actually flips (0 60/120Hz re-render storm!)
    if (sizeChanged) {
      pendingFlipRef.current = { before: captureAllCardRects() }
      try {
        navigator.vibrate?.(10)
      } catch {
        // ignore
      }
      setResizeState({
        id: cur.id,
        pointerId: cur.pointerId,
        initialSize: cur.initialSize,
        previewSize,
      })
    }
  }

  const cancelCornerResize = (e: React.PointerEvent<HTMLElement>) => {
    const cur = resizeRef.current
    if (!cur || cur.pointerId !== e.pointerId) return
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
    pendingFlipRef.current = null
    resizeRef.current = null
    setResizeState(null)
  }

  const endCornerResize = (e: React.PointerEvent<HTMLElement>) => {
    const cur = resizeRef.current
    if (!cur || cur.pointerId !== e.pointerId) return
    const { id, moved, initialSize, previewSize } = cur
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
    resizeRef.current = null
    setResizeState(null)
    if (!moved) {
      pendingFlipRef.current = { before: captureAllCardRects() }
      onChangeHomeLayout((prev) => toggleWidgetSize(prev, id))
    } else if (previewSize !== initialSize) {
      // Sibling FLIP already played on threshold crossing in moveCornerResize
      pendingFlipRef.current = null
      onChangeHomeLayout((prev) => setWidgetSize(prev, id, previewSize))
    } else {
      pendingFlipRef.current = null
    }
  }

  const toggleEditMode = (nextEditing: boolean) => {
    finishCardDrag(false)
    if (!nextEditing) {
      flushPendingHides()
    } else {
      clearHideTimers()
    }
    resizeRef.current = null
    setResizeState(null)
    // Capture FLIP BEFORE toggling editing so wide-viewport embedThroughputInHero glides smoothly
    pendingFlipRef.current = { before: captureAllCardRects() }
    setEditing(nextEditing)
  }

  const handleResetLayout = () => {
    finishCardDrag(false)
    clearHideTimers()
    resizeRef.current = null
    setResizeState(null)
    pendingFlipRef.current = { before: captureAllCardRects() }
    onResetHomeLayout()
  }

  const handleHideWidget = (id: HomeWidgetId) => {
    if (
      visibleWidgets.length - hidingWidgetsRef.current.size <= 1 ||
      hidingWidgetsRef.current.has(id)
    ) {
      return
    }
    finishCardDrag(false)
    const el = cardRefs.current.get(id)
    if (!el || isReducedMotion() || typeof el.animate !== 'function') {
      pendingFlipRef.current = { before: captureAllCardRects() }
      onChangeHomeLayout((prev) => setWidgetVisible(prev, id, false))
      return
    }
    const gen = editSessionGenRef.current
    hidingWidgetsRef.current.add(id)
    let committed = false
    const commitHide = () => {
      if (committed) return
      committed = true
      const pendingTimer = hideTimersRef.current.get(id)
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer)
        hideTimersRef.current.delete(id)
      }
      const pendingAnim = hideAnimsRef.current.get(id)
      if (pendingAnim) {
        cancelAnimationSafe(pendingAnim)
        hideAnimsRef.current.delete(id)
      }
      hidingWidgetsRef.current.delete(id)
      if (!mountedRef.current || !editingRef.current || gen !== editSessionGenRef.current) return
      const drag = activeDragRef.current
      pendingFlipRef.current = drag
        ? { before: captureAllCardRects(drag.id, drag.dx, drag.dy), draggedId: drag.id }
        : { before: captureAllCardRects() }
      onChangeHomeLayout((prev) => setWidgetVisible(prev, id, false))
    }
    const anim = el.animate(
      [
        { opacity: 1, transform: 'scale(1)' },
        { opacity: 0, transform: 'scale(0.94)' },
      ],
      {
        duration: HIDE_EXIT_MS,
        easing: 'cubic-bezier(0.4, 0, 1, 1)',
        fill: 'forwards',
      }
    )
    hideAnimsRef.current.set(id, anim)
    anim.onfinish = commitHide
    const safetyTimer = window.setTimeout(commitHide, HIDE_EXIT_MS + 60)
    hideTimersRef.current.set(id, safetyTimer)
  }

  const handleRestoreWidget = (id: HomeWidgetId) => {
    const now = Date.now()
    if (now < restoreCooldownUntilRef.current) return
    restoreCooldownUntilRef.current = now + RESTORE_COOLDOWN_MS
    setRestoreCoolingDown(true)
    if (restoreCooldownTimerRef.current !== null) {
      window.clearTimeout(restoreCooldownTimerRef.current)
    }
    restoreCooldownTimerRef.current = window.setTimeout(() => {
      restoreCooldownTimerRef.current = null
      setRestoreCoolingDown(false)
    }, RESTORE_COOLDOWN_MS)

    const drag = activeDragRef.current
    pendingFlipRef.current = drag
      ? { before: captureAllCardRects(drag.id, drag.dx, drag.dy), draggedId: drag.id }
      : { before: captureAllCardRects() }
    pendingScrollWidgetRef.current = id
    onChangeHomeLayout((prev) => setWidgetVisible(prev, id, true))
  }

  // 0px-growth floating corner badges (top-left frosted drag grip + top-right circular × hide button)
  const renderEditOverlays = (widget: HomeWidgetConfig): ReactNode => {
    if (!editing) return null
    const canHide = visibleWidgets.length > 1
    const isDraggingThis = draggingId === widget.id

    return (
      <>
        <button
          type="button"
          data-edit-control=""
          data-drag-grip={widget.id}
          aria-label={`${t('overview.dragHandle')}: ${widgetLabel(widget.id)}`}
          onPointerDown={(e) => startCardDrag(e, widget.id)}
          onPointerCancel={(e) => {
            if (
              activeDragRef.current?.pointerId === e.pointerId ||
              pendingHoldRef.current?.pointerId === e.pointerId
            ) {
              finishCardDrag(false)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
              e.preventDefault()
              pendingFlipRef.current = { before: captureAllCardRects() }
              onChangeHomeLayout((prev) => moveVisibleWidget(prev, widget.id, -1))
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
              e.preventDefault()
              pendingFlipRef.current = { before: captureAllCardRects() }
              onChangeHomeLayout((prev) => moveVisibleWidget(prev, widget.id, 1))
            }
          }}
          className={`prisme-edit-badge-in lg-press pointer-events-auto absolute -top-4 left-2 z-20 inline-flex min-h-[40px] min-w-[40px] touch-none items-center justify-center rounded-full p-1 select-none ${
            isDraggingThis ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <span
            className={`inline-flex size-7 items-center justify-center rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] shadow-md backdrop-blur-md transition-colors ${
              isDraggingThis ? 'border-[var(--prisme-accent)] scale-105' : 'hover:border-[var(--prisme-accent)]'
            }`}
          >
            <GripHorizontal className="size-3.5 shrink-0" style={{ color: accentHex }} />
          </span>
        </button>

        <button
          type="button"
          data-edit-control=""
          data-hide-widget={widget.id}
          disabled={!canHide}
          aria-label={`${t('overview.hideCard')} ${widgetLabel(widget.id)}`}
          onClick={() => handleHideWidget(widget.id)}
          className="prisme-edit-badge-in pointer-events-auto absolute -top-4 right-2 z-20 inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center rounded-full p-1 disabled:cursor-not-allowed disabled:opacity-35"
        >
          <span className="inline-flex size-7 items-center justify-center rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] text-[var(--prisme-ink)] shadow-md backdrop-blur-md transition-colors hover:border-rose-500/50 hover:text-rose-600 dark:hover:text-rose-300">
            <X className="size-3.5" />
          </span>
        </button>
      </>
    )
  }

  const renderCornerResizeHandle = (widget: HomeWidgetConfig): ReactNode => {
    if (!editing) return null
    const resizingThis = resizeState?.id === widget.id
    const shownSize = resizingThis ? resizeState.previewSize : widget.size
    const sizeBadge = shownSize === 'half' ? '1/2' : '2/2'

    return (
      <button
        type="button"
        data-edit-control=""
        data-resize-corner={widget.id}
        data-resize-preview={shownSize}
        aria-label={`${t('overview.resizeHandle')}: ${widgetLabel(widget.id)} (${sizeBadge})`}
        onPointerDown={(e) => startCornerResize(e, widget.id, widget.size)}
        onPointerMove={moveCornerResize}
        onPointerUp={endCornerResize}
        onPointerCancel={cancelCornerResize}
        onLostPointerCapture={cancelCornerResize}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            pendingFlipRef.current = { before: captureAllCardRects() }
            onChangeHomeLayout((prev) => toggleWidgetSize(prev, widget.id))
          }
        }}
        className="prisme-edit-badge-in pointer-events-auto absolute -bottom-2.5 right-2 z-20 inline-flex min-h-[44px] min-w-[44px] touch-none cursor-nwse-resize items-end justify-end rounded-br-[18px] p-1.5 select-none"
      >
        <span
          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold shadow-sm backdrop-blur-md transition-transform"
          style={{
            borderColor: accentHex,
            backgroundColor: resizingThis ? accentHex : 'var(--prisme-bg-elevated)',
            color: resizingThis ? '#ffffff' : accentHex,
            transform: resizingThis ? 'scale(1.08)' : undefined,
          }}
        >
          <span>{sizeBadge}</span>
          <svg
            viewBox="0 0 12 12"
            width="10"
            height="10"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M10 3v7H3" />
          </svg>
        </span>
      </button>
    )
  }

  const wrapEditableBody = (
    id: HomeWidgetId,
    bodyClass: string,
    children: ReactNode
  ): ReactNode => (
    <div
      data-widget-body-guard={id}
      inert={editing}
      onClickCapture={
        editing
          ? (e) => {
              e.preventDefault()
              e.stopPropagation()
            }
          : undefined
      }
      className={editing ? `pointer-events-none opacity-70 select-none ${bodyClass}` : 'contents'}
    >
      {children}
    </div>
  )

  const renderWidgetBody = (widget: HomeWidgetConfig, promotedAtWide = false): ReactNode => {
    const effectiveSize: HomeWidgetSize =
      resizeState?.id === widget.id ? resizeState.previewSize : widget.size
    const isHalf = effectiveSize === 'half'
    const isDraggingThis = draggingId === widget.id
    const isResizingThis = resizeState?.id === widget.id
    const editOutline = editing
      ? {
          borderColor: accentHex,
          borderStyle: isDraggingThis || isResizingThis ? ('solid' as const) : ('dashed' as const),
          boxShadow: isDraggingThis
            ? `var(--lg-e3), 0 0 0 2px color-mix(in srgb, ${accentHex} 55%, transparent)`
            : undefined,
        }
      : undefined

    if (widget.id === 'vpn') {
      const compactActionLabel = isConnected
        ? t('vpn.disconnect').replace(/\s*VPN\s*$/i, '').replace(/^VPN\s*を/i, '')
        : t('vpn.connect').replace(/\s*VPN\s*$/i, '').replace(/^VPN\s*に/i, '')

      const heroTitleText = needsProfile ? t('vpn.noProfile') : activeNodeName
      const showChainSubtitle = Boolean(
        !needsProfile && activeChainLabel && activeChainLabel !== heroTitleText
      )
      const hasHeroDelay =
        !needsProfile && typeof activeDelayMs === 'number' && activeDelayMs !== 0
      const heroDelayLabel =
        activeDelayMs === -1
          ? t('proxies.timeout')
          : typeof activeDelayMs === 'number' && activeDelayMs < 0
            ? t('proxies.error')
            : typeof activeDelayMs === 'number'
              ? `${activeDelayMs}ms`
              : ''
      const showFastestAlt = Boolean(
        fastestAltNode &&
          onSwitchNode &&
          !needsProfile &&
          (activeDelayMs === null ||
            activeDelayMs === undefined ||
            activeDelayMs < 0 ||
            activeDelayMs - fastestAltNode.delayMs >= 40)
      )

      return (
        <section
          style={{
            ...editOutline,
            backgroundImage: isDark
              ? `radial-gradient(95% 80% at 12% 0%, color-mix(in srgb, ${accentHex} 16%, transparent), transparent 64%), linear-gradient(135deg, var(--lg-sheen) 0%, transparent 32%, transparent 70%, color-mix(in srgb, var(--lg-sheen) 42%, transparent) 100%)`
              : `radial-gradient(95% 80% at 12% 0%, color-mix(in srgb, ${accentHex} 14%, transparent), transparent 64%), linear-gradient(135deg, var(--lg-sheen) 0%, transparent 32%, transparent 70%, color-mix(in srgb, var(--lg-sheen) 42%, transparent) 100%)`,
          }}
          className={`bento-panel relative flex h-full flex-col justify-between ${isHalf ? 'gap-2.5 rounded-[var(--r-panel)] p-3.5' : 'gap-4 rounded-[var(--r-panel)] p-5'}`}
        >
          {renderEditOverlays(widget)}

          {wrapEditableBody(
            widget.id,
            `flex flex-1 flex-col justify-between ${isHalf ? 'gap-2.5' : 'gap-4'}`,
            isHalf ? (
              <div className="flex min-w-0 flex-col gap-2.5">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      data-glass-skip=""
                      className={`inline-block size-2 shrink-0 rounded-full ${style.dot}`}
                    />
                    <span className={`truncate text-[11px] font-semibold uppercase ${style.tone}`}>
                      {t(`vpn.state.${vpn.state}` as MessageKey)}
                    </span>
                  </div>
                  <LiveUptimeText
                    connected={isConnected}
                    active={liveActive}
                    baseUptimeSec={vpn.uptimeSec}
                    syncedAtMs={effectiveSyncedAtMs}
                    className="shrink-0 text-[10px] text-[var(--prisme-ink-muted)]"
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <button
                    type="button"
                    data-overview-hero-exit=""
                    onClick={() => (needsProfile ? handleManageProfiles?.() : onOpenProxies?.())}
                    className="group flex min-w-0 cursor-pointer items-center justify-between gap-1 rounded-[var(--r-inset)] text-left transition-transform duration-150 active:scale-[0.97]"
                  >
                    <div className="min-w-0 flex-1">
                      <h1
                        title={heroTitleText}
                        className="truncate text-base leading-tight font-semibold tracking-tight"
                      >
                        {heroTitleText}
                      </h1>
                      {showChainSubtitle && (
                        <p
                          data-overview-chain=""
                          title={activeChainLabel}
                          className="mt-0.5 truncate font-mono text-[10px] text-[var(--prisme-ink-subtle)]"
                        >
                          {activeChainLabel}
                        </p>
                      )}
                    </div>
                    <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                  </button>
                  <div className="flex min-w-0 items-center">
                    {renderProfileSwitcherPill(true)}
                  </div>
                </div>

                {showFastestAlt && fastestAltNode && onSwitchNode && (
                  <button
                    type="button"
                    data-overview-fastest-alt=""
                    onClick={() => onSwitchNode(fastestAltNode.name)}
                    className="lg-press inline-flex min-h-[32px] max-w-full cursor-pointer items-center gap-1 self-start rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-700 transition-[transform,background-color] duration-150 hover:bg-emerald-500/18 active:scale-[0.97] dark:text-emerald-300"
                  >
                    <Zap className="size-3 shrink-0" />
                    <span className="truncate">
                      {t('overview.fasterSwitch')}: {fastestAltNode.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-85">
                      ({fastestAltNode.delayMs}ms)
                    </span>
                  </button>
                )}

                <div className="min-w-0 pt-0.5">
                  {needsProfile ? (
                    glassLive ? (
                      <GlassButton
                        size="sm"
                        material="tinted"
                        icon={<FolderPlus className="size-3.5" />}
                        iconPosition="start"
                        data-overview-add-profile-cta=""
                        title={t('overview.addProfileToStart')}
                        className="!h-[42px] !min-h-[42px] max-w-full !px-3.5 bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] [&>[data-glass-in]]:min-w-0"
                        onClick={() => onOpenProfiles?.()}
                      >
                        <span className="min-w-0 truncate">{t('overview.addProfileToStart')}</span>
                      </GlassButton>
                    ) : (
                      <button
                        type="button"
                        data-overview-add-profile-cta=""
                        title={t('overview.addProfileToStart')}
                        onClick={() => onOpenProfiles?.()}
                        className="lg-press inline-flex h-[42px] min-h-[42px] max-w-full cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[var(--prisme-primary-fill)] px-3.5 text-[13px] font-semibold text-[var(--prisme-on-primary)] shadow-sm transition-[transform,opacity] duration-150 active:scale-[0.97]"
                      >
                        <FolderPlus className="size-3.5 shrink-0" />
                        <span className="min-w-0 truncate">{t('overview.addProfileToStart')}</span>
                      </button>
                    )
                  ) : glassLive ? (
                    <GlassActionButton
                      size="md"
                      material={isBusy ? 'clear' : 'tinted'}
                      resetKey={vpn.state}
                      resetAfter={900}
                      disabled={isBusy}
                      icon={
                        isBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Power className="size-3.5" />
                        )
                      }
                      pendingLabel={isConnected ? t('vpn.stopping') : t('vpn.starting')}
                      successLabel={isConnected ? t('vpn.stopped') : t('vpn.connected')}
                      data-overview-vpn-cta={vpn.state}
                      className={`!pl-4 ${
                        isBusy
                          ? ''
                          : isConnected
                            ? 'bg-emerald-700 text-white dark:bg-emerald-500 dark:text-neutral-950'
                            : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                      }`}
                      onAction={onToggleVpn}
                    >
                      {vpn.state === 'STARTING'
                        ? t('vpn.starting')
                        : vpn.state === 'STOPPING'
                          ? t('vpn.stopping')
                          : compactActionLabel}
                    </GlassActionButton>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      data-overview-vpn-cta={vpn.state}
                      onClick={() => void onToggleVpn()}
                      className={`lg-press inline-flex h-10 min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-semibold transition-[transform,color,background-color,border-color,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 ${
                        isBusy
                          ? 'crystal-capsule'
                          : isConnected
                            ? 'bg-emerald-700 text-white shadow-sm dark:bg-emerald-500 dark:text-neutral-950'
                            : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] shadow-sm'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin" />
                      ) : (
                        <Power className="size-3.5 shrink-0" />
                      )}
                      <span>
                        {vpn.state === 'STARTING'
                          ? t('vpn.starting')
                          : vpn.state === 'STOPPING'
                            ? t('vpn.stopping')
                            : compactActionLabel}
                      </span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-1 pt-1">
                  {(['rule', 'global', 'direct'] as TunnelMode[]).map((mode) => {
                    const active = general.mode === mode
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={active}
                        onClick={() => void onChangeMode(mode)}
                        className="lg-press min-h-[36px] cursor-pointer truncate rounded-[var(--r-inset)] border px-1 text-[11px] font-semibold transition-[transform,color,background-color,border-color] duration-150 active:scale-[0.97]"
                        style={
                          active
                            ? {
                                borderColor: accentHex,
                                backgroundColor: 'var(--prisme-accent-soft)',
                                color: 'var(--prisme-accent-ink)',
                              }
                            : {
                                borderColor: 'var(--prisme-border)',
                                color: 'var(--prisme-ink-muted)',
                              }
                        }
                      >
                        {t(`vpn.mode.${mode}` as MessageKey)}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-[1.35fr_1fr] min-[720px]:items-stretch min-[720px]:gap-5">
                {/* Left Column: Status / Primary Exit Node h1 / Primary CTA / Quiet TUN Meta */}
                <div className="flex min-w-0 flex-col justify-center gap-5">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        data-glass-skip=""
                        className={`inline-block size-2.5 shrink-0 rounded-full ${style.dot}`}
                      />
                      <span className={`text-xs font-semibold tracking-wide uppercase ${style.tone}`}>
                        {t(`vpn.state.${vpn.state}` as MessageKey)}
                      </span>
                      <LiveUptimeText
                        connected={isConnected}
                        active={liveActive}
                        baseUptimeSec={vpn.uptimeSec}
                        syncedAtMs={effectiveSyncedAtMs}
                        prefix="·"
                        className="text-xs text-[var(--prisme-ink-muted)]"
                      />
                    </div>

                    <button
                      type="button"
                      data-overview-hero-exit=""
                      title={heroTitleText}
                      aria-label={needsProfile ? t('overview.addProfileToStart') : `${heroTitleText}${hasHeroDelay ? ` (${heroDelayLabel})` : ''}`}
                      onClick={() => (needsProfile ? handleManageProfiles?.() : onOpenProxies?.())}
                      className="group -mx-1.5 flex min-h-[44px] cursor-pointer items-center justify-between gap-2.5 rounded-[var(--r-inset)] px-1.5 py-1 text-left transition-[transform,background-color] duration-150 hover:bg-black/[0.03] active:scale-[0.97] dark:hover:bg-white/[0.05]"
                    >
                      <div className="min-w-0 flex-1">
                        <h1 className="truncate text-2xl leading-tight font-semibold tracking-tight text-[var(--prisme-ink)]">
                          {heroTitleText}
                        </h1>
                        {showChainSubtitle && (
                          <p
                            data-overview-chain=""
                            title={activeChainLabel}
                            className="mt-0.5 truncate font-mono text-[11px] text-[var(--prisme-ink-subtle)]"
                          >
                            {activeChainLabel}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {hasHeroDelay && typeof activeDelayMs === 'number' && (
                          <span
                            data-overview-node-delay=""
                            className={`text-xs font-semibold tabular-nums ${getDelayTextClass(activeDelayMs)}`}
                          >
                            {heroDelayLabel}
                          </span>
                        )}
                        <ChevronRight className="size-4 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {renderProfileSwitcherPill(false)}
                      {vpn.error && (
                        <span className="min-w-0 truncate text-xs text-rose-600 dark:text-rose-400">
                          {vpn.error}
                        </span>
                      )}
                    </div>

                    {showFastestAlt && fastestAltNode && onSwitchNode && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          data-overview-fastest-alt=""
                          onClick={() => onSwitchNode(fastestAltNode.name)}
                          className="lg-press inline-flex min-h-[34px] max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-700 transition-[transform,background-color] duration-150 hover:bg-emerald-500/18 active:scale-[0.97] dark:text-emerald-300"
                        >
                          <Zap className="size-3.5 shrink-0" />
                          <span className="truncate">
                            {t('overview.fasterSwitch')}: {fastestAltNode.name}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums opacity-85">
                            ({fastestAltNode.delayMs}ms)
                          </span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                    {needsProfile ? (
                      glassLive ? (
                        <GlassActionButton
                          size="lg"
                          material="tinted"
                          resetAfter={900}
                          icon={<FolderPlus className="size-4" />}
                          data-overview-add-profile-cta=""
                          className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                          onAction={() => onOpenProfiles?.()}
                        >
                          {t('overview.addProfileToStart')}
                        </GlassActionButton>
                      ) : (
                        <button
                          type="button"
                          data-overview-add-profile-cta=""
                          onClick={() => onOpenProfiles?.()}
                          className="lg-press inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--prisme-primary-fill)] px-5 text-[15px] font-semibold text-[var(--prisme-on-primary)] shadow-sm transition-[transform,opacity] duration-150 active:scale-[0.97]"
                        >
                          <FolderPlus className="size-4 shrink-0" />
                          <span>{t('overview.addProfileToStart')}</span>
                        </button>
                      )
                    ) : glassLive ? (
                      <GlassActionButton
                        size="lg"
                        material={isBusy ? 'clear' : 'tinted'}
                        resetKey={vpn.state}
                        resetAfter={900}
                        disabled={isBusy}
                        icon={
                          isBusy ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <Power className="size-4" />
                          )
                        }
                        pendingLabel={isConnected ? t('vpn.stopping') : t('vpn.starting')}
                        successLabel={isConnected ? t('vpn.stopped') : t('vpn.connected')}
                        data-overview-vpn-cta={vpn.state}
                        className={
                          isBusy
                            ? ''
                            : isConnected
                              ? 'bg-emerald-700 text-white dark:bg-emerald-500 dark:text-neutral-950'
                              : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                        }
                        onAction={onToggleVpn}
                      >
                        {vpn.state === 'STARTING'
                          ? t('vpn.starting')
                          : vpn.state === 'STOPPING'
                            ? t('vpn.stopping')
                            : isConnected
                              ? t('vpn.disconnect')
                              : t('vpn.connect')}
                      </GlassActionButton>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        data-overview-vpn-cta={vpn.state}
                        onClick={() => void onToggleVpn()}
                        className={`lg-press inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold transition-[transform,color,background-color,border-color,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 ${
                          isBusy
                            ? 'crystal-capsule'
                            : isConnected
                              ? 'bg-emerald-700 text-white shadow-sm dark:bg-emerald-500 dark:text-neutral-950'
                              : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] shadow-sm'
                        }`}
                      >
                        {isBusy ? (
                          <Loader2 className="size-4 shrink-0 animate-spin" />
                        ) : (
                          <Power className="size-4 shrink-0" />
                        )}
                        <span>
                          {vpn.state === 'STARTING'
                            ? t('vpn.starting')
                            : vpn.state === 'STOPPING'
                              ? t('vpn.stopping')
                              : isConnected
                                ? t('vpn.disconnect')
                                : t('vpn.connect')}
                        </span>
                      </button>
                    )}

                    <div className="flex items-center gap-1.5 text-xs text-[var(--prisme-ink-subtle)]">
                      <Shield className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      <span>
                        TUN{' '}
                        <span className="font-mono font-medium text-[var(--prisme-ink-muted)]">
                          {tunMtu}
                        </span>{' '}
                        MTU
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right Column: Full-Width Routing GlassTabs + Unfolded Live Speed Sparkline */}
                <div className="flex min-w-0 flex-col gap-3 border-t border-[var(--prisme-border)] pt-3.5 min-[720px]:border-t-0 min-[720px]:border-l min-[720px]:pt-0 min-[720px]:pl-5">
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-medium text-[var(--prisme-ink-muted)]">
                      {t('vpn.routingMode')}
                    </span>
                    <div className="w-full">
                      {staticGlassLive ? (
                        <GlassTabs<TunnelMode>
                          aria-label={t('vpn.routingMode')}
                          size="lg"
                          highlightClassName={GLASS_TAB_HIGHLIGHT}
                          className="flex w-full [&>button]:min-w-0 [&>button]:flex-1 [&>button]:px-2.5 sm:[&>button]:px-4 [&>[role='radio']]:min-w-0 [&>[role='radio']]:flex-1"
                          value={general.mode}
                          onValueChange={(next) => {
                            if (next) void onChangeMode(next)
                          }}
                          options={[
                            { value: 'rule', label: t('vpn.mode.rule') },
                            { value: 'global', label: t('vpn.mode.global') },
                            { value: 'direct', label: t('vpn.mode.direct') },
                          ]}
                        />
                      ) : (
                        <div
                          role="radiogroup"
                          aria-label={t('vpn.routingMode')}
                          className="relative isolate flex w-full items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
                        >
                          {(['rule', 'global', 'direct'] as TunnelMode[]).map((mode) => {
                            const selected = general.mode === mode
                            return (
                              <button
                                key={mode}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => void onChangeMode(mode)}
                                className={`relative inline-flex h-10 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-full px-2.5 text-sm font-semibold whitespace-nowrap transition-[transform,color,background-color,box-shadow] duration-200 select-none active:scale-[0.97] sm:px-4 ${
                                  selected
                                    ? `${GLASS_TAB_HIGHLIGHT} text-neutral-900 dark:text-white`
                                    : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white'
                                }`}
                              >
                                {t(`vpn.mode.${mode}` as MessageKey)}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {embedThroughputInHero && (
                    <div className="hidden border-t border-[var(--prisme-border)] pt-3 min-[720px]:block">
                      <LiveThroughputSlot
                        accentHex={accentHex}
                        compact
                        embedded
                        active={liveActive && isWideViewport}
                        fallbackTraffic={traffic}
                        fallbackHistory={trafficHistory}
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          )}

          {renderCornerResizeHandle(widget)}
        </section>
      )
    }

    if (widget.id === 'throughput') {
      return (
        <section
          style={editOutline}
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'p-3.5' : 'p-5'}`}
        >
          {renderEditOverlays(widget)}
          {wrapEditableBody(
            widget.id,
            'flex flex-1 flex-col justify-between',
            <LiveThroughputSlot
              accentHex={accentHex}
              compact={isHalf}
              embedded
              active={liveActive && (!embedThroughputInHero || !isWideViewport)}
              fallbackTraffic={traffic}
              fallbackHistory={trafficHistory}
            />
          )}
          {renderCornerResizeHandle(widget)}
        </section>
      )
    }

    if (widget.id === 'probe') {
      const busyProbe = probingIp || probingServices
      return (
        <section
          style={editOutline}
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'gap-2 p-3.5' : 'gap-4 p-5'}`}
        >
          {renderEditOverlays(widget)}

          {wrapEditableBody(
            widget.id,
            `flex flex-1 flex-col justify-between ${isHalf ? 'gap-2' : 'gap-4'}`,
            isHalf ? (
              <div
                className={`flex h-full flex-col justify-between gap-2 ${
                  promotedAtWide
                    ? 'min-[720px]:flex-row min-[720px]:items-center min-[720px]:gap-4'
                    : ''
                }`}
              >
                <button
                  type="button"
                  data-probe-detail-trigger=""
                  aria-label={t('overview.probeDetailOpen')}
                  onClick={() => {
                    if (!editing) setProbeDialogOpen(true)
                  }}
                  className={`group flex flex-1 cursor-pointer flex-col justify-between gap-2 rounded-[var(--r-inset)] text-left transition-transform duration-150 active:scale-[0.97] outline-none focus-visible:ring-2 focus-visible:ring-[var(--prisme-accent)] ${
                    promotedAtWide
                      ? 'min-[720px]:flex-row min-[720px]:items-center min-[720px]:gap-3.5'
                      : ''
                  }`}
                >
                  <div
                    className={`flex items-center justify-between gap-1 ${
                      promotedAtWide ? 'min-[720px]:flex-col min-[720px]:items-start min-[720px]:gap-1' : ''
                    }`}
                  >
                    <h2 className="truncate text-xs font-semibold tracking-tight">
                      {promotedAtWide ? (
                        <>
                          <span className="min-[720px]:hidden">{t('overview.widget.probeShort')}</span>
                          <span className="hidden min-[720px]:inline">{t('overview.widget.probe')}</span>
                        </>
                      ) : (
                        t('overview.widget.probeShort')
                      )}
                    </h2>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-[var(--prisme-accent-ink)] transition-transform group-hover:translate-x-0.5">
                      <span>{t('overview.detailsHint')}</span>
                      <ChevronRight className="size-3.5 shrink-0" />
                    </span>
                  </div>

                  <div
                    className={`bento-subpanel flex flex-col gap-0.5 rounded-[var(--r-inset)] px-2.5 py-2 transition-colors group-hover:border-[var(--prisme-border-strong)] ${
                      promotedAtWide ? 'min-[720px]:min-w-0 min-[720px]:flex-1' : ''
                    }`}
                  >
                    <p className="truncate font-mono text-xs font-semibold">
                      {ipSummary ? ipSummary.ip : '—'}
                    </p>
                    <p className="truncate text-[10px] text-[var(--prisme-ink-muted)]">
                      {ipSummary?.cc || ipSummary?.org
                        ? [ipSummary.cc, ipSummary.org].filter(Boolean).join(' · ')
                        : t('overview.outboundIp')}
                    </p>
                    {typeof ipSummary?.delayMs === 'number' && (
                      <p
                        data-probe-cold-latency=""
                        className="truncate text-[10px] tabular-nums text-[var(--prisme-ink-subtle)]"
                      >
                        {t('overview.coldProbeLabel')} · {ipSummary.delayMs}ms
                      </p>
                    )}
                  </div>

                  <div className={`flex items-center gap-1 text-[11px] ${promotedAtWide ? 'min-[720px]:shrink-0' : ''}`}>
                    {probedCount > 0 ? (
                      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="size-3.5 shrink-0" />
                        <span className="truncate tabular-nums">
                          {unlockedCount}/{displayServices.length} {t('overview.unlockedShort')}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[var(--prisme-ink-muted)]">
                        <Globe className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                        <span className="truncate">{t('common.notProbed')}</span>
                      </span>
                    )}
                  </div>
                </button>

                {glassLive ? (
                  <GlassButton
                    size="sm"
                    material="clear"
                    data-probe-run-btn=""
                    disabled={busyProbe}
                    icon={<RefreshCw className={`size-3.5 shrink-0 ${busyProbe ? 'animate-spin' : ''}`} />}
                    iconPosition="start"
                    onClick={() => {
                      if (onQuickProbe) {
                        void onQuickProbe()
                      } else {
                        void onProbeOutboundIp()
                        void onProbeServices()
                      }
                    }}
                    className={`!h-11 !px-2.5 text-xs font-medium ${
                      promotedAtWide
                        ? 'w-full min-[720px]:w-auto min-[720px]:min-w-[140px] min-[720px]:shrink-0 min-[720px]:!px-5'
                        : 'w-full'
                    }`}
                  >
                    {busyProbe ? t('overview.checking') : t('stage.probe')}
                  </GlassButton>
                ) : (
                  <button
                    type="button"
                    data-probe-run-btn=""
                    disabled={busyProbe}
                    onClick={() => {
                      if (onQuickProbe) {
                        void onQuickProbe()
                      } else {
                        void onProbeOutboundIp()
                        void onProbeServices()
                      }
                    }}
                    className={`crystal-capsule lg-press inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 ${
                      promotedAtWide
                        ? 'min-[720px]:w-auto min-[720px]:min-w-[140px] min-[720px]:shrink-0 min-[720px]:px-5'
                        : ''
                    }`}
                  >
                    <RefreshCw className={`size-3.5 shrink-0 ${busyProbe ? 'animate-spin' : ''}`} />
                    <span className="truncate">
                      {busyProbe ? t('overview.checking') : t('stage.probe')}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-2.5 min-[520px]:flex-row min-[520px]:items-start min-[520px]:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold tracking-tight">
                        {t('overview.probeCardTitle')}
                      </h2>
                      <button
                        type="button"
                        data-probe-detail-trigger=""
                        aria-label={t('overview.probeDetailOpen')}
                        onClick={() => {
                          if (!editing) setProbeDialogOpen(true)
                        }}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-[var(--prisme-border)] px-2 py-0.5 text-[11px] font-medium text-[var(--prisme-accent-ink)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                      >
                        <span>{t('overview.detailsHint')}</span>
                        <ChevronRight className="size-3 shrink-0" />
                      </button>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {glassLive ? (
                      <GlassButtonGroup
                        material="clear"
                        size="md"
                        aria-label={t('overview.probeCardTitle')}
                        className="!p-0.5 max-w-full"
                      >
                        <GlassButtonGroupItem
                          data-probe-check-ip=""
                          disabled={probingIp}
                          className="!h-10 !px-3 text-xs font-medium"
                          onClick={() => void onProbeOutboundIp()}
                        >
                          {probingIp ? t('overview.checking') : t('overview.checkIp')}
                        </GlassButtonGroupItem>
                        <GlassButtonGroupSeparator />
                        <GlassButtonGroupItem
                          data-probe-all-services=""
                          disabled={probingServices}
                          className="!h-10 !gap-1.5 !px-3 text-xs font-medium"
                          onClick={() => void onProbeServices()}
                        >
                          <RefreshCw className={probingServices ? 'size-3.5 animate-spin' : 'size-3.5'} />
                          {probingServices ? t('overview.checking') : t('stage.probeAll')}
                        </GlassButtonGroupItem>
                      </GlassButtonGroup>
                    ) : (
                      <>
                        <GlassPillButton
                          size="md"
                          data-probe-check-ip=""
                          disabled={probingIp}
                          onClick={() => void onProbeOutboundIp()}
                        >
                          {probingIp ? t('overview.checking') : t('overview.checkIp')}
                        </GlassPillButton>
                        <GlassPillButton
                          size="md"
                          data-probe-all-services=""
                          icon={<RefreshCw className={probingServices ? 'size-4 animate-spin' : 'size-4'} />}
                          disabled={probingServices}
                          onClick={() => void onProbeServices()}
                        >
                          {probingServices ? t('overview.checking') : t('stage.probeAll')}
                        </GlassPillButton>
                      </>
                    )}
                  </div>
                </div>

                <div className="bento-subpanel flex items-center justify-between gap-3 rounded-[var(--r-tile)] px-3.5 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className="grid size-9 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)]"
                      style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                    >
                      <Globe2 className="size-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[var(--prisme-ink-muted)]">
                        {t('overview.outboundIp')}
                      </p>
                      <p className="truncate font-mono text-sm font-semibold">
                        {ipSummary ? ipSummary.ip : '—'}
                      </p>
                    </div>
                  </div>
                  {ipSummary?.meta && (
                    <span
                      data-probe-cold-latency=""
                      className="max-w-[52%] truncate text-[11px] tabular-nums text-[var(--prisme-ink-subtle)]"
                    >
                      {[ipSummary.cc, ipSummary.org].filter(Boolean).join(' · ')}
                      {typeof ipSummary.delayMs === 'number'
                        ? `${ipSummary.cc || ipSummary.org ? ' · ' : ''}${t('overview.coldProbeLabel')} ${ipSummary.delayMs}ms`
                        : ''}
                    </span>
                  )}
                </div>

                <div className="grid max-h-60 grid-cols-2 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-3">
                  {displayServices.map((item) => {
                    const ok = item.probed && item.status === 'available'
                    const pending = !item.probed
                    return (
                      <div
                        key={item.name}
                        className="bento-subpanel flex items-center justify-between gap-2 rounded-[var(--r-tile)] px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {pending ? (
                            <Globe className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                          ) : ok ? (
                            <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <XCircle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium">{formatServiceName(item.name)}</p>
                            <p className="truncate text-[11px] text-[var(--prisme-ink-muted)]">
                              {pending
                                ? t('common.notProbed')
                                : `${item.region ? `${item.region} · ` : ''}${formatProbeStatusLabel(item.status, t)}`}
                            </p>
                          </div>
                        </div>
                        {typeof item.delay === 'number' && item.delay > 0 ? (
                          <span className="shrink-0 text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
                            {item.delay}ms
                          </span>
                        ) : (
                          <Globe className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                        )}
                      </div>
                    )
                  })}
                </div>
              </>
            )
          )}

          {renderCornerResizeHandle(widget)}
        </section>
      )
    }

    if (widget.id === 'companion') {
      return (
        <section
          style={editOutline}
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'p-3.5' : 'px-4 py-3.5'}`}
        >
          {renderEditOverlays(widget)}
          {wrapEditableBody(
            widget.id,
            'flex flex-1 flex-col justify-between',
            hasPackVisual ? (
              suspendLive2d ? (
                <div
                  data-companion-live2d-suspended=""
                  aria-hidden="true"
                  className={
                    isHalf
                      ? 'h-[196px] w-full rounded-[var(--r-tile)]'
                      : 'h-[260px] w-full rounded-[var(--r-tile)]'
                  }
                />
              ) : (
                <LiveCompanionStageSlot
                  isActive={liveActive}
                  glassLive={glassLive}
                  fallbackTraffic={traffic}
                  activePack={activePack}
                  vpnState={vpn.state}
                  accentHex={accentHex}
                  isDark={isDark}
                  reducedEffects={prefs.reducedEffects}
                  mode={general.mode}
                  selectableGroupNow={selectableGroupNow}
                  activeDelayMs={activeDelayMs}
                  activeNodeName={activeNodeName}
                  favoriteNodes={favoriteNodes}
                  fastestAltNode={fastestAltNode}
                  aiEnabled={aiEnabled}
                  compact={isHalf}
                  embedded
                  onOpenStudio={onOpenStudio}
                  onToggleVpn={onToggleVpn}
                  onQuickProbe={() => {
                    if (onQuickProbe) {
                      onQuickProbe()
                    } else {
                      onProbeOutboundIp()
                      onProbeServices()
                    }
                  }}
                  onReleaseMemory={onReleaseMemory}
                  onSwitchNode={onSwitchNode}
                  onOpenAiChat={onOpenAiChat}
                  onEnableLocalCompanion={onEnableLocalCompanion}
                />
              )
            ) : (
              <div
                className={`flex gap-2.5 ${
                  isHalf
                    ? 'flex-col justify-between'
                    : 'flex-wrap items-center justify-between'
                }`}
              >
                <div
                  className={`flex min-w-0 flex-1 items-center gap-2.5 ${
                    isHalf ? '' : 'min-w-[180px]'
                  }`}
                >
                  <div
                    className="grid size-9 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)]"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                  >
                    <Compass className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-xs font-semibold tracking-tight text-[var(--prisme-ink)]">
                      {t('overview.widget.companion')}
                    </h2>
                  </div>
                </div>

                <div className={`flex shrink-0 flex-wrap items-center gap-1.5 ${isHalf ? 'w-full' : 'ml-auto'}`}>
                  {aiEnabled && onOpenAiChat ? (
                    glassLive ? (
                      <GlassButton
                        size="sm"
                        material="clear"
                        data-companion-ai-btn=""
                        aria-label={t('companion.aiOpen')}
                        icon={<Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />}
                        iconPosition="start"
                        onClick={onOpenAiChat}
                        style={{
                          borderColor: 'color-mix(in srgb, var(--prisme-accent) 48%, transparent)',
                        }}
                        className="!h-11 !min-h-[44px] !px-3.5 border text-xs font-semibold [&>[data-glass-in]]:min-w-0"
                      >
                        <span className="min-w-0 truncate">{isHalf ? 'AI' : t('nav.companion.short')}</span>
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
                      >
                        {isHalf ? 'AI' : t('nav.companion.short')}
                      </GlassPillButton>
                    )
                  ) : !aiEnabled && onEnableLocalCompanion ? (
                    glassLive ? (
                      <GlassButton
                        size="sm"
                        material="clear"
                        data-companion-enable-local-btn=""
                        icon={<Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />}
                        iconPosition="start"
                        onClick={onEnableLocalCompanion}
                        style={{
                          borderColor: 'color-mix(in srgb, var(--prisme-accent) 48%, transparent)',
                        }}
                        className="!h-11 !min-h-[44px] max-w-full !px-3.5 border text-xs font-semibold [&>[data-glass-in]]:min-w-0"
                      >
                        <span className="min-w-0 truncate">{t('companion.enableLocalCta')}</span>
                      </GlassButton>
                    ) : (
                      <GlassPillButton
                        size="sm"
                        tone="accent"
                        accentHex={accentHex}
                        data-companion-enable-local-btn=""
                        icon={<Sparkles className="size-3.5 shrink-0" />}
                        onClick={onEnableLocalCompanion}
                        className="max-w-full [&>span:last-child]:truncate"
                      >
                        {t('companion.enableLocalCta')}
                      </GlassPillButton>
                    )
                  ) : null}

                  {glassLive ? (
                    <GlassButton
                      size="sm"
                      material="clear"
                      icon={<ChevronRight className="size-3.5 shrink-0 opacity-70" />}
                      iconPosition="end"
                      onClick={onOpenStudio}
                      className={`!h-11 !min-h-[44px] !px-3.5 text-xs font-medium [&>[data-glass-in]]:min-w-0 ${
                        isHalf ? 'flex-1' : ''
                      }`}
                    >
                      <span className="min-w-0 truncate">{t('stage.openStudio')}</span>
                    </GlassButton>
                  ) : (
                    <GlassPillButton
                      size="sm"
                      onClick={onOpenStudio}
                      className={isHalf ? 'flex-1' : ''}
                    >
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <span className="min-w-0 truncate">{t('stage.openStudio')}</span>
                        <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                      </span>
                    </GlassPillButton>
                  )}
                </div>
              </div>
            )
          )}
          {renderCornerResizeHandle(widget)}
        </section>
      )
    }

    return (
      <section
        style={editOutline}
        className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'gap-2.5 p-3.5' : 'gap-3.5 p-5'}`}
      >
        {renderEditOverlays(widget)}

        {wrapEditableBody(
          widget.id,
          `flex flex-1 flex-col justify-between ${isHalf ? 'gap-2.5' : 'gap-3.5'}`,
          isHalf ? (
            <div className="flex h-full flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-1.5">
                <h2 className="truncate text-xs font-semibold tracking-tight">
                  {t('overview.widget.telemetry')}
                </h2>
                {glassLive ? (
                  <GlassButton
                    size="sm"
                    material="clear"
                    data-overview-trim-mem-half=""
                    aria-label={t('overview.trimPool')}
                    disabled={releasingMem}
                    onClick={() => void handleSafeReleaseMemory()}
                    className="!size-10 !p-0 [&_svg]:!size-4 relative before:absolute before:-inset-0.5 before:content-['']"
                  >
                    {releasingMem ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <MemoryStick className="size-4" />
                    )}
                  </GlassButton>
                ) : (
                  <button
                    type="button"
                    data-overview-trim-mem-half=""
                    aria-label={t('overview.trimPool')}
                    disabled={releasingMem}
                    onClick={() => void handleSafeReleaseMemory()}
                    className="crystal-capsule lg-press relative inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 before:absolute before:-inset-0.5 before:content-['']"
                  >
                    {releasingMem ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <MemoryStick className="size-4" />
                    )}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <div className="bento-subpanel rounded-[var(--r-inset)] p-2">
                  <p className="truncate text-[10px] text-[var(--prisme-ink-muted)]">
                    {processMem?.multiProcess ? ':vpn' : 'RSS'}
                  </p>
                  <p className="mt-0.5 truncate text-xs font-semibold tabular-nums">
                    {formatBytes(vpnPssBytes)}
                  </p>
                </div>
                <button
                  type="button"
                  data-telemetry-open-flows=""
                  onClick={() => onOpenNetworkInspector?.('connections')}
                  className="bento-subpanel group flex w-full min-w-0 cursor-pointer flex-col items-start rounded-[var(--r-inset)] p-2 text-left transition-[transform,border-color,background-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:bg-black/[0.025] active:scale-[0.97] dark:hover:bg-white/[0.04]"
                >
                  <span className="flex w-full items-center justify-between gap-0.5 text-[10px] text-[var(--prisme-ink-muted)]">
                    <span className="truncate">{t('overview.activeFlows')}</span>
                    <ChevronRight className="size-3 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                  </span>
                  <span className="mt-0.5 block w-full truncate text-xs font-semibold tabular-nums">
                    {openConns}
                  </span>
                </button>
                <button
                  type="button"
                  data-telemetry-open-dns=""
                  onClick={() => onOpenNetworkInspector?.('dns')}
                  className="bento-subpanel group flex w-full min-w-0 cursor-pointer flex-col items-start rounded-[var(--r-inset)] p-2 text-left transition-[transform,border-color,background-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:bg-black/[0.025] active:scale-[0.97] dark:hover:bg-white/[0.04]"
                >
                  <span className="flex w-full items-center justify-between gap-0.5 text-[10px] text-[var(--prisme-ink-muted)]">
                    <span className="truncate">DNS</span>
                    <ChevronRight className="size-3 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                  </span>
                  <span className="mt-0.5 block w-full truncate text-xs font-semibold tabular-nums">
                    {dnsUsed}
                  </span>
                </button>
                <div className="bento-subpanel rounded-[var(--r-inset)] p-2">
                  <p className="truncate text-[10px] text-[var(--prisme-ink-muted)]">
                    {t('overview.ruleTable')}
                  </p>
                  <p className="mt-0.5 truncate text-xs font-semibold tabular-nums">
                    {stats?.rules?.mainCount ?? rulesCount}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2.5 min-[480px]:flex-row min-[480px]:items-start min-[480px]:justify-between">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight">{t('overview.telemetry')}</h2>
                </div>
                {glassLive ? (
                  <GlassActionButton
                    size="md"
                    material="clear"
                    resetAfter={1600}
                    icon={<MemoryStick className="size-4" />}
                    pendingLabel={t('settings.core.releasing')}
                    successLabel={t('settings.core.released')}
                    data-overview-trim-mem=""
                    onAction={onReleaseMemory}
                  >
                    {t('overview.trimPool')}
                  </GlassActionButton>
                ) : (
                  <GlassPillButton
                    size="md"
                    data-overview-trim-mem=""
                    disabled={releasingMem}
                    icon={
                      releasingMem ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <MemoryStick className="size-4" />
                      )
                    }
                    onClick={() => void handleSafeReleaseMemory()}
                  >
                    {releasingMem ? t('settings.core.releasing') : t('overview.trimPool')}
                  </GlassPillButton>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="bento-subpanel rounded-[var(--r-tile)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Cpu className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="truncate">
                      {processMem?.multiProcess ? t('overview.vpnPss') : t('overview.coreRss')}
                    </span>
                  </div>
                  <p className="mt-1 text-base font-semibold tabular-nums">{formatBytes(vpnPssBytes)}</p>
                  <p className="truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {processMem?.multiProcess && uiPssBytes > 0
                      ? `${t('overview.uiPss')}: ${formatBytes(uiPssBytes)}`
                      : `${stats?.runtime?.workers ?? 4} ${t('overview.workers')}`}
                  </p>
                </div>

                <button
                  type="button"
                  data-telemetry-open-flows=""
                  onClick={() => onOpenNetworkInspector?.('connections')}
                  className="bento-subpanel group flex w-full min-w-0 cursor-pointer flex-col items-start rounded-[var(--r-tile)] p-3 text-left transition-[transform,border-color,background-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:bg-black/[0.025] active:scale-[0.97] dark:hover:bg-white/[0.04]"
                >
                  <span className="flex w-full items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Network className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="min-w-0 flex-1 truncate">{t('overview.activeFlows')}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                  </span>
                  <span className="mt-1 block text-base font-semibold tabular-nums">{openConns}</span>
                  <span className="block w-full truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {stats?.connections?.udpFlows ?? 0} UDP · {stats?.connections?.natSlots ?? 0} NAT
                  </span>
                </button>

                <button
                  type="button"
                  data-telemetry-open-dns=""
                  onClick={() => onOpenNetworkInspector?.('dns')}
                  className="bento-subpanel group flex w-full min-w-0 cursor-pointer flex-col items-start rounded-[var(--r-tile)] p-3 text-left transition-[transform,border-color,background-color] duration-150 hover:border-[var(--prisme-border-strong)] hover:bg-black/[0.025] active:scale-[0.97] dark:hover:bg-white/[0.04]"
                >
                  <span className="flex w-full items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Database className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="min-w-0 flex-1 truncate">{t('overview.dnsCache')}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                  </span>
                  <span className="mt-1 block text-base font-semibold tabular-nums">
                    {dnsUsed} / {dnsLimit}
                  </span>
                  <span className="block w-full truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {stats?.tun?.dnsHijacked ?? 0} {t('overview.hijacked')}
                  </span>
                </button>

                <div className="bento-subpanel rounded-[var(--r-tile)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Activity className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="truncate">{t('overview.tunPackets')}</span>
                  </div>
                  <p className="mt-1 text-base font-semibold tabular-nums">
                    {tunPackets.toLocaleString()}
                  </p>
                  <p className="truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {stats?.tun?.rxDropped ?? 0} {t('overview.dropped')} · {stats?.tun?.txErrors ?? 0}{' '}
                    {t('overview.txErr')}
                  </p>
                </div>
              </div>

              <div className="bento-subpanel flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] px-3.5 py-2.5 text-xs">
                <span className="flex items-center gap-1.5 text-[var(--prisme-ink-muted)]">
                  <HardDrive className="size-3.5" />
                  {t('overview.ruleTable')}
                </span>
                <span className="text-[11px] tabular-nums">
                  {stats?.rules?.mainCount ?? rulesCount} {t('overview.rulesCount')} ·{' '}
                  {formatBytes(stats?.rules?.mainTableBytes ?? 0)}
                </span>
              </div>
            </>
          )
        )}

        {renderCornerResizeHandle(widget)}
      </section>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Slim Top Layout Toolbar Strip — stays in place across view & edit modes (0 scroll jump!) */}
      <div
        data-overview-topbar={editing ? 'edit' : 'view'}
        className={`flex gap-2 ${
          editing
            ? 'flex-col min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between'
            : 'items-center justify-end'
        }`}
      >
        {editing ? (
          <>
            <p className="min-w-0 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
              {t('overview.editHint')}
            </p>

            <div className="flex shrink-0 items-center justify-end gap-2">
              <GlassPillButton
                size="sm"
                data-overview-reset-layout=""
                icon={<RotateCcw className="size-3.5 shrink-0" />}
                onClick={handleResetLayout}
                className="whitespace-nowrap"
              >
                {t('overview.resetLayout')}
              </GlassPillButton>

              <GlassPillButton
                size="sm"
                tone="accent"
                accentHex={accentHex}
                data-overview-edit-done=""
                data-edit-layout-toggle="on"
                icon={<Check className="size-3.5 shrink-0" />}
                onClick={() => toggleEditMode(false)}
                className="shrink-0 whitespace-nowrap"
              >
                {t('overview.editDone')}
              </GlassPillButton>
            </div>
          </>
        ) : (
          <GlassPillButton
            size="sm"
            data-overview-edit-toggle=""
            data-edit-layout-toggle="off"
            icon={<SlidersHorizontal className="size-3.5 shrink-0" style={{ color: accentHex }} />}
            onClick={() => toggleEditMode(true)}
            className="whitespace-nowrap"
          >
            {t('overview.editLayout')}
          </GlassPillButton>
        )}
      </div>

      {/* Single flat 2-column Bento grid: 60fps GPU FLIP drag-reorder, IoU overlap + 140ms dwell & edge auto-scroll */}
      <div
        ref={gridRef}
        data-home-bento-grid=""
        className={`grid grid-cols-2 items-stretch gap-x-2.5 sm:gap-x-4 ${
          editing ? 'gap-y-5 pt-1 select-none sm:gap-y-6' : 'gap-y-2.5 sm:gap-y-4'
        }`}
      >
        {visibleWidgets.map((widget) => {
          const isDraggingThis = draggingId === widget.id
          const effectiveColSpan =
            resizeState?.id === widget.id ? resizeState.previewSize : widget.size
          const hideThroughputAtWide = embedThroughputInHero && widget.id === 'throughput'
          const promoteOrphanHalfAtWide =
            embedThroughputInHero && effectiveColSpan === 'half' && promotedWideHalfIds.has(widget.id)
          return (
            <div
              key={widget.id}
              ref={(node) => {
                if (node) cardRefs.current.set(widget.id, node)
                else cardRefs.current.delete(widget.id)
              }}
              data-home-widget={widget.id}
              data-home-size={widget.size}
              data-dragging={isDraggingThis ? 'true' : undefined}
              data-grid-dragging={draggingId !== null ? 'true' : undefined}
              onPointerDown={(e) => handleCardSurfacePointerDown(e, widget.id)}
              onContextMenu={(e) => {
                if (editing) e.preventDefault()
              }}
              className={`min-w-0 rounded-[var(--r-panel)] data-[drop-target=true]:ring-2 data-[drop-target=true]:ring-[var(--prisme-accent)] data-[drop-target=true]:ring-offset-2 data-[drop-target=true]:ring-offset-transparent data-[grid-dragging=true]:[contain:layout_style] ${
                effectiveColSpan === 'half'
                  ? promoteOrphanHalfAtWide
                    ? 'col-span-1 min-[720px]:col-span-2'
                    : 'col-span-1'
                  : 'col-span-2'
              } ${hideThroughputAtWide ? 'min-[720px]:hidden' : ''} ${
                isDraggingThis ? 'touch-none opacity-95' : ''
              }`}
            >
              {renderWidgetBody(widget, promoteOrphanHalfAtWide)}
            </div>
          )
        })}
      </div>

      {/* Rich FlClash-style "Add Widgets" Drawer/Card (visible in edit mode when any card is hidden) */}
      {editing && hiddenWidgets.length > 0 && (
        <section
          data-hidden-widgets-tray=""
          className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] border-dashed p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold tracking-tight text-[var(--prisme-ink)]">
              {t('overview.addWidgetsTitle')}
            </h2>
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: 'var(--prisme-accent-ink)' }}
            >
              {hiddenWidgets.length}
            </span>
          </div>

          <div
            className={`grid grid-cols-1 gap-2 min-[640px]:grid-cols-2 ${
              restoreCoolingDown ? 'pointer-events-none opacity-80' : ''
            }`}
          >
            {hiddenWidgets.map((w) => {
              const Icon = WIDGET_ICONS[w.id]
              return (
                <div
                  key={w.id}
                  data-add-widget-row={w.id}
                  className="bento-subpanel flex items-center justify-between gap-3 rounded-[var(--r-tile)] px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span
                      className="grid size-9 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)]"
                      style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                    >
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-[var(--prisme-ink)]">
                        {widgetLabel(w.id)}
                      </p>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--prisme-ink-muted)]">
                        {t(`overview.widgetDesc.${w.id}` as MessageKey)}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-restore-widget={w.id}
                    disabled={restoreCoolingDown}
                    aria-label={`${t('overview.showCard')} · ${widgetLabel(w.id)}`}
                    onClick={() => handleRestoreWidget(w.id)}
                    className="lg-press inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full p-1 transition-transform duration-150 active:scale-[0.95] disabled:cursor-not-allowed"
                  >
                    <span
                      className="inline-flex size-9 items-center justify-center rounded-full border transition-colors hover:brightness-105"
                      style={{
                        borderColor: accentHex,
                        backgroundColor: 'var(--prisme-accent-soft)',
                        color: 'var(--prisme-accent-ink)',
                      }}
                    >
                      <Plus className="size-4" />
                    </span>
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* Outbound IP & 13-Service Unlock Detail Modal (tapping half-width Probe card or Details chip) */}
      <GlassDialog open={probeDialogOpen} onOpenChange={setProbeDialogOpen}>
        <GlassDialogContent
          optics={MODAL_OPTICS}
          data-probe-detail-dialog=""
          className="w-[min(32rem,calc(100%-1.5rem))] gap-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <GlassDialogTitle>{t('overview.probeCardTitle')}</GlassDialogTitle>
              <GlassDialogDescription className="sr-only">
                {t('overview.probeServicesHeader')}
              </GlassDialogDescription>
            </div>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--prisme-border)] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums"
              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: 'var(--prisme-accent-ink)' }}
            >
              {probedCount > 0 ? `${unlockedCount}/${displayServices.length}` : `0/${displayServices.length}`}
            </span>
          </div>

          {/* 1. Outbound IP & ASN/Org + Re-check */}
          <div className="bento-subpanel flex flex-col gap-2.5 rounded-[var(--r-tile)] p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <div
                  className="grid size-9 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)]"
                  style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                >
                  <Globe2 className="size-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-[var(--prisme-ink-muted)]">
                    {t('overview.outboundIp')}
                  </p>
                  <p className="truncate font-mono text-sm font-semibold">
                    {ipSummary ? ipSummary.ip : '—'}
                  </p>
                </div>
              </div>
              {dialogGlassLive ? (
                <GlassButton
                  size="sm"
                  material="clear"
                  data-probe-dialog-refresh-ip=""
                  disabled={probingIp}
                  icon={<RefreshCw className={probingIp ? 'size-3.5 animate-spin' : 'size-3.5'} />}
                  iconPosition="start"
                  className="!h-11 shrink-0 !px-3 text-xs font-medium"
                  onClick={() => void onProbeOutboundIp()}
                >
                  {probingIp ? t('overview.checking') : t('overview.checkIp')}
                </GlassButton>
              ) : (
                <button
                  type="button"
                  data-probe-dialog-refresh-ip=""
                  disabled={probingIp}
                  onClick={() => void onProbeOutboundIp()}
                  className="crystal-capsule lg-press inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <RefreshCw className={probingIp ? 'size-3.5 animate-spin' : 'size-3.5'} />
                  <span>{probingIp ? t('overview.checking') : t('overview.checkIp')}</span>
                </button>
              )}
            </div>

            {ipSummary && (ipSummary.cc || ipSummary.org || ipSummary.delayMs) && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--prisme-border)] pt-2 text-[11px]">
                {ipSummary.cc && (
                  <span
                    className="rounded-full px-2 py-0.5 font-mono font-semibold"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: 'var(--prisme-accent-ink)' }}
                  >
                    {ipSummary.cc}
                  </span>
                )}
                {ipSummary.org && (
                  <span className="min-w-0 truncate text-[var(--prisme-ink-muted)]">
                    {ipSummary.org}
                  </span>
                )}
                {typeof ipSummary.delayMs === 'number' && (
                  <span
                    data-probe-modal-cold-latency=""
                    className="ml-auto shrink-0 tabular-nums text-[var(--prisme-ink-subtle)]"
                  >
                    {t('overview.coldProbeLabel')} · {ipSummary.delayMs}ms
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 2. All 13 Built-in Concord Unlock Services + Re-probe All */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <p className="text-xs font-semibold text-[var(--prisme-ink-muted)]">
              {t('overview.probeServicesHeader')}
            </p>
            {dialogGlassLive ? (
              <GlassButton
                size="sm"
                material="clear"
                data-probe-dialog-refresh-services=""
                disabled={probingServices}
                icon={<RefreshCw className={probingServices ? 'size-3.5 animate-spin' : 'size-3.5'} />}
                iconPosition="start"
                className="!h-11 shrink-0 !px-3 text-xs font-medium"
                onClick={() => void onProbeServices()}
              >
                {probingServices ? t('overview.checking') : t('stage.probeAll')}
              </GlassButton>
            ) : (
              <button
                type="button"
                data-probe-dialog-refresh-services=""
                disabled={probingServices}
                onClick={() => void onProbeServices()}
                className="crystal-capsule lg-press inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-55"
              >
                <RefreshCw className={probingServices ? 'size-3.5 animate-spin' : 'size-3.5'} />
                <span>{probingServices ? t('overview.checking') : t('stage.probeAll')}</span>
              </button>
            )}
          </div>

          <div
            data-probe-services-list=""
            className="grid max-h-[44dvh] min-h-0 grid-cols-1 gap-2 overflow-y-auto pr-1 min-[420px]:grid-cols-2"
          >
            {displayServices.map((item) => {
              const ok = item.probed && item.status === 'available'
              const pending = !item.probed
              return (
                <div
                  key={item.name}
                  data-probe-service-item={item.name}
                  className="bento-subpanel flex items-center justify-between gap-2 rounded-[var(--r-tile)] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {pending ? (
                      <Globe className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                    ) : ok ? (
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <XCircle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium">{formatServiceName(item.name)}</p>
                      <p className="truncate text-[11px] text-[var(--prisme-ink-muted)]">
                        {pending
                          ? t('overview.probePending')
                          : `${item.region ? `${item.region} · ` : ''}${formatProbeStatusLabel(item.status, t)}`}
                      </p>
                    </div>
                  </div>
                  {typeof item.delay === 'number' && item.delay > 0 ? (
                    <span className="shrink-0 text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
                      {item.delay}ms
                    </span>
                  ) : (
                    <span className="shrink-0 text-[11px] text-[var(--prisme-ink-subtle)]">
                      —
                    </span>
                  )}
                </div>
              )
            })}
          </div>

          <GlassDialogFooter>
            <GlassDialogClose variant="quiet">{t('overview.probeClose')}</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  )
})
