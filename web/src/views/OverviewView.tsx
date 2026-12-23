import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronRight,
  Compass,
  Cpu,
  Database,
  Eye,
  FolderPlus,
  Globe,
  Globe2,
  GripHorizontal,
  HardDrive,
  Loader2,
  Network,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import { CompanionStage } from '@/components/CompanionStage'
import { GlassPillButton } from '@/components/GlassPillButton'
import { TrafficSparkline } from '@/components/TrafficSparkline'
import { concordRpc } from '@/lib/concord-rpc'
import { formatBytes, formatDuration } from '@/lib/format'
import {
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
import { packHasCompanionVisual } from '@/lib/pack-loader'
import { parseOutboundIpSummary } from '@/lib/proxy-selection'
import type {
  CoreStats,
  GeneralState,
  InstalledPack,
  OpticalPreferences,
  OutboundIpResult,
  ProcessMemoryInfo,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  VpnStatus,
} from '@/lib/types'

interface OverviewViewProps {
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
  onProbeServices: () => void
  onProbeOutboundIp: () => void
  onQuickProbe?: () => void
  onReleaseMemory: () => Promise<void>
  onOpenStudio: () => void
  onOpenProxies?: () => void
  onOpenProfiles?: () => void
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

function getTrafficFeedSnapshot(): TrafficFeedState {
  return trafficFeedSnapshot
}

function noopSubscribe(): () => void {
  return () => {}
}

export function useLiveTrafficFeed(enabled: boolean): TrafficFeedState {
  return useSyncExternalStore(
    enabled ? subscribeTrafficFeed : noopSubscribe,
    getTrafficFeedSnapshot,
    getTrafficFeedSnapshot
  )
}

function LiveUptimeText({
  connected,
  baseUptimeSec,
  syncedAtMs,
  prefix = '',
  className = '',
}: {
  connected: boolean
  baseUptimeSec: number
  syncedAtMs: number
  prefix?: string
  className?: string
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!connected) return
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
  }, [connected, baseUptimeSec, syncedAtMs])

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
  ...stageProps
}: Omit<Parameters<typeof CompanionStage>[0], 'traffic'> & { fallbackTraffic?: TrafficSample }) {
  const useExternal = fallbackTraffic !== undefined
  const live = useLiveTrafficFeed(!useExternal)
  return <CompanionStage {...stageProps} traffic={useExternal ? fallbackTraffic : live.current} />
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

function heroLatencyClass(ms: number): string {
  if (ms < 0) {
    return 'rounded-full bg-rose-500/14 px-2 py-0.5 text-rose-700 dark:text-rose-300'
  }
  if (ms < 85) return 'text-emerald-700 dark:text-emerald-300'
  if (ms < 180) return 'text-amber-700 dark:text-amber-300'
  return 'text-rose-700 dark:text-rose-300'
}

const VPN_STATE_STYLE: Record<VpnStatus['state'], { dot: string; tone: string }> = {
  OFF: { dot: 'bg-neutral-400', tone: 'text-[var(--prisme-ink-muted)]' },
  STARTING: { dot: 'bg-amber-500 animate-pulse', tone: 'text-amber-700 dark:text-amber-300' },
  CONNECTED: { dot: 'bg-emerald-500', tone: 'text-emerald-700 dark:text-emerald-300' },
  STOPPING: { dot: 'bg-amber-500 animate-pulse', tone: 'text-amber-700 dark:text-amber-300' },
  ERROR: { dot: 'bg-rose-500', tone: 'text-rose-700 dark:text-rose-300' },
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

function formatServiceName(raw: string): string {
  return SERVICE_LABELS[raw] ?? raw
}

const parseIpSummary = parseOutboundIpSummary

export const OverviewView = memo(function OverviewView({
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
  onSwitchNode,
  onOpenAiChat,
}: OverviewViewProps) {
  const { t } = useI18n()
  const [internalEditing, setInternalEditing] = useState(false)
  const editing = controlledEditing !== undefined ? controlledEditing : internalEditing
  const setEditing = (next: boolean) => {
    if (controlledEditing === undefined) setInternalEditing(next)
    onEditingChange?.(next)
  }
  const [probeDialogOpen, setProbeDialogOpen] = useState(false)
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
  const activeDragRef = useRef<{
    id: HomeWidgetId
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    prevX: number
    prevY: number
    dx: number
    dy: number
    dirty: boolean
    didReorder: boolean
    lastSwapAt: number
    lastSwapId: HomeWidgetId | null
    lastSwapPointerX: number
    lastSwapPointerY: number
  } | null>(null)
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
  const pendingFlipRef = useRef<{
    before: Map<HomeWidgetId, DOMRect>
    draggedId?: HomeWidgetId
  } | null>(null)

  // Direct bottom-right corner drag-resize state (mirrored in ref to avoid rapid-event races)
  const [resizeState, setResizeState] = useState<{
    id: HomeWidgetId
    pointerId: number
    startX: number
    startY: number
    initialSize: HomeWidgetSize
    previewSize: HomeWidgetSize
    moved: boolean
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
  const needsProfile =
    !activeProfileName && (profilesCount ?? 1) === 0 && !isConnected && !isBusy
  const hasPackVisual = packHasCompanionVisual(activePack)
  const layoutSignature = visibleWidgets
    .map((w) => `${w.id}:${resizeState?.id === w.id ? resizeState.previewSize : w.size}`)
    .join('|')

  const widgetLabel = (id: HomeWidgetId): string => t(`overview.widget.${id}` as MessageKey)

  const captureAllCardRects = (
    draggedId?: HomeWidgetId,
    dragDx = 0,
    dragDy = 0
  ): Map<HomeWidgetId, DOMRect> => {
    const rects = new Map<HomeWidgetId, DOMRect>()
    for (const [wid, el] of cardRefs.current.entries()) {
      const r = el.getBoundingClientRect()
      if (wid === draggedId && (dragDx !== 0 || dragDy !== 0)) {
        // Record un-transformed slot position so FLIP rebase stays glued under the finger
        rects.set(wid, new DOMRect(r.left - dragDx, r.top - dragDy, r.width, r.height))
      } else {
        rects.set(wid, r)
      }
    }
    return rects
  }

  // FLIP (First -> Last -> Invert -> Play) synchronous layout effect before paint
  useLayoutEffect(() => {
    const flip = pendingFlipRef.current
    if (!flip) return
    pendingFlipRef.current = null
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    for (const [wid, el] of cardRefs.current.entries()) {
      const before = flip.before.get(wid)
      if (!before) continue

      const drag = activeDragRef.current
      if (wid === flip.draggedId && drag && drag.id === wid) {
        // Rebase dragged card's pointer origin so it never jumps/teleports when its slot swaps!
        el.style.transform = ''
        const afterSlot = el.getBoundingClientRect()
        drag.startX += afterSlot.left - before.left
        drag.startY += afterSlot.top - before.top
        drag.dx = drag.lastX - drag.startX
        drag.dy = drag.lastY - drag.startY
        el.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0) scale(1.03)`
        continue
      }

      const after = el.getBoundingClientRect()
      const invX = before.left - after.left
      const invY = before.top - after.top
      if (!reduced && (Math.abs(invX) > 1 || Math.abs(invY) > 1) && typeof el.animate === 'function') {
        el.animate(
          [
            { transform: `translate3d(${invX}px, ${invY}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          {
            duration: 260,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        )
      }
    }
  }, [layoutSignature])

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

  const resetAllCardDragStyles = () => {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current)
      dragRafRef.current = null
    }
    for (const el of cardRefs.current.values()) {
      if (typeof el.getAnimations === 'function') {
        for (const anim of el.getAnimations()) anim.cancel()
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
    const didReorder = activeDragRef.current?.didReorder ?? false
    cancelPendingHold()
    detachDragListeners()
    activeDragRef.current = null
    pendingFlipRef.current = null
    resizeRef.current = null
    setDraggingId(null)
    setResizeState(null)
    resetAllCardDragStyles()
    if (didReorder) onCommitHomeLayout?.()
  }, [editing, onCommitHomeLayout])

  useEffect(() => {
    return () => {
      const didReorder = activeDragRef.current?.didReorder ?? false
      cancelPendingHold()
      detachDragListeners()
      activeDragRef.current = null
      pendingFlipRef.current = null
      resetAllCardDragStyles()
      if (didReorder) onCommitHomeLayout?.()
    }
  }, [onCommitHomeLayout])

  const evaluateMagneticTarget = (
    drag: NonNullable<typeof activeDragRef.current>,
    scrollDeltaY = 0
  ): { hoveredId: HomeWidgetId | null; swapTargetId: HomeWidgetId | null } => {
    const { id: excludeId, lastX: clientX, lastY: clientY, prevX, prevY, dx, dy } = drag
    const draggedEl = cardRefs.current.get(excludeId)
    let slotCenterX = clientX
    let slotCenterY = clientY
    let slotH = 180
    if (draggedEl) {
      const dr = draggedEl.getBoundingClientRect()
      slotCenterX = dr.left - dx + dr.width * 0.5
      slotCenterY = dr.top - dy + dr.height * 0.5
      slotH = dr.height
    }

    let hoveredId: HomeWidgetId | null = null
    let hoveredRect: DOMRect | null = null
    for (const [wid, el] of cardRefs.current.entries()) {
      if (wid === excludeId) continue
      const r = el.getBoundingClientRect()
      if (
        clientX >= r.left + 4 &&
        clientX <= r.right - 4 &&
        clientY >= r.top + 4 &&
        clientY <= r.bottom - 4
      ) {
        hoveredId = wid
        hoveredRect = r
        break
      }
    }

    // Highlight hovered drop target directly on DOM (0 React re-renders!)
    for (const [wid, el] of cardRefs.current.entries()) {
      if (wid === hoveredId) el.dataset.dropTarget = 'true'
      else delete el.dataset.dropTarget
    }

    if (!hoveredId || !hoveredRect) return { hoveredId: null, swapTargetId: null }

    const midX = hoveredRect.left + hoveredRect.width * 0.5
    const midY = hoveredRect.top + hoveredRect.height * 0.5
    const moveX = clientX - prevX
    const moveY = clientY - prevY + scrollDeltaY
    const differentRow = Math.abs(midY - slotCenterY) > Math.min(hoveredRect.height, slotH) * 0.35

    // Directional centerline crossing eliminates ping-pong between full-width & half-width cards
    let crossedMidpoint = false
    if (differentRow) {
      if (midY < slotCenterY) {
        crossedMidpoint = clientY <= midY && moveY <= 4
      } else {
        crossedMidpoint = clientY >= midY && moveY >= -4
      }
    } else {
      if (midX < slotCenterX) {
        crossedMidpoint = clientX <= midX && moveX <= 4
      } else {
        crossedMidpoint = clientX >= midX && moveX >= -4
      }
    }
    if (!crossedMidpoint) return { hoveredId, swapTargetId: null }

    const now = performance.now()
    if (hoveredId === drag.lastSwapId) {
      const distSinceSwap = Math.hypot(
        clientX - drag.lastSwapPointerX,
        clientY - drag.lastSwapPointerY
      )
      if (distSinceSwap < 32 || now - drag.lastSwapAt < 240) {
        return { hoveredId, swapTargetId: null }
      }
    } else if (now - drag.lastSwapAt < 180) {
      return { hoveredId, swapTargetId: null }
    }

    return { hoveredId, swapTargetId: hoveredId }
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
    let actualScrollDeltaY = 0
    if (scrollStep !== 0) {
      const beforeScrollY = window.scrollY
      window.scrollBy(0, scrollStep)
      actualScrollDeltaY = window.scrollY - beforeScrollY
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
        el.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0) scale(1.03)`
      }

      const { swapTargetId } = evaluateMagneticTarget(drag, actualScrollDeltaY)
      drag.prevX = drag.lastX
      drag.prevY = drag.lastY

      if (swapTargetId) {
        drag.didReorder = true
        drag.lastSwapAt = performance.now()
        drag.lastSwapId = swapTargetId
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
        onChangeHomeLayout((prev) => reorderWidget(prev, drag.id, swapTargetId), { persist: false })
      }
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
    detachDragListeners()
    if (!drag) {
      resetAllCardDragStyles()
      setDraggingId(null)
      return
    }
    const finalId = drag.id
    const finalDx = drag.lastX - drag.startX
    const finalDy = drag.lastY - drag.startY
    const didReorder = drag.didReorder
    activeDragRef.current = null
    pendingFlipRef.current = null
    setDraggingId(null)
    resetAllCardDragStyles()

    if (didReorder) {
      onCommitHomeLayout?.()
    }

    if (animateSpring) {
      const el = cardRefs.current.get(finalId)
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (
        el &&
        !reduced &&
        (Math.abs(finalDx) > 1 || Math.abs(finalDy) > 1) &&
        typeof el.animate === 'function'
      ) {
        const anim = el.animate(
          [
            { transform: `translate3d(${finalDx}px, ${finalDy}px, 0) scale(1.03)` },
            { transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          {
            duration: 240,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        )
        anim.onfinish = () => {
          el.style.transform = ''
        }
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
    detachDragListeners()
    resetAllCardDragStyles()

    activeDragRef.current = {
      id,
      pointerId,
      startX: clientX,
      startY: clientY,
      lastX: clientX,
      lastY: clientY,
      prevX: clientX,
      prevY: clientY,
      dx: 0,
      dy: 0,
      dirty: false,
      didReorder: false,
      lastSwapAt: 0,
      lastSwapId: null,
      lastSwapPointerX: clientX,
      lastSwapPointerY: clientY,
    }
    setDraggingId(id)
    const el = cardRefs.current.get(id)
    if (el) {
      el.dataset.dragging = 'true'
      el.style.willChange = 'transform'
      el.style.zIndex = '30'
      el.style.transform = 'translate3d(0px, 0px, 0) scale(1.03)'
    }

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

    cancelPendingHold()
    const pointerId = e.pointerId
    const startX = e.clientX
    const startY = e.clientY
    const holdMs = e.pointerType === 'mouse' ? 120 : 160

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
    }, holdMs)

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
    const next = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      initialSize,
      previewSize: initialSize,
      moved: false,
    }
    resizeRef.current = next
    setResizeState(next)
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
    const next = { ...cur, moved, previewSize }
    if (previewSize !== cur.previewSize) {
      pendingFlipRef.current = { before: captureAllCardRects() }
      try {
        navigator.vibrate?.(10)
      } catch {
        // ignore
      }
    }
    resizeRef.current = next
    setResizeState(next)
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

  const renderEditChrome = (widget: HomeWidgetConfig): ReactNode => {
    if (!editing) return null
    const canHide = visibleWidgets.length > 1
    const isDraggingThis = draggingId === widget.id

    return (
      <div
        data-edit-strip={widget.id}
        className="pointer-events-auto relative z-20 mb-2 flex items-center justify-between gap-2 border-b border-dashed border-[var(--prisme-border-strong)] pb-2"
      >
        {/* Direct Drag-Reorder Grip (0ms instant drag; card body also supports 160ms hold-to-drag) */}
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
              onChangeHomeLayout((prev) => moveVisibleWidget(prev, widget.id, -1))
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
              e.preventDefault()
              onChangeHomeLayout((prev) => moveVisibleWidget(prev, widget.id, 1))
            }
          }}
          className={`flex min-h-[44px] min-w-0 flex-1 touch-none items-center gap-1.5 rounded-xl px-2 text-left text-[11px] font-semibold select-none ${
            isDraggingThis
              ? 'cursor-grabbing text-[var(--prisme-ink)]'
              : 'cursor-grab text-[var(--prisme-ink-muted)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
          }`}
        >
          <GripHorizontal className="size-4 shrink-0" style={{ color: accentHex }} />
          <span className="truncate">{widgetLabel(widget.id)}</span>
        </button>

        {/* Compact Hide × button */}
        <button
          type="button"
          data-edit-control=""
          data-hide-widget={widget.id}
          disabled={!canHide}
          aria-label={`${t('overview.hideCard')} ${widgetLabel(widget.id)}`}
          onClick={() => onChangeHomeLayout((prev) => setWidgetVisible(prev, widget.id, false))}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border-strong)] text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.05] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/[0.08]"
        >
          <X className="size-4" />
        </button>
      </div>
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
            onChangeHomeLayout((prev) => toggleWidgetSize(prev, widget.id))
          }
        }}
        className="pointer-events-auto absolute right-1.5 bottom-1.5 z-20 inline-flex min-h-[44px] min-w-[44px] touch-none cursor-nwse-resize items-end justify-end rounded-br-[18px] p-2 select-none"
      >
        <span
          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold shadow-sm transition-transform"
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
      className={editing ? `pointer-events-none select-none ${bodyClass}` : 'contents'}
    >
      {children}
    </div>
  )

  const renderWidgetBody = (widget: HomeWidgetConfig, promotedAtWide = false): ReactNode => {
    const isHalf = widget.size === 'half'
    const isDraggingThis = draggingId === widget.id
    const isResizingThis = resizeState?.id === widget.id
    const editOutline = editing
      ? {
          borderColor: accentHex,
          borderStyle: isDraggingThis || isResizingThis ? ('solid' as const) : ('dashed' as const),
          boxShadow: isDraggingThis
            ? `0 18px 42px -12px rgba(0, 0, 0, 0.35), 0 0 0 2px color-mix(in srgb, ${accentHex} 55%, transparent)`
            : undefined,
        }
      : undefined
    const editBottomPad = editing ? 'pb-11' : ''

    if (widget.id === 'vpn') {
      const compactActionLabel = isConnected
        ? t('vpn.disconnect').replace(/\s*VPN\s*$/i, '').replace(/^VPN\s*を/i, '')
        : t('vpn.connect').replace(/\s*VPN\s*$/i, '').replace(/^VPN\s*に/i, '')

      const heroTitleText = needsProfile ? t('vpn.noProfile') : activeNodeName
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

      return (
        <section
          style={{
            ...editOutline,
            backgroundImage: isDark
              ? `radial-gradient(95% 80% at 12% 0%, color-mix(in srgb, ${accentHex} 16%, transparent), transparent 64%)`
              : `radial-gradient(95% 80% at 12% 0%, color-mix(in srgb, ${accentHex} 14%, transparent), transparent 64%)`,
          }}
          className={`bento-panel relative flex h-full flex-col justify-between ${isHalf ? 'gap-2.5 rounded-[var(--r-panel)] p-3.5' : 'gap-4 rounded-[var(--r-panel)] p-5'} ${editBottomPad}`}
        >
          {renderEditChrome(widget)}

          {wrapEditableBody(
            widget.id,
            `flex flex-1 flex-col justify-between ${isHalf ? 'gap-2.5' : 'gap-4'}`,
            isHalf ? (
              <div className="flex flex-col gap-2.5">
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
                    baseUptimeSec={vpn.uptimeSec}
                    syncedAtMs={effectiveSyncedAtMs}
                    className="shrink-0 text-[10px] text-[var(--prisme-ink-muted)]"
                  />
                </div>

                <button
                  type="button"
                  data-overview-hero-exit=""
                  onClick={() => (needsProfile ? onOpenProfiles?.() : onOpenProxies?.())}
                  className="group flex min-w-0 cursor-pointer items-center justify-between gap-1 rounded-[var(--r-inset)] text-left transition-transform duration-150 active:scale-[0.97]"
                >
                  <div className="min-w-0 flex-1">
                    <h1
                      title={heroTitleText}
                      className="truncate text-base leading-tight font-semibold tracking-tight"
                    >
                      {heroTitleText}
                    </h1>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--prisme-ink-muted)]">
                      {activeProfileName || t('vpn.noProfile')}
                    </p>
                  </div>
                  <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                </button>

                <div className="pt-0.5">
                  {needsProfile ? (
                    <GlassActionButton
                      size="sm"
                      material="tinted"
                      resetAfter={900}
                      icon={<FolderPlus className="size-3.5" />}
                      data-overview-add-profile-cta=""
                      className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                      onAction={() => onOpenProfiles?.()}
                    >
                      {t('overview.addProfileToStart')}
                    </GlassActionButton>
                  ) : (
                    <GlassActionButton
                      size="sm"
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
                      className={
                        isBusy
                          ? ''
                          : isConnected
                            ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-neutral-950'
                            : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                      }
                      onAction={onToggleVpn}
                    >
                      {vpn.state === 'STARTING'
                        ? t('vpn.starting')
                        : vpn.state === 'STOPPING'
                          ? t('vpn.stopping')
                          : compactActionLabel}
                    </GlassActionButton>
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
                        className="min-h-[36px] cursor-pointer truncate rounded-[var(--r-inset)] border px-1 text-[11px] font-semibold transition-[transform,colors] duration-150 active:scale-[0.97]"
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
                        {t(`vpn.mode.${mode}` as MessageKey)}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-[1.35fr_1fr] min-[720px]:items-stretch min-[720px]:gap-5">
                {/* Left Column: Status / Primary Exit Node h1 / Primary CTA / Quiet TUN Meta */}
                <div className="flex min-w-0 flex-col justify-between gap-3.5">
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
                      onClick={() => (needsProfile ? onOpenProfiles?.() : onOpenProxies?.())}
                      className="group -mx-1.5 flex min-h-[44px] cursor-pointer items-center justify-between gap-2.5 rounded-[var(--r-inset)] px-1.5 py-1 text-left transition-[transform,background-color] duration-150 hover:bg-black/[0.03] active:scale-[0.97] dark:hover:bg-white/[0.05]"
                    >
                      <div className="min-w-0 flex-1">
                        <h1 className="truncate text-2xl leading-tight font-semibold tracking-tight text-[var(--prisme-ink)]">
                          {heroTitleText}
                        </h1>
                        <p className="mt-0.5 truncate text-xs text-[var(--prisme-ink-muted)]">
                          {vpn.error ? (
                            <span className="text-rose-600 dark:text-rose-400">{vpn.error}</span>
                          ) : (
                            activeProfileName || t('vpn.noProfile')
                          )}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {hasHeroDelay && typeof activeDelayMs === 'number' && (
                          <span
                            data-overview-node-delay=""
                            className={`text-xs font-semibold tabular-nums ${heroLatencyClass(activeDelayMs)}`}
                          >
                            {heroDelayLabel}
                          </span>
                        )}
                        <ChevronRight className="size-4 shrink-0 text-[var(--prisme-ink-subtle)] transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                    {needsProfile ? (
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
                              ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-neutral-950'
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
                      <GlassTabs<TunnelMode>
                        aria-label={t('vpn.routingMode')}
                        size="lg"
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
                    </div>
                  </div>

                  {embedThroughputInHero && (
                    <div className="hidden border-t border-[var(--prisme-border)] pt-3 min-[720px]:block">
                      <LiveThroughputSlot
                        accentHex={accentHex}
                        compact
                        embedded
                        active={isWideViewport}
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
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'p-3.5' : 'p-5'} ${editBottomPad}`}
        >
          {renderEditChrome(widget)}
          {wrapEditableBody(
            widget.id,
            'flex flex-1 flex-col justify-between',
            <LiveThroughputSlot
              accentHex={accentHex}
              compact={isHalf}
              embedded
              active={!embedThroughputInHero || !isWideViewport}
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
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'gap-2 p-3.5' : 'gap-4 p-5'} ${editBottomPad}`}
        >
          {renderEditChrome(widget)}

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
                      {t('overview.widget.probe')}
                    </h2>
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium transition-transform group-hover:translate-x-0.5"
                      style={{ color: accentHex }}
                    >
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

                <button
                  type="button"
                  data-probe-run-btn=""
                  disabled={busyProbe}
                  onClick={() => {
                    if (onQuickProbe) {
                      onQuickProbe()
                    } else {
                      onProbeOutboundIp()
                      onProbeServices()
                    }
                  }}
                  className={`inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-2.5 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:opacity-60 dark:hover:bg-white/[0.08] ${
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
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-[var(--prisme-border)] px-2 py-0.5 text-[11px] font-medium transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                        style={{ color: accentHex }}
                      >
                        <span>{t('overview.detailsHint')}</span>
                        <ChevronRight className="size-3 shrink-0" />
                      </button>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--prisme-ink-muted)]">
                      {t('overview.probeCardSub')}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <GlassPillButton size="md" disabled={probingIp} onClick={onProbeOutboundIp}>
                      {probingIp ? t('overview.checking') : t('overview.checkIp')}
                    </GlassPillButton>
                    <GlassPillButton
                      size="md"
                      icon={<RefreshCw className={probingServices ? 'size-4 animate-spin' : 'size-4'} />}
                      disabled={probingServices}
                      onClick={onProbeServices}
                    >
                      {t('stage.probeAll')}
                    </GlassPillButton>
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
          className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'p-3.5' : 'px-4 py-3.5'} ${editBottomPad}`}
        >
          {renderEditChrome(widget)}
          {wrapEditableBody(
            widget.id,
            'flex flex-1 flex-col justify-between',
            hasPackVisual ? (
              <LiveCompanionStageSlot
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
              />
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
                    <p className="mt-0.5 text-[11px] leading-snug text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
                      {t('stage.neutralDesc')}
                    </p>
                  </div>
                </div>

                <div className={`flex shrink-0 items-center gap-1.5 ${isHalf ? 'w-full' : 'ml-auto'}`}>
                  {aiEnabled && onOpenAiChat && (
                    <button
                      type="button"
                      data-companion-ai-btn=""
                      aria-label={t('companion.aiOpen')}
                      onClick={onOpenAiChat}
                      className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97]"
                      style={{
                        borderColor: accentHex,
                        backgroundColor: 'var(--prisme-accent-soft)',
                        color: accentHex,
                      }}
                    >
                      <Sparkles className="size-3.5 shrink-0" />
                      <span>{isHalf ? 'AI' : t('nav.companion.short')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onOpenStudio}
                    className={`inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08] ${
                      isHalf ? 'flex-1' : ''
                    }`}
                  >
                    <span className="truncate">{t('stage.openStudio')}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-[var(--prisme-ink-subtle)]" />
                  </button>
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
        className={`bento-panel relative flex h-full flex-col justify-between rounded-[var(--r-panel)] ${isHalf ? 'gap-2.5 p-3.5' : 'gap-3.5 p-5'} ${editBottomPad}`}
      >
        {renderEditChrome(widget)}

        {wrapEditableBody(
          widget.id,
          `flex flex-1 flex-col justify-between ${isHalf ? 'gap-2.5' : 'gap-3.5'}`,
          isHalf ? (
            <div className="flex h-full flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-1.5">
                <h2 className="truncate text-xs font-semibold tracking-tight">
                  {t('overview.widget.telemetry')}
                </h2>
                <button
                  type="button"
                  aria-label={t('overview.trimPool')}
                  onClick={() => void onReleaseMemory()}
                  className="inline-flex min-h-[36px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-transform duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                >
                  <Trash2 className="size-3.5" />
                </button>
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
                <div className="bento-subpanel rounded-[var(--r-inset)] p-2">
                  <p className="truncate text-[10px] text-[var(--prisme-ink-muted)]">
                    {t('overview.activeFlows')}
                  </p>
                  <p className="mt-0.5 truncate text-xs font-semibold tabular-nums">
                    {openConns}
                  </p>
                </div>
                <div className="bento-subpanel rounded-[var(--r-inset)] p-2">
                  <p className="truncate text-[10px] text-[var(--prisme-ink-muted)]">DNS</p>
                  <p className="mt-0.5 truncate text-xs font-semibold tabular-nums">
                    {dnsUsed}
                  </p>
                </div>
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
                  <p className="text-xs text-[var(--prisme-ink-muted)]">
                    {t('overview.telemetrySub')}
                  </p>
                </div>
                <GlassPillButton
                  size="md"
                  icon={<Trash2 className="size-4" />}
                  onClick={() => void onReleaseMemory()}
                >
                  {t('overview.trimPool')}
                </GlassPillButton>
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

                <div className="bento-subpanel rounded-[var(--r-tile)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Network className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="truncate">{t('overview.activeFlows')}</span>
                  </div>
                  <p className="mt-1 text-base font-semibold tabular-nums">{openConns}</p>
                  <p className="truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {stats?.connections?.udpFlows ?? 0} UDP · {stats?.connections?.natSlots ?? 0} NAT
                  </p>
                </div>

                <div className="bento-subpanel rounded-[var(--r-tile)] p-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                    <Database className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    <span className="truncate">{t('overview.dnsCache')}</span>
                  </div>
                  <p className="mt-1 text-base font-semibold tabular-nums">
                    {dnsUsed} / {dnsLimit}
                  </p>
                  <p className="truncate text-[11px] text-[var(--prisme-ink-subtle)]">
                    {stats?.tun?.dnsHijacked ?? 0} {t('overview.hijacked')}
                  </p>
                </div>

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
      {/* Slim Overview Layout Edit Bar (shown ONLY while actively editing; normal entry is at page footer) */}
      {editing && (
        <div
          data-overview-topbar="edit"
          className="flex flex-col gap-2 min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between"
        >
          <p className="min-w-0 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
            {t('overview.editHint')}
          </p>

          <div className="flex shrink-0 items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                finishCardDrag(false)
                pendingFlipRef.current = null
                resizeRef.current = null
                setResizeState(null)
                onResetHomeLayout()
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium whitespace-nowrap text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
            >
              <RotateCcw className="size-3.5 shrink-0" />
              <span>{t('overview.resetLayout')}</span>
            </button>

            <button
              type="button"
              data-edit-layout-toggle="on"
              onClick={() => {
                finishCardDrag(false)
                resizeRef.current = null
                setResizeState(null)
                setEditing(false)
              }}
              className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition-[transform,colors] duration-150 active:scale-[0.97]"
              style={{
                borderColor: accentHex,
                backgroundColor: 'var(--prisme-accent-soft)',
                color: accentHex,
              }}
            >
              <Check className="size-3.5 shrink-0" />
              <span>{t('overview.editDone')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Single flat 2-column Bento grid: 60fps GPU FLIP drag-reorder, whole-card hold-to-drag & edge auto-scroll */}
      <div
        ref={gridRef}
        data-home-bento-grid=""
        className={`grid grid-cols-2 items-stretch gap-2.5 sm:gap-4 ${editing ? 'select-none' : ''}`}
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

      {/* Quiet Footer Layout Edit Entry */}
      {!editing && (
        <div className="flex justify-center pt-0.5">
          <button
            type="button"
            data-edit-layout-toggle="off"
            onClick={() => {
              finishCardDrag(false)
              resizeRef.current = null
              setResizeState(null)
              setEditing(true)
            }}
            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full px-4 text-xs font-medium text-[var(--prisme-ink-muted)] transition-[transform,color,background-color] duration-150 hover:bg-black/[0.04] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:hover:bg-white/[0.08]"
          >
            <SlidersHorizontal className="size-3.5 shrink-0" style={{ color: accentHex }} />
            <span>{t('overview.editLayout')}</span>
          </button>
        </div>
      )}

      {/* Hidden cards restore tray (visible in edit mode when any card is hidden) */}
      {editing && hiddenWidgets.length > 0 && (
        <section
          data-hidden-widgets-tray=""
          className="bento-panel flex flex-col gap-2.5 rounded-[var(--r-panel)] border-dashed p-4"
        >
          <p className="text-xs font-semibold text-[var(--prisme-ink-muted)]">
            {t('overview.hiddenCards')} ({hiddenWidgets.length})
          </p>
          <div className="flex flex-wrap gap-2">
            {hiddenWidgets.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => onChangeHomeLayout((prev) => setWidgetVisible(prev, w.id, true))}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3.5 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
              >
                <Eye className="size-3.5 shrink-0" style={{ color: accentHex }} />
                <span>
                  {t('overview.showCard')} · {widgetLabel(w.id)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Outbound IP & 13-Service Unlock Detail Modal (tapping half-width Probe card or Details chip) */}
      <GlassDialog open={probeDialogOpen} onOpenChange={setProbeDialogOpen}>
        <GlassDialogContent
          data-probe-detail-dialog=""
          className="w-[min(32rem,calc(100%-1.5rem))] gap-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <GlassDialogTitle>{t('overview.probeCardTitle')}</GlassDialogTitle>
              <GlassDialogDescription className="mt-0.5 text-xs">
                {t('overview.probeCardSub')}
              </GlassDialogDescription>
            </div>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--prisme-border)] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums"
              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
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
              <button
                type="button"
                disabled={probingIp}
                onClick={onProbeOutboundIp}
                className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 text-xs font-medium whitespace-nowrap text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.05] active:scale-[0.97] disabled:opacity-55 dark:hover:bg-white/[0.1]"
              >
                <RefreshCw className={probingIp ? 'size-3.5 animate-spin' : 'size-3.5'} />
                <span>{probingIp ? t('overview.checking') : t('overview.checkIp')}</span>
              </button>
            </div>

            {ipSummary && (ipSummary.cc || ipSummary.org || ipSummary.delayMs) && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--prisme-border)] pt-2 text-[11px]">
                {ipSummary.cc && (
                  <span
                    className="rounded-full px-2 py-0.5 font-mono font-semibold"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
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
            <button
              type="button"
              disabled={probingServices}
              onClick={onProbeServices}
              className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 text-xs font-medium whitespace-nowrap text-[var(--prisme-ink)] transition-[transform,colors] duration-150 hover:bg-black/[0.05] active:scale-[0.97] disabled:opacity-55 dark:hover:bg-white/[0.1]"
            >
              <RefreshCw className={probingServices ? 'size-3.5 animate-spin' : 'size-3.5'} />
              <span>{probingServices ? t('overview.checking') : t('stage.probeAll')}</span>
            </button>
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
