import {
  Component,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  Gauge,
  Languages,
  Loader2,
  Moon,
  Radar,
  Radio,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react'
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
import { GlassLens } from '@/components/liquid-glass/glass-lens'
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast'
import { GlassPopoverMenu } from '@/components/GlassPopoverSelect'
import { OpticalBackdrop } from '@/components/OpticalBackdrop'
import { buildSanitizedDiagnosticSnapshot } from '@/lib/ai-actions'
import {
  concordRpc,
  extractDelaysWithTimestamps,
  isIpcConnectingError,
  sanitizeVpnSettingsForExport,
  sanitizeVpnSettingsPatch,
  type DelayHistoryCarrier,
} from '@/lib/concord-rpc'
import { formatBytes, formatSubscriptionExpiry } from '@/lib/format'
import { MODAL_OPTICS } from '@/lib/glass-optics'
import {
  DEFAULT_HOME_LAYOUT,
  loadHomeLayout,
  normalizeHomeLayout,
  saveHomeLayout,
  type HomeWidgetConfig,
} from '@/lib/home-layout'
import {
  isValidLanguagePreference,
  useI18n,
  type LanguagePreference,
  type MessageKey,
} from '@/lib/i18n'
import type { LocalCompanionContext, LocalLabSubTab } from '@/lib/local-companion'
import { notifyError, notifyInfo, notifySettingsSaved, notifySuccess } from '@/lib/notify'
import { packHasCompanionVisual, parseBrowserPackZip, revokePackAssets } from '@/lib/pack-loader'
import {
  BUILTIN_PRESET_PACK,
  PRESET_HIME_PACK_ID,
  loadPresetAvatarEnabled,
  savePresetAvatarEnabled,
} from '@/lib/preset-packs'
import {
  parseOutboundIpSummary,
  resolveActiveDelayMs,
  resolvePrimaryProxyView,
} from '@/lib/proxy-selection'
import {
  applyLiteMode,
  applyMotionSpringVar,
  applyOpticalSurfaceVars,
  applyThemeToDocument,
  DEFAULT_OPTICAL_PREFS,
  loadOpticalPrefs,
  sanitizeOpticalPrefs,
  saveOpticalPrefs,
} from '@/lib/theme'
import type {
  AiActionProposal,
  BypassMode,
  ComposePatchEntry,
  ComposeReport,
  ConnectionInfo,
  CoreStats,
  CoreWarning,
  DeepLinkPayload,
  GeneralState,
  InstalledAppInfo,
  InstalledPack,
  LogEntry,
  MeshState,
  MitmModuleStatus,
  NavTab,
  OpticalPreferences,
  OutboundIpResult,
  ProcessMemoryInfo,
  ProfileRecord,
  ProxyGroups,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  VpnSettings,
  VpnStatus,
} from '@/lib/types'
import type { CompanionChatView as CompanionChatViewType } from '@/views/CompanionChatView'
import { OverviewView, resetLiveTrafficFeed, useLiveTrafficFeed } from '@/views/OverviewView'
import type { SettingsCategory } from '@/views/SettingsView'

const CompanionChatView = lazy(() =>
  import('@/views/CompanionChatView').then((m) => ({ default: m.CompanionChatView }))
)
const NetworkView = lazy(() =>
  import('@/views/NetworkView').then((m) => ({ default: m.NetworkView }))
)
const ProfilesBypassView = lazy(() =>
  import('@/views/ProfilesBypassView').then((m) => ({ default: m.ProfilesBypassView }))
)
const ProxiesView = lazy(() =>
  import('@/views/ProxiesView').then((m) => ({ default: m.ProxiesView }))
)
const SettingsView = lazy(() =>
  import('@/views/SettingsView').then((m) => ({ default: m.SettingsView }))
)

const PINNED_NODES_KEY = 'prisme-pinned-nodes-v1'

const EMPTY_CONNECTIONS: ConnectionInfo[] = []
const ZERO_TRAFFIC: TrafficSample = { up: 0, down: 0, totalUp: 0, totalDown: 0 }

const BASE_NAV_ITEMS: Array<{
  id: NavTab
  labelKey: MessageKey
  shortKey: MessageKey
  icon: typeof Gauge
}> = [
  { id: 'overview', labelKey: 'nav.overview', shortKey: 'nav.overview.short', icon: Gauge },
  { id: 'proxies', labelKey: 'nav.proxies', shortKey: 'nav.proxies.short', icon: Radar },
  { id: 'profiles', labelKey: 'nav.profiles', shortKey: 'nav.profiles.short', icon: FolderKanban },
  { id: 'settings', labelKey: 'nav.settings', shortKey: 'nav.settings.short', icon: Settings },
]

const COMPANION_NAV_ITEM: (typeof BASE_NAV_ITEMS)[number] = {
  id: 'companion',
  labelKey: 'nav.companion',
  shortKey: 'nav.companion.short',
  icon: Sparkles,
}

type CompanionChatHostProps = Omit<ComponentProps<typeof CompanionChatViewType>, 'traffic'> & {
  hasPackVisual: boolean
}

/**
 * Isolates live traffic subscription for CompanionChatView so App() never re-renders at 1Hz.
 * Subscribes whenever the Companion tab is active and foregrounded, and injects live traffic
 * into `buildLocalContext` on demand.
 */
const CompanionTabHost = memo(function CompanionTabHost({
  hasPackVisual: _hasPackVisual,
  isActive,
  appHidden,
  buildLocalContext,
  ...props
}: CompanionChatHostProps) {
  const subscribe = Boolean(isActive && !appHidden)
  const live = useLiveTrafficFeed(subscribe)
  const liveTrafficRef = useRef<TrafficSample>(ZERO_TRAFFIC)
  liveTrafficRef.current = subscribe ? live.current : ZERO_TRAFFIC

  const buildLocalContextWithTraffic = useCallback((): LocalCompanionContext => {
    const base = buildLocalContext!()
    return {
      ...base,
      traffic: liveTrafficRef.current,
    }
  }, [buildLocalContext])

  return (
    <CompanionChatView
      {...props}
      isActive={isActive}
      appHidden={appHidden}
      buildLocalContext={buildLocalContext ? buildLocalContextWithTraffic : undefined}
      traffic={subscribe ? live.current : ZERO_TRAFFIC}
    />
  )
})

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function formatProfileQuickMeta(
  profile: ProfileRecord,
  locale: 'en' | 'zh-CN' | 'ja'
): string | null {
  const parts: string[] = []
  if (
    typeof profile.subscriptionTotal === 'number' &&
    Number.isFinite(profile.subscriptionTotal) &&
    profile.subscriptionTotal > 0
  ) {
    const used = Math.max(
      0,
      (profile.subscriptionUpload ?? 0) + (profile.subscriptionDownload ?? 0)
    )
    parts.push(`${formatBytes(used)} / ${formatBytes(profile.subscriptionTotal)}`)
  }
  const expiry = formatSubscriptionExpiry(profile.subscriptionExpire, locale)
  if (expiry) {
    parts.push(expiry.label)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

interface TabErrorBoundaryProps {
  resetKey: string
  retryLabel: string
  fallbackLabel: string
  children: ReactNode
}

interface TabErrorBoundaryState {
  hasError: boolean
}

class TabErrorBoundary extends Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  state: TabErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): TabErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Isolated per-tab recovery boundary; prevents a single lazy-chunk failure from crashing the shell.
  }

  componentDidUpdate(prevProps: TabErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-tab-error-boundary=""
          className="bento-panel mx-auto my-6 flex max-w-md flex-col items-center gap-3 rounded-[var(--r-panel)] p-6 text-center"
        >
          <p className="text-sm font-medium text-[var(--prisme-ink)]">
            {this.props.fallbackLabel}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false })}
            className="crystal-glass-btn lg-press inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-full px-5 text-xs font-semibold text-[var(--prisme-ink)]"
          >
            {this.props.retryLabel}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export function App() {
  const { t, locale, langPref, setLangPref } = useI18n()
  const [activeTab, setActiveTab] = useState<NavTab>('overview')
  const [tabSettled, setTabSettled] = useState(true)
  const tabSettleTimerRef = useRef<number | null>(null)
  const [navDirection, setNavDirection] = useState<-1 | 0 | 1>(0)
  const [tabTransitionClass, setTabTransitionClass] = useState<string | null>(null)
  const [leavingTab, setLeavingTab] = useState<{
    id: NavTab
    exitClass: string
    scrollDeltaY: number
  } | null>(null)
  const leavingTabRef = useRef<{
    id: NavTab
    exitClass: string
    scrollDeltaY: number
  } | null>(null)
  const leavingTimerRef = useRef<number | null>(null)
  const pointerSwitchedTabRef = useRef<NavTab | null>(null)
  const networkReturnTabRef = useRef<NavTab>('overview')
  const [overviewEditing, setOverviewEditing] = useState(false)
  const [appHidden, setAppHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false
  )
  const appHiddenRef = useRef(appHidden)
  appHiddenRef.current = appHidden
  const [isWideNav, setIsWideNav] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 720px)').matches
      : false
  )
  const [visitedTabs, setVisitedTabs] = useState<
    Record<'proxies' | 'profiles' | 'settings' | 'companion', boolean>
  >({
    proxies: false,
    profiles: false,
    settings: false,
    companion: false,
  })
  const [coreResetKey, setCoreResetKey] = useState(0)
  const coreResetKeyRef = useRef(0)
  const lastGeneralCoreKeyRef = useRef(0)

  const [settingsNavSignal, setSettingsNavSignal] = useState<{
    category: SettingsCategory
    seq: number
  }>({ category: 'general', seq: 0 })
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('general')
  const [labSubTabSignal, setLabSubTabSignal] = useState<
    { subTab: LocalLabSubTab; seq: number } | undefined
  >(undefined)
  const labSubTabSeqRef = useRef(0)
  const pendingLabSubTabRef = useRef<LocalLabSubTab | null>(null)
  const labCardFocusCounterRef = useRef(0)
  const [labCardFocusSeq, setLabCardFocusSeq] = useState(0)
  const handleConsumeLabCardFocus = useCallback(() => {
    setLabCardFocusSeq(0)
  }, [])
  const proxiesBackPopRef = useRef<(() => boolean) | null>(null)
  const [langMenuOpen, setLangMenuOpen] = useState(false)
  const [langInitialActiveIndex, setLangInitialActiveIndex] = useState<number | undefined>(
    undefined
  )
  const langTriggerRef = useRef<HTMLButtonElement | null>(null)
  const langListId = useId()
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const profileTriggerRef = useRef<HTMLButtonElement | null>(null)
  const profileListId = useId()
  const [prefs, setPrefs] = useState<OpticalPreferences>(() => loadOpticalPrefs())
  const prevLabEnabledRef = useRef<boolean | undefined>(prefs.labEnabled)
  const [isDark, setIsDark] = useState<boolean>(false)
  const [accentHex, setAccentHex] = useState<string>('#A67C46')

  // Boot-time spring easing var, .lg-press coordinate tracking, visibility/trim & breakpoint sync
  useEffect(() => {
    applyMotionSpringVar()
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null
      const hit = target?.closest<HTMLElement>('.lg-press, .prisme-chip')
      if (!hit) return
      const r = hit.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return
      hit.style.setProperty('--px', `${Math.round(e.clientX - r.left)}px`)
      hit.style.setProperty('--py', `${Math.round(e.clientY - r.top)}px`)
    }
    const onVisChange = () => setAppHidden(document.hidden)
    const onRestoreVisible = () => {
      if (!document.hidden) setAppHidden(false)
    }
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(min-width: 720px)')
        : null
    const onMqChange = () => {
      if (mq) setIsWideNav(mq.matches)
    }
    if (mq) setIsWideNav(mq.matches)
    let trimming = false
    window.__prismeMemoryTrim = (level: number) => {
      if (trimming) return
      trimming = true
      try {
        if (level >= 20 && !appHiddenRef.current) {
          appHiddenRef.current = true
          flushSync(() => setAppHidden(true))
        }
        window.dispatchEvent(new CustomEvent('prisme-memory-trim', { detail: { level } }))
      } finally {
        trimming = false
      }
    }
    ;(window as Window & { __prismeAppResume?: () => void }).__prismeAppResume = () => {
      appHiddenRef.current = false
      setAppHidden(false)
      window.dispatchEvent(new Event('prisme-app-resume'))
    }
    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('pageshow', onRestoreVisible)
    window.addEventListener('focus', onRestoreVisible)
    mq?.addEventListener('change', onMqChange)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('pageshow', onRestoreVisible)
      window.removeEventListener('focus', onRestoreVisible)
      mq?.removeEventListener('change', onMqChange)
      if (tabSettleTimerRef.current !== null) {
        window.clearTimeout(tabSettleTimerRef.current)
        tabSettleTimerRef.current = null
      }
      if (leavingTimerRef.current !== null) {
        window.clearTimeout(leavingTimerRef.current)
        leavingTimerRef.current = null
      }
      delete window.__prismeMemoryTrim
      delete (window as Window & { __prismeAppResume?: () => void }).__prismeAppResume
    }
  }, [])

  // Idle preload of secondary dock view chunks for instant 0ms first visit (NetworkView remains strictly on-demand)
  useEffect(() => {
    const preload = () => {
      void import('@/views/ProxiesView')
      void import('@/views/ProfilesBypassView')
      void import('@/views/CompanionChatView')
      void import('@/views/SettingsView')
    }
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(preload, { timeout: 650 })
      return () => w.cancelIdleCallback?.(idleId)
    }
    const timer = window.setTimeout(preload, 650)
    return () => window.clearTimeout(timer)
  }, [])

  const [vpn, setVpn] = useState<VpnStatus>(() => concordRpc.getVpnState())
  const [vpnSyncedAtMs, setVpnSyncedAtMs] = useState<number>(() => Date.now())
  const [vpnSettings, setVpnSettings] = useState<VpnSettings>(() => concordRpc.getVpnSettings())
  const [processMem, setProcessMem] = useState<ProcessMemoryInfo | null>(() =>
    concordRpc.isNative ? null : concordRpc.getProcessMemoryInfo()
  )
  const [general, setGeneral] = useState<GeneralState>({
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
    tun: { enable: false, device: 'tun0', autoRoute: true, mtu: 1500 },
    selections: {},
  })
  const [stats, setStats] = useState<CoreStats | null>(null)
  const [proxyGroups, setProxyGroups] = useState<ProxyGroups>({
    order: [],
    groups: [],
    nodes: [],
  })
  const [delays, setDelays] = useState<Record<string, number>>({})
  const [batchTesting, setBatchTesting] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null)
  const delayBatchCancelRef = useRef<(() => void) | null>(null)
  const delayEpochRef = useRef(0)
  const delayHydrateEpochRef = useRef(0)
  const proxyStatesTimerRef = useRef<number | null>(null)
  const testUrlRef = useRef<string>(vpnSettings.testUrl)
  testUrlRef.current = vpnSettings.testUrl

  const [pinnedNodes, setPinnedNodes] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(PINNED_NODES_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })
  const [rulesCount, setRulesCount] = useState<number>(0)
  const [modules, setModules] = useState<MitmModuleStatus[]>([])
  const [composeReport, setComposeReport] = useState<ComposeReport | null>(() =>
    concordRpc.isNative ? null : concordRpc.getDemoComposeReport()
  )
  const [warnings, setWarnings] = useState<CoreWarning[]>([])
  const [services, setServices] = useState<ServiceProbeItem[]>([])
  const [probingServices, setProbingServices] = useState(false)
  const [outboundIp, setOutboundIp] = useState<OutboundIpResult | null>(null)
  const [probingIp, setProbingIp] = useState(false)

  const [profiles, setProfiles] = useState<ProfileRecord[]>([])
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null)
  const [switchingProfileId, setSwitchingProfileId] = useState<string | null>(null)
  const [refreshingProfileId, setRefreshingProfileId] = useState<string | null>(null)
  const switchingProfileIdRef = useRef<string | null>(null)
  const refreshingProfileIdRef = useRef<string | null>(null)
  switchingProfileIdRef.current = switchingProfileId
  refreshingProfileIdRef.current = refreshingProfileId
  const profileSwitchSeqRef = useRef(0)
  const profileRefreshSeqRef = useRef(0)
  const [apps, setApps] = useState<InstalledAppInfo[]>([])
  const [appsLoading, setAppsLoading] = useState<boolean>(false)
  const appsLoadedRef = useRef(false)
  const appsLoadingRef = useRef(false)
  const appsRetryPendingRef = useRef(false)
  const appsLoadEpochRef = useRef(0)
  const [bypassPackages, setBypassPackages] = useState<string[]>([])
  const [bypassDirty, setBypassDirty] = useState(false)

  const [pendingDeepLink, setPendingDeepLink] = useState<DeepLinkPayload | null>(null)
  const [importingDeepLink, setImportingDeepLink] = useState(false)
  const importingDeepLinkRef = useRef(false)

  const [packs, setPacks] = useState<InstalledPack[]>([])
  const [activePackId, setActivePackId] = useState<string | null>(null)
  const [presetAvatarEnabled, setPresetAvatarEnabled] = useState<boolean>(() =>
    loadPresetAvatarEnabled()
  )
  const [homeLayout, setHomeLayout] = useState<HomeWidgetConfig[]>(() => loadHomeLayout())

  const homeLayoutRef = useRef<HomeWidgetConfig[]>(homeLayout)
  homeLayoutRef.current = homeLayout
  const vpnSettingsRef = useRef<VpnSettings>(vpnSettings)
  vpnSettingsRef.current = vpnSettings
  const vpnRef = useRef<VpnStatus>(vpn)
  const prefsRef = useRef<OpticalPreferences>(prefs)
  prefsRef.current = prefs
  const langPrefRef = useRef<LanguagePreference>(langPref)
  langPrefRef.current = langPref
  const packsRef = useRef<InstalledPack[]>(packs)
  packsRef.current = packs
  const activePackIdRef = useRef<string | null>(activePackId)
  activePackIdRef.current = activePackId
  const bypassPackagesRef = useRef<string[]>(bypassPackages)
  bypassPackagesRef.current = bypassPackages
  const appsCountRef = useRef<number>(apps.length)
  appsCountRef.current = apps.length
  const tRef = useRef(t)
  tRef.current = t
  const overviewEditingRef = useRef(overviewEditing)
  overviewEditingRef.current = overviewEditing
  const pendingDeepLinkRef = useRef<DeepLinkPayload | null>(pendingDeepLink)
  pendingDeepLinkRef.current = pendingDeepLink

  const snapshotSeqRef = useRef(0)
  const selectSeqRef = useRef(0)
  const modeSeqRef = useRef(0)
  const settingsSeqRef = useRef(0)
  const activeProfileEpochRef = useRef(0)
  const ipProbeSeqRef = useRef(0)
  const svcProbeSeqRef = useRef(0)
  const ipProbeAbortRef = useRef<AbortController | null>(null)
  const svcProbeAbortRef = useRef<AbortController | null>(null)
  const delayTimesRef = useRef<Record<string, number>>({})
  const activeProfileIdRef = useRef<string | null>(activeProfileId)
  activeProfileIdRef.current = activeProfileId
  const activeProbeTargetRef = useRef<string>('')
  const prevTestUrlEffectRef = useRef<string | null>(null)
  const prevProfileIdRef = useRef<string | null | undefined>(undefined)
  const prevActiveNodeRef = useRef<string | null>(null)
  const prevBackdropIntensityRef = useRef<number | null>(null)
  const tabScrollRef = useRef<Partial<Record<NavTab, number>>>({})
  const companionReturnTabRef = useRef<NavTab>('overview')
  const returnTabRef = useRef<NavTab | null>(null)
  const profilesCountRef = useRef<number | null>(null)
  const autoProbeGenRef = useRef(0)
  const autoProbedRef = useRef(false)
  const autoProbeInFlightRef = useRef(false)
  const autoProbeCompletedRef = useRef(false)
  const autoProbeResetTimerRef = useRef<number | null>(null)
  const [autoProbeTick, setAutoProbeTick] = useState(0)

  const [settingsSavedAt, setSettingsSavedAt] = useState<number>(0)
  const [aiRecentLogs, setAiRecentLogs] = useState<LogEntry[]>([])
  const [aiTailscaleState, setAiTailscaleState] = useState<MeshState>('stopped')

  const bumpCoreResetKey = useCallback(() => {
    coreResetKeyRef.current += 1
    setCoreResetKey(coreResetKeyRef.current)
  }, [])

  const applyGeneralState = useCallback((next: GeneralState, expectedCoreKey?: number) => {
    if (expectedCoreKey !== undefined && expectedCoreKey !== coreResetKeyRef.current) return
    const currentCoreKey = coreResetKeyRef.current
    setGeneral((prev) => {
      if (lastGeneralCoreKeyRef.current !== currentCoreKey) {
        lastGeneralCoreKeyRef.current = currentCoreKey
        return next
      }
      if (typeof next.seq === 'number' && typeof prev.seq === 'number' && next.seq < prev.seq) {
        return prev
      }
      return next
    })
  }, [])

  const applyProcessMem = useCallback((next: ProcessMemoryInfo | null) => {
    setProcessMem((prev) => {
      if (prev === next) return prev
      if (!prev || !next) return next
      if (
        prev.uiProcess.pid === next.uiProcess.pid &&
        prev.uiProcess.totalPssKb === next.uiProcess.totalPssKb &&
        prev.uiProcess.graphicsPssKb === next.uiProcess.graphicsPssKb &&
        prev.vpnProcess.pid === next.vpnProcess.pid &&
        prev.vpnProcess.running === next.vpnProcess.running &&
        prev.vpnProcess.totalPssKb === next.vpnProcess.totalPssKb &&
        prev.vpnProcess.nativePssKb === next.vpnProcess.nativePssKb
      ) {
        return prev
      }
      return next
    })
  }, [])

  const navItems = useMemo(() => {
    if (!vpnSettings.aiEnabled) return BASE_NAV_ITEMS
    return [
      BASE_NAV_ITEMS[0],
      BASE_NAV_ITEMS[1],
      COMPANION_NAV_ITEM,
      BASE_NAV_ITEMS[2],
      BASE_NAV_ITEMS[3],
    ]
  }, [vpnSettings.aiEnabled])

  const activeTabRef = useRef<NavTab>(activeTab)
  activeTabRef.current = activeTab
  const navItemsRef = useRef(navItems)
  navItemsRef.current = navItems

  // Release inactive heavy caches on backgrounding / trim, and evict inactive visitedTabs ONLY under true OS memory pressure (excluding TRIM_MEMORY_UI_HIDDEN = 20)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMemoryTrim = (event: Event) => {
      const detail = (event as CustomEvent<{ level?: number }>).detail
      const level = typeof detail?.level === 'number' ? detail.level : 0
      const currentTab = activeTabRef.current
      if (currentTab !== 'profiles' && (level === 0 || level >= 15)) {
        appsLoadEpochRef.current += 1
        appsLoadedRef.current = false
        appsCountRef.current = 0
        setApps((prev) => (prev.length > 0 ? [] : prev))
      }
      if (currentTab !== 'companion' && (level === 0 || level >= 15)) {
        setAiRecentLogs((prev) => (prev.length > 0 ? [] : prev))
      }
      if (level === 15 || level >= 40) {
        setVisitedTabs((prev) => {
          const next = {
            proxies: currentTab === 'proxies',
            profiles: currentTab === 'profiles',
            settings: currentTab === 'settings',
            companion: currentTab === 'companion',
          }
          if (
            prev.proxies === next.proxies &&
            prev.profiles === next.profiles &&
            prev.settings === next.settings &&
            prev.companion === next.companion
          ) {
            return prev
          }
          return next
        })
      }
    }
    window.addEventListener('prisme-memory-trim', onMemoryTrim)
    return () => window.removeEventListener('prisme-memory-trim', onMemoryTrim)
  }, [])

  const clearLeavingTab = useCallback((panelId?: NavTab) => {
    setLeavingTab((prev) => {
      if (!prev) return null
      if (panelId && prev.id !== panelId) return prev
      leavingTabRef.current = null
      if (leavingTimerRef.current !== null) {
        window.clearTimeout(leavingTimerRef.current)
        leavingTimerRef.current = null
      }
      return null
    })
  }, [])

  const navigateToTab = useCallback(
    (
      requestedTab: NavTab,
      options?: {
        preserveReturn?: boolean
        preserveCompanionReturn?: boolean
        labSubTab?: LocalLabSubTab
        allowOnDemandNetwork?: boolean
      }
    ) => {
      const currentTab = activeTabRef.current
      let nextTab: NavTab = requestedTab
      if (nextTab === 'companion' && !vpnSettingsRef.current.aiEnabled) {
        return
      }
      if (nextTab === 'network') {
        if (!prefsRef.current.labEnabled && !options?.allowOnDemandNetwork) {
          if (options?.labSubTab) {
            pendingLabSubTabRef.current = options.labSubTab
            labSubTabSeqRef.current += 1
            setLabSubTabSignal({ subTab: options.labSubTab, seq: labSubTabSeqRef.current })
          }
          labCardFocusCounterRef.current += 1
          setLabCardFocusSeq(labCardFocusCounterRef.current)
          notifyInfo(tRef.current('settings.lab.disabledToast'))
          if (currentTab === 'settings') {
            return
          }
          nextTab = 'settings'
        } else {
          const targetLabSubTab = options?.labSubTab ?? pendingLabSubTabRef.current ?? undefined
          pendingLabSubTabRef.current = null
          if (targetLabSubTab) {
            labSubTabSeqRef.current += 1
            setLabSubTabSignal({ subTab: targetLabSubTab, seq: labSubTabSeqRef.current })
          } else if (currentTab !== 'network') {
            setLabSubTabSignal(undefined)
          }
        }
      } else if (nextTab !== 'settings') {
        pendingLabSubTabRef.current = null
        setLabCardFocusSeq(0)
      }
      if (nextTab === currentTab) {
        if (typeof window !== 'undefined' && window.scrollY > 0) {
          window.scrollTo({ top: 0, behavior: 'smooth' })
        }
        return
      }

      const oldScrollY = typeof window !== 'undefined' ? window.scrollY : 0
      if (typeof window !== 'undefined') {
        tabScrollRef.current[currentTab] = oldScrollY
      }
      const targetScrollY =
        nextTab === 'companion' || nextTab === 'network'
          ? 0
          : (tabScrollRef.current[nextTab] ?? 0)
      const scrollDeltaY = targetScrollY - oldScrollY

      if (!options?.preserveReturn) {
        returnTabRef.current = null
      }

      if (!options?.preserveCompanionReturn) {
        if (nextTab === 'companion') {
          companionReturnTabRef.current = currentTab
        } else if (currentTab !== 'companion') {
          companionReturnTabRef.current = 'overview'
        }
      }

      const useFade = (prefsRef.current.tabTransition ?? 'slide') === 'fade'
      let dir: -1 | 0 | 1
      let enterClass: string
      let exitClass: string
      if (nextTab === 'network' || currentTab === 'network') {
        dir = nextTab === 'network' ? 1 : -1
        enterClass = 'prisme-page-enter-fade'
        exitClass = 'prisme-page-exit-fade'
      } else {
        const items = navItemsRef.current
        const oldIdx = items.findIndex((item) => item.id === currentTab)
        const newIdx = items.findIndex((item) => item.id === nextTab)
        dir = oldIdx >= 0 && newIdx >= 0 && newIdx !== oldIdx ? (newIdx > oldIdx ? 1 : -1) : 0
        if (useFade || dir === 0) {
          enterClass = 'prisme-page-enter-fade'
          exitClass = 'prisme-page-exit-fade'
        } else if (dir > 0) {
          enterClass = 'prisme-page-enter-right'
          exitClass = 'prisme-page-exit-left'
        } else {
          enterClass = 'prisme-page-enter-left'
          exitClass = 'prisme-page-exit-right'
        }
      }

      if (
        nextTab === 'proxies' ||
        nextTab === 'profiles' ||
        nextTab === 'settings' ||
        nextTab === 'companion'
      ) {
        setVisitedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }))
      }
      if (nextTab === 'profiles' && !appsLoadedRef.current) {
        setAppsLoading(true)
      }
      if (currentTab === 'overview' && overviewEditingRef.current) {
        setOverviewEditing(false)
      }
      if (tabSettleTimerRef.current !== null) {
        window.clearTimeout(tabSettleTimerRef.current)
        tabSettleTimerRef.current = null
      }
      if (leavingTimerRef.current !== null) {
        window.clearTimeout(leavingTimerRef.current)
        leavingTimerRef.current = null
      }

      const reducedMotion = prefersReducedMotion()
      const skipDualExit = prefsRef.current.reducedEffects || reducedMotion

      if (leavingTabRef.current?.id === nextTab) {
        leavingTabRef.current = null
        setLeavingTab(null)
      }

      if (skipDualExit) {
        leavingTabRef.current = null
        setLeavingTab(null)
        setTabSettled(true)
        if (reducedMotion) {
          setTabTransitionClass(null)
        } else {
          setTabTransitionClass(enterClass)
          tabSettleTimerRef.current = window.setTimeout(() => {
            tabSettleTimerRef.current = null
            setTabTransitionClass(null)
          }, 460)
        }
      } else {
        if (typeof window !== 'undefined') {
          ;(window as unknown as { __prismeTabTransitionUntil?: number }).__prismeTabTransitionUntil =
            Date.now() + 480
        }
        const nextLeaving = { id: currentTab, exitClass, scrollDeltaY }
        leavingTabRef.current = nextLeaving
        setLeavingTab(nextLeaving)
        leavingTimerRef.current = window.setTimeout(() => {
          leavingTimerRef.current = null
          clearLeavingTab(currentTab)
        }, 460)
        setTabSettled(false)
        setTabTransitionClass(enterClass)
        tabSettleTimerRef.current = window.setTimeout(() => {
          tabSettleTimerRef.current = null
          setTabSettled(true)
          setTabTransitionClass(null)
        }, 460)
      }

      setNavDirection(dir)
      activeTabRef.current = nextTab
      setActiveTab(nextTab)
    },
    [clearLeavingTab]
  )

  // Synchronous pre-paint scroll restoration prevents 1-frame scroll jumps & spurious Live2D scroll pauses
  const prevScrolledTabRef = useRef<NavTab>(activeTab)
  useLayoutEffect(() => {
    if (prevScrolledTabRef.current === activeTab) return
    prevScrolledTabRef.current = activeTab
    if (typeof window === 'undefined') return
    const targetY =
      activeTab === 'companion' || activeTab === 'network'
        ? 0
        : (tabScrollRef.current[activeTab] ?? 0)
    if (Math.abs(window.scrollY - targetY) < 1) return
    window.__prismeProgrammaticScrollAt = Date.now()
    window.scrollTo({ top: targetY, behavior: 'auto' })
  }, [activeTab])

  // Cancel any in-flight tab transition classes if user switches Slide/Fade or Lite Mode mid-animation
  useEffect(() => {
    setTabTransitionClass(null)
    clearLeavingTab()
  }, [prefs.tabTransition, prefs.reducedEffects, clearLeavingTab])

  const openSettingsCategory = useCallback(
    (category: SettingsCategory) => {
      const fromTab = activeTabRef.current
      if (fromTab !== 'settings') {
        returnTabRef.current = fromTab
      }
      setSettingsCategory(category)
      setSettingsNavSignal((prev) => ({ category, seq: prev.seq + 1 }))
      navigateToTab('settings', { preserveReturn: true, preserveCompanionReturn: true })
    },
    [navigateToTab]
  )

  const handleBackFromNetwork = useCallback(() => {
    const candidate = networkReturnTabRef.current
    const target: NavTab =
      candidate && candidate !== 'network' && (candidate !== 'companion' || vpnSettingsRef.current.aiEnabled)
        ? candidate
        : 'overview'
    navigateToTab(target)
  }, [navigateToTab])

  const handleCompanionBack = useCallback(() => {
    const target: NavTab =
      companionReturnTabRef.current && companionReturnTabRef.current !== 'companion'
        ? companionReturnTabRef.current
        : 'overview'
    companionReturnTabRef.current = 'overview'
    navigateToTab(
      target,
      target === 'network' ? { allowOnDemandNetwork: true } : undefined
    )
  }, [navigateToTab])

  // If user disables AI Companion while on the dedicated Companion tab, fall back cleanly to Overview
  useEffect(() => {
    if (!vpnSettings.aiEnabled) {
      setVisitedTabs((prev) => (prev.companion ? { ...prev, companion: false } : prev))
      if (leavingTabRef.current?.id === 'companion') {
        clearLeavingTab('companion')
      }
      if (activeTab === 'companion') {
        if (tabSettleTimerRef.current !== null) {
          window.clearTimeout(tabSettleTimerRef.current)
          tabSettleTimerRef.current = null
        }
        clearLeavingTab()
        setTabSettled(true)
        setNavDirection(-1)
        setTabTransitionClass(null)
        activeTabRef.current = 'overview'
        setActiveTab('overview')
      }
    }
  }, [vpnSettings.aiEnabled, activeTab, clearLeavingTab])

  // If Concord Lab transitions from enabled -> disabled while inside NetworkView (e.g. via prefs JSON import), exit back to Settings
  useEffect(() => {
    const wasEnabled = prevLabEnabledRef.current
    prevLabEnabledRef.current = prefs.labEnabled
    if (wasEnabled && !prefs.labEnabled && activeTab === 'network') {
      navigateToTab('settings')
    }
  }, [prefs.labEnabled, activeTab, navigateToTab])

  const handleSetPresetAvatarEnabled = useCallback((enabled: boolean) => {
    setPresetAvatarEnabled(enabled)
    savePresetAvatarEnabled(enabled)
  }, [])

  const customActivePack = useMemo(
    () => packs.find((p) => p.id === activePackId) ?? null,
    [packs, activePackId]
  )

  const effectiveActivePack = useMemo(
    () => customActivePack ?? (presetAvatarEnabled ? BUILTIN_PRESET_PACK : null),
    [customActivePack, presetAvatarEnabled]
  )

  const hasActivePackVisual = useMemo(
    () => packHasCompanionVisual(effectiveActivePack),
    [effectiveActivePack]
  )

  // Theme & accent sync (touches documentElement ONLY when themeMode/accent changes -> 0 invalidateAll storms on slider drags).
  // Built-in preset pack never overrides the user's chosen accent color.
  useEffect(() => {
    const accentOverride =
      effectiveActivePack?.source === 'preset' ? undefined : effectiveActivePack?.accentHex
    const sync = () => {
      const applied = applyThemeToDocument(
        { themeMode: prefs.themeMode, accentId: prefs.accentId },
        accentOverride
      )
      setIsDark(applied.isDark)
      setAccentHex(applied.accentHex)
      concordRpc.setSystemBarStyle(applied.isDark)
    }
    sync()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [prefs.themeMode, prefs.accentId, effectiveActivePack?.source, effectiveActivePack?.accentHex])

  // Optical surface vars & Lite Mode write strictly to document.body (outside engine.ts documentElement style observer)
  useEffect(() => {
    applyOpticalSurfaceVars(isDark, {
      glassTint: prefs.glassTint,
      glassBlur: prefs.glassBlur,
      backdropIntensity: prefs.backdropIntensity,
    })
    applyLiteMode(prefs.reducedEffects)
  }, [isDark, prefs.glassTint, prefs.glassBlur, prefs.backdropIntensity, prefs.reducedEffects])

  // Debounced single resize pulse after wallpaper backdropIntensity settles so Clear Liquid Glass snapshots stay crisp
  useEffect(() => {
    if (prevBackdropIntensityRef.current === null) {
      prevBackdropIntensityRef.current = prefs.backdropIntensity
      return
    }
    if (prevBackdropIntensityRef.current === prefs.backdropIntensity) return
    prevBackdropIntensityRef.current = prefs.backdropIntensity
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event('resize'))
    }, 220)
    return () => window.clearTimeout(timer)
  }, [prefs.backdropIntensity])

  const updatePrefs = useCallback((patch: Partial<OpticalPreferences>) => {
    const next = sanitizeOpticalPrefs({ ...prefsRef.current, ...patch }, prefsRef.current)
    prefsRef.current = next
    saveOpticalPrefs(next)
    setPrefs(next)
    setSettingsSavedAt(Date.now())
  }, [])

  const handleChangeHomeLayout = useCallback(
    (
      updater: HomeWidgetConfig[] | ((prev: HomeWidgetConfig[]) => HomeWidgetConfig[]),
      options?: { persist?: boolean }
    ) => {
      const shouldPersist = options?.persist !== false
      setHomeLayout((prev) => {
        const rawNext = typeof updater === 'function' ? updater(prev) : updater
        const clean = normalizeHomeLayout(rawNext)
        homeLayoutRef.current = clean
        if (shouldPersist) saveHomeLayout(clean)
        return clean
      })
    },
    []
  )

  const handleCommitHomeLayout = useCallback(() => {
    saveHomeLayout(homeLayoutRef.current)
  }, [])

  const handleResetHomeLayout = useCallback(() => {
    const previous = homeLayoutRef.current.map((w) => ({ ...w }))
    const fresh = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    homeLayoutRef.current = fresh
    setHomeLayout(fresh)
    saveHomeLayout(fresh)
    toast.info(tRef.current('overview.resetLayout'), {
      id: 'prisme-layout-reset',
      duration: 4500,
      action: {
        label: tRef.current('common.undo'),
        onAction: () => {
          const restored = normalizeHomeLayout(previous)
          homeLayoutRef.current = restored
          setHomeLayout(restored)
          saveHomeLayout(restored)
        },
      },
    })
  }, [])

  const cancelActiveDelayTests = useCallback(() => {
    delayEpochRef.current += 1
    delayHydrateEpochRef.current += 1
    if (proxyStatesTimerRef.current !== null) {
      window.clearTimeout(proxyStatesTimerRef.current)
      proxyStatesTimerRef.current = null
    }
    const cancel = delayBatchCancelRef.current
    if (cancel) {
      delayBatchCancelRef.current = null
      cancel()
    }
    setBatchTesting(false)
    setBatchProgress(null)
  }, [])

  const resetProbeState = useCallback(() => {
    ipProbeSeqRef.current += 1
    svcProbeSeqRef.current += 1
    ipProbeAbortRef.current?.abort()
    ipProbeAbortRef.current = null
    svcProbeAbortRef.current?.abort()
    svcProbeAbortRef.current = null
    setProbingIp(false)
    setProbingServices(false)
    setOutboundIp(null)
    setServices([])
  }, [])

  const clearEmptyProfileCoreState = useCallback(() => {
    snapshotSeqRef.current += 1
    activeProfileEpochRef.current += 1
    autoProbeGenRef.current += 1
    if (autoProbeResetTimerRef.current !== null) {
      window.clearTimeout(autoProbeResetTimerRef.current)
      autoProbeResetTimerRef.current = null
    }
    autoProbedRef.current = false
    autoProbeInFlightRef.current = false
    autoProbeCompletedRef.current = false
    cancelActiveDelayTests()
    delayTimesRef.current = {}
    setDelays({})
    resetProbeState()
    resetLiveTrafficFeed()
    setProxyGroups({ order: [], groups: [], nodes: [] })
    setRulesCount(0)
    setWarnings([])
    setGeneral((prev) =>
      Object.keys(prev.selections).length > 0 ? { ...prev, selections: {} } : prev
    )
  }, [cancelActiveDelayTests, resetProbeState])

  const reloadProfiles = useCallback(() => {
    const res = concordRpc.listProfiles()
    profilesCountRef.current = res.profiles.length
    activeProfileIdRef.current = res.activeId
    setProfiles(res.profiles)
    setActiveProfileId(res.activeId)
    if (res.profiles.length === 0 && res.activeId === null) {
      clearEmptyProfileCoreState()
    }
    return res
  }, [clearEmptyProfileCoreState])

  const applyVpnTransition = useCallback(
    (
      nextVpn: VpnStatus,
      options?: { notifyConnectToast?: boolean; forceCoreReset?: boolean }
    ) => {
      const prevState = vpnRef.current.state
      const prevProfileId = vpnRef.current.activeProfileId
      vpnRef.current = nextVpn
      setVpn(nextVpn)
      setVpnSyncedAtMs(Date.now())

      if (nextVpn.activeProfileId !== undefined && nextVpn.activeProfileId !== prevProfileId) {
        activeProfileIdRef.current = nextVpn.activeProfileId
        setActiveProfileId(nextVpn.activeProfileId)
      }

      const transitionedToConnected = prevState !== 'CONNECTED' && nextVpn.state === 'CONNECTED'
      const transitionedToInactive =
        prevState !== nextVpn.state &&
        (nextVpn.state === 'OFF' || nextVpn.state === 'STOPPING' || nextVpn.state === 'ERROR')

      if (transitionedToConnected) {
        setBypassDirty(false)
        bumpCoreResetKey()
        if (options?.notifyConnectToast && concordRpc.isNative && prevState === 'STARTING') {
          notifySuccess(tRef.current('toast.vpnConnected'))
        }
      } else if (transitionedToInactive) {
        autoProbeGenRef.current += 1
        if (autoProbeResetTimerRef.current !== null) {
          window.clearTimeout(autoProbeResetTimerRef.current)
          autoProbeResetTimerRef.current = null
        }
        autoProbedRef.current = false
        autoProbeInFlightRef.current = false
        autoProbeCompletedRef.current = false
        setBypassDirty(false)
        bumpCoreResetKey()
        cancelActiveDelayTests()
        resetProbeState()
        resetLiveTrafficFeed()
      } else if (options?.forceCoreReset) {
        bumpCoreResetKey()
        resetLiveTrafficFeed()
      }
    },
    [bumpCoreResetKey, cancelActiveDelayTests, resetProbeState]
  )

  const hydrateDelays = useCallback(
    (
      entries: ReadonlyArray<DelayHistoryCarrier>,
      preferredUrl = testUrlRef.current,
      replace = false
    ) => {
      const strictUrl = Boolean(preferredUrl?.trim())
      const extracted = extractDelaysWithTimestamps(entries, preferredUrl, strictUrl)
      if (!replace && Object.keys(extracted).length === 0) return

      if (replace) {
        const nextDelays: Record<string, number> = {}
        const nextTimes: Record<string, number> = {}
        for (const [name, rec] of Object.entries(extracted)) {
          nextDelays[name] = rec.value
          nextTimes[name] = rec.time
        }
        delayTimesRef.current = nextTimes
        setDelays(nextDelays)
        return
      }

      setDelays((prev) => {
        let changed = false
        const next = { ...prev }
        const times = delayTimesRef.current
        for (const [name, rec] of Object.entries(extracted)) {
          const prevTime = times[name] ?? -1
          if (
            next[name] === undefined ||
            (rec.time > 0 && rec.time > prevTime && next[name] !== rec.value)
          ) {
            next[name] = rec.value
            if (rec.time > prevTime) times[name] = rec.time
            changed = true
          }
        }
        return changed ? next : prev
      })
    },
    []
  )

  const refreshCoreSnapshot = useCallback(async () => {
    const seq = ++snapshotSeqRef.current
    const coreKey = coreResetKeyRef.current
    const hydrateEpoch = delayHydrateEpochRef.current
    const preferredUrl = testUrlRef.current
    const [gen, st, grps, pStates, warns, mods] = await Promise.allSettled([
      concordRpc.getGeneralState(),
      concordRpc.getCoreStats(),
      concordRpc.getProxyGroups(),
      concordRpc.getProxyStates(),
      concordRpc.getLastWarnings(),
      concordRpc.getMitmModuleStatus(),
    ])
    if (seq !== snapshotSeqRef.current) return
    const noProfiles = profilesCountRef.current === 0 && activeProfileIdRef.current === null
    if (gen.status === 'fulfilled') {
      applyGeneralState(noProfiles ? { ...gen.value, selections: {} } : gen.value, coreKey)
    }
    if (st.status === 'fulfilled') {
      setStats(st.value)
      if (typeof st.value.rules?.mainCount === 'number' && Number.isFinite(st.value.rules.mainCount)) {
        setRulesCount(st.value.rules.mainCount)
      }
    }
    if (noProfiles) {
      setProxyGroups({ order: [], groups: [], nodes: [] })
      setRulesCount(0)
      setWarnings([])
    } else {
      if (grps.status === 'fulfilled') {
        setProxyGroups(grps.value)
        if (hydrateEpoch === delayHydrateEpochRef.current) {
          hydrateDelays([...grps.value.groups, ...grps.value.nodes], preferredUrl)
        }
      }
      if (pStates.status === 'fulfilled' && hydrateEpoch === delayHydrateEpochRef.current) {
        hydrateDelays(pStates.value.proxies, preferredUrl)
      }
      if (warns.status === 'fulfilled') setWarnings(warns.value)
    }
    if (mods.status === 'fulfilled') setModules(mods.value)
    void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
  }, [applyGeneralState, hydrateDelays, applyProcessMem])

  const loadInstalledApps = useCallback(() => {
    if (appsLoadingRef.current) {
      appsRetryPendingRef.current = true
      return
    }
    appsRetryPendingRef.current = false
    appsLoadingRef.current = true
    appsLoadedRef.current = true
    const loadEpoch = appsLoadEpochRef.current
    setAppsLoading(true)
    void concordRpc
      .listInstalledApps()
      .then((list) => {
        if (loadEpoch !== appsLoadEpochRef.current || activeTabRef.current !== 'profiles') {
          appsLoadedRef.current = false
          return
        }
        appsCountRef.current = list.length
        setApps(list)
        if (list.length === 0) {
          appsLoadedRef.current = false
        }
      })
      .catch(() => {
        appsLoadedRef.current = false
      })
      .finally(() => {
        appsLoadingRef.current = false
        const shouldRetry =
          appsRetryPendingRef.current &&
          appsCountRef.current === 0 &&
          activeTabRef.current === 'profiles'
        appsRetryPendingRef.current = false
        if (shouldRetry) {
          loadInstalledApps()
        } else {
          setAppsLoading(false)
        }
      })
  }, [])

  // Lazily fetch installed Android apps only when the Profiles & Bypass tab is first opened
  useEffect(() => {
    if (activeTab === 'profiles' && !appsLoadedRef.current) {
      loadInstalledApps()
    }
  }, [activeTab, loadInstalledApps])

  const handleIncomingDeepLink = useCallback(
    (payload: DeepLinkPayload) => {
      if (!payload?.url?.trim()) return
      navigateToTab('profiles')
      setPendingDeepLink(payload)
    },
    [navigateToTab]
  )

  // Android predictive back gesture handler: Dialog/Popover -> Overview edit -> Lab -> returnTab/prevTab -> overview -> OS exit
  useEffect(() => {
    return concordRpc.setBackHandler(() => {
      if (pendingDeepLinkRef.current) {
        if (!importingDeepLinkRef.current) {
          setPendingDeepLink(null)
        }
        return true
      }
      if (typeof document !== 'undefined') {
        const overlays = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[role="dialog"]:not([hidden]):not([data-ending-style]), [role="alertdialog"]:not([hidden]):not([data-ending-style]), [data-glass-popup]:not([hidden]):not([data-ending-style]), [data-glass-popover-menu]:not([hidden]):not([data-ending-style]), [data-chat-plus-popover]:not([hidden]):not([data-ending-style]), [data-chat-medallion-popover]:not([hidden]):not([data-ending-style])'
          )
        ).filter((el) => {
          if (el.closest('[hidden]')) return false
          const cs = window.getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden') return false
          const rect = el.getBoundingClientRect()
          return rect.width > 0 || rect.height > 0
        })
        const topOverlay = overlays[overlays.length - 1]
        if (topOverlay) {
          topOverlay.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
              cancelable: true,
            })
          )
          return true
        }
      }

      if (activeTabRef.current === 'overview' && overviewEditingRef.current) {
        setOverviewEditing(false)
        return true
      }

      if (activeTabRef.current === 'proxies' && proxiesBackPopRef.current?.()) {
        return true
      }

      if (activeTabRef.current === 'network') {
        handleBackFromNetwork()
        return true
      }

      if (activeTabRef.current === 'companion') {
        handleCompanionBack()
        return true
      }

      if (returnTabRef.current && returnTabRef.current !== activeTabRef.current) {
        const backTarget = returnTabRef.current
        returnTabRef.current = null
        if (backTarget === 'companion' && !vpnSettingsRef.current.aiEnabled) {
          navigateToTab('overview')
        } else if (backTarget === 'network') {
          navigateToTab('network', { allowOnDemandNetwork: true, preserveCompanionReturn: true })
        } else {
          navigateToTab(backTarget, { preserveCompanionReturn: true })
        }
        return true
      }

      if (activeTabRef.current !== 'overview') {
        navigateToTab('overview')
        return true
      }

      return false
    })
  }, [handleBackFromNetwork, handleCompanionBack, navigateToTab])

  useEffect(() => {
    concordRpc.getBridgeInfo()
    setVpnSettings(concordRpc.getVpnSettings())
    applyVpnTransition(concordRpc.getVpnState(), { notifyConnectToast: false })
    reloadProfiles()
    setBypassPackages(concordRpc.getBypassPackages())

    const nativePacks = concordRpc.listNativePacks()
    if (nativePacks) {
      setPacks(nativePacks.packs)
      setActivePackId(nativePacks.activePackId)
    }

    const unsubDeepLink = concordRpc.onDeepLink(handleIncomingDeepLink)
    const initialDeepLink = concordRpc.consumePendingDeepLink()
    if (initialDeepLink) handleIncomingDeepLink(initialDeepLink)

    const unsubOpenTab = concordRpc.onOpenTab((tab) => navigateToTab(tab))
    const initialTab = concordRpc.consumePendingOpenTab()
    if (initialTab) navigateToTab(initialTab)

    void refreshCoreSnapshot()

    const unsubVpn = concordRpc.onVpnState((nextVpn) => {
      applyVpnTransition(nextVpn, { notifyConnectToast: true })
      void refreshCoreSnapshot()
    })

    const unsubProxies = concordRpc.subscribeProxyGroups((grps) => {
      if (profilesCountRef.current === 0 && activeProfileIdRef.current === null) {
        setProxyGroups({ order: [], groups: [], nodes: [] })
        return
      }
      setProxyGroups(grps)
      const hydrateEpoch = delayHydrateEpochRef.current
      const preferredUrl = testUrlRef.current
      hydrateDelays([...grps.groups, ...grps.nodes], preferredUrl)
      if (grps.groups.length > 0 || grps.nodes.length > 0) {
        if (proxyStatesTimerRef.current !== null) {
          window.clearTimeout(proxyStatesTimerRef.current)
        }
        proxyStatesTimerRef.current = window.setTimeout(() => {
          proxyStatesTimerRef.current = null
          if (hydrateEpoch !== delayHydrateEpochRef.current) return
          void concordRpc
            .getProxyStates()
            .then((ps) => {
              if (hydrateEpoch !== delayHydrateEpochRef.current) return
              hydrateDelays(ps.proxies, preferredUrl)
            })
            .catch(() => {})
        }, 250)
      }
    })

    const unsubReconnect = concordRpc.onIpcReconnected(() => {
      const latestVpn = concordRpc.getVpnState()
      applyVpnTransition(latestVpn, { notifyConnectToast: false, forceCoreReset: true })
      reloadProfiles()
      setBypassPackages(concordRpc.getBypassPackages())
      setVpnSettings(concordRpc.getVpnSettings())
      if (appsCountRef.current === 0) {
        if (activeTabRef.current === 'profiles') {
          loadInstalledApps()
        } else {
          appsLoadedRef.current = false
        }
      }
      void refreshCoreSnapshot()
    })

    return () => {
      if (autoProbeResetTimerRef.current !== null) {
        window.clearTimeout(autoProbeResetTimerRef.current)
        autoProbeResetTimerRef.current = null
      }
      cancelActiveDelayTests()
      ipProbeAbortRef.current?.abort()
      ipProbeAbortRef.current = null
      svcProbeAbortRef.current?.abort()
      svcProbeAbortRef.current = null
      for (const pack of packsRef.current) {
        revokePackAssets(pack)
      }
      unsubDeepLink()
      unsubOpenTab()
      unsubVpn()
      unsubProxies()
      unsubReconnect()
    }
  }, [
    reloadProfiles,
    loadInstalledApps,
    refreshCoreSnapshot,
    hydrateDelays,
    applyVpnTransition,
    cancelActiveDelayTests,
    handleIncomingDeepLink,
    navigateToTab,
  ])

  // Re-hydrate matching per-URL history when user changes test endpoint preset (skip redundant mount fetch)
  useEffect(() => {
    if (prevTestUrlEffectRef.current === null) {
      prevTestUrlEffectRef.current = vpnSettings.testUrl
      return
    }
    if (prevTestUrlEffectRef.current === vpnSettings.testUrl) return
    prevTestUrlEffectRef.current = vpnSettings.testUrl
    cancelActiveDelayTests()
    // Clear previous endpoint delays immediately so stale numbers never linger if getProxyStates rejects (e.g. VPN OFF).
    delayTimesRef.current = {}
    setDelays({})
    const hydrateEpoch = delayHydrateEpochRef.current
    const targetUrl = vpnSettings.testUrl
    let cancelled = false
    void concordRpc
      .getProxyStates()
      .then((ps) => {
        if (!cancelled && hydrateEpoch === delayHydrateEpochRef.current) {
          hydrateDelays(ps.proxies, targetUrl, true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [vpnSettings.testUrl, hydrateDelays, cancelActiveDelayTests])

  const telemetryVisible = useMemo(
    () => homeLayout.some((w) => w.id === 'telemetry' && w.visible),
    [homeLayout]
  )

  // Poll core stats & async process memory ONLY when a visible view actually consumes them:
  // Overview (stats + optional telemetry processMem), Network Lab (stats), or Settings > Core (processMem).
  // Keeps Settings > General / VPN / Appearance completely free of periodic 6s re-renders during scroll.
  useEffect(() => {
    const shouldPollCoreStats = activeTab === 'overview' || activeTab === 'network'
    const shouldPollProcessMem =
      (activeTab === 'settings' && settingsCategory === 'core') ||
      (activeTab === 'overview' && telemetryVisible)
    if (!shouldPollCoreStats && !shouldPollProcessMem) return
    const pull = () => {
      if (document.hidden) return
      if (shouldPollCoreStats) {
        void concordRpc
          .getCoreStats()
          .then((st) => {
            setStats(st)
            if (typeof st.rules?.mainCount === 'number' && Number.isFinite(st.rules.mainCount)) {
              setRulesCount(st.rules.mainCount)
            }
          })
          .catch(() => {})
      }
      if (shouldPollProcessMem) {
        void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
      }
    }
    const kickoff = window.setTimeout(pull, 380)
    const timer = window.setInterval(pull, 6000)
    return () => {
      window.clearTimeout(kickoff)
      window.clearInterval(timer)
    }
  }, [activeTab, settingsCategory, telemetryVisible, applyProcessMem])

  // Capture last 15 log lines ONLY while Companion chat tab is open and foregrounded (0 overhead when closed/hidden/OFF)
  useEffect(() => {
    if (activeTab !== 'companion' || !vpnSettings.aiEnabled || appHidden) return
    const unsubLogs = concordRpc.subscribeLogs('info', (batch) => {
      setAiRecentLogs((prev) => [...[...batch].reverse(), ...prev].slice(0, 15))
    })
    return () => {
      unsubLogs()
    }
  }, [activeTab, vpnSettings.aiEnabled, appHidden])

  // Keep Tailscale mesh state fresh for Companion & Settings > Core diagnostics without polling
  const wantsMeshStatus =
    vpnSettings.tailscaleEnabled &&
    !appHidden &&
    (activeTab === 'companion' || (activeTab === 'settings' && settingsCategory === 'core'))
  useEffect(() => {
    if (!vpnSettings.tailscaleEnabled) {
      setAiTailscaleState('stopped')
      return
    }
    if (!wantsMeshStatus) return
    let cancelled = false
    void concordRpc
      .getMeshStatus()
      .then((st) => {
        if (!cancelled) setAiTailscaleState(st.state)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [vpnSettings.tailscaleEnabled, wantsMeshStatus, vpn.state])

  const primaryProxyView = useMemo(
    () => resolvePrimaryProxyView(proxyGroups, general.mode, general.selections),
    [proxyGroups, general.mode, general.selections]
  )

  const primaryGroup = primaryProxyView.primaryGroup
  const selectableGroup = primaryProxyView.selectableGroup
  const activeGroupName = primaryProxyView.selectableGroupName || primaryGroup?.name || 'Proxy'
  const activeNodeName = primaryProxyView.displayNodeName
  const activeProbeTarget = primaryProxyView.probeTarget
  activeProbeTargetRef.current = activeProbeTarget

  const selectableGroupNameRef = useRef<string>(primaryProxyView.selectableGroupName)
  selectableGroupNameRef.current = primaryProxyView.selectableGroupName

  const activeDelayMs = useMemo(
    () => resolveActiveDelayMs(primaryProxyView.chain, delays),
    [primaryProxyView.chain, delays]
  )

  const favoriteNodes = useMemo(() => {
    if (!selectableGroup) return []
    const groupNodes = selectableGroup.all ?? []
    const pinnedInGroup = pinnedNodes.filter((n) => groupNodes.includes(n))
    if (pinnedInGroup.length > 0) return pinnedInGroup
    return groupNodes.filter((n) => n !== 'DIRECT' && n !== 'REJECT').slice(0, 6)
  }, [selectableGroup, pinnedNodes])

  const fastestAltNode = useMemo(() => {
    if (!selectableGroup) return null
    const groupNodes = selectableGroup.all ?? []
    const currentChoice = selectableGroup.now ?? activeNodeName
    let best: { name: string; delayMs: number } | null = null
    for (const name of groupNodes) {
      if (
        name === activeNodeName ||
        name === currentChoice ||
        name === 'DIRECT' ||
        name === 'REJECT'
      ) {
        continue
      }
      const ms = delays[name]
      if (typeof ms === 'number' && ms > 0 && ms < 240) {
        if (!best || ms < best.delayMs) best = { name, delayMs: ms }
      }
    }
    return best
  }, [selectableGroup, activeNodeName, delays])

  // Empty `names: []` runs all 13 built-in Concord unlock checkers.
  const runServiceProbe = useCallback(async (silent = false): Promise<boolean> => {
    if (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED') {
      if (!silent) notifyInfo(tRef.current('vpn.state.OFF'))
      return false
    }
    svcProbeAbortRef.current?.abort()
    const controller = new AbortController()
    svcProbeAbortRef.current = controller
    const seq = ++svcProbeSeqRef.current
    const target = activeProbeTargetRef.current
    setProbingServices(true)
    try {
      const items = await concordRpc.probeServices(target, [], { signal: controller.signal })
      if (seq !== svcProbeSeqRef.current || controller.signal.aborted) return false
      setServices(items)
      return true
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return false
      if (seq === svcProbeSeqRef.current && !silent) {
        notifyError(
          isIpcConnectingError(err)
            ? tRef.current('errors.ipcConnecting')
            : tRef.current('errors.serviceProbeFailed'),
          {
            description: err instanceof Error ? err.message : undefined,
          }
        )
      }
      return false
    } finally {
      if (svcProbeAbortRef.current === controller) {
        svcProbeAbortRef.current = null
      }
      if (seq === svcProbeSeqRef.current) {
        setProbingServices(false)
      }
    }
  }, [])

  const runOutboundIpProbe = useCallback(async (silent = false): Promise<boolean> => {
    if (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED') {
      if (!silent) notifyInfo(tRef.current('vpn.state.OFF'))
      return false
    }
    ipProbeAbortRef.current?.abort()
    const controller = new AbortController()
    ipProbeAbortRef.current = controller
    const seq = ++ipProbeSeqRef.current
    const target = activeProbeTargetRef.current
    setProbingIp(true)
    try {
      const res = await concordRpc.probeOutboundIp(target, null, { signal: controller.signal })
      if (seq !== ipProbeSeqRef.current || controller.signal.aborted) return false
      setOutboundIp(res)
      if (res.error && !silent) {
        notifyError(tRef.current('errors.outboundIpFailed'), { description: res.error })
        return false
      }
      return !res.error
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return false
      if (seq === ipProbeSeqRef.current && !silent) {
        notifyError(
          isIpcConnectingError(err)
            ? tRef.current('errors.ipcConnecting')
            : tRef.current('errors.outboundIpFailed'),
          {
            description: err instanceof Error ? err.message : undefined,
          }
        )
      }
      return false
    } finally {
      if (ipProbeAbortRef.current === controller) {
        ipProbeAbortRef.current = null
      }
      if (seq === ipProbeSeqRef.current) {
        setProbingIp(false)
      }
    }
  }, [])

  // Serialize outbound IP check BEFORE 13-service unlock batch; detect manual runServiceProbe preemption
  const runQuickProbe = useCallback(
    async (silent = false) => {
      const targetAtStart = activeProbeTargetRef.current
      const expectedIpSeq = ipProbeSeqRef.current + 1
      const svcSeqBefore = svcProbeSeqRef.current
      const ipOk = await runOutboundIpProbe(silent)
      if (
        ipProbeSeqRef.current !== expectedIpSeq ||
        activeProbeTargetRef.current !== targetAtStart ||
        (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED')
      ) {
        return false
      }
      if (svcProbeSeqRef.current !== svcSeqBefore) {
        return ipOk
      }
      const svcOk = await runServiceProbe(silent)
      if (
        ipProbeSeqRef.current !== expectedIpSeq ||
        activeProbeTargetRef.current !== targetAtStart ||
        (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED')
      ) {
        return false
      }
      return ipOk || svcOk
    },
    [runOutboundIpProbe, runServiceProbe]
  )

  useEffect(() => {
    if (vpn.state !== 'CONNECTED') {
      autoProbeGenRef.current += 1
      if (autoProbeResetTimerRef.current !== null) {
        window.clearTimeout(autoProbeResetTimerRef.current)
        autoProbeResetTimerRef.current = null
      }
      autoProbedRef.current = false
      autoProbeInFlightRef.current = false
      autoProbeCompletedRef.current = false
    }
  }, [vpn.state])

  useEffect(() => {
    if (prevProfileIdRef.current !== undefined && prevProfileIdRef.current !== activeProfileId) {
      activeProfileEpochRef.current += 1
      cancelActiveDelayTests()
      delayTimesRef.current = {}
      setDelays({})
      resetProbeState()
      if (concordRpc.isNative && vpnRef.current.state === 'CONNECTED') {
        setProxyGroups({ order: [], groups: [], nodes: [] })
      }
    }
    prevProfileIdRef.current = activeProfileId
    autoProbeGenRef.current += 1
    if (autoProbeResetTimerRef.current !== null) {
      window.clearTimeout(autoProbeResetTimerRef.current)
      autoProbeResetTimerRef.current = null
    }
    autoProbedRef.current = false
    autoProbeInFlightRef.current = false
    autoProbeCompletedRef.current = false
  }, [activeProfileId, cancelActiveDelayTests, resetProbeState])

  useEffect(() => {
    if (
      prevActiveNodeRef.current !== null &&
      prevActiveNodeRef.current !== activeNodeName &&
      vpnRef.current.state === 'CONNECTED'
    ) {
      const interruptedInitial = autoProbeInFlightRef.current || !autoProbeCompletedRef.current
      resetProbeState()
      if (interruptedInitial) {
        const interruptGen = ++autoProbeGenRef.current
        autoProbeInFlightRef.current = false
        if (autoProbeResetTimerRef.current !== null) {
          window.clearTimeout(autoProbeResetTimerRef.current)
        }
        autoProbeResetTimerRef.current = window.setTimeout(() => {
          autoProbeResetTimerRef.current = null
          if (
            interruptGen === autoProbeGenRef.current &&
            vpnRef.current.state === 'CONNECTED' &&
            !autoProbeCompletedRef.current
          ) {
            autoProbedRef.current = false
            setAutoProbeTick((n) => n + 1)
          }
        }, 450)
      }
    }
    prevActiveNodeRef.current = activeNodeName
  }, [activeNodeName, resetProbeState])

  useEffect(() => {
    if (autoProbedRef.current) return
    if (concordRpc.isNative && vpn.state !== 'CONNECTED') return
    if (profiles.length === 0) return
    // Wait until proxyGroups snapshot arrives (unless running in DIRECT mode) so we never probe raw ISP IP by mistake
    if (proxyGroups.groups.length === 0 && general.mode !== 'direct') return
    const gen = ++autoProbeGenRef.current
    autoProbedRef.current = true
    autoProbeInFlightRef.current = true
    void runQuickProbe(true).then((ok) => {
      if (gen !== autoProbeGenRef.current) return
      autoProbeInFlightRef.current = false
      if (ok) autoProbeCompletedRef.current = true
    })
  }, [
    runQuickProbe,
    vpn.state,
    profiles.length,
    proxyGroups.groups.length,
    general.mode,
    activeProfileId,
    autoProbeTick,
  ])

  const activeProfileName = useMemo(() => {
    if (profiles.length === 0) return ''
    return (
      profiles.find((p) => p.id === activeProfileId)?.name ??
      (concordRpc.isNative ? '' : 'Concord Reference')
    )
  }, [profiles, activeProfileId])

  const handleToggleVpn = useCallback(async () => {
    if (concordRpc.isNative) {
      await concordRpc.toggleVpn()
      return
    }
    const next = await concordRpc.toggleVpn()
    applyVpnTransition(next, { notifyConnectToast: false })
    notifySuccess(
      next.state === 'CONNECTED'
        ? tRef.current('toast.vpnConnected')
        : tRef.current('toast.vpnUpdated')
    )
  }, [applyVpnTransition])

  const handleChangeMode = useCallback(async (mode: TunnelMode) => {
    const seq = ++modeSeqRef.current
    const coreKey = coreResetKeyRef.current
    try {
      const res = await concordRpc.patchConfig({ mode })
      if (seq !== modeSeqRef.current || coreKey !== coreResetKeyRef.current) return
      setGeneral((prev) => {
        if (lastGeneralCoreKeyRef.current !== coreKey) {
          lastGeneralCoreKeyRef.current = coreKey
          return { ...prev, mode, seq: res.seq }
        }
        if (typeof res.seq === 'number' && res.seq < prev.seq) return prev
        return { ...prev, mode, seq: res.seq }
      })
      notifySuccess(
        `${tRef.current('toast.modeSwitched')}: ${tRef.current(`vpn.mode.${mode}` as MessageKey)}`
      )
    } catch (err) {
      if (seq === modeSeqRef.current) {
        notifyError(
          isIpcConnectingError(err)
            ? tRef.current('errors.ipcConnecting')
            : tRef.current('toast.modeFailed'),
          {
            description: err instanceof Error ? err.message : undefined,
          }
        )
      }
      throw err
    }
  }, [])

  const handleChangeModeSafe = useCallback(
    (mode: TunnelMode) => handleChangeMode(mode).catch(() => {}),
    [handleChangeMode]
  )

  const handleUpdateVpnSettings = useCallback(
    async (patch: Partial<VpnSettings>): Promise<boolean> => {
      const seq = ++settingsSeqRef.current
      const coreKey = coreResetKeyRef.current
      const res = concordRpc.isNative
        ? await concordRpc.updateVpnSettingsAsync(patch)
        : concordRpc.updateVpnSettings(patch)
      if (!res.ok) {
        notifyError(res.error || tRef.current('errors.settingsUpdateFailed'))
        return false
      }
      if (res.restartRequired) setBypassDirty(true)
      if (seq === settingsSeqRef.current) {
        const nextSettings = res.settings ?? { ...vpnSettingsRef.current, ...patch }
        vpnSettingsRef.current = nextSettings
        setVpnSettings(nextSettings)
      } else {
        // Superseded by a newer in-flight write, but this write itself succeeded: do not roll back caller drafts.
        return true
      }
      if (patch.tailscaleEnabled !== undefined) {
        void concordRpc.getCoreStats().then(setStats).catch(() => {})
      }

      const corePatchKeys: Array<keyof VpnSettings> = [
        'ipv6',
        'allowLan',
        'logLevel',
        'findProcessMode',
        'unifiedDelay',
        'tcpConcurrent',
        'mixedPort',
      ]
      const touchedCore = corePatchKeys.some((k) => patch[k] !== undefined)

      // In offline Demo mode only, mirror hot-patchable fields locally (Android :vpn already hot-patches Concord core)
      if (!concordRpc.isNative && vpnRef.current.state === 'CONNECTED') {
        const corePatch: Partial<{
          ipv6: boolean
          allowLan: boolean
          logLevel: VpnSettings['logLevel']
          findProcessMode: VpnSettings['findProcessMode']
          unifiedDelay: boolean
          tcpConcurrent: boolean
        }> = {}
        if (patch.ipv6 !== undefined) corePatch.ipv6 = patch.ipv6
        if (patch.allowLan !== undefined) corePatch.allowLan = patch.allowLan
        if (patch.logLevel !== undefined) corePatch.logLevel = patch.logLevel
        if (patch.findProcessMode !== undefined) corePatch.findProcessMode = patch.findProcessMode
        if (patch.unifiedDelay !== undefined) corePatch.unifiedDelay = patch.unifiedDelay
        if (patch.tcpConcurrent !== undefined) corePatch.tcpConcurrent = patch.tcpConcurrent
        if (Object.keys(corePatch).length > 0) {
          void concordRpc
            .patchConfig(corePatch)
            .then(() => concordRpc.getGeneralState())
            .then((nextGen) => {
              if (seq === settingsSeqRef.current) applyGeneralState(nextGen, coreKey)
            })
            .catch(() => {})
        }
      } else if (concordRpc.isNative && touchedCore && vpnRef.current.state === 'CONNECTED') {
        void concordRpc
          .getGeneralState()
          .then((nextGen) => {
            if (seq === settingsSeqRef.current) applyGeneralState(nextGen, coreKey)
          })
          .catch(() => {})
      }

      setSettingsSavedAt(Date.now())
      notifySettingsSaved(tRef.current('toast.settingsSaved'))
      return true
    },
    [applyGeneralState]
  )

  const handleReleaseMemory = useCallback(async () => {
    try {
      await concordRpc.releaseMemory()
      const fresh = await concordRpc.getCoreStats()
      setStats(fresh)
      void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
      notifyInfo(tRef.current('toast.poolTrimmed'))
    } catch (err) {
      notifyError(
        isIpcConnectingError(err)
          ? tRef.current('errors.ipcConnecting')
          : tRef.current('errors.memoryTrimFailed'),
        {
          description: err instanceof Error ? err.message : undefined,
        }
      )
      throw err
    }
  }, [applyProcessMem])

  const handleReleaseMemorySafe = useCallback(
    () => handleReleaseMemory().catch(() => {}),
    [handleReleaseMemory]
  )

  const handleSelectProxy = useCallback(
    async (group: string, proxy: string) => {
      const seq = ++selectSeqRef.current
      const profileEpoch = activeProfileEpochRef.current
      const coreKey = coreResetKeyRef.current
      try {
        const selRes = await concordRpc.selectProxy(group, proxy)
        if (seq !== selectSeqRef.current || profileEpoch !== activeProfileEpochRef.current) return
        const freshGroups = await concordRpc.getProxyGroups()
        if (seq !== selectSeqRef.current || profileEpoch !== activeProfileEpochRef.current) return
        setProxyGroups(freshGroups)
        setGeneral((prev) => {
          const coreChanged = lastGeneralCoreKeyRef.current !== coreKey
          if (coreChanged) lastGeneralCoreKeyRef.current = coreKey
          const nextSeq =
            typeof selRes?.seq === 'number' && (coreChanged || selRes.seq >= prev.seq)
              ? selRes.seq
              : prev.seq
          return {
            ...prev,
            seq: nextSeq,
            selections: { ...prev.selections, [group]: proxy },
          }
        })
        resetProbeState()
        notifySuccess(`${group} → ${proxy}`)
      } catch (err) {
        if (seq === selectSeqRef.current && profileEpoch === activeProfileEpochRef.current) {
          notifyError(
            isIpcConnectingError(err)
              ? tRef.current('errors.ipcConnecting')
              : tRef.current('errors.selectionFailed'),
            {
              description: err instanceof Error ? err.message : undefined,
            }
          )
        }
        throw err
      }
    },
    [resetProbeState]
  )

  const handleSelectProxySafe = useCallback(
    (g: string, p: string) => handleSelectProxy(g, p).catch(() => {}),
    [handleSelectProxy]
  )

  const handleSwitchNode = useCallback(
    (nodeName: string) => {
      const grp = selectableGroupNameRef.current
      if (!grp) return
      void handleSelectProxy(grp, nodeName).catch(() => {})
    },
    [handleSelectProxy]
  )

  const handleTestSingle = useCallback(
    async (
      proxy: string,
      groupTestUrl?: string,
      expectedStatus?: string | null
    ) => {
      const epoch = delayEpochRef.current
      try {
        const settings = vpnSettingsRef.current
        const effectiveUrl = settings.testUrl.trim() || groupTestUrl?.trim() || ''
        const res = await concordRpc.testDelay(
          proxy,
          effectiveUrl,
          settings.testTimeoutMs,
          expectedStatus
        )
        if (epoch !== delayEpochRef.current) return
        delayTimesRef.current[res.name] = Date.now()
        setDelays((prev) => ({ ...prev, [res.name]: res.value }))
      } catch (err) {
        if (epoch === delayEpochRef.current) {
          notifyError(
            isIpcConnectingError(err)
              ? tRef.current('errors.ipcConnecting')
              : tRef.current('errors.latencyTestFailed'),
            {
              description: err instanceof Error ? err.message : undefined,
            }
          )
        }
      }
    },
    []
  )

  const handleCancelTestGroup = useCallback(() => {
    const hadCancel = Boolean(delayBatchCancelRef.current)
    cancelActiveDelayTests()
    if (hadCancel) {
      notifyInfo(tRef.current('proxies.testCancelled'))
    }
  }, [cancelActiveDelayTests])

  const handleTestGroup = useCallback(
    (
      proxies: string[],
      groupTestUrl?: string,
      expectedStatus?: string | null
    ) =>
      new Promise<void>((resolve, reject) => {
        if (delayBatchCancelRef.current) {
          delayBatchCancelRef.current()
          delayBatchCancelRef.current = null
        }
        if (proxies.length === 0) {
          setBatchTesting(false)
          setBatchProgress(null)
          resolve()
          return
        }
        const epoch = ++delayEpochRef.current
        const settings = vpnSettingsRef.current
        const effectiveUrl = settings.testUrl.trim() || groupTestUrl?.trim() || ''
        setBatchTesting(true)
        const totalCount = proxies.length
        let doneCount = 0
        setBatchProgress({ done: 0, total: totalCount })
        let settled = false
        const settleResolve = () => {
          if (settled) return
          settled = true
          resolve()
        }
        const settleReject = (err: Error) => {
          if (settled) return
          settled = true
          reject(err)
        }
        const unsub = concordRpc.runDelayBatch(
          proxies,
          (res) => {
            if (epoch !== delayEpochRef.current) return
            delayTimesRef.current[res.name] = Date.now()
            doneCount = Math.min(totalCount, doneCount + 1)
            setBatchProgress({ done: doneCount, total: totalCount })
            setDelays((prev) => ({ ...prev, [res.name]: res.value }))
          },
          () => {
            if (epoch !== delayEpochRef.current) {
              settleResolve()
              return
            }
            delayBatchCancelRef.current = null
            setBatchTesting(false)
            setBatchProgress(null)
            notifySuccess(`${tRef.current('proxies.tested')} (${proxies.length})`)
            settleResolve()
          },
          effectiveUrl,
          settings.testTimeoutMs,
          settings.testConcurrency,
          expectedStatus,
          (err) => {
            if (epoch !== delayEpochRef.current) {
              settleReject(err)
              return
            }
            delayBatchCancelRef.current = null
            setBatchTesting(false)
            setBatchProgress(null)
            notifyError(
              isIpcConnectingError(err)
                ? tRef.current('errors.ipcConnecting')
                : tRef.current('errors.batchLatencyTestFailed'),
              { description: err.message }
            )
            settleReject(err)
          }
        )
        if (!settled) {
          delayBatchCancelRef.current = () => {
            unsub()
            settleReject(new Error('Latency test cancelled'))
          }
        }
      }),
    []
  )

  const handleTestGroupSafe = useCallback(
    (ps: string[], url?: string, exp?: string | null) => {
      void handleTestGroup(ps, url, exp).catch(() => {})
    },
    [handleTestGroup]
  )

  const handleTogglePin = useCallback((nodeName: string) => {
    setPinnedNodes((prev) => {
      const next = prev.includes(nodeName)
        ? prev.filter((n) => n !== nodeName)
        : [nodeName, ...prev]
      try {
        localStorage.setItem(PINNED_NODES_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }, [])

  const handleImportUrl = useCallback(
    async (name: string, url: string) => {
      const record = await concordRpc.importProfileUrl(name, url)
      const listed = reloadProfiles()
      if (listed.activeId !== null && (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED')) {
        void refreshCoreSnapshot()
      }
      notifySuccess(`${tRef.current('profiles.imported')}: ${record.name}`)
    },
    [reloadProfiles, refreshCoreSnapshot]
  )

  const handleConfirmDeepLinkImport = useCallback(async () => {
    const payload = pendingDeepLinkRef.current
    if (!payload || importingDeepLinkRef.current) return
    importingDeepLinkRef.current = true
    setImportingDeepLink(true)
    try {
      await handleImportUrl(payload.name || '', payload.url)
      setPendingDeepLink((cur) => (cur === payload ? null : cur))
    } catch (err) {
      notifyError(
        isIpcConnectingError(err)
          ? tRef.current('errors.ipcConnecting')
          : tRef.current('errors.urlImportFailed'),
        {
          description: err instanceof Error ? err.message : undefined,
        }
      )
    } finally {
      importingDeepLinkRef.current = false
      setImportingDeepLink(false)
    }
  }, [handleImportUrl])

  const handleImportYaml = useCallback(
    (name: string, yaml: string) => {
      const res = concordRpc.importProfileYaml(name, yaml)
      if (!res.ok) {
        notifyError(tRef.current('errors.yamlImportFailed'), { description: res.error })
        return
      }
      const listed = reloadProfiles()
      if (res.warnings) setWarnings(res.warnings)
      if (listed.activeId !== null && (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED')) {
        void refreshCoreSnapshot()
      }
      notifySuccess(`${tRef.current('profiles.imported')}: ${res.profile?.name || name}`)
    },
    [reloadProfiles, refreshCoreSnapshot]
  )

  const handlePickNativeProfile = useCallback(async () => {
    try {
      const prof = await concordRpc.pickProfileFile()
      if (prof) {
        const listed = reloadProfiles()
        if (listed.activeId !== null && (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED')) {
          void refreshCoreSnapshot()
        }
        notifySuccess(`${tRef.current('profiles.imported')}: ${prof.name}`)
      }
    } catch (err) {
      notifyError(tRef.current('errors.fileImportCancelled'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [reloadProfiles, refreshCoreSnapshot])

  const handleSelectProfile = useCallback(
    async (id: string) => {
      if (id === activeProfileIdRef.current) return
      const seq = ++profileSwitchSeqRef.current
      setSwitchingProfileId(id)
      try {
        const res = concordRpc.selectProfile(id)
        if (seq !== profileSwitchSeqRef.current) return
        if (!res.ok) {
          notifyError(tRef.current('errors.profileActivateFailed'), { description: res.error })
          return
        }
        reloadProfiles()
        if (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED') {
          await refreshCoreSnapshot()
        }
        if (seq !== profileSwitchSeqRef.current) return
        notifySuccess(tRef.current('profiles.active'))
      } finally {
        if (seq === profileSwitchSeqRef.current) {
          setSwitchingProfileId(null)
        }
      }
    },
    [reloadProfiles, refreshCoreSnapshot]
  )

  const handleRefreshProfile = useCallback(
    async (id: string) => {
      const refreshSeq = ++profileRefreshSeqRef.current
      const switchSeqAtStart = profileSwitchSeqRef.current
      setRefreshingProfileId(id)
      try {
        const res = await concordRpc.refreshProfile(id)
        if (refreshSeq !== profileRefreshSeqRef.current) return
        if (!res.ok) {
          notifyError(tRef.current('errors.profileRefreshFailed'), { description: res.error })
          return
        }
        reloadProfiles()
        if (id === activeProfileIdRef.current && switchSeqAtStart === profileSwitchSeqRef.current) {
          activeProfileEpochRef.current += 1
          autoProbeGenRef.current += 1
          if (autoProbeResetTimerRef.current !== null) {
            window.clearTimeout(autoProbeResetTimerRef.current)
            autoProbeResetTimerRef.current = null
          }
          autoProbedRef.current = false
          autoProbeInFlightRef.current = false
          autoProbeCompletedRef.current = false
          cancelActiveDelayTests()
          delayTimesRef.current = {}
          setDelays({})
          resetProbeState()
          if (concordRpc.isNative && vpnRef.current.state === 'CONNECTED') {
            setProxyGroups({ order: [], groups: [], nodes: [] })
          }
          setAutoProbeTick((n) => n + 1)
          await refreshCoreSnapshot()
        }
        if (refreshSeq !== profileRefreshSeqRef.current) return
        notifySuccess(tRef.current('toast.profileUpdated'))
      } finally {
        if (refreshSeq === profileRefreshSeqRef.current) {
          setRefreshingProfileId(null)
        }
      }
    },
    [reloadProfiles, cancelActiveDelayTests, resetProbeState, refreshCoreSnapshot]
  )

  const handleDeleteProfile = useCallback(
    (id: string) => {
      const wasActive = id === activeProfileIdRef.current
      const res = concordRpc.deleteProfile(id)
      if (!res.ok) {
        notifyError(tRef.current('errors.profileDeleteFailed'), { description: res.error })
        return
      }
      if (switchingProfileIdRef.current === id) {
        profileSwitchSeqRef.current += 1
        switchingProfileIdRef.current = null
        setSwitchingProfileId(null)
      }
      if (refreshingProfileIdRef.current === id) {
        profileRefreshSeqRef.current += 1
        refreshingProfileIdRef.current = null
        setRefreshingProfileId(null)
      }
      const listed = reloadProfiles()
      if (listed.profiles.length === 0) {
        clearEmptyProfileCoreState()
      } else if (wasActive && (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED')) {
        void refreshCoreSnapshot()
      }
      notifyInfo(tRef.current('toast.profileDeleted'))
    },
    [reloadProfiles, clearEmptyProfileCoreState, refreshCoreSnapshot]
  )

  const profilesRef = useRef<ProfileRecord[]>(profiles)
  profilesRef.current = profiles

  const handleRefreshAllProfiles = useCallback(async () => {
    const remoteIds = profilesRef.current.filter((p) => Boolean(p.sourceUrl)).map((p) => p.id)
    if (remoteIds.length === 0) return
    for (const id of remoteIds) {
      if (!profilesRef.current.some((p) => p.id === id)) continue
      await handleRefreshProfile(id)
    }
  }, [handleRefreshProfile])

  const handleToggleBypass = useCallback((pkg: string): boolean => {
    const prev = bypassPackagesRef.current
    const next = prev.includes(pkg) ? prev.filter((p) => p !== pkg) : [...prev, pkg]
    const res = concordRpc.setBypassPackages(next)
    if (!res.ok) {
      notifyError(tRef.current('errors.bypassUpdateFailed'), { description: res.error })
      return false
    }
    bypassPackagesRef.current = next
    setBypassPackages(next)
    if (res.restartRequired) setBypassDirty(true)
    return true
  }, [])

  const handleClearBypass = useCallback((): boolean => {
    const res = concordRpc.setBypassPackages([])
    if (!res.ok) {
      notifyError(tRef.current('errors.bypassUpdateFailed'), { description: res.error })
      return false
    }
    bypassPackagesRef.current = []
    setBypassPackages([])
    if (res.restartRequired) setBypassDirty(true)
    return true
  }, [])

  const handleSetBypassPackagesBulk = useCallback(async (nextPackages: string[]) => {
    const unique = Array.from(
      new Set(
        nextPackages.filter(
          (p) => typeof p === 'string' && p.trim().length > 0 && p.trim() !== 'dev.prisme.concord'
        )
      )
    )
    const res = concordRpc.setBypassPackages(unique)
    if (!res.ok) {
      notifyError(tRef.current('errors.bypassUpdateFailed'), { description: res.error })
      throw new Error(res.error || 'Failed to update bypass packages')
    }
    bypassPackagesRef.current = unique
    setBypassPackages(unique)
    if (res.restartRequired) setBypassDirty(true)
  }, [])

  const handleChangeBypassMode = useCallback(
    (mode: BypassMode) => {
      void handleUpdateVpnSettings({ bypassMode: mode })
    },
    [handleUpdateVpnSettings]
  )

  const handleRestartVpn = useCallback(async () => {
    try {
      await concordRpc.restartVpn()
      if (!concordRpc.isNative) {
        setBypassDirty(false)
        notifySuccess(tRef.current('toast.vpnConnected'))
      }
    } catch (err) {
      notifyError(tRef.current('errors.vpnRestartFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleRestartVpnSafe = useCallback(
    () => handleRestartVpn().catch(() => {}),
    [handleRestartVpn]
  )

  const handleClearDnsCache = useCallback(async () => {
    try {
      await concordRpc.dnsClearCache()
      notifySuccess(tRef.current('toast.dnsCleared'))
    } catch (err) {
      notifyError(tRef.current('errors.dnsClearFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleUpdateGeoDb = useCallback(async () => {
    try {
      await concordRpc.geoUpdate('MMDB')
      await concordRpc.geoUpdate('GEOSITE')
      notifySuccess(tRef.current('toast.geoUpdated'))
    } catch (err) {
      notifyError(tRef.current('errors.geoUpdateFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleCloseConnection = useCallback(async (id: number) => {
    try {
      await concordRpc.closeConnections([id], false)
    } catch (err) {
      notifyError(tRef.current('errors.connectionCloseFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleCloseAllConnections = useCallback(async () => {
    try {
      await concordRpc.closeConnections(null, true)
      notifyInfo(tRef.current('flows.flushed'))
    } catch (err) {
      notifyError(tRef.current('errors.connectionCloseFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleApplyCompose = useCallback(
    async (recipeId: string, payload: Record<string, unknown>) => {
      try {
        const res = await concordRpc.applyComposeRecipe(recipeId, payload)
        if (res.compose) setComposeReport(res.compose)
        if (res.warnings) setWarnings(res.warnings)
        void refreshCoreSnapshot()
        notifySuccess(tRef.current('toast.composeApplied'))
      } catch (err) {
        notifyError(tRef.current('errors.composeFailed'), {
          description: err instanceof Error ? err.message : undefined,
        })
        throw err
      }
    },
    [refreshCoreSnapshot]
  )

  // Stable refs for AI snapshot, local companion context & action execution so CompanionChatView stays memo-stable
  const aiSnapshotDepsRef = useRef({
    locale,
    vpn,
    mode: general.mode,
    profilesCount: profiles.length,
    rulesCount,
    warnings,
    outboundIp,
    activeProfileName,
    activeGroupName,
    activeNodeName,
    activeDelayMs,
    proxyChain: primaryProxyView.chain,
    selectableGroupName: primaryProxyView.selectableGroupName,
    selectableGroupNow: primaryProxyView.selectableGroup?.now ?? null,
    fastestAltNode,
    favoriteNodes,
    bypassMode: vpnSettings.bypassMode,
    bypassCount: bypassPackages.length,
    vpnSettings,
    proxyGroups,
    primaryGroup,
    delays,
    services,
    tailscaleEnabled: vpnSettings.tailscaleEnabled,
    tailscaleState: aiTailscaleState,
    tailscaleExitNode: vpnSettings.tailscaleExitNode,
    stats,
    processMem,
    recentLogs: aiRecentLogs,
    activePack: effectiveActivePack,
    hasActivePackVisual,
  })
  aiSnapshotDepsRef.current = {
    locale,
    vpn,
    mode: general.mode,
    profilesCount: profiles.length,
    rulesCount,
    warnings,
    outboundIp,
    activeProfileName,
    activeGroupName,
    activeNodeName,
    activeDelayMs,
    proxyChain: primaryProxyView.chain,
    selectableGroupName: primaryProxyView.selectableGroupName,
    selectableGroupNow: primaryProxyView.selectableGroup?.now ?? null,
    fastestAltNode,
    favoriteNodes,
    bypassMode: vpnSettings.bypassMode,
    bypassCount: bypassPackages.length,
    vpnSettings,
    proxyGroups,
    primaryGroup,
    delays,
    services,
    tailscaleEnabled: vpnSettings.tailscaleEnabled,
    tailscaleState: aiTailscaleState,
    tailscaleExitNode: vpnSettings.tailscaleExitNode,
    stats,
    processMem,
    recentLogs: aiRecentLogs,
    activePack: effectiveActivePack,
    hasActivePackVisual,
  }

  const buildCompanionSnapshot = useCallback(() => {
    const d = aiSnapshotDepsRef.current
    return buildSanitizedDiagnosticSnapshot({
      vpnState: d.vpn.state,
      mode: d.mode,
      activeProfileName: d.activeProfileName,
      activeGroupName: d.activeGroupName,
      activeNodeName: d.activeNodeName,
      activeDelayMs: d.activeDelayMs,
      proxyGroups: d.proxyGroups,
      delays: d.delays,
      services: d.services,
      tailscaleEnabled: d.tailscaleEnabled,
      tailscaleState: d.tailscaleState,
      tailscaleExitNode: d.tailscaleExitNode,
      stats: d.stats,
      processMem: d.processMem,
      recentLogs: d.recentLogs,
    })
  }, [])

  const buildLocalCompanionContext = useCallback((): LocalCompanionContext => {
    const d = aiSnapshotDepsRef.current
    const pack = d.activePack
    const variantLabels = pack?.live2dRig?.variants
      ? Object.values(pack.live2dRig.variants)
          .map((v) => v.label)
          .filter((l): l is string => Boolean(l))
      : pack?.manifest.companion?.variants?.map((v) => v.label).filter(Boolean)
    const rawGroups = d.proxyGroups.groups.map((g) => ({
      name: g.name,
      type: g.type,
      now: g.now ?? '',
      candidates: (g.all ?? []).map((member) => ({
        name: member,
        delayMs: typeof d.delays[member] === 'number' ? d.delays[member] : null,
      })),
    }))
    return {
      locale: d.locale,
      snapshot: buildCompanionSnapshot(),
      rawGroups,
      vpnError: d.vpn.error,
      uptimeSec: d.vpn.uptimeSec,
      profilesCount: d.profilesCount,
      rulesCount: d.stats?.rules?.mainCount ?? d.rulesCount,
      warnings: d.warnings,
      outboundIp: parseOutboundIpSummary(d.outboundIp),
      proxyChain: d.proxyChain,
      selectableGroupName: d.selectableGroupName,
      selectableGroupNow: d.selectableGroupNow,
      fastestAltNode: d.fastestAltNode,
      favoriteNodes: d.favoriteNodes,
      bypassMode: d.bypassMode,
      bypassCount: d.bypassCount,
      uiPssMb: d.processMem?.uiProcess
        ? Math.round((d.processMem.uiProcess.totalPssKb / 1024) * 10) / 10
        : null,
      backgroundMemoryTrim: d.vpnSettings.backgroundMemoryTrim,
      unifiedDelay: d.vpnSettings.unifiedDelay,
      tcpConcurrent: d.vpnSettings.tcpConcurrent,
      ipv6: d.vpnSettings.ipv6,
      allowLan: d.vpnSettings.allowLan,
      activePack: pack
        ? {
            id: pack.id,
            name: pack.name,
            displayName: pack.manifest.companion?.displayName,
            personaHint: pack.live2dRig?.personaHint ?? pack.manifest.companion?.personaHint,
            dialogues: pack.live2dRig?.dialogues ?? pack.manifest.companion?.dialogues,
            hasVisual: d.hasActivePackVisual,
            variantLabels,
          }
        : null,
      hasApiKey: d.vpnSettings.aiHasApiKey,
    }
  }, [buildCompanionSnapshot])

  const handleExecuteAiAction = useCallback(
    async (proposal: AiActionProposal) => {
      const deps = aiSnapshotDepsRef.current
      switch (proposal.type) {
        case 'switch_proxy': {
          const group = String(proposal.params.group || deps.activeGroupName)
          const proxy = String(proposal.params.proxy || '')
          if (!proxy) throw new Error('Missing proxy target')
          await handleSelectProxy(group, proxy)
          return
        }
        case 'set_mode': {
          const mode = proposal.params.mode as TunnelMode
          await handleChangeMode(mode)
          return
        }
        case 'toggle_vpn': {
          const target = String(proposal.params.target || '')
          const cur = vpnRef.current.state
          if (target === 'restart') {
            await handleRestartVpn()
            return
          }
          if (target === 'start') {
            if (cur === 'CONNECTED' || cur === 'STARTING') return
            if (cur === 'STOPPING') {
              throw new Error('VPN tunnel is currently stopping')
            }
            if (concordRpc.isNative) {
              await concordRpc.startVpn()
              return
            }
            const next = await concordRpc.startVpn()
            applyVpnTransition(next, { notifyConnectToast: false })
            notifySuccess(tRef.current('toast.vpnConnected'))
            return
          }
          if (target === 'stop') {
            if (cur === 'OFF' || cur === 'STOPPING') return
            if (cur === 'ERROR') {
              throw new Error('VPN tunnel is in error state')
            }
            if (concordRpc.isNative) {
              await concordRpc.stopVpn()
              return
            }
            const next = await concordRpc.stopVpn()
            applyVpnTransition(next, { notifyConnectToast: false })
            notifySuccess(tRef.current('toast.vpnUpdated'))
            return
          }
          throw new Error('Invalid toggle_vpn target')
        }
        case 'run_latency_test': {
          const grpName = String(proposal.params.group || deps.activeGroupName)
          const grp =
            deps.proxyGroups.groups.find((g) => g.name === grpName) ?? deps.primaryGroup
          const targets = (grp?.all ?? []).filter((n) => n !== 'DIRECT' && n !== 'REJECT')
          if (targets.length === 0) {
            throw new Error('No testable nodes in target proxy group')
          }
          await handleTestGroup(targets, grp?.testUrl, grp?.expectedStatus)
          return
        }
        case 'probe_services': {
          const ok = await runQuickProbe(false)
          if (!ok) throw new Error('Probe failed')
          return
        }
        case 'toggle_bypass_app': {
          const pkg = String(proposal.params.packageName || '')
          if (!pkg) throw new Error('Missing packageName')
          if (!handleToggleBypass(pkg)) {
            throw new Error('Failed to update bypass packages')
          }
          return
        }
        case 'toggle_tailscale': {
          const ok = await handleUpdateVpnSettings({
            tailscaleEnabled: Boolean(proposal.params.enabled),
          })
          if (!ok) {
            throw new Error('Failed to update Tailscale setting')
          }
          return
        }
        case 'release_memory': {
          await handleReleaseMemory()
          return
        }
        case 'clear_dns_cache': {
          await handleClearDnsCache()
          return
        }
        case 'update_geodb': {
          await handleUpdateGeoDb()
          return
        }
        case 'propose_compose_patch': {
          const patch = Array.isArray(proposal.params.patch)
            ? (proposal.params.patch as ComposePatchEntry[])
            : []
          if (patch.length === 0) throw new Error('Empty compose patch')
          await handleApplyCompose('ai-confirmed-patch', {
            source: { inbounds: true, system: true },
            'host-effects': false,
            patch,
          })
          return
        }
      }
    },
    [
      handleSelectProxy,
      handleChangeMode,
      applyVpnTransition,
      handleRestartVpn,
      handleTestGroup,
      runQuickProbe,
      handleToggleBypass,
      handleUpdateVpnSettings,
      handleReleaseMemory,
      handleClearDnsCache,
      handleUpdateGeoDb,
      handleApplyCompose,
    ]
  )

  const handleRefreshStats = useCallback(() => {
    void concordRpc.getCoreStats().then(setStats).catch(() => {})
  }, [])

  const handleRefreshModules = useCallback(async () => {
    try {
      const fresh = await concordRpc.getMitmModuleStatus()
      setModules(fresh)
      notifyInfo(tRef.current('mitm.refresh'))
    } catch (err) {
      notifyError(tRef.current('errors.moduleRefreshFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleSyncRemoteModules = useCallback(async () => {
    try {
      await concordRpc.fetchMitmModule(null)
      notifySuccess(tRef.current('toast.modulesSynced'))
    } catch (err) {
      notifyError(tRef.current('errors.moduleSyncFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleExportMitmCert = useCallback((pem: string) => {
    const res = concordRpc.exportMitmCertificate(pem)
    if (res.ok) notifySuccess(tRef.current('toast.caExported'))
    else notifyError(res.error || tRef.current('errors.exportFailed'))
  }, [])

  const handleOpenCertSettings = useCallback(() => {
    const res = concordRpc.openCaCertificateSettings()
    if (!res.ok && res.error) notifyInfo(res.error)
  }, [])

  const handleExportPreferences = useCallback(() => {
    const safeVpnSettings = sanitizeVpnSettingsForExport(
      vpnSettingsRef.current as VpnSettings & Record<string, unknown>
    )
    const bundle = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      language: langPrefRef.current,
      optical: prefsRef.current,
      vpnSettings: safeVpnSettings,
      homeLayout: homeLayoutRef.current,
    }
    const res = concordRpc.exportPreferencesJson(JSON.stringify(bundle, null, 2))
    if (res.ok) {
      notifySuccess(
        tRef.current('toast.settingsExported'),
        res.path ? { description: res.path } : undefined
      )
    } else {
      notifyError(res.error || tRef.current('errors.exportFailed'))
    }
  }, [])

  const handleImportPreferences = useCallback(
    async (jsonText: string) => {
      try {
        const raw = JSON.parse(jsonText) as unknown
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          notifyError(tRef.current('toast.settingsInvalid'))
          return
        }
        const parsed = raw as {
          language?: unknown
          optical?: Partial<OpticalPreferences>
          vpnSettings?: unknown
          homeLayout?: unknown
        }
        let appliedAny = false
        if (parsed.language !== undefined && isValidLanguagePreference(parsed.language)) {
          setLangPref(parsed.language)
          appliedAny = true
        }
        if (
          parsed.optical &&
          typeof parsed.optical === 'object' &&
          !Array.isArray(parsed.optical)
        ) {
          updatePrefs(sanitizeOpticalPrefs(parsed.optical, prefsRef.current))
          appliedAny = true
        }
        if (
          parsed.vpnSettings &&
          typeof parsed.vpnSettings === 'object' &&
          !Array.isArray(parsed.vpnSettings)
        ) {
          const cleanVpn = sanitizeVpnSettingsPatch(parsed.vpnSettings)
          if (Object.keys(cleanVpn).length > 0) {
            const ok = await handleUpdateVpnSettings(cleanVpn)
            if (!ok) return
            appliedAny = true
          }
        }
        if (Array.isArray(parsed.homeLayout)) {
          handleChangeHomeLayout(normalizeHomeLayout(parsed.homeLayout))
          appliedAny = true
        }
        if (!appliedAny) {
          notifyError(tRef.current('toast.settingsInvalid'))
          return
        }
        notifySuccess(tRef.current('toast.settingsImported'))
      } catch {
        notifyError(tRef.current('toast.settingsInvalid'))
      }
    },
    [setLangPref, updatePrefs, handleUpdateVpnSettings, handleChangeHomeLayout]
  )

  const handlePickNativePreferencesJson = useCallback(async () => {
    try {
      const jsonText = await concordRpc.pickNativePreferencesJson()
      if (!jsonText) return
      await handleImportPreferences(jsonText)
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (/cancel/i.test(msg)) return
      notifyError(tRef.current('toast.settingsInvalid'), {
        description: msg || undefined,
      })
    }
  }, [handleImportPreferences])

  const handleImportPackZipFile = useCallback(async (file: File) => {
    try {
      const parsed = await parseBrowserPackZip(file)
      const existing = packsRef.current.find((p) => p.id === parsed.id)
      if (existing) revokePackAssets(existing)
      const nextPacks = [parsed, ...packsRef.current.filter((p) => p.id !== parsed.id)]
      packsRef.current = nextPacks
      setPacks(nextPacks)
      setActivePackId(parsed.id)
      notifySuccess(`${tRef.current('toast.packActivated')}: ${parsed.name}`)
    } catch (err) {
      notifyError(tRef.current('toast.packRejected'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handlePickNativePackZip = useCallback(async () => {
    try {
      const imported = await concordRpc.pickNativePackZip()
      if (!imported) return
      const res = concordRpc.setNativeActivePack(imported.id)
      const refreshed = concordRpc.listNativePacks()
      if (refreshed) {
        packsRef.current = refreshed.packs
        setPacks(refreshed.packs)
        setActivePackId(res.ok ? imported.id : refreshed.activePackId)
      }
      if (!res.ok) {
        throw new Error(res.error || tRef.current('toast.packRejected'))
      }
      notifySuccess(`${tRef.current('toast.packActivated')}: ${imported.name}`)
    } catch (err) {
      notifyError(tRef.current('toast.packRejected'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleActivatePack = useCallback((packId: string | null) => {
    if (concordRpc.isNative) {
      const res = concordRpc.setNativeActivePack(packId ?? '')
      if (!res.ok) {
        notifyError(res.error || tRef.current('errors.packSwitchFailed'))
        return
      }
    }
    setActivePackId(packId)
    notifyInfo(packId ? tRef.current('toast.packActivated') : tRef.current('toast.packRestored'))
  }, [])

  const handleSelectPack = useCallback(
    (packId: string | null) => {
      if (packId === PRESET_HIME_PACK_ID) {
        handleSetPresetAvatarEnabled(true)
        if (activePackIdRef.current !== null) {
          handleActivatePack(null)
        }
        return
      }
      handleActivatePack(packId)
    },
    [handleActivatePack, handleSetPresetAvatarEnabled]
  )

  const handleDeletePack = useCallback((packId: string) => {
    if (concordRpc.isNative) {
      const res = concordRpc.deleteNativePack(packId)
      if (!res.ok) {
        notifyError(res.error || tRef.current('errors.packDeleteFailed'))
        return
      }
    }
    const target = packsRef.current.find((p) => p.id === packId)
    if (target) revokePackAssets(target)
    setPacks((prev) => prev.filter((p) => p.id !== packId))
    if (activePackIdRef.current === packId) setActivePackId(null)
    notifyInfo(tRef.current('toast.packRemoved'))
  }, [])

  const handleRefreshVpnSettings = useCallback(() => {
    setVpnSettings(concordRpc.getVpnSettings())
  }, [])

  const handleOpenAiChat = useCallback(() => {
    navigateToTab('companion')
  }, [navigateToTab])

  const handleOpenProxies = useCallback(() => {
    navigateToTab('proxies')
  }, [navigateToTab])

  const handleOpenProfiles = useCallback(() => {
    navigateToTab('profiles')
  }, [navigateToTab])

  const handleOpenAppearance = useCallback(() => {
    openSettingsCategory('appearance')
  }, [openSettingsCategory])

  const handleOpenGeneralSettings = useCallback(() => {
    openSettingsCategory('general')
  }, [openSettingsCategory])

  const handleOpenNetworkInspector = useCallback(
    (subTab: LocalLabSubTab) => {
      const current = activeTabRef.current
      if (current !== 'network') {
        networkReturnTabRef.current = current
      }
      navigateToTab('network', {
        labSubTab: subTab,
        allowOnDemandNetwork: true,
        preserveCompanionReturn: true,
      })
    },
    [navigateToTab]
  )

  const handleOpenLab = useCallback(() => {
    networkReturnTabRef.current = 'settings'
    navigateToTab('network')
  }, [navigateToTab])

  const handleProbeServicesAction = useCallback(async () => {
    await runServiceProbe(false)
  }, [runServiceProbe])

  const handleProbeOutboundIpAction = useCallback(async () => {
    await runOutboundIpProbe(false)
  }, [runOutboundIpProbe])

  const handleQuickProbeAction = useCallback(async () => {
    await runQuickProbe(false)
  }, [runQuickProbe])

  const enablingCompanionRef = useRef(false)

  const handleEnableLocalCompanion = useCallback(() => {
    if (vpnSettingsRef.current.aiEnabled) {
      navigateToTab('companion')
      return
    }
    if (enablingCompanionRef.current) return
    enablingCompanionRef.current = true
    void handleUpdateVpnSettings({ aiEnabled: true })
      .then((ok) => {
        if (ok && vpnSettingsRef.current.aiEnabled) {
          navigateToTab('companion')
        }
      })
      .finally(() => {
        enablingCompanionRef.current = false
      })
  }, [handleUpdateVpnSettings, navigateToTab])

  const handleNavigateFromCompanion = useCallback(
    (tab: NavTab, settingsCategory?: SettingsCategory, labSubTab?: LocalLabSubTab) => {
      if (tab === 'settings' && settingsCategory) {
        openSettingsCategory(settingsCategory)
        return
      }
      if (tab === 'network' && labSubTab) {
        handleOpenNetworkInspector(labSubTab)
        return
      }
      navigateToTab(tab, labSubTab ? { labSubTab } : undefined)
    },
    [navigateToTab, openSettingsCategory, handleOpenNetworkInspector]
  )

  const handleResetAppearance = useCallback(() => {
    updatePrefs({
      accentId: DEFAULT_OPTICAL_PREFS.accentId,
      glassTint: DEFAULT_OPTICAL_PREFS.glassTint,
      glassBlur: DEFAULT_OPTICAL_PREFS.glassBlur,
      backdropIntensity: DEFAULT_OPTICAL_PREFS.backdropIntensity,
      reducedEffects: DEFAULT_OPTICAL_PREFS.reducedEffects,
      tabTransition: DEFAULT_OPTICAL_PREFS.tabTransition,
      labEnabled: prefsRef.current.labEnabled,
    })
    notifySuccess(tRef.current('settings.appearance.resetDone'))
  }, [updatePrefs])

  const handleBuildDiagnosticsSummary = useCallback((): string => {
    const d = aiSnapshotDepsRef.current
    const meta = concordRpc.getAppMeta()
    const vpnMb = d.processMem?.vpnProcess
      ? `${(d.processMem.vpnProcess.totalPssKb / 1024).toFixed(1)} MB`
      : d.stats?.rss
        ? `${(d.stats.rss / (1024 * 1024)).toFixed(1)} MB`
        : 'n/a'
    const uiMb = d.processMem?.uiProcess
      ? `${(d.processMem.uiProcess.totalPssKb / 1024).toFixed(1)} MB`
      : 'n/a'
    const delayStr =
      d.activeDelayMs === -1
        ? 'timeout'
        : typeof d.activeDelayMs === 'number' && d.activeDelayMs > 0
          ? `${d.activeDelayMs}ms`
          : 'untested'
    return [
      `Prisme Concord ${meta.versionName} (code ${meta.versionCode})`,
      `Platform: ${concordRpc.isNative ? 'Android' : 'Demo'} | Concord: ${meta.concordCommit || 'embedded'}`,
      `VPN: ${d.vpn.state} | Mode: ${d.mode} | MTU: ${d.vpnSettings.mtu} | IPv6: ${d.vpnSettings.ipv6}`,
      `Profile: ${d.activeProfileName || 'none'} (${d.profilesCount} total) | Rules: ${d.stats?.rules?.mainCount ?? d.rulesCount}`,
      `Active Node: ${d.activeNodeName || 'none'} (${delayStr}) | Chain: ${d.proxyChain.join(' -> ') || 'direct'}`,
      `Memory PSS: :vpn ${vpnMb} | UI ${uiMb} | Open Flows: ${d.stats?.connections?.open ?? 0}`,
      `Tailscale: ${d.tailscaleEnabled ? d.tailscaleState : 'off'} | Split Tunnel: ${d.bypassMode} (${d.bypassCount} apps)`,
    ].join('\n')
  }, [])

  const handleFlushFakeIp = useCallback(async () => {
    try {
      await concordRpc.dnsFlushFakeIp()
      notifySuccess(tRef.current('toast.fakeIpFlushed'))
    } catch (err) {
      notifyError(tRef.current('errors.fakeIpFlushFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleSetPressure = useCallback(
    async (level: 0 | 1 | 2 | 3) => {
      try {
        await concordRpc.setPressure(level)
        void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
        notifyInfo(tRef.current(`settings.core.pressure${level}` as MessageKey))
      } catch (err) {
        notifyError(tRef.current('errors.memoryPressureFailed'), {
          description: err instanceof Error ? err.message : undefined,
        })
        throw err
      }
    },
    [applyProcessMem]
  )

  const handleRefreshMemory = useCallback(() => {
    void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
  }, [applyProcessMem])

  const handlePanelAnimationEnd = useCallback(
    (e: React.AnimationEvent<HTMLDivElement>, panelId: NavTab) => {
      if (e.target !== e.currentTarget) return
      if (leavingTabRef.current?.id === panelId) {
        clearLeavingTab(panelId)
        return
      }
      if (
        e.animationName === 'prisme-tab-shift' ||
        e.animationName === 'prisme-tab-fade-in'
      ) {
        setTabTransitionClass(null)
      }
    },
    [clearLeavingTab]
  )

  const handleDockTabPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, tabId: NavTab) => {
      if (e.button !== 0 || e.isPrimary === false) return
      if (tabId !== activeTabRef.current) {
        pointerSwitchedTabRef.current = tabId
        navigateToTab(tabId)
      } else {
        pointerSwitchedTabRef.current = null
      }
    },
    [navigateToTab]
  )

  const handleDockTabPointerCancel = useCallback(() => {
    pointerSwitchedTabRef.current = null
  }, [])

  const handleDockTabClick = useCallback(
    (tabId: NavTab) => {
      if (pointerSwitchedTabRef.current === tabId) {
        pointerSwitchedTabRef.current = null
        return
      }
      pointerSwitchedTabRef.current = null
      navigateToTab(tabId)
    },
    [navigateToTab]
  )

  useEffect(() => {
    const clearStalePointerSwitch = () => {
      pointerSwitchedTabRef.current = null
    }
    window.addEventListener('keydown', clearStalePointerSwitch, true)
    return () => {
      window.removeEventListener('keydown', clearStalePointerSwitch, true)
    }
  }, [])

  const langOptions = useMemo(
    () => [
      { value: 'auto' as LanguagePreference, label: t('lang.autoShort') },
      { value: 'en' as LanguagePreference, label: 'EN' },
      { value: 'zh-CN' as LanguagePreference, label: '中文' },
      { value: 'ja' as LanguagePreference, label: '日本語' },
    ],
    [t]
  )
  const activeLangLabel =
    langOptions.find((opt) => opt.value === langPref)?.label ?? t('lang.autoShort')

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId]
  )
  const showHeaderProfileSwitcher = activeTab !== 'overview' && profiles.length >= 2
  const isHeaderProfileBusy = Boolean(
    switchingProfileId || (activeProfileId && refreshingProfileId === activeProfileId)
  )
  const liteProfileMenuOptions = useMemo(() => {
    const opts = profiles.map((prof) => {
      const meta = formatProfileQuickMeta(prof, locale)
      return {
        value: prof.id,
        label: meta ? `${prof.name} · ${meta}` : prof.name,
      }
    })
    if (activeProfile?.sourceUrl) {
      opts.push({ value: '__refresh__', label: t('overview.profileUpdateCurrent') })
    }
    opts.push({ value: '__manage__', label: t('overview.profileManageAll') })
    return opts
  }, [profiles, locale, activeProfile?.sourceUrl, t])

  const handleLangTriggerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        if (!langMenuOpen) {
          const selectedIdx = langOptions.findIndex((o) => o.value === langPref)
          const nextIdx =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? Math.max(0, langOptions.length - 1)
                : selectedIdx >= 0
                  ? selectedIdx
                  : 0
          setLangInitialActiveIndex(nextIdx)
          setLangMenuOpen(true)
        }
      }
    },
    [langMenuOpen, langOptions, langPref]
  )

  const isCompanionChatActive = activeTab === 'companion' && vpnSettings.aiEnabled
  useEffect(() => {
    if (isCompanionChatActive || appHidden) {
      setLangMenuOpen(false)
      setProfileMenuOpen(false)
    }
  }, [isCompanionChatActive, appHidden])
  useEffect(() => {
    setLangMenuOpen(false)
    setProfileMenuOpen(false)
  }, [prefs.reducedEffects])
  useEffect(() => {
    if (!showHeaderProfileSwitcher) {
      setProfileMenuOpen(false)
    }
  }, [showHeaderProfileSwitcher])

  // Red line: NEVER hide mobile bottom dock or side rail while Companion view is active
  const showMobileBottomNav = true
  const networkOwnerCandidate =
    networkReturnTabRef.current &&
    networkReturnTabRef.current !== 'network' &&
    navItems.some((item) => item.id === networkReturnTabRef.current)
      ? networkReturnTabRef.current
      : 'settings'
  const navOwner: NavTab = activeTab === 'network' ? networkOwnerCandidate : activeTab
  const activeNavIdx = Math.max(
    0,
    navItems.findIndex((item) => item.id === navOwner)
  )

  const getKeepAlivePanelAttrs = (panelId: NavTab, extraClass = '') => {
    const isActive = panelId === 'companion' ? isCompanionChatActive : activeTab === panelId
    const isLeaving = !isActive && leavingTab?.id === panelId
    const visible = isActive || isLeaving
    const cls = isActive
      ? ['relative z-[1]', extraClass, tabTransitionClass ?? ''].filter(Boolean).join(' ')
      : isLeaving && leavingTab
        ? [
            'absolute inset-x-0 pointer-events-none select-none z-0',
            extraClass,
            leavingTab.exitClass,
          ]
            .filter(Boolean)
            .join(' ')
        : 'hidden'
    return {
      isActive,
      isLeaving,
      visible,
      props: {
        'data-tab-panel': isActive ? panelId : undefined,
        'data-tab-direction': isActive ? navDirection : undefined,
        hidden: !visible,
        'aria-hidden': isLeaving ? (true as const) : undefined,
        style: isLeaving && leavingTab ? { top: `${leavingTab.scrollDeltaY}px` } : undefined,
        onAnimationEnd: (e: React.AnimationEvent<HTMLDivElement>) =>
          handlePanelAnimationEnd(e, panelId),
        className: cls,
      },
    }
  }

  const activeChainLabel = useMemo(() => {
    if (primaryProxyView.chain.length <= 1) return undefined
    return primaryProxyView.chain.slice(0, -1).join(' → ')
  }, [primaryProxyView.chain])

  const effectiveRulesCount = stats?.rules?.mainCount ?? rulesCount
  const mobileLensEnabled = !isWideNav && !prefs.reducedEffects && !appHidden
  const railLensEnabled = isWideNav && !prefs.reducedEffects && !appHidden
  const headerCapsuleGlassLive = !prefs.reducedEffects && !appHidden && !isCompanionChatActive
  const headerCapsuleAriaLabel = `${t('app.lang.label')} · ${
    isDark ? t('app.theme.toLight') : t('app.theme.toDark')
  }`

  const headerDelayLabel =
    activeDelayMs === -1
      ? t('proxies.timeout')
      : typeof activeDelayMs === 'number' && activeDelayMs < 0
        ? t('proxies.error')
        : typeof activeDelayMs === 'number' && activeDelayMs > 0
          ? `${activeDelayMs}ms`
          : null

  const overviewPanel = getKeepAlivePanelAttrs('overview')
  const companionPanel = getKeepAlivePanelAttrs('companion', 'overflow-x-clip')
  const proxiesPanel = getKeepAlivePanelAttrs('proxies')
  const profilesPanel = getKeepAlivePanelAttrs('profiles')
  const settingsPanel = getKeepAlivePanelAttrs('settings')
  const networkPanel = getKeepAlivePanelAttrs('network')

  return (
    <div className="relative isolate min-h-dvh">
      <OpticalBackdrop
        isDark={isDark}
        intensity={prefs.backdropIntensity}
        activePack={effectiveActivePack}
        accentHex={accentHex}
        appHidden={appHidden}
      />

      {/* Sticky Top Bar (hidden only during full-height Companion Chat which renders its own top bar) */}
      {!isCompanionChatActive && (
        <header
          data-glass-skip=""
          data-blur-chrome=""
          className="prisme-chrome sticky top-0 z-30 rounded-none border-x-0 border-t-0"
          style={{ paddingTop: 'var(--safe-top)' }}
        >
          <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-2 px-3 py-2.5 min-[400px]:gap-2.5 min-[400px]:px-4">
            <div className="flex min-w-0 items-center gap-2 min-[400px]:gap-2.5">
              {/* Official open-source Isometric Origami-P pure SVG brand emblem */}
              <div className="size-9 shrink-0 overflow-hidden rounded-[var(--r-inset)] border border-black/10 shadow-sm min-[400px]:size-10 dark:border-white/15">
                <img
                  src={isDark ? './icons/prisme-obsidian.svg' : './icons/prisme-champagne.svg'}
                  alt={t('app.name')}
                  width={40}
                  height={40}
                  className="size-full object-cover"
                />
              </div>
              <div className={showHeaderProfileSwitcher ? 'hidden min-w-0 min-[520px]:block' : 'min-w-0'}>
                <p className="truncate text-sm font-semibold tracking-tight">{t('app.name')}</p>
                {vpn.state !== 'CONNECTED' && (
                  <p className="truncate text-[11px] text-[var(--prisme-ink-muted)]">
                    {t(`vpn.state.${vpn.state}` as MessageKey)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 min-[400px]:gap-2">
              {/* Active exit node pill shown ONLY on non-Overview tabs (Overview Hero h1 owns it) */}
              {activeTab !== 'overview' && profiles.length > 0 && activeNodeName && (
                <button
                  type="button"
                  data-header-node-pill=""
                  onClick={handleOpenProxies}
                  title={activeNodeName}
                  className="lg-press hidden min-h-[38px] max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border)] bg-[var(--prisme-bg-panel)] px-3 text-xs text-[var(--prisme-ink)] transition-[transform,color,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] min-[520px]:inline-flex dark:hover:bg-white/[0.08]"
                >
                  <Radio className="size-3.5 shrink-0" style={{ color: accentHex }} />
                  <span className="min-w-0 truncate font-medium">{activeNodeName}</span>
                  {headerDelayLabel && (
                    <span className="shrink-0 text-[11px] font-semibold tabular-nums text-[var(--prisme-ink-muted)]">
                      {headerDelayLabel}
                    </span>
                  )}
                  <ChevronRight className="size-3 shrink-0 text-[var(--prisme-ink-subtle)]" />
                </button>
              )}

              <span className="hidden items-center gap-1.5 rounded-full border border-[var(--prisme-border)] px-3 py-1.5 text-xs font-medium text-[var(--prisme-ink-muted)] md:inline-flex">
                <span
                  data-glass-skip=""
                  className={`size-2 rounded-full ${
                    vpn.state === 'CONNECTED'
                      ? 'bg-emerald-500'
                      : vpn.state === 'STARTING' || vpn.state === 'STOPPING'
                        ? 'bg-amber-500 animate-pulse'
                        : vpn.state === 'ERROR'
                          ? 'bg-rose-500'
                          : 'bg-neutral-400'
                  }`}
                />
                {concordRpc.isNative ? t('app.core.android') : t('app.core.demo')}
              </span>

              {/* Multi-subscription quick switcher pill on non-Overview tabs when >= 2 profiles exist */}
              {showHeaderProfileSwitcher &&
                (headerCapsuleGlassLive ? (
                  <GlassDropdownMenu open={profileMenuOpen} onOpenChange={setProfileMenuOpen}>
                    <GlassDropdownMenuTrigger
                      data-header-profile-switcher=""
                      aria-label={t('overview.profileSwitchTitle')}
                      className="!h-10 !gap-1.5 !px-3 text-xs font-semibold min-[400px]:text-[13px]"
                    >
                      <span className="max-w-[112px] truncate min-[400px]:max-w-[136px] sm:max-w-[164px]">
                        {activeProfileName || t('overview.profileSwitchTitle')}
                      </span>
                      {isHeaderProfileBusy ? (
                        <Loader2
                          aria-hidden="true"
                          className="!size-3.5 shrink-0 animate-spin opacity-80"
                        />
                      ) : (
                        <ChevronDown
                          aria-hidden="true"
                          className={`!size-3 shrink-0 opacity-70 transition-transform duration-150 ${
                            profileMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      )}
                    </GlassDropdownMenuTrigger>
                    <GlassDropdownMenuContent
                      align="end"
                      sideOffset={10}
                      className="!min-w-[216px] max-w-[min(280px,calc(100vw-24px))]"
                    >
                      {profiles.map((prof) => {
                        const isCurrent = prof.id === activeProfileId
                        const isBusyItem =
                          switchingProfileId === prof.id || refreshingProfileId === prof.id
                        const meta = formatProfileQuickMeta(prof, locale)
                        return (
                          <GlassDropdownMenuItem
                            key={prof.id}
                            onSelect={() => void handleSelectProfile(prof.id)}
                            className={`!h-auto min-h-10 justify-between py-2 text-[13px] ${
                              isCurrent ? 'font-semibold' : ''
                            }`}
                          >
                            <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                              <span className="truncate">{prof.name}</span>
                              {meta && (
                                <span className="mt-0.5 truncate text-[11px] font-normal opacity-65">
                                  {meta}
                                </span>
                              )}
                            </span>
                            {isBusyItem ? (
                              <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
                            ) : isCurrent ? (
                              <Check aria-hidden="true" className="size-3.5 shrink-0" />
                            ) : null}
                          </GlassDropdownMenuItem>
                        )
                      })}
                      <GlassDropdownMenuSeparator />
                      {activeProfileId && (
                        <GlassDropdownMenuItem
                          disabled={!activeProfile?.sourceUrl || Boolean(refreshingProfileId)}
                          onSelect={() => void handleRefreshProfile(activeProfileId)}
                          className="text-[13px]"
                        >
                          <RefreshCw
                            aria-hidden="true"
                            className={`size-3.5 shrink-0 ${
                              refreshingProfileId ? 'animate-spin' : ''
                            }`}
                          />
                          <span>{t('overview.profileUpdateCurrent')}</span>
                        </GlassDropdownMenuItem>
                      )}
                      <GlassDropdownMenuItem
                        onSelect={handleOpenProfiles}
                        className="text-[13px]"
                      >
                        <FolderKanban aria-hidden="true" className="size-3.5 shrink-0" />
                        <span>{t('overview.profileManageAll')}</span>
                      </GlassDropdownMenuItem>
                    </GlassDropdownMenuContent>
                  </GlassDropdownMenu>
                ) : (
                  <>
                    <button
                      ref={profileTriggerRef}
                      type="button"
                      data-header-profile-switcher=""
                      aria-haspopup="listbox"
                      aria-expanded={profileMenuOpen}
                      aria-controls={profileListId}
                      aria-label={t('overview.profileSwitchTitle')}
                      onClick={() => setProfileMenuOpen((v) => !v)}
                      className="crystal-capsule inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold whitespace-nowrap select-none hover:bg-black/[0.04] active:scale-[0.97] min-[400px]:text-[13px] dark:hover:bg-white/[0.08]"
                    >
                      <span className="max-w-[112px] truncate min-[400px]:max-w-[136px] sm:max-w-[164px]">
                        {activeProfileName || t('overview.profileSwitchTitle')}
                      </span>
                      {isHeaderProfileBusy ? (
                        <Loader2
                          aria-hidden="true"
                          className="size-3.5 shrink-0 animate-spin opacity-80"
                        />
                      ) : (
                        <ChevronDown
                          aria-hidden="true"
                          className={`size-3 shrink-0 opacity-70 transition-transform duration-150 ${
                            profileMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      )}
                    </button>
                    <GlassPopoverMenu
                      open={profileMenuOpen}
                      onOpenChange={setProfileMenuOpen}
                      anchorRef={profileTriggerRef}
                      listId={profileListId}
                      ariaLabel={t('overview.profileSwitchTitle')}
                      align="end"
                      minWidth={208}
                      glassLive={false}
                      options={liteProfileMenuOptions}
                      value={activeProfileId ?? ''}
                      onValueChange={(next) => {
                        if (next === '__refresh__') {
                          if (activeProfileId) void handleRefreshProfile(activeProfileId)
                        } else if (next === '__manage__') {
                          handleOpenProfiles()
                        } else {
                          void handleSelectProfile(next)
                        }
                      }}
                    />
                  </>
                ))}

              {/* Unified Liquid Glass Capsule: live <GlassDropdownMenu> wrapping <GlassButtonGroup> (shared WebGL2 anchor + gooey neck); 0-WebGL crystal twin in Lite/hidden */}
              {headerCapsuleGlassLive ? (
                <GlassDropdownMenu open={langMenuOpen} onOpenChange={setLangMenuOpen}>
                  <GlassButtonGroup
                    material="clear"
                    size="md"
                    aria-label={headerCapsuleAriaLabel}
                    className="!p-0.5"
                  >
                    <GlassDropdownMenuTrigger asChild>
                      <GlassButtonGroupItem
                        data-header-lang-trigger=""
                        data-lang-switcher=""
                        aria-label={t('a11y.selectLanguage')}
                        className="!h-10 !gap-1 !px-2.5 text-xs font-semibold min-[400px]:!px-3 min-[400px]:text-[13px]"
                      >
                        <Languages className="hidden !size-3.5 shrink-0 min-[400px]:inline-block" />
                        <span>{activeLangLabel}</span>
                        <ChevronDown
                          className={`!size-3 shrink-0 opacity-70 transition-transform duration-150 ${
                            langMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </GlassButtonGroupItem>
                    </GlassDropdownMenuTrigger>
                    <GlassButtonGroupSeparator />
                    <GlassButtonGroupItem
                      data-header-theme-toggle=""
                      aria-label={isDark ? t('app.theme.toLight') : t('app.theme.toDark')}
                      onClick={() => updatePrefs({ themeMode: isDark ? 'light' : 'dark' })}
                      className="!h-10 !w-10 !px-0"
                    >
                      {isDark ? (
                        <Sun className="size-4 text-amber-300" />
                      ) : (
                        <Moon className="size-4" />
                      )}
                    </GlassButtonGroupItem>
                  </GlassButtonGroup>
                  <GlassDropdownMenuContent
                    align="end"
                    sideOffset={10}
                    className="!min-w-[148px]"
                  >
                    {langOptions.map((opt) => {
                      const selected = opt.value === langPref
                      return (
                        <GlassDropdownMenuItem
                          key={opt.value}
                          onSelect={() => setLangPref(opt.value)}
                          className={`justify-between text-[13px] ${
                            selected ? 'font-semibold' : ''
                          }`}
                        >
                          <span>{opt.label}</span>
                          {selected && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
                        </GlassDropdownMenuItem>
                      )
                    })}
                  </GlassDropdownMenuContent>
                </GlassDropdownMenu>
              ) : (
                <>
                  <div
                    role="group"
                    aria-label={headerCapsuleAriaLabel}
                    className="crystal-capsule inline-flex shrink-0 items-center rounded-full p-0.5 font-semibold whitespace-nowrap select-none"
                  >
                    <button
                      ref={langTriggerRef}
                      type="button"
                      data-header-lang-trigger=""
                      data-lang-switcher=""
                      aria-haspopup="listbox"
                      aria-expanded={langMenuOpen}
                      aria-controls={langListId}
                      aria-label={t('a11y.selectLanguage')}
                      onKeyDown={handleLangTriggerKeyDown}
                      onClick={() => {
                        setLangInitialActiveIndex(undefined)
                        setLangMenuOpen((v) => !v)
                      }}
                      className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full px-2.5 text-xs font-semibold text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] min-[400px]:px-3 min-[400px]:text-[13px] dark:hover:bg-white/[0.08]"
                    >
                      <Languages className="hidden size-3.5 shrink-0 min-[400px]:inline-block" />
                      <span>{activeLangLabel}</span>
                      <ChevronDown
                        className={`size-3 shrink-0 opacity-70 transition-transform duration-150 ${
                          langMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      className="mx-0.5 h-4 w-px shrink-0 bg-current opacity-20"
                    />
                    <button
                      type="button"
                      data-header-theme-toggle=""
                      aria-label={isDark ? t('app.theme.toLight') : t('app.theme.toDark')}
                      onClick={() => updatePrefs({ themeMode: isDark ? 'light' : 'dark' })}
                      className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full px-0 text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                    >
                      {isDark ? (
                        <Sun className="size-4 text-amber-300" />
                      ) : (
                        <Moon className="size-4" />
                      )}
                    </button>
                  </div>

                  <GlassPopoverMenu
                    open={langMenuOpen}
                    onOpenChange={setLangMenuOpen}
                    anchorRef={langTriggerRef}
                    listId={langListId}
                    ariaLabel={t('a11y.selectLanguage')}
                    align="end"
                    minWidth={116}
                    glassLive={false}
                    initialActiveIndex={langInitialActiveIndex}
                    options={langOptions}
                    value={langPref}
                    onValueChange={(next) => {
                      if (isValidLanguagePreference(next)) {
                        setLangPref(next)
                      }
                    }}
                  />
                </>
              )}
            </div>
          </div>
        </header>
      )}

      {/* Shared Responsive App Shell:
          - <720px: Single column + floating capsule bottom dock (always visible, including Companion!)
          - 720px..1023px (Fold 7 unfolded): 80px compact vertical icon+label rail + main (always visible!)
          - >=1024px (Desktop): 224px full side rail + main (always visible!) */}
      <div
        className={
          isCompanionChatActive
            ? 'mx-auto flex max-w-[1280px] gap-0 p-0 min-[720px]:gap-4 min-[720px]:px-4 lg:gap-5 lg:px-5'
            : 'mx-auto flex max-w-[1280px] gap-4 px-3.5 pt-4 pb-[calc(var(--safe-bottom)+104px)] min-[720px]:gap-5 min-[720px]:px-4 min-[720px]:pb-10 lg:px-5'
        }
      >
        <aside
          data-glass-skip=""
          data-side-rail=""
          className={`hidden w-[80px] shrink-0 min-[720px]:block lg:w-[224px] ${
            isCompanionChatActive ? 'py-3' : ''
          }`}
        >
          <nav
            data-blur-chrome=""
            aria-label="Primary navigation"
            className={`prisme-chrome sticky rounded-[var(--r-panel)] p-1.5 lg:p-2.5 ${
              isCompanionChatActive
                ? 'top-[calc(var(--safe-top)+12px)]'
                : 'top-[calc(var(--safe-top)+82px)]'
            }`}
          >
            <div
              role="tablist"
              aria-orientation="vertical"
              data-instant-dock=""
              data-glass-host={railLensEnabled ? '' : undefined}
              className="relative isolate flex flex-col"
            >
              {railLensEnabled && (
                <GlassLens
                  key={`${navItems.length}-${isDark ? 'd' : 'l'}`}
                  value={navOwner}
                  orientation="vertical"
                />
              )}

              {prefs.reducedEffects && (
                <div
                  aria-hidden="true"
                  data-rail-nav-indicator=""
                  data-active-index={activeNavIdx}
                  className="prisme-rail-indicator pointer-events-none absolute inset-x-0 top-0 z-0 p-[2px] motion-reduce:transition-none"
                  style={
                    {
                      height: `calc(100% / ${navItems.length})`,
                      '--active-idx': activeNavIdx,
                      '--tab-count': navItems.length,
                    } as React.CSSProperties
                  }
                >
                  <div className="h-full w-full rounded-[16px] border border-[color-mix(in_srgb,var(--prisme-accent)_26%,transparent)] bg-[var(--prisme-accent-soft)] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" />
                </div>
              )}

              {navItems.map((item) => {
                const Icon = item.icon
                const active = navOwner === item.id
                const isCompanionItem = item.id === 'companion'
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-dock-btn=""
                    data-nav-tab={item.id}
                    onPointerDown={(e) => handleDockTabPointerDown(e, item.id)}
                    onPointerCancel={handleDockTabPointerCancel}
                    onClick={() => handleDockTabClick(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative z-10 flex h-[60px] w-full cursor-pointer items-center justify-center rounded-[18px] px-0.5 py-1 text-center text-[10px] font-medium ${
                      railLensEnabled
                        ? 'transition-transform duration-150 ease-out'
                        : 'transition-[transform,color] duration-[200ms] ease-out'
                    } [[data-glass-moving]_&]:transition-none lg:h-[48px] lg:justify-start lg:px-3.5 lg:py-0 lg:text-left lg:text-sm ${
                      active
                        ? 'text-[var(--prisme-accent-ink)] [[data-glass-traveling]_&]:text-[var(--prisme-ink-muted)]'
                        : 'text-[var(--prisme-ink-muted)]'
                    }`}
                  >
                    {active && !prefs.reducedEffects && (
                      <span
                        aria-hidden="true"
                        data-glass-highlight=""
                        className="crystal-nav-highlight pointer-events-none absolute inset-[2px] rounded-[16px] [[data-glass-moving]_&]:!opacity-0"
                      />
                    )}
                    <span
                      data-dock-tab-inner=""
                      className="prisme-dock-inner relative z-20 flex w-full min-w-0 flex-col items-center justify-center gap-1 lg:flex-row lg:justify-start lg:gap-3"
                    >
                      {/* Uniform fixed 28px icon slot encloses the Companion jewel cleanly with 0px baseline shift */}
                      <span className="relative inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center lg:size-7">
                        {isCompanionItem ? (
                          <span
                            data-companion-jewel="rail"
                            data-companion-active={active ? 'true' : 'false'}
                          >
                            <Icon className="size-[16px] shrink-0 lg:size-4" />
                          </span>
                        ) : (
                          <Icon
                            className={`size-[18px] shrink-0 transition-transform duration-[280ms] ease-[var(--ease-glass-spring)] [[data-glass-moving]_&]:transition-none lg:size-4 ${
                              active ? '-translate-y-[0.5px] scale-[1.06]' : ''
                            }`}
                          />
                        )}
                      </span>
                      <span
                        className={`max-w-full truncate leading-tight tracking-tight [font-feature-settings:'palt'] lg:hidden ${
                          isCompanionItem
                            ? active
                              ? 'font-semibold'
                              : 'font-semibold text-[var(--prisme-ink)]'
                            : ''
                        }`}
                      >
                        {t(item.shortKey)}
                      </span>
                      <span
                        className={`hidden truncate lg:inline ${
                          isCompanionItem
                            ? active
                              ? 'font-semibold'
                              : 'font-semibold text-[var(--prisme-ink)]'
                            : ''
                        }`}
                      >
                        {t(item.labelKey)}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </nav>
        </aside>

        <main className="relative min-w-0 flex-1 overflow-x-clip">
          {/* Keep-Alive Overview: stays mounted across non-Companion tabs for instant 120Hz revisit;
              pauses traffic/Live2D rAF when hidden and suspends Live2D when Companion owns the sole WebGL context */}
          <div data-keep-alive-tab="overview" {...overviewPanel.props}>
            <OverviewView
              isActive={overviewPanel.isActive}
              tabSettled={tabSettled}
              appHidden={appHidden}
              suspendLive2d={isCompanionChatActive || leavingTab?.id === 'companion'}
              activeChainLabel={activeChainLabel}
              onEnableLocalCompanion={handleEnableLocalCompanion}
              vpn={vpn}
              vpnSyncedAtMs={vpnSyncedAtMs}
              general={general}
              tunMtu={vpnSettings.mtu}
              stats={stats}
              rulesCount={effectiveRulesCount}
              processMem={processMem}
              outboundIp={outboundIp}
              probingIp={probingIp}
              profilesCount={profiles.length}
              profiles={profiles}
              activeProfileId={activeProfileId}
              switchingProfileId={switchingProfileId}
              refreshingProfileId={refreshingProfileId}
              activeProfileName={activeProfileName}
              activeNodeName={activeNodeName}
              selectableGroupNow={primaryProxyView.selectableGroup?.now ?? ''}
              activeDelayMs={activeDelayMs}
              favoriteNodes={favoriteNodes}
              fastestAltNode={fastestAltNode}
              aiEnabled={vpnSettings.aiEnabled}
              activePack={effectiveActivePack}
              accentHex={accentHex}
              isDark={isDark}
              prefs={prefs}
              services={services}
              probingServices={probingServices}
              isNative={concordRpc.isNative}
              homeLayout={homeLayout}
              editing={overviewEditing}
              onEditingChange={setOverviewEditing}
              onChangeHomeLayout={handleChangeHomeLayout}
              onCommitHomeLayout={handleCommitHomeLayout}
              onResetHomeLayout={handleResetHomeLayout}
              onToggleVpn={handleToggleVpn}
              onChangeMode={handleChangeModeSafe}
              onProbeServices={handleProbeServicesAction}
              onProbeOutboundIp={handleProbeOutboundIpAction}
              onQuickProbe={handleQuickProbeAction}
              onReleaseMemory={handleReleaseMemory}
              onOpenStudio={handleOpenAppearance}
              onOpenProxies={handleOpenProxies}
              onOpenProfiles={handleOpenProfiles}
              onSelectProfile={handleSelectProfile}
              onRefreshProfile={handleRefreshProfile}
              onManageProfiles={handleOpenProfiles}
              onOpenNetworkInspector={handleOpenNetworkInspector}
              onSwitchNode={handleSwitchNode}
              onOpenAiChat={handleOpenAiChat}
            />
          </div>

          {/* Dedicated Keep-Alive Companion Chat inside <main> so >=720px side rail & <720px dock stay visible */}
          {vpnSettings.aiEnabled && visitedTabs.companion && (
            <div key="companion" data-keep-alive-tab="companion" {...companionPanel.props}>
              <TabErrorBoundary
                resetKey={activeTab}
                fallbackLabel={t('status.error')}
                retryLabel={t('settings.core.refreshMem')}
              >
                <Suspense fallback={<div className="min-h-[240px]" />}>
                  <CompanionTabHost
                    hasPackVisual={hasActivePackVisual}
                    isActive={companionPanel.isActive}
                    tabSettled={tabSettled}
                    appHidden={appHidden}
                    activePack={effectiveActivePack}
                    presetAvatarEnabled={presetAvatarEnabled}
                    builtinPresetPack={BUILTIN_PRESET_PACK}
                    installedPacks={packs}
                    customActivePackId={customActivePack?.id ?? null}
                    onSelectPack={handleSelectPack}
                    onSetPresetAvatarEnabled={handleSetPresetAvatarEnabled}
                    vpnState={vpn.state}
                    vpnSettings={vpnSettings}
                    accentHex={accentHex}
                    isDark={isDark}
                    isNative={concordRpc.isNative}
                    reducedEffects={prefs.reducedEffects}
                    mode={general.mode}
                    selectableGroupNow={primaryProxyView.selectableGroup?.now ?? ''}
                    activeNodeName={activeNodeName}
                    activeDelayMs={activeDelayMs}
                    favoriteNodes={favoriteNodes}
                    fastestAltNode={fastestAltNode}
                    bottomNavVisible={showMobileBottomNav}
                    buildSnapshot={buildCompanionSnapshot}
                    buildLocalContext={buildLocalCompanionContext}
                    onNavigateTab={handleNavigateFromCompanion}
                    onBack={handleCompanionBack}
                    onOpenAiSettings={handleOpenGeneralSettings}
                    onOpenStudio={handleOpenAppearance}
                    onToggleVpn={handleToggleVpn}
                    onQuickProbe={handleQuickProbeAction}
                    onReleaseMemory={handleReleaseMemorySafe}
                    onSwitchNode={handleSwitchNode}
                    onExecuteAction={handleExecuteAiAction}
                  />
                </Suspense>
              </TabErrorBoundary>
            </div>
          )}

          {/* Keep-Alive lazy-mounted non-Live2D tabs: zero remount spikes & zero 1Hz background re-renders */}
          {visitedTabs.proxies && (
            <div data-keep-alive-tab="proxies" {...proxiesPanel.props}>
              <TabErrorBoundary
                resetKey={activeTab}
                fallbackLabel={t('status.error')}
                retryLabel={t('settings.core.refreshMem')}
              >
                <Suspense fallback={<div className="min-h-[240px]" />}>
                  <ProxiesView
                    isActive={proxiesPanel.isActive}
                    tabSettled={tabSettled}
                    appHidden={appHidden}
                    reducedEffects={prefs.reducedEffects}
                    batchProgress={batchProgress}
                    onOpenProfiles={handleOpenProfiles}
                    mode={general.mode}
                    activeProfileId={activeProfileId}
                    proxyGroups={proxyGroups}
                    delays={delays}
                    pinnedNodes={pinnedNodes}
                    accentHex={accentHex}
                    batchTesting={batchTesting}
                    unifiedDelay={general.unifiedDelay ?? vpnSettings.unifiedDelay}
                    onSelectProxy={handleSelectProxySafe}
                    onTestSingle={handleTestSingle}
                    onTestGroup={handleTestGroupSafe}
                    onCancelTestGroup={handleCancelTestGroup}
                    onTogglePin={handleTogglePin}
                    onChangeMode={handleChangeModeSafe}
                    backPopRef={proxiesBackPopRef}
                  />
                </Suspense>
              </TabErrorBoundary>
            </div>
          )}

          {visitedTabs.profiles && (
            <div data-keep-alive-tab="profiles" {...profilesPanel.props}>
              <TabErrorBoundary
                resetKey={activeTab}
                fallbackLabel={t('status.error')}
                retryLabel={t('settings.core.refreshMem')}
              >
                <Suspense fallback={<div className="min-h-[240px]" />}>
                  <ProfilesBypassView
                    isActive={profilesPanel.isActive}
                    tabSettled={tabSettled}
                    appHidden={appHidden}
                    reducedEffects={prefs.reducedEffects}
                    profiles={profiles}
                    activeProfileId={activeProfileId}
                    warnings={warnings}
                    apps={apps}
                    appsLoading={appsLoading}
                    bypassPackages={bypassPackages}
                    bypassMode={vpnSettings.bypassMode}
                    vpnState={vpn.state}
                    bypassDirty={bypassDirty}
                    isNative={concordRpc.isNative}
                    accentHex={accentHex}
                    onImportUrl={handleImportUrl}
                    onImportYaml={handleImportYaml}
                    onPickNativeFile={handlePickNativeProfile}
                    onSelectProfile={handleSelectProfile}
                    onRefreshProfile={handleRefreshProfile}
                    onRefreshAllProfiles={handleRefreshAllProfiles}
                    onDeleteProfile={handleDeleteProfile}
                    onToggleBypass={handleToggleBypass}
                    onClearBypass={handleClearBypass}
                    onSetBypassPackagesBulk={handleSetBypassPackagesBulk}
                    onChangeBypassMode={handleChangeBypassMode}
                    onRestartVpn={handleRestartVpnSafe}
                  />
                </Suspense>
              </TabErrorBoundary>
            </div>
          )}

          {/* Concord Lab / On-Demand Network Inspector: mounted ONLY while active or exiting (0 idle RAM / 0 streams) */}
          {(activeTab === 'network' || leavingTab?.id === 'network') && (
            <div key="network" {...networkPanel.props}>
              <TabErrorBoundary
                resetKey={activeTab}
                fallbackLabel={t('status.error')}
                retryLabel={t('settings.core.refreshMem')}
              >
                <Suspense fallback={<div className="min-h-[240px]" />}>
                  <NetworkView
                    isActive={networkPanel.isActive}
                    tabSettled={tabSettled}
                    appHidden={appHidden}
                    reducedEffects={prefs.reducedEffects}
                    initialSubTabSignal={labSubTabSignal}
                    onBackToSettings={handleBackFromNetwork}
                    connections={EMPTY_CONNECTIONS}
                    rulesCount={effectiveRulesCount}
                    onRulesCountChange={setRulesCount}
                    modules={modules}
                    composeReport={composeReport}
                    vpnState={vpn.state}
                    vpnSettings={vpnSettings}
                    stats={stats}
                    proxyGroups={proxyGroups}
                    bypassDirty={bypassDirty}
                    accentHex={accentHex}
                    isNative={concordRpc.isNative}
                    onUpdateVpnSettings={handleUpdateVpnSettings}
                    onRefreshVpnSettings={handleRefreshVpnSettings}
                    onRefreshStats={handleRefreshStats}
                    onRestartVpn={handleRestartVpnSafe}
                    onCloseConnection={handleCloseConnection}
                    onCloseAllConnections={handleCloseAllConnections}
                    onRefreshModules={handleRefreshModules}
                    onSyncRemoteModules={handleSyncRemoteModules}
                    onApplyCompose={handleApplyCompose}
                    onExportMitmCert={handleExportMitmCert}
                    onOpenCertSettings={handleOpenCertSettings}
                  />
                </Suspense>
              </TabErrorBoundary>
            </div>
          )}

          {visitedTabs.settings && (
            <div data-keep-alive-tab="settings" {...settingsPanel.props}>
              <TabErrorBoundary
                resetKey={activeTab}
                fallbackLabel={t('status.error')}
                retryLabel={t('settings.core.refreshMem')}
              >
                <Suspense fallback={<div className="min-h-[240px]" />}>
                  <SettingsView
                    isActive={settingsPanel.isActive}
                    tabSettled={tabSettled}
                    appHidden={appHidden}
                    vpnState={vpn.state}
                    bypassDirty={bypassDirty}
                    initialCategory={settingsNavSignal.category}
                    categorySignal={settingsNavSignal}
                    onCategoryChange={setSettingsCategory}
                    coreResetKey={coreResetKey}
                    prefs={prefs}
                    vpnSettings={vpnSettings}
                    processMem={
                      activeTab === 'settings' && settingsCategory === 'core' ? processMem : null
                    }
                    isDark={isDark}
                    accentHex={accentHex}
                    packs={packs}
                    activePackId={activePackId}
                    presetAvatarEnabled={presetAvatarEnabled}
                    onSetPresetAvatarEnabled={handleSetPresetAvatarEnabled}
                    builtinPresetPack={BUILTIN_PRESET_PACK}
                    bypassCount={bypassPackages.length}
                    isNative={concordRpc.isNative}
                    savedAt={settingsSavedAt}
                    labCardFocusSeq={labCardFocusSeq}
                    onConsumeLabCardFocus={handleConsumeLabCardFocus}
                    onOpenLab={handleOpenLab}
                    onOpenNetworkInspector={handleOpenNetworkInspector}
                    onUpdatePrefs={updatePrefs}
                    onUpdateVpnSettings={handleUpdateVpnSettings}
                    onRefreshVpnSettings={handleRefreshVpnSettings}
                    onOpenAiChat={handleOpenAiChat}
                    onOpenProfiles={handleOpenProfiles}
                    onRestartVpn={handleRestartVpn}
                    onResetAppearance={handleResetAppearance}
                    onBuildDiagnosticsSummary={handleBuildDiagnosticsSummary}
                    onClearDnsCache={handleClearDnsCache}
                    onFlushFakeIp={handleFlushFakeIp}
                    onUpdateGeoDb={handleUpdateGeoDb}
                    onSetPressure={handleSetPressure}
                    onReleaseMemory={handleReleaseMemory}
                    onRefreshMemory={handleRefreshMemory}
                    onExportPreferences={handleExportPreferences}
                    onImportPreferences={handleImportPreferences}
                    onPickNativePreferencesJson={
                      concordRpc.isNative ? handlePickNativePreferencesJson : undefined
                    }
                    onImportPackZipFile={handleImportPackZipFile}
                    onPickNativePackZip={handlePickNativePackZip}
                    onActivatePack={handleActivatePack}
                    onDeletePack={handleDeletePack}
                  />
                </Suspense>
              </TabErrorBoundary>
            </div>
          )}
        </main>
      </div>

      {/* Floating Refractive Capsule Bottom Dock for Phones (<720px ONLY; Fold >=720px uses the 80px vertical rail; NEVER hidden on Companion!) */}
      {showMobileBottomNav && (
        <nav
          data-glass-skip=""
          data-blur-chrome=""
          data-floating-dock=""
          aria-label="Mobile navigation"
          className="prisme-chrome fixed inset-x-3 z-30 mx-auto max-w-[680px] rounded-[28px] p-1.5 min-[720px]:hidden"
          style={{ bottom: 'calc(var(--safe-bottom) + 8px)' }}
        >
          <div
            role="tablist"
            aria-orientation="horizontal"
            data-instant-dock=""
            data-glass-host={mobileLensEnabled ? '' : undefined}
            className={`relative isolate grid gap-0 ${
              navItems.length === 5 ? 'grid-cols-5' : 'grid-cols-4'
            }`}
          >
            {mobileLensEnabled && (
              <GlassLens
                key={`${navItems.length}-${isDark ? 'd' : 'l'}`}
                value={navOwner}
                orientation="horizontal"
              />
            )}

            {/* Lite-mode / no-WebGL CSS sliding capsule fallback */}
            {prefs.reducedEffects && (
              <div
                aria-hidden="true"
                data-mobile-nav-indicator=""
                data-active-index={activeNavIdx}
                className="prisme-nav-indicator pointer-events-none absolute inset-y-0 left-0 z-0 p-[2px] motion-reduce:transition-none"
                style={
                  {
                    width: `calc(100% / ${navItems.length})`,
                    '--active-idx': activeNavIdx,
                    '--tab-count': navItems.length,
                  } as React.CSSProperties
                }
              >
                <div className="h-full w-full rounded-[20px] border border-[color-mix(in_srgb,var(--prisme-accent)_26%,transparent)] bg-[var(--prisme-accent-soft)] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" />
              </div>
            )}

            {navItems.map((item) => {
              const Icon = item.icon
              const active = navOwner === item.id
              const isCompanionItem = item.id === 'companion'
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-dock-btn=""
                  data-mobile-nav-tab={item.id}
                  onPointerDown={(e) => handleDockTabPointerDown(e, item.id)}
                  onPointerCancel={handleDockTabPointerCancel}
                  onClick={() => handleDockTabClick(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative z-10 flex h-[56px] min-w-0 cursor-pointer items-center justify-center rounded-[22px] px-0 py-1 text-[10px] font-medium ${
                    mobileLensEnabled
                      ? 'transition-transform duration-150 ease-out'
                      : 'transition-[transform,color] duration-[200ms] ease-out'
                  } [[data-glass-moving]_&]:transition-none sm:text-[11px] ${
                    active
                      ? 'text-[var(--prisme-accent-ink)] [[data-glass-traveling]_&]:text-[var(--prisme-ink-muted)]'
                      : 'text-[var(--prisme-ink-muted)]'
                  }`}
                >
                  {active && !prefs.reducedEffects && (
                    <span
                      aria-hidden="true"
                      data-glass-highlight=""
                      className="crystal-nav-highlight pointer-events-none absolute inset-[2px] rounded-[20px] [[data-glass-moving]_&]:!opacity-0"
                    />
                  )}
                  <span
                    data-dock-tab-inner=""
                    className="prisme-dock-inner relative z-20 flex w-full min-w-0 flex-col items-center justify-center gap-[2px]"
                  >
                    {/* Uniform 30px icon slot encloses the 30px Companion jewel cleanly and aligns all 5 tab labels on one baseline */}
                    <span className="relative inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center">
                      {isCompanionItem ? (
                        <span
                          data-companion-jewel="mobile"
                          data-companion-active={active ? 'true' : 'false'}
                        >
                          <Icon className="size-[16px] shrink-0" />
                        </span>
                      ) : (
                        <Icon
                          className={`size-[18px] shrink-0 transition-transform duration-[280ms] ease-[var(--ease-glass-spring)] [[data-glass-moving]_&]:transition-none ${
                            active ? '-translate-y-[0.5px] scale-[1.06]' : ''
                          }`}
                        />
                      )}
                    </span>
                    <span
                      className={`max-w-full truncate whitespace-nowrap leading-tight tracking-tight [font-feature-settings:'palt'] ${
                        isCompanionItem
                          ? active
                            ? 'font-semibold'
                            : 'font-semibold text-[var(--prisme-ink)]'
                          : ''
                      }`}
                    >
                      {t(item.shortKey)}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </nav>
      )}

      {/* Explicit Deep Link Subscription Import Confirmation Dialog (NEVER auto-imports) */}
      <GlassDialog
        open={!appHidden && pendingDeepLink !== null}
        onOpenChange={(open) => {
          if (!open && !importingDeepLink) {
            setPendingDeepLink(null)
          }
        }}
      >
        <GlassDialogContent data-deeplink-confirm-dialog="" optics={MODAL_OPTICS}>
          <GlassDialogTitle>{t('profiles.confirmDeepLinkTitle')}</GlassDialogTitle>
          <GlassDialogDescription>{t('profiles.confirmDeepLinkDesc')}</GlassDialogDescription>

          {pendingDeepLink && (
            <div className="bento-subpanel flex flex-col gap-1.5 rounded-[var(--r-tile)] p-3 text-xs">
              {pendingDeepLink.name && (
                <p className="truncate font-semibold text-[var(--prisme-ink)]">
                  {pendingDeepLink.name}
                </p>
              )}
              <p className="break-all font-mono text-[11px] leading-relaxed text-[var(--prisme-ink-muted)]">
                {pendingDeepLink.url}
              </p>
            </div>
          )}

          <GlassDialogFooter>
            <GlassDialogClose variant="quiet" disabled={importingDeepLink}>
              {t('profiles.cancel')}
            </GlassDialogClose>
            {!prefs.reducedEffects && !appHidden ? (
              <GlassButton
                size="md"
                material="tinted"
                data-deeplink-confirm-btn=""
                disabled={importingDeepLink}
                className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                onClick={() => void handleConfirmDeepLinkImport()}
              >
                {importingDeepLink ? t('profiles.fetching') : t('profiles.confirmDeepLinkImport')}
              </GlassButton>
            ) : (
              <button
                type="button"
                data-deeplink-confirm-btn=""
                disabled={importingDeepLink}
                onClick={() => void handleConfirmDeepLinkImport()}
                className="lg-press inline-flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--prisme-primary-fill)] px-5 text-sm font-semibold whitespace-nowrap text-[var(--prisme-on-primary)] shadow-sm transition-[transform,opacity] duration-150 select-none active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {importingDeepLink ? t('profiles.fetching') : t('profiles.confirmDeepLinkImport')}
              </button>
            )}
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassToaster side="top" align="end" gather={false} maxVisible={2} />
    </div>
  )
}

export default App
