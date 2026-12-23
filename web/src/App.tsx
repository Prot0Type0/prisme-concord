import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  FolderKanban,
  Gauge,
  Languages,
  Moon,
  Radar,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react'
import { GlassToaster } from '@/components/liquid-glass/glass-toast'
import { OpticalBackdrop } from '@/components/OpticalBackdrop'
import { buildSanitizedDiagnosticSnapshot } from '@/lib/ai-actions'
import {
  concordRpc,
  extractDelaysWithTimestamps,
  sanitizeVpnSettingsForExport,
  sanitizeVpnSettingsPatch,
  type DelayHistoryCarrier,
} from '@/lib/concord-rpc'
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
import { notifyError, notifyInfo, notifySettingsSaved, notifySuccess } from '@/lib/notify'
import { parseBrowserPackZip, revokePackAssets } from '@/lib/pack-loader'
import { resolvePrimaryProxyView } from '@/lib/proxy-selection'
import {
  applyLiteMode,
  applyOpticalSurfaceVars,
  applyThemeToDocument,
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
  RuleEntry,
  ServiceProbeItem,
  TrafficSample,
  TunnelMode,
  VpnSettings,
  VpnStatus,
} from '@/lib/types'
import { CompanionChatView } from '@/views/CompanionChatView'
import { NetworkView } from '@/views/NetworkView'
import { OverviewView } from '@/views/OverviewView'
import { ProfilesBypassView } from '@/views/ProfilesBypassView'
import { ProxiesView } from '@/views/ProxiesView'
import { SettingsView, type SettingsCategory } from '@/views/SettingsView'

const PINNED_NODES_KEY = 'prisme-pinned-nodes-v1'

const LANG_CYCLE: LanguagePreference[] = ['en', 'zh-CN', 'ja', 'auto']
const LANG_SHORT: Record<LanguagePreference, string> = {
  auto: 'Auto',
  'zh-CN': '中文',
  en: 'EN',
  ja: '日本語',
}

const BASE_NAV_ITEMS: Array<{
  id: NavTab
  labelKey: MessageKey
  shortKey: MessageKey
  icon: typeof Gauge
}> = [
  { id: 'overview', labelKey: 'nav.overview', shortKey: 'nav.overview.short', icon: Gauge },
  { id: 'proxies', labelKey: 'nav.proxies', shortKey: 'nav.proxies.short', icon: Radar },
  { id: 'profiles', labelKey: 'nav.profiles', shortKey: 'nav.profiles.short', icon: FolderKanban },
  { id: 'network', labelKey: 'nav.network', shortKey: 'nav.network.short', icon: Activity },
  { id: 'settings', labelKey: 'nav.settings', shortKey: 'nav.settings.short', icon: Settings },
]

const COMPANION_NAV_ITEM: (typeof BASE_NAV_ITEMS)[number] = {
  id: 'companion',
  labelKey: 'nav.companion',
  shortKey: 'nav.companion.short',
  icon: Sparkles,
}

export function App() {
  const { t, langPref, setLangPref } = useI18n()
  const [activeTab, setActiveTab] = useState<NavTab>('overview')
  const [navDirection, setNavDirection] = useState<-1 | 0 | 1>(0)
  const [visitedTabs, setVisitedTabs] = useState<
    Record<'proxies' | 'profiles' | 'network' | 'settings' | 'companion', boolean>
  >({
    proxies: false,
    profiles: false,
    network: false,
    settings: false,
    companion: false,
  })
  const [coreResetKey, setCoreResetKey] = useState(0)
  const [settingsNavSignal, setSettingsNavSignal] = useState<{
    category: SettingsCategory
    seq: number
  }>({ category: 'general', seq: 0 })
  const [prefs, setPrefs] = useState<OpticalPreferences>(() => loadOpticalPrefs())
  const [isDark, setIsDark] = useState<boolean>(false)
  const [accentHex, setAccentHex] = useState<string>('#A67C46')

  const [vpn, setVpn] = useState<VpnStatus>(() => concordRpc.getVpnState())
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
  const [traffic, setTraffic] = useState<TrafficSample>({
    up: 0,
    down: 0,
    totalUp: 0,
    totalDown: 0,
  })
  const [trafficHistory, setTrafficHistory] = useState<TrafficSample[]>([])
  const [proxyGroups, setProxyGroups] = useState<ProxyGroups>({
    order: [],
    groups: [],
    nodes: [],
  })
  const [delays, setDelays] = useState<Record<string, number>>({})
  const [batchTesting, setBatchTesting] = useState(false)
  const delayBatchCancelRef = useRef<(() => void) | null>(null)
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
  const [connections, setConnections] = useState<ConnectionInfo[]>([])
  const [rules, setRules] = useState<RuleEntry[]>([])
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
  const [apps, setApps] = useState<InstalledAppInfo[]>([])
  const [bypassPackages, setBypassPackages] = useState<string[]>([])
  const [bypassDirty, setBypassDirty] = useState(false)

  const [packs, setPacks] = useState<InstalledPack[]>([])
  const [activePackId, setActivePackId] = useState<string | null>(null)
  const [homeLayout, setHomeLayout] = useState<HomeWidgetConfig[]>(() => loadHomeLayout())
  const homeLayoutRef = useRef<HomeWidgetConfig[]>(homeLayout)
  homeLayoutRef.current = homeLayout
  const vpnSettingsRef = useRef<VpnSettings>(vpnSettings)
  vpnSettingsRef.current = vpnSettings
  const vpnRef = useRef<VpnStatus>(vpn)
  vpnRef.current = vpn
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

  const snapshotSeqRef = useRef(0)
  const selectSeqRef = useRef(0)
  const ipProbeSeqRef = useRef(0)
  const svcProbeSeqRef = useRef(0)
  const delayTimesRef = useRef<Record<string, number>>({})
  const activeProfileIdRef = useRef<string | null>(activeProfileId)
  activeProfileIdRef.current = activeProfileId
  const activeProbeTargetRef = useRef<string>('')
  const prevTestUrlEffectRef = useRef<string | null>(null)
  const prevProfileIdRef = useRef<string | null | undefined>(undefined)
  const prevActiveNodeRef = useRef<string | null>(null)

  const [settingsSavedAt, setSettingsSavedAt] = useState<number>(0)
  const [chatInputFocused, setChatInputFocused] = useState(false)
  const [aiRecentLogs, setAiRecentLogs] = useState<LogEntry[]>([])
  const [aiTailscaleState, setAiTailscaleState] = useState<MeshState>('stopped')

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
      BASE_NAV_ITEMS[4],
    ]
  }, [vpnSettings.aiEnabled])

  const activeTabRef = useRef<NavTab>(activeTab)
  activeTabRef.current = activeTab
  const navItemsRef = useRef(navItems)
  navItemsRef.current = navItems

  const navigateToTab = useCallback((nextTab: NavTab) => {
    const currentTab = activeTabRef.current
    if (nextTab === currentTab) return
    const items = navItemsRef.current
    const oldIdx = items.findIndex((item) => item.id === currentTab)
    const newIdx = items.findIndex((item) => item.id === nextTab)
    const dir: -1 | 0 | 1 =
      oldIdx >= 0 && newIdx >= 0 && newIdx !== oldIdx ? (newIdx > oldIdx ? 1 : -1) : 0
    if (
      nextTab === 'proxies' ||
      nextTab === 'profiles' ||
      nextTab === 'network' ||
      nextTab === 'settings' ||
      nextTab === 'companion'
    ) {
      setVisitedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }))
    }
    setNavDirection(dir)
    setChatInputFocused(false)
    setActiveTab(nextTab)
    if (typeof window !== 'undefined' && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [])

  const openSettingsCategory = useCallback(
    (category: SettingsCategory) => {
      setSettingsNavSignal((prev) => ({ category, seq: prev.seq + 1 }))
      navigateToTab('settings')
    },
    [navigateToTab]
  )

  // If user disables AI Companion while on the dedicated Companion tab, fall back cleanly to Overview
  useEffect(() => {
    if (!vpnSettings.aiEnabled) {
      setVisitedTabs((prev) => (prev.companion ? { ...prev, companion: false } : prev))
      if (activeTab === 'companion') {
        setNavDirection(-1)
        setActiveTab('overview')
        setChatInputFocused(false)
      }
    }
  }, [vpnSettings.aiEnabled, activeTab])

  const activePack = useMemo(
    () => packs.find((p) => p.id === activePackId) ?? null,
    [packs, activePackId]
  )

  // Theme & accent sync (touches documentElement ONLY when themeMode/accent changes -> 0 invalidateAll storms on slider drags)
  useEffect(() => {
    const sync = () => {
      const applied = applyThemeToDocument(
        { themeMode: prefs.themeMode, accentId: prefs.accentId },
        activePack?.accentHex
      )
      setIsDark(applied.isDark)
      setAccentHex(applied.accentHex)
      concordRpc.setSystemBarStyle(applied.isDark)
    }
    sync()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [prefs.themeMode, prefs.accentId, activePack?.accentHex])

  // Optical surface vars & Lite Mode write strictly to document.body (outside engine.ts documentElement style observer)
  useEffect(() => {
    applyOpticalSurfaceVars(isDark, {
      glassTint: prefs.glassTint,
      glassBlur: prefs.glassBlur,
      backdropIntensity: prefs.backdropIntensity,
    })
    applyLiteMode(prefs.reducedEffects)
  }, [isDark, prefs.glassTint, prefs.glassBlur, prefs.backdropIntensity, prefs.reducedEffects])

  const updatePrefs = useCallback((patch: Partial<OpticalPreferences>) => {
    setPrefs((prev) => {
      const next = sanitizeOpticalPrefs({ ...prev, ...patch }, prev)
      saveOpticalPrefs(next)
      return next
    })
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
    const fresh = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    homeLayoutRef.current = fresh
    setHomeLayout(fresh)
    saveHomeLayout(fresh)
    notifyInfo(t('overview.resetLayout'))
  }, [t])

  const reloadProfiles = useCallback(() => {
    const res = concordRpc.listProfiles()
    setProfiles(res.profiles)
    setActiveProfileId(res.activeId)
  }, [])

  const resetProbeState = useCallback(() => {
    ipProbeSeqRef.current += 1
    svcProbeSeqRef.current += 1
    setProbingIp(false)
    setProbingServices(false)
    setOutboundIp(null)
    setServices([])
  }, [])

  const hydrateDelays = useCallback(
    (
      entries: ReadonlyArray<DelayHistoryCarrier>,
      preferredUrl = testUrlRef.current,
      replace = false
    ) => {
      const strictUrl = replace && Boolean(preferredUrl?.trim())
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
          if (next[name] === undefined || (rec.time > 0 && rec.time > prevTime && next[name] !== rec.value)) {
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
    const [gen, st, grps, pStates, rls, warns, mods] = await Promise.allSettled([
      concordRpc.getGeneralState(),
      concordRpc.getCoreStats(),
      concordRpc.getProxyGroups(),
      concordRpc.getProxyStates(),
      concordRpc.getRules(),
      concordRpc.getLastWarnings(),
      concordRpc.getMitmModuleStatus(),
    ])
    if (seq !== snapshotSeqRef.current) return
    if (gen.status === 'fulfilled') setGeneral(gen.value)
    if (st.status === 'fulfilled') setStats(st.value)
    if (grps.status === 'fulfilled') {
      setProxyGroups(grps.value)
      hydrateDelays([...grps.value.groups, ...grps.value.nodes])
    }
    if (pStates.status === 'fulfilled') {
      hydrateDelays(pStates.value.proxies)
    }
    if (rls.status === 'fulfilled') setRules(rls.value)
    if (warns.status === 'fulfilled') setWarnings(warns.value)
    if (mods.status === 'fulfilled') setModules(mods.value)
    void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
  }, [hydrateDelays, applyProcessMem])

  useEffect(() => {
    let proxyStatesTimer: number | null = null

    concordRpc.getBridgeInfo()
    reloadProfiles()
    setBypassPackages(concordRpc.getBypassPackages())
    void concordRpc.listInstalledApps().then(setApps).catch(() => {})

    const nativePacks = concordRpc.listNativePacks()
    if (nativePacks) {
      setPacks(nativePacks.packs)
      setActivePackId(nativePacks.activePackId)
    }

    void refreshCoreSnapshot()

    const unsubVpn = concordRpc.onVpnState((nextVpn) => {
      const prevState = vpnRef.current.state
      vpnRef.current = nextVpn
      setVpn(nextVpn)
      if (nextVpn.activeProfileId !== undefined) {
        setActiveProfileId(nextVpn.activeProfileId)
      }
      if (prevState !== 'CONNECTED' && nextVpn.state === 'CONNECTED') {
        setBypassDirty(false)
        setCoreResetKey((n) => n + 1)
        if (concordRpc.isNative && prevState === 'STARTING') {
          notifySuccess(tRef.current('toast.vpnConnected'))
        }
      } else if (
        prevState !== nextVpn.state &&
        (nextVpn.state === 'OFF' || nextVpn.state === 'STOPPING' || nextVpn.state === 'ERROR')
      ) {
        setBypassDirty(false)
        setCoreResetKey((n) => n + 1)
        resetProbeState()
      }
      void refreshCoreSnapshot()
    })

    const unsubTraffic = concordRpc.subscribeTraffic((sample) => {
      setTraffic(sample)
      setTrafficHistory((prev) => [...prev.slice(-29), sample])
    })

    const unsubProxies = concordRpc.subscribeProxyGroups((grps) => {
      setProxyGroups(grps)
      hydrateDelays([...grps.groups, ...grps.nodes])
      if (grps.groups.length > 0 || grps.nodes.length > 0) {
        if (proxyStatesTimer !== null) window.clearTimeout(proxyStatesTimer)
        proxyStatesTimer = window.setTimeout(() => {
          proxyStatesTimer = null
          void concordRpc
            .getProxyStates()
            .then((ps) => hydrateDelays(ps.proxies))
            .catch(() => {})
        }, 250)
      }
    })

    const unsubConns = concordRpc.subscribeConnections(setConnections)
    const unsubReconnect = concordRpc.onIpcReconnected(() => {
      setCoreResetKey((n) => n + 1)
      const latestVpn = concordRpc.getVpnState()
      vpnRef.current = latestVpn
      setVpn(latestVpn)
      reloadProfiles()
      setBypassPackages(concordRpc.getBypassPackages())
      setVpnSettings(concordRpc.getVpnSettings())
      if (appsCountRef.current === 0) {
        void concordRpc.listInstalledApps().then(setApps).catch(() => {})
      }
      void refreshCoreSnapshot()
    })

    return () => {
      if (proxyStatesTimer !== null) window.clearTimeout(proxyStatesTimer)
      delayBatchCancelRef.current?.()
      delayBatchCancelRef.current = null
      for (const pack of packsRef.current) {
        revokePackAssets(pack)
      }
      unsubVpn()
      unsubTraffic()
      unsubProxies()
      unsubConns()
      unsubReconnect()
    }
  }, [reloadProfiles, refreshCoreSnapshot, hydrateDelays, resetProbeState])

  // Keep uptime ticking smoothly while CONNECTED (native pushes state only on transitions)
  useEffect(() => {
    if (vpn.state !== 'CONNECTED') return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      setVpn((prev) =>
        prev.state === 'CONNECTED' ? { ...prev, uptimeSec: prev.uptimeSec + 1 } : prev
      )
    }, 1000)
    return () => window.clearInterval(timer)
  }, [vpn.state])

  // Re-hydrate matching per-URL history when user changes test endpoint preset (skip redundant mount fetch)
  useEffect(() => {
    if (prevTestUrlEffectRef.current === null) {
      prevTestUrlEffectRef.current = vpnSettings.testUrl
      return
    }
    if (prevTestUrlEffectRef.current === vpnSettings.testUrl) return
    prevTestUrlEffectRef.current = vpnSettings.testUrl
    let cancelled = false
    void concordRpc
      .getProxyStates()
      .then((ps) => {
        if (!cancelled) hydrateDelays(ps.proxies, vpnSettings.testUrl, true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [vpnSettings.testUrl, hydrateDelays])

  // Poll core stats & async process memory while Overview, Settings, or Network (for Tailscale goBytes) is active
  useEffect(() => {
    if (activeTab !== 'overview' && activeTab !== 'settings' && activeTab !== 'network') return
    const pull = () => {
      if (document.hidden) return
      void concordRpc.getCoreStats().then(setStats).catch(() => {})
      if (activeTab !== 'network') {
        void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
      }
    }
    pull()
    const timer = window.setInterval(pull, 6000)
    return () => window.clearInterval(timer)
  }, [activeTab, applyProcessMem])

  // Capture last 15 log lines + Tailscale status ONLY while Companion chat tab is open (0 overhead when closed/OFF)
  useEffect(() => {
    if (activeTab !== 'companion' || !vpnSettings.aiEnabled) return
    let cancelled = false
    const unsubLogs = concordRpc.subscribeLogs('info', (batch) => {
      setAiRecentLogs((prev) => [...[...batch].reverse(), ...prev].slice(0, 15))
    })
    if (!vpnSettings.tailscaleEnabled) {
      setAiTailscaleState('stopped')
    } else {
      void concordRpc
        .getMeshStatus()
        .then((st) => {
          if (!cancelled) setAiTailscaleState(st.state)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
      unsubLogs()
    }
  }, [activeTab, vpnSettings.aiEnabled, vpnSettings.tailscaleEnabled])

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

  const activeDelayMs = useMemo(() => {
    const leafDelay = delays[activeNodeName]
    if (typeof leafDelay === 'number') return leafDelay
    const outerNow = primaryGroup?.now
    if (outerNow && typeof delays[outerNow] === 'number') return delays[outerNow]
    return null
  }, [delays, activeNodeName, primaryGroup?.now])

  const favoriteNodes = useMemo(() => {
    const groupNodes = selectableGroup?.all ?? primaryGroup?.all ?? []
    const pinnedInGroup = pinnedNodes.filter((n) => groupNodes.includes(n))
    if (pinnedInGroup.length > 0) return pinnedInGroup
    return groupNodes.filter((n) => n !== 'DIRECT' && n !== 'REJECT').slice(0, 6)
  }, [selectableGroup, primaryGroup, pinnedNodes])

  const fastestAltNode = useMemo(() => {
    const groupNodes = selectableGroup?.all ?? primaryGroup?.all ?? []
    const currentChoice = selectableGroup?.now ?? activeNodeName
    let best: { name: string; delayMs: number } | null = null
    for (const name of groupNodes) {
      if (name === activeNodeName || name === currentChoice || name === 'DIRECT' || name === 'REJECT') {
        continue
      }
      const ms = delays[name]
      if (typeof ms === 'number' && ms > 0 && ms < 240) {
        if (!best || ms < best.delayMs) best = { name, delayMs: ms }
      }
    }
    return best
  }, [selectableGroup, primaryGroup, activeNodeName, delays])

  const autoProbedRef = useRef(false)

  // Empty `names: []` runs all 13 built-in Concord unlock checkers.
  const runServiceProbe = useCallback(
    async (silent = false): Promise<boolean> => {
      if (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED') {
        if (!silent) notifyInfo(tRef.current('vpn.state.OFF'))
        return false
      }
      const seq = ++svcProbeSeqRef.current
      const target = activeProbeTargetRef.current
      setProbingServices(true)
      try {
        const items = await concordRpc.probeServices(target, [])
        if (seq !== svcProbeSeqRef.current) return false
        setServices(items)
        return true
      } catch (err) {
        if (seq === svcProbeSeqRef.current && !silent) {
          notifyError('Service probe failed', {
            description: err instanceof Error ? err.message : undefined,
          })
        }
        return false
      } finally {
        if (seq === svcProbeSeqRef.current) {
          setProbingServices(false)
        }
      }
    },
    []
  )

  const runOutboundIpProbe = useCallback(
    async (silent = false): Promise<boolean> => {
      if (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED') {
        if (!silent) notifyInfo(tRef.current('vpn.state.OFF'))
        return false
      }
      const seq = ++ipProbeSeqRef.current
      const target = activeProbeTargetRef.current
      setProbingIp(true)
      try {
        const res = await concordRpc.probeOutboundIp(target)
        if (seq !== ipProbeSeqRef.current) return false
        setOutboundIp(res)
        if (res.error && !silent) {
          notifyError('Outbound IP check failed', { description: res.error })
          return false
        }
        return !res.error
      } catch (err) {
        if (seq === ipProbeSeqRef.current && !silent) {
          notifyError('Outbound IP check failed', {
            description: err instanceof Error ? err.message : undefined,
          })
        }
        return false
      } finally {
        if (seq === ipProbeSeqRef.current) {
          setProbingIp(false)
        }
      }
    },
    []
  )

  // Serialize outbound IP check BEFORE the 13-service unlock batch so IP never starves behind PROBE_CONCURRENCY=10.
  const runQuickProbe = useCallback(
    async (silent = false) => {
      const targetAtStart = activeProbeTargetRef.current
      const expectedIpSeq = ipProbeSeqRef.current + 1
      const ipOk = await runOutboundIpProbe(silent)
      if (
        ipProbeSeqRef.current !== expectedIpSeq ||
        activeProbeTargetRef.current !== targetAtStart ||
        (concordRpc.isNative && vpnRef.current.state !== 'CONNECTED')
      ) {
        return ipOk
      }
      const svcOk = await runServiceProbe(silent)
      return ipOk || svcOk
    },
    [runOutboundIpProbe, runServiceProbe]
  )

  useEffect(() => {
    if (vpn.state !== 'CONNECTED') {
      autoProbedRef.current = false
    }
  }, [vpn.state])

  useEffect(() => {
    if (prevProfileIdRef.current !== undefined && prevProfileIdRef.current !== activeProfileId) {
      delayTimesRef.current = {}
      setDelays({})
      resetProbeState()
      if (concordRpc.isNative && vpnRef.current.state === 'CONNECTED') {
        setProxyGroups({ order: [], groups: [], nodes: [] })
      }
    }
    prevProfileIdRef.current = activeProfileId
    autoProbedRef.current = false
  }, [activeProfileId, resetProbeState])

  useEffect(() => {
    if (
      prevActiveNodeRef.current !== null &&
      prevActiveNodeRef.current !== activeNodeName &&
      vpnRef.current.state === 'CONNECTED'
    ) {
      resetProbeState()
    }
    prevActiveNodeRef.current = activeNodeName
  }, [activeNodeName, resetProbeState])

  useEffect(() => {
    if (autoProbedRef.current) return
    if (concordRpc.isNative && vpn.state !== 'CONNECTED') return
    // Wait until proxyGroups snapshot arrives (unless running in DIRECT mode) so we never probe raw ISP IP by mistake
    if (proxyGroups.groups.length === 0 && general.mode !== 'direct') return
    autoProbedRef.current = true
    void runQuickProbe(true)
  }, [runQuickProbe, vpn.state, proxyGroups.groups.length, general.mode, activeProfileId])

  const activeProfileName = useMemo(() => {
    return (
      profiles.find((p) => p.id === activeProfileId)?.name ??
      (concordRpc.isNative ? '' : 'Concord Reference')
    )
  }, [profiles, activeProfileId])

  const handleToggleVpn = async () => {
    if (concordRpc.isNative) {
      await concordRpc.toggleVpn()
      return
    }
    const next = await concordRpc.toggleVpn()
    vpnRef.current = next
    setVpn(next)
    notifySuccess(next.state === 'CONNECTED' ? t('toast.vpnConnected') : t('toast.vpnUpdated'))
  }

  const handleChangeMode = async (mode: TunnelMode) => {
    try {
      const res = await concordRpc.patchConfig({ mode })
      setGeneral((prev) => ({ ...prev, mode, seq: res.seq }))
      notifySuccess(`${t('toast.modeSwitched')}: ${mode.toUpperCase()}`)
    } catch (err) {
      notifyError(t('toast.modeFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }

  const handleUpdateVpnSettings = useCallback(async (patch: Partial<VpnSettings>): Promise<boolean> => {
    const res = concordRpc.isNative
      ? await concordRpc.updateVpnSettingsAsync(patch)
      : concordRpc.updateVpnSettings(patch)
    if (!res.ok) {
      notifyError(res.error || 'Settings update failed')
      return false
    }
    if (res.settings) setVpnSettings(res.settings)
    else setVpnSettings((prev) => ({ ...prev, ...patch }))
    if (res.restartRequired) setBypassDirty(true)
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
          .then(setGeneral)
          .catch(() => {})
      }
    } else if (concordRpc.isNative && touchedCore && vpnRef.current.state === 'CONNECTED') {
      void concordRpc.getGeneralState().then(setGeneral).catch(() => {})
    }

    setSettingsSavedAt(Date.now())
    notifySettingsSaved(tRef.current('toast.settingsSaved'))
    return true
  }, [])

  const handleReleaseMemory = useCallback(async () => {
    try {
      await concordRpc.releaseMemory()
      const fresh = await concordRpc.getCoreStats()
      setStats(fresh)
      void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
      notifyInfo(tRef.current('toast.poolTrimmed'))
    } catch (err) {
      notifyError('Memory trim failed', {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [applyProcessMem])

  const handleSelectProxy = useCallback(
    async (group: string, proxy: string) => {
      const seq = ++selectSeqRef.current
      try {
        await concordRpc.selectProxy(group, proxy)
        const freshGroups = await concordRpc.getProxyGroups()
        if (seq === selectSeqRef.current) {
          setProxyGroups(freshGroups)
        }
        resetProbeState()
        notifySuccess(`${group} → ${proxy}`)
      } catch (err) {
        notifyError('Selection failed', {
          description: err instanceof Error ? err.message : undefined,
        })
        throw err
      }
    },
    [resetProbeState]
  )

  const handleTestSingle = useCallback(
    async (
      proxy: string,
      groupTestUrl?: string,
      expectedStatus?: string | null
    ) => {
      try {
        const settings = vpnSettingsRef.current
        const effectiveUrl = settings.testUrl.trim() || groupTestUrl?.trim() || ''
        const res = await concordRpc.testDelay(
          proxy,
          effectiveUrl,
          settings.testTimeoutMs,
          expectedStatus
        )
        delayTimesRef.current[res.name] = Date.now()
        setDelays((prev) => ({ ...prev, [res.name]: res.value }))
      } catch (err) {
        notifyError('Latency test failed', {
          description: err instanceof Error ? err.message : undefined,
        })
      }
    },
    []
  )

  const handleCancelTestGroup = useCallback(() => {
    const cancel = delayBatchCancelRef.current
    if (!cancel) return
    delayBatchCancelRef.current = null
    cancel()
    setBatchTesting(false)
    notifyInfo(tRef.current('proxies.testCancelled'))
  }, [])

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
          resolve()
          return
        }
        const settings = vpnSettingsRef.current
        const effectiveUrl = settings.testUrl.trim() || groupTestUrl?.trim() || ''
        setBatchTesting(true)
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
            delayTimesRef.current[res.name] = Date.now()
            setDelays((prev) => ({ ...prev, [res.name]: res.value }))
          },
          () => {
            delayBatchCancelRef.current = null
            setBatchTesting(false)
            notifySuccess(`${tRef.current('proxies.tested')} (${proxies.length})`)
            settleResolve()
          },
          effectiveUrl,
          settings.testTimeoutMs,
          settings.testConcurrency,
          expectedStatus,
          (err) => {
            delayBatchCancelRef.current = null
            setBatchTesting(false)
            notifyError('Batch latency test failed', { description: err.message })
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
      reloadProfiles()
      notifySuccess(`${tRef.current('profiles.imported')}: ${record.name}`)
    },
    [reloadProfiles]
  )

  const handleImportYaml = useCallback(
    (name: string, yaml: string) => {
      const res = concordRpc.importProfileYaml(name, yaml)
      if (!res.ok) {
        notifyError('YAML import failed', { description: res.error })
        return
      }
      reloadProfiles()
      if (res.warnings) setWarnings(res.warnings)
      notifySuccess(`${tRef.current('profiles.imported')}: ${res.profile?.name || name}`)
    },
    [reloadProfiles]
  )

  const handlePickNativeProfile = useCallback(async () => {
    try {
      const prof = await concordRpc.pickProfileFile()
      if (prof) {
        reloadProfiles()
        notifySuccess(`${tRef.current('profiles.imported')}: ${prof.name}`)
      }
    } catch (err) {
      notifyError('File import cancelled', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [reloadProfiles])

  const handleSelectProfile = useCallback(
    (id: string) => {
      const res = concordRpc.selectProfile(id)
      if (!res.ok) {
        notifyError('Failed to activate profile', { description: res.error })
        return
      }
      reloadProfiles()
      if (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED') {
        void refreshCoreSnapshot()
      }
      notifySuccess(tRef.current('profiles.active'))
    },
    [reloadProfiles, refreshCoreSnapshot]
  )

  const handleRefreshProfile = useCallback(
    async (id: string) => {
      const res = await concordRpc.refreshProfile(id)
      if (!res.ok) {
        notifyError('Refresh failed', { description: res.error })
        return
      }
      reloadProfiles()
      if (id === activeProfileIdRef.current) {
        delayTimesRef.current = {}
        setDelays({})
        resetProbeState()
        autoProbedRef.current = false
        if (concordRpc.isNative && vpnRef.current.state === 'CONNECTED') {
          setProxyGroups({ order: [], groups: [], nodes: [] })
        }
        void refreshCoreSnapshot()
      }
      notifySuccess(tRef.current('profiles.updated'))
    },
    [reloadProfiles, resetProbeState, refreshCoreSnapshot]
  )

  const handleDeleteProfile = useCallback(
    (id: string) => {
      const wasActive = id === activeProfileIdRef.current
      const res = concordRpc.deleteProfile(id)
      if (!res.ok) {
        notifyError('Unable to delete profile', { description: res.error })
        return
      }
      reloadProfiles()
      if (wasActive && (!concordRpc.isNative || vpnRef.current.state !== 'CONNECTED')) {
        void refreshCoreSnapshot()
      }
      notifyInfo(tRef.current('profiles.delete'))
    },
    [reloadProfiles, refreshCoreSnapshot]
  )

  const handleToggleBypass = useCallback((pkg: string): boolean => {
    const prev = bypassPackagesRef.current
    const next = prev.includes(pkg) ? prev.filter((p) => p !== pkg) : [...prev, pkg]
    const res = concordRpc.setBypassPackages(next)
    if (!res.ok) {
      notifyError('Failed to update bypass apps', { description: res.error })
      return false
    }
    bypassPackagesRef.current = next
    setBypassPackages(next)
    if (res.restartRequired) setBypassDirty(true)
    return true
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
      notifyError('Failed to restart VPN', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleCloseConnection = useCallback(async (id: number) => {
    try {
      await concordRpc.closeConnections([id], false)
      setConnections((prev) => prev.filter((c) => c.id !== id))
    } catch (err) {
      notifyError('Failed to close connection', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleCloseAllConnections = useCallback(async () => {
    try {
      await concordRpc.closeConnections(null, true)
      setConnections([])
      notifyInfo(tRef.current('flows.flushed'))
    } catch (err) {
      notifyError('Failed to close connections', {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }, [])

  const handleExecuteAiAction = async (proposal: AiActionProposal) => {
    switch (proposal.type) {
      case 'switch_proxy': {
        const group = String(proposal.params.group || activeGroupName)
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
      case 'run_latency_test': {
        const grpName = String(proposal.params.group || activeGroupName)
        const grp = proxyGroups.groups.find((g) => g.name === grpName) ?? primaryGroup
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
  }

  const handleApplyCompose = useCallback(
    async (recipeId: string, payload: Record<string, unknown>) => {
      try {
        const res = await concordRpc.applyComposeRecipe(recipeId, payload)
        if (res.compose) setComposeReport(res.compose)
        if (res.warnings) setWarnings(res.warnings)
        void refreshCoreSnapshot()
        notifySuccess(tRef.current('toast.composeApplied'))
      } catch (err) {
        notifyError('Compose override failed', {
          description: err instanceof Error ? err.message : undefined,
        })
        throw err
      }
    },
    [refreshCoreSnapshot]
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
      notifyError('Module refresh failed', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleSyncRemoteModules = useCallback(async () => {
    try {
      await concordRpc.fetchMitmModule(null)
      notifySuccess(tRef.current('toast.modulesSynced'))
    } catch (err) {
      notifyError('Module sync failed', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleExportMitmCert = useCallback((pem: string) => {
    const res = concordRpc.exportMitmCertificate(pem)
    if (res.ok) notifySuccess(tRef.current('toast.caExported'))
    else notifyError(res.error || 'Export failed')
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
      notifyError(res.error || 'Export failed')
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
        if (parsed.optical && typeof parsed.optical === 'object' && !Array.isArray(parsed.optical)) {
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
        notifyError(res.error || 'Failed to switch pack')
        return
      }
    }
    setActivePackId(packId)
    notifyInfo(packId ? tRef.current('toast.packActivated') : tRef.current('toast.packRestored'))
  }, [])

  const handleDeletePack = useCallback((packId: string) => {
    if (concordRpc.isNative) {
      const res = concordRpc.deleteNativePack(packId)
      if (!res.ok) {
        notifyError(res.error || 'Failed to delete pack')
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

  const handleClearDnsCache = useCallback(async () => {
    try {
      await concordRpc.dnsClearCache()
      notifySuccess(tRef.current('toast.dnsCleared'))
    } catch (err) {
      notifyError('Failed to clear DNS cache', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleFlushFakeIp = useCallback(async () => {
    try {
      await concordRpc.dnsFlushFakeIp()
      notifySuccess(tRef.current('toast.fakeIpFlushed'))
    } catch (err) {
      notifyError('Failed to flush Fake-IP pool', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }, [])

  const handleUpdateGeoDb = useCallback(async () => {
    try {
      await concordRpc.geoUpdate('MMDB')
      await concordRpc.geoUpdate('GEOSITE')
      notifySuccess(tRef.current('toast.geoUpdated'))
    } catch (err) {
      notifyError('GeoDB update failed', {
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
        notifyInfo(`core.setPressure(${level})`)
      } catch (err) {
        notifyError('Memory pressure update failed', {
          description: err instanceof Error ? err.message : undefined,
        })
      }
    },
    [applyProcessMem]
  )

  const handleRefreshMemory = useCallback(() => {
    void concordRpc.getProcessMemoryInfoAsync().then(applyProcessMem).catch(() => {})
  }, [applyProcessMem])

  const cycleLanguage = () => {
    const idx = LANG_CYCLE.indexOf(langPref)
    const next = LANG_CYCLE[(idx + 1) % LANG_CYCLE.length]
    setLangPref(next)
  }

  const isCompanionChatActive = activeTab === 'companion' && vpnSettings.aiEnabled
  const showMobileBottomNav = !isCompanionChatActive || !chatInputFocused
  const activeNavIdx = Math.max(
    0,
    navItems.findIndex((item) => item.id === activeTab)
  )
  const pageEnterClass =
    navDirection > 0
      ? 'prisme-page-enter-right'
      : navDirection < 0
        ? 'prisme-page-enter-left'
        : undefined

  return (
    <div className="relative isolate min-h-dvh">
      <OpticalBackdrop
        isDark={isDark}
        intensity={prefs.backdropIntensity}
        activePack={activePack}
        accentHex={accentHex}
      />

      {vpnSettings.aiEnabled && visitedTabs.companion && (
        <div
          key="companion"
          data-keep-alive-tab="companion"
          data-tab-panel={isCompanionChatActive ? 'companion' : undefined}
          data-tab-direction={isCompanionChatActive ? navDirection : undefined}
          hidden={!isCompanionChatActive}
          className={
            isCompanionChatActive
              ? `overflow-x-clip ${pageEnterClass ?? ''}`
              : 'hidden'
          }
        >
          <CompanionChatView
            isActive={isCompanionChatActive}
            activePack={activePack}
            vpnState={vpn.state}
            vpnSettings={vpnSettings}
            accentHex={accentHex}
            isDark={isDark}
            isNative={concordRpc.isNative}
            traffic={traffic}
            activeNodeName={activeNodeName}
            activeDelayMs={activeDelayMs}
            favoriteNodes={favoriteNodes}
            fastestAltNode={fastestAltNode}
            bottomNavVisible={showMobileBottomNav}
            onComposerFocusChange={setChatInputFocused}
            buildSnapshot={() =>
              buildSanitizedDiagnosticSnapshot({
                vpnState: vpn.state,
                mode: general.mode,
                activeProfileName,
                activeGroupName,
                activeNodeName,
                activeDelayMs,
                proxyGroups,
                delays,
                services,
                tailscaleEnabled: vpnSettings.tailscaleEnabled,
                tailscaleState: aiTailscaleState,
                tailscaleExitNode: vpnSettings.tailscaleExitNode,
                stats,
                processMem,
                recentLogs: aiRecentLogs,
              })
            }
            onBack={() => navigateToTab('overview')}
            onOpenAiSettings={() => openSettingsCategory('general')}
            onOpenStudio={() => openSettingsCategory('appearance')}
            onToggleVpn={handleToggleVpn}
            onQuickProbe={() => {
              void runQuickProbe(false)
            }}
            onReleaseMemory={() => handleReleaseMemory().catch(() => {})}
            onSwitchNode={(nodeName) => {
              if (!primaryProxyView.selectableGroupName) return
              void handleSelectProxy(primaryProxyView.selectableGroupName, nodeName).catch(() => {})
            }}
            onExecuteAction={handleExecuteAiAction}
          />
        </div>
      )}

      {/* Primary App Shell (kept mounted while Companion Chat is open so non-Live2D Keep-Alive tabs stay warm) */}
      <div hidden={isCompanionChatActive} className={isCompanionChatActive ? 'hidden' : undefined}>
          {/* Sticky Top Bar (data-glass-skip="" preserves zero-lag carried scroll) */}
          <header
        data-glass-skip=""
        data-blur-chrome=""
        className="sticky top-0 z-30 border-b border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-md"
        style={{ paddingTop: 'var(--safe-top)' }}
      >
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-2.5 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {/* Official open-source Option B Spectral-Split Prism pure SVG brand emblem */}
            <div className="size-10 shrink-0 overflow-hidden rounded-xl border border-black/10 shadow-sm dark:border-white/15">
              <img
                src={isDark ? './icons/prisme-obsidian.svg' : './icons/prisme-champagne.svg'}
                alt={t('app.name')}
                width={40}
                height={40}
                className="size-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight">{t('app.name')}</p>
              <p className="truncate text-[11px] text-[var(--prisme-ink-muted)]">
                {vpn.state === 'CONNECTED'
                  ? `${t(`vpn.mode.${general.mode}` as MessageKey)} · ${t('vpn.state.CONNECTED')}`
                  : t(`vpn.state.${vpn.state}` as MessageKey)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full border border-[var(--prisme-border)] px-3 py-1.5 text-xs font-medium text-[var(--prisme-ink-muted)] sm:inline-flex">
              <span
                className={`size-2 rounded-full ${
                  vpn.state === 'CONNECTED' ? 'bg-emerald-500' : 'bg-neutral-400'
                }`}
              />
              {concordRpc.isNative ? t('app.core.android') : t('app.core.demo')}
            </span>

            {/* Instant 1-tap Language switcher (EN / 中文 / 日本語 / Auto) */}
            <button
              type="button"
              onClick={cycleLanguage}
              aria-label={t('app.lang.label')}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            >
              <Languages className="size-3.5 shrink-0" />
              <span>{LANG_SHORT[langPref]}</span>
            </button>

            <button
              type="button"
              data-header-theme-toggle=""
              aria-label={isDark ? t('app.theme.toLight') : t('app.theme.toDark')}
              onClick={() => updatePrefs({ themeMode: isDark ? 'light' : 'dark' })}
              className="bento-panel inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] transition-transform duration-150 active:scale-[0.94] dark:text-amber-200"
            >
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Shell */}
      <div className="mx-auto flex max-w-[1280px] gap-5 px-3.5 pt-4 pb-[calc(var(--safe-bottom)+96px)] sm:px-5 lg:pb-10">
        <aside data-glass-skip="" className="hidden w-[224px] shrink-0 lg:block">
          <nav
            aria-label="Primary navigation"
            className="bento-panel sticky top-24 rounded-[26px] p-2.5"
          >
            <div className="relative flex flex-col">
              <div
                aria-hidden="true"
                data-rail-nav-indicator=""
                data-active-index={activeNavIdx}
                className="prisme-rail-indicator pointer-events-none absolute inset-x-0 top-0 z-0 p-[2px]"
                style={
                  {
                    height: `calc(100% / ${navItems.length})`,
                    '--active-idx': activeNavIdx,
                    '--tab-count': navItems.length,
                  } as React.CSSProperties
                }
              >
                <div className="h-full w-full rounded-2xl border border-[color-mix(in_srgb,var(--prisme-accent)_26%,transparent)] bg-[var(--prisme-accent-soft)] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" />
              </div>

              {navItems.map((item) => {
                const Icon = item.icon
                const active = activeTab === item.id
                const isCompanionItem = item.id === 'companion'
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-nav-tab={item.id}
                    onClick={() => navigateToTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className="relative z-10 flex h-[48px] w-full cursor-pointer items-center gap-3 rounded-2xl px-3.5 text-left text-sm font-medium transition-[transform,color] duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.96]"
                    style={active ? { color: accentHex } : { color: 'var(--prisme-ink-muted)' }}
                  >
                    {isCompanionItem ? (
                      <span
                        data-companion-nav-halo="rail"
                        className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full border transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                          active ? '-translate-y-[1px] scale-[1.06]' : ''
                        }`}
                        style={
                          active
                            ? {
                                borderColor: accentHex,
                                backgroundColor: accentHex,
                                color: isDark ? '#0b0e14' : '#ffffff',
                                boxShadow: `0 4px 12px -3px color-mix(in srgb, ${accentHex} 75%, transparent)`,
                              }
                            : {
                                borderColor: `color-mix(in srgb, ${accentHex} 38%, transparent)`,
                                backgroundColor: 'var(--prisme-accent-soft)',
                                color: accentHex,
                              }
                        }
                      >
                        <Icon className="size-3.5 shrink-0" />
                      </span>
                    ) : (
                      <Icon
                        className={`size-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                          active ? '-translate-y-[1px] scale-[1.06]' : ''
                        }`}
                      />
                    )}
                    <span className="truncate">{t(item.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </nav>
        </aside>

        <main className="min-w-0 flex-1 overflow-x-clip">
          {/* Overview hosts CompanionStage Live2D -> strictly mount ONLY when active so live2dCanvasCount <= 1 */}
          {activeTab === 'overview' && (
            <div
              key="overview"
              data-tab-panel="overview"
              data-tab-direction={navDirection}
              className={pageEnterClass}
            >
              <OverviewView
                vpn={vpn}
                general={general}
                tunMtu={vpnSettings.mtu}
                stats={stats}
                rulesCount={rules.length}
                processMem={processMem}
                outboundIp={outboundIp}
                probingIp={probingIp}
                traffic={traffic}
                trafficHistory={trafficHistory}
                activeProfileName={activeProfileName}
                activeNodeName={activeNodeName}
                activeDelayMs={activeDelayMs}
                favoriteNodes={favoriteNodes}
                fastestAltNode={fastestAltNode}
                aiEnabled={vpnSettings.aiEnabled}
                activePack={activePack}
                accentHex={accentHex}
                isDark={isDark}
                prefs={prefs}
                services={services}
                probingServices={probingServices}
                isNative={concordRpc.isNative}
                homeLayout={homeLayout}
                onChangeHomeLayout={handleChangeHomeLayout}
                onCommitHomeLayout={handleCommitHomeLayout}
                onResetHomeLayout={handleResetHomeLayout}
                onToggleVpn={handleToggleVpn}
                onChangeMode={(mode) => handleChangeMode(mode).catch(() => {})}
                onProbeServices={() => void runServiceProbe(false)}
                onProbeOutboundIp={() => void runOutboundIpProbe(false)}
                onQuickProbe={() => void runQuickProbe(false)}
                onReleaseMemory={() => handleReleaseMemory().catch(() => {})}
                onOpenStudio={() => openSettingsCategory('appearance')}
                onSwitchNode={(nodeName) => {
                  if (!primaryProxyView.selectableGroupName) return
                  void handleSelectProxy(primaryProxyView.selectableGroupName, nodeName).catch(() => {})
                }}
                onOpenAiChat={() => navigateToTab('companion')}
              />
            </div>
          )}

          {/* Keep-Alive lazy-mounted non-Live2D tabs: zero remount spikes & zero app-list re-sort on revisit */}
          {visitedTabs.proxies && (
            <div
              data-keep-alive-tab="proxies"
              data-tab-panel={activeTab === 'proxies' ? 'proxies' : undefined}
              data-tab-direction={activeTab === 'proxies' ? navDirection : undefined}
              hidden={activeTab !== 'proxies'}
              className={activeTab === 'proxies' ? pageEnterClass : 'hidden'}
            >
              <ProxiesView
                mode={general.mode}
                activeProfileId={activeProfileId}
                proxyGroups={proxyGroups}
                delays={delays}
                pinnedNodes={pinnedNodes}
                accentHex={accentHex}
                batchTesting={batchTesting}
                unifiedDelay={general.unifiedDelay ?? vpnSettings.unifiedDelay}
                onSelectProxy={(g, p) => handleSelectProxy(g, p).catch(() => {})}
                onTestSingle={handleTestSingle}
                onTestGroup={(ps, url, exp) => handleTestGroup(ps, url, exp).catch(() => {})}
                onCancelTestGroup={handleCancelTestGroup}
                onTogglePin={handleTogglePin}
              />
            </div>
          )}

          {visitedTabs.profiles && (
            <div
              data-keep-alive-tab="profiles"
              data-tab-panel={activeTab === 'profiles' ? 'profiles' : undefined}
              data-tab-direction={activeTab === 'profiles' ? navDirection : undefined}
              hidden={activeTab !== 'profiles'}
              className={activeTab === 'profiles' ? pageEnterClass : 'hidden'}
            >
              <ProfilesBypassView
                isActive={activeTab === 'profiles' && !isCompanionChatActive}
                profiles={profiles}
                activeProfileId={activeProfileId}
                warnings={warnings}
                apps={apps}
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
                onDeleteProfile={handleDeleteProfile}
                onToggleBypass={handleToggleBypass}
                onChangeBypassMode={handleChangeBypassMode}
                onRestartVpn={handleRestartVpn}
              />
            </div>
          )}

          {visitedTabs.network && (
            <div
              data-keep-alive-tab="network"
              data-tab-panel={activeTab === 'network' ? 'network' : undefined}
              data-tab-direction={activeTab === 'network' ? navDirection : undefined}
              hidden={activeTab !== 'network'}
              className={activeTab === 'network' ? pageEnterClass : 'hidden'}
            >
              <NetworkView
                isActive={activeTab === 'network' && !isCompanionChatActive}
                connections={connections}
                rules={rules}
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
                onRestartVpn={handleRestartVpn}
                onCloseConnection={handleCloseConnection}
                onCloseAllConnections={handleCloseAllConnections}
                onRefreshModules={handleRefreshModules}
                onSyncRemoteModules={handleSyncRemoteModules}
                onApplyCompose={handleApplyCompose}
                onExportMitmCert={handleExportMitmCert}
                onOpenCertSettings={handleOpenCertSettings}
              />
            </div>
          )}

          {visitedTabs.settings && (
            <div
              data-keep-alive-tab="settings"
              data-tab-panel={activeTab === 'settings' ? 'settings' : undefined}
              data-tab-direction={activeTab === 'settings' ? navDirection : undefined}
              hidden={activeTab !== 'settings'}
              className={activeTab === 'settings' ? pageEnterClass : 'hidden'}
            >
              <SettingsView
                initialCategory={settingsNavSignal.category}
                categorySignal={settingsNavSignal}
                coreResetKey={coreResetKey}
                prefs={prefs}
                vpnSettings={vpnSettings}
                processMem={processMem}
                isDark={isDark}
                accentHex={accentHex}
                packs={packs}
                activePackId={activePackId}
                isNative={concordRpc.isNative}
                savedAt={settingsSavedAt}
                onUpdatePrefs={updatePrefs}
                onUpdateVpnSettings={handleUpdateVpnSettings}
                onRefreshVpnSettings={handleRefreshVpnSettings}
                onOpenAiChat={handleOpenAiChat}
                onClearDnsCache={handleClearDnsCache}
                onFlushFakeIp={handleFlushFakeIp}
                onUpdateGeoDb={handleUpdateGeoDb}
                onSetPressure={handleSetPressure}
                onReleaseMemory={handleReleaseMemory}
                onRefreshMemory={handleRefreshMemory}
                onExportPreferences={handleExportPreferences}
                onImportPreferences={handleImportPreferences}
                onImportPackZipFile={handleImportPackZipFile}
                onPickNativePackZip={handlePickNativePackZip}
                onActivatePack={handleActivatePack}
                onDeletePack={handleDeletePack}
              />
            </div>
          )}
        </main>
      </div>
      </div>

      {/* Fixed Bottom Dock for Mobile & Foldables (5 tabs default; 6 tabs when AI enabled; 60fps GPU sliding optical capsule) */}
      {showMobileBottomNav && (
        <nav
          data-glass-skip=""
          data-blur-chrome=""
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-md lg:hidden"
          style={{ paddingBottom: 'var(--safe-bottom)' }}
        >
          <div className="mx-auto max-w-[680px] px-1.5 py-1.5">
            <div
              className={`relative grid gap-0 ${
                navItems.length === 6 ? 'grid-cols-6' : 'grid-cols-5'
              }`}
            >
              {/* Single GPU sliding capsule indicator (uniform inset padding, interruptible mid-flight) */}
              <div
                aria-hidden="true"
                data-mobile-nav-indicator=""
                data-active-index={activeNavIdx}
                className="prisme-nav-indicator pointer-events-none absolute inset-y-0 left-0 z-0 p-[2px]"
                style={
                  {
                    width: `calc(100% / ${navItems.length})`,
                    '--active-idx': activeNavIdx,
                    '--tab-count': navItems.length,
                  } as React.CSSProperties
                }
              >
                <div className="h-full w-full rounded-2xl border border-[color-mix(in_srgb,var(--prisme-accent)_26%,transparent)] bg-[var(--prisme-accent-soft)] shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]" />
              </div>

              {navItems.map((item) => {
                const Icon = item.icon
                const active = activeTab === item.id
                const isCompanionItem = item.id === 'companion'
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-mobile-nav-tab={item.id}
                    onClick={() => navigateToTab(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className="relative z-10 flex min-h-[48px] min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-2xl px-0.5 text-[10px] font-medium transition-[transform,color] duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.94] sm:text-[11px]"
                    style={active ? { color: accentHex } : { color: 'var(--prisme-ink-muted)' }}
                  >
                    {isCompanionItem ? (
                      <span
                        data-companion-nav-halo="mobile"
                        className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                          active ? '-translate-y-[1px] scale-[1.08]' : ''
                        }`}
                        style={
                          active
                            ? {
                                borderColor: accentHex,
                                backgroundColor: accentHex,
                                color: isDark ? '#0b0e14' : '#ffffff',
                                boxShadow: `0 4px 12px -3px color-mix(in srgb, ${accentHex} 75%, transparent)`,
                              }
                            : {
                                borderColor: `color-mix(in srgb, ${accentHex} 38%, transparent)`,
                                backgroundColor: 'var(--prisme-accent-soft)',
                                color: accentHex,
                              }
                        }
                      >
                        <Icon className="size-3 shrink-0" />
                      </span>
                    ) : (
                      <Icon
                        className={`size-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] sm:size-4.5 ${
                          active ? '-translate-y-[1px] scale-[1.06]' : ''
                        }`}
                      />
                    )}
                    <span className="max-w-full truncate whitespace-nowrap leading-tight">
                      {t(item.shortKey)}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </nav>
      )}

      <GlassToaster side="top" align="end" gather={false} maxVisible={2} />
    </div>
  )
}

export default App
