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
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassToaster } from '@/components/liquid-glass/glass-toast'
import { OpticalBackdrop } from '@/components/OpticalBackdrop'
import { buildSanitizedDiagnosticSnapshot } from '@/lib/ai-actions'
import { concordRpc, sanitizeVpnSettingsForExport } from '@/lib/concord-rpc'
import {
  DEFAULT_HOME_LAYOUT,
  loadHomeLayout,
  normalizeHomeLayout,
  saveHomeLayout,
  type HomeWidgetConfig,
} from '@/lib/home-layout'
import { useI18n, type LanguagePreference, type MessageKey } from '@/lib/i18n'
import { notifyError, notifyInfo, notifySettingsSaved, notifySuccess } from '@/lib/notify'
import { parseBrowserPackZip, revokePackAssets } from '@/lib/pack-loader'
import { applyThemeToDocument, loadOpticalPrefs, saveOpticalPrefs } from '@/lib/theme'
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
  const [settingsInitCategory, setSettingsInitCategory] = useState<SettingsCategory>('general')
  const [prefs, setPrefs] = useState<OpticalPreferences>(() => loadOpticalPrefs())
  const [isDark, setIsDark] = useState<boolean>(false)
  const [accentHex, setAccentHex] = useState<string>('#A67C46')

  const [vpn, setVpn] = useState<VpnStatus>(() => concordRpc.getVpnState())
  const [vpnSettings, setVpnSettings] = useState<VpnSettings>(() => concordRpc.getVpnSettings())
  const [processMem, setProcessMem] = useState<ProcessMemoryInfo | null>(() =>
    concordRpc.getProcessMemoryInfo()
  )
  const [general, setGeneral] = useState<GeneralState>({
    seq: 1,
    mode: 'rule',
    logLevel: 'info',
    ipv6: true,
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
  const [settingsSavedAt, setSettingsSavedAt] = useState<number>(0)
  const [chatInputFocused, setChatInputFocused] = useState(false)
  const [aiRecentLogs, setAiRecentLogs] = useState<LogEntry[]>([])
  const [aiTailscaleState, setAiTailscaleState] = useState<MeshState>('stopped')

  const navItems = useMemo(() => {
    if (!vpnSettings.aiEnabled) return BASE_NAV_ITEMS
    return [
      BASE_NAV_ITEMS[0],
      BASE_NAV_ITEMS[1],
      BASE_NAV_ITEMS[2],
      BASE_NAV_ITEMS[3],
      COMPANION_NAV_ITEM,
      BASE_NAV_ITEMS[4],
    ]
  }, [vpnSettings.aiEnabled])

  // If user disables AI Companion while on the dedicated Companion tab, fall back cleanly to Overview
  useEffect(() => {
    if (!vpnSettings.aiEnabled && activeTab === 'companion') {
      setActiveTab('overview')
      setChatInputFocused(false)
    }
  }, [vpnSettings.aiEnabled, activeTab])

  const activePack = useMemo(
    () => packs.find((p) => p.id === activePackId) ?? null,
    [packs, activePackId]
  )

  useEffect(() => {
    const sync = () => {
      const applied = applyThemeToDocument(prefs, activePack?.accentHex)
      setIsDark(applied.isDark)
      setAccentHex(applied.accentHex)
      concordRpc.setSystemBarStyle(applied.isDark)
    }
    sync()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [prefs, activePack])

  const updatePrefs = useCallback((patch: Partial<OpticalPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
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

  const refreshCoreSnapshot = useCallback(async () => {
    const [gen, st, grps, rls, warns, mods] = await Promise.allSettled([
      concordRpc.getGeneralState(),
      concordRpc.getCoreStats(),
      concordRpc.getProxyGroups(),
      concordRpc.getRules(),
      concordRpc.getLastWarnings(),
      concordRpc.getMitmModuleStatus(),
    ])
    if (gen.status === 'fulfilled') setGeneral(gen.value)
    if (st.status === 'fulfilled') setStats(st.value)
    if (grps.status === 'fulfilled') setProxyGroups(grps.value)
    if (rls.status === 'fulfilled') setRules(rls.value)
    if (warns.status === 'fulfilled') setWarnings(warns.value)
    if (mods.status === 'fulfilled') setModules(mods.value)
    void concordRpc.getProcessMemoryInfoAsync().then(setProcessMem).catch(() => {})
  }, [])

  useEffect(() => {
    concordRpc.getBridgeInfo()
    reloadProfiles()
    setBypassPackages(concordRpc.getBypassPackages())
    setVpnSettings(concordRpc.getVpnSettings())
    void concordRpc.listInstalledApps().then(setApps).catch(() => {})

    const nativePacks = concordRpc.listNativePacks()
    if (nativePacks) {
      setPacks(nativePacks.packs)
      setActivePackId(nativePacks.activePackId)
    }

    void refreshCoreSnapshot()

    const unsubVpn = concordRpc.onVpnState((nextVpn) => {
      setVpn(nextVpn)
      if (nextVpn.activeProfileId) setActiveProfileId(nextVpn.activeProfileId)
      void refreshCoreSnapshot()
    })

    const unsubTraffic = concordRpc.subscribeTraffic((sample) => {
      setTraffic(sample)
      setTrafficHistory((prev) => [...prev.slice(-29), sample])
    })

    const unsubProxies = concordRpc.subscribeProxyGroups((grps) => {
      if (grps.groups.length > 0) setProxyGroups(grps)
    })

    const unsubConns = concordRpc.subscribeConnections(setConnections)
    const unsubReconnect = concordRpc.onIpcReconnected(() => {
      void refreshCoreSnapshot()
    })

    return () => {
      unsubVpn()
      unsubTraffic()
      unsubProxies()
      unsubConns()
      unsubReconnect()
    }
  }, [reloadProfiles, refreshCoreSnapshot])

  // Poll core stats & async process memory while Overview, Settings, or Network (for Tailscale goBytes) is active
  useEffect(() => {
    if (activeTab !== 'overview' && activeTab !== 'settings' && activeTab !== 'network') return
    const pull = () => {
      if (document.hidden) return
      void concordRpc.getCoreStats().then(setStats).catch(() => {})
      if (activeTab !== 'network') {
        void concordRpc.getProcessMemoryInfoAsync().then(setProcessMem).catch(() => {})
      }
    }
    pull()
    const timer = window.setInterval(pull, 6000)
    return () => window.clearInterval(timer)
  }, [activeTab])

  // Capture last 15 log lines + Tailscale status ONLY while Companion chat tab is open (0 overhead when closed/OFF)
  useEffect(() => {
    if (activeTab !== 'companion' || !vpnSettings.aiEnabled) return
    const unsubLogs = concordRpc.subscribeLogs('info', (batch) => {
      setAiRecentLogs((prev) => [...batch.reverse(), ...prev].slice(0, 15))
    })
    void concordRpc
      .getMeshStatus()
      .then((st) => setAiTailscaleState(st.state))
      .catch(() => {})
    return () => {
      unsubLogs()
    }
  }, [activeTab, vpnSettings.aiEnabled])

  const primaryGroup = useMemo(() => {
    return (
      proxyGroups.groups.find((g) => g.name === 'Proxy') ??
      proxyGroups.groups.find((g) => g.name !== 'GLOBAL') ??
      proxyGroups.groups[0] ??
      null
    )
  }, [proxyGroups.groups])

  const activeGroupName = primaryGroup?.name || 'Proxy'

  const activeNodeName = useMemo(() => {
    return primaryGroup?.now || general.selections.Proxy || 'DIRECT'
  }, [primaryGroup, general.selections])

  const favoriteNodes = useMemo(() => {
    const groupNodes = primaryGroup?.all ?? []
    const pinnedInGroup = pinnedNodes.filter((n) => groupNodes.includes(n))
    if (pinnedInGroup.length > 0) return pinnedInGroup
    return groupNodes.filter((n) => n !== 'DIRECT' && n !== 'REJECT').slice(0, 6)
  }, [primaryGroup, pinnedNodes])

  const fastestAltNode = useMemo(() => {
    const groupNodes = primaryGroup?.all ?? []
    let best: { name: string; delayMs: number } | null = null
    for (const name of groupNodes) {
      if (name === activeNodeName || name === 'DIRECT' || name === 'REJECT') continue
      const ms = delays[name]
      if (typeof ms === 'number' && ms > 0 && ms < 240) {
        if (!best || ms < best.delayMs) best = { name, delayMs: ms }
      }
    }
    return best
  }, [primaryGroup, activeNodeName, delays])

  const autoProbedRef = useRef(false)

  // Empty `names: []` runs all 13 built-in Concord unlock checkers.
  const runServiceProbe = useCallback(
    async (silent = false) => {
      setProbingServices(true)
      try {
        const target = activeNodeName || 'Proxy'
        const items = await concordRpc.probeServices(target, [])
        setServices(items)
      } catch (err) {
        if (!silent) {
          notifyError('Service probe failed', {
            description: err instanceof Error ? err.message : undefined,
          })
        }
      } finally {
        setProbingServices(false)
      }
    },
    [activeNodeName]
  )

  const runOutboundIpProbe = useCallback(
    async (silent = false) => {
      setProbingIp(true)
      try {
        const target = activeNodeName || 'Proxy'
        const res = await concordRpc.probeOutboundIp(target)
        setOutboundIp(res)
      } catch (err) {
        if (!silent) {
          notifyError('Outbound IP check failed', {
            description: err instanceof Error ? err.message : undefined,
          })
        }
      } finally {
        setProbingIp(false)
      }
    },
    [activeNodeName]
  )

  useEffect(() => {
    if (vpn.state !== 'CONNECTED') {
      autoProbedRef.current = false
    }
  }, [vpn.state])

  useEffect(() => {
    autoProbedRef.current = false
  }, [activeProfileId])

  useEffect(() => {
    if (autoProbedRef.current) return
    if (concordRpc.isNative && vpn.state !== 'CONNECTED') return
    // Wait until proxyGroups snapshot arrives (unless running in DIRECT mode) so we never probe raw ISP IP by mistake
    if (proxyGroups.groups.length === 0 && general.mode !== 'direct') return
    autoProbedRef.current = true
    void runServiceProbe(true)
    void runOutboundIpProbe(true)
  }, [runServiceProbe, runOutboundIpProbe, vpn.state, proxyGroups.groups.length, general.mode])

  const activeProfileName = useMemo(() => {
    return profiles.find((p) => p.id === activeProfileId)?.name ?? 'Concord Reference'
  }, [profiles, activeProfileId])

  const handleToggleVpn = async () => {
    const next = await concordRpc.toggleVpn()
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
    }
  }

  const handleUpdateVpnSettings = (patch: Partial<VpnSettings>) => {
    const res = concordRpc.updateVpnSettings(patch)
    if (!res.ok) {
      notifyError(res.error || 'Settings update failed')
      return
    }
    if (res.settings) setVpnSettings(res.settings)
    else setVpnSettings((prev) => ({ ...prev, ...patch }))
    if (res.restartRequired) setBypassDirty(true)
    if (patch.tailscaleEnabled !== undefined) {
      void concordRpc.getCoreStats().then(setStats).catch(() => {})
    }

    // In offline Demo mode only, mirror hot-patchable fields locally (Android :vpn already hot-patches Concord core)
    if (!concordRpc.isNative && vpn.state === 'CONNECTED') {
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
        void concordRpc.patchConfig(corePatch).catch(() => {})
      }
    }
    setSettingsSavedAt(Date.now())
    notifySettingsSaved(t('toast.settingsSaved'))
  }

  const handleReleaseMemory = async () => {
    await concordRpc.releaseMemory()
    const fresh = await concordRpc.getCoreStats()
    setStats(fresh)
    void concordRpc.getProcessMemoryInfoAsync().then(setProcessMem).catch(() => {})
    notifyInfo(t('toast.poolTrimmed'))
  }

  const handleSelectProxy = async (group: string, proxy: string) => {
    try {
      await concordRpc.selectProxy(group, proxy)
      const freshGroups = await concordRpc.getProxyGroups()
      setProxyGroups(freshGroups)
      notifySuccess(`${group} → ${proxy}`)
    } catch (err) {
      notifyError('Selection failed', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handleTestSingle = async (proxy: string) => {
    const res = await concordRpc.testDelay(proxy, vpnSettings.testUrl, vpnSettings.testTimeoutMs)
    setDelays((prev) => ({ ...prev, [res.name]: res.value }))
  }

  const handleTestGroup = (proxies: string[]) =>
    new Promise<void>((resolve) => {
      concordRpc.runDelayBatch(
        proxies,
        (res) => {
          setDelays((prev) => ({ ...prev, [res.name]: res.value }))
        },
        () => {
          notifySuccess(`${t('proxies.tested')} (${proxies.length})`)
          resolve()
        },
        vpnSettings.testUrl,
        vpnSettings.testTimeoutMs,
        vpnSettings.testConcurrency
      )
    })

  const handleTogglePin = (nodeName: string) => {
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
  }

  const handleImportUrl = async (name: string, url: string) => {
    const record = await concordRpc.importProfileUrl(name, url)
    reloadProfiles()
    notifySuccess(`${t('profiles.imported')}: ${record.name}`)
  }

  const handleImportYaml = (name: string, yaml: string) => {
    const res = concordRpc.importProfileYaml(name, yaml)
    if (!res.ok) {
      notifyError('YAML import failed', { description: res.error })
      return
    }
    reloadProfiles()
    if (res.warnings) setWarnings(res.warnings)
    notifySuccess(`${t('profiles.imported')}: ${res.profile?.name || name}`)
  }

  const handlePickNativeProfile = async () => {
    try {
      const prof = await concordRpc.pickProfileFile()
      if (prof) {
        reloadProfiles()
        notifySuccess(`${t('profiles.imported')}: ${prof.name}`)
      }
    } catch (err) {
      notifyError('File import cancelled', {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handleSelectProfile = (id: string) => {
    const res = concordRpc.selectProfile(id)
    if (!res.ok) {
      notifyError('Failed to activate profile', { description: res.error })
      return
    }
    reloadProfiles()
    void refreshCoreSnapshot()
    notifySuccess(t('profiles.active'))
  }

  const handleRefreshProfile = async (id: string) => {
    const res = await concordRpc.refreshProfile(id)
    if (!res.ok) {
      notifyError('Refresh failed', { description: res.error })
      return
    }
    reloadProfiles()
    notifySuccess(t('profiles.updated'))
  }

  const handleDeleteProfile = (id: string) => {
    const res = concordRpc.deleteProfile(id)
    if (!res.ok) {
      notifyError('Unable to delete profile', { description: res.error })
      return
    }
    reloadProfiles()
    notifyInfo(t('profiles.delete'))
  }

  const handleToggleBypass = (pkg: string) => {
    setBypassPackages((prev) => {
      const next = prev.includes(pkg) ? prev.filter((p) => p !== pkg) : [...prev, pkg]
      const res = concordRpc.setBypassPackages(next)
      if (res.restartRequired) setBypassDirty(true)
      return next
    })
  }

  const handleChangeBypassMode = (mode: BypassMode) => {
    handleUpdateVpnSettings({ bypassMode: mode })
  }

  const handleRestartVpn = async () => {
    await concordRpc.restartVpn()
    setBypassDirty(false)
    notifySuccess(t('toast.vpnConnected'))
  }

  const handleCloseConnection = async (id: number) => {
    await concordRpc.closeConnections([id], false)
    setConnections((prev) => prev.filter((c) => c.id !== id))
  }

  const handleCloseAllConnections = async () => {
    await concordRpc.closeConnections(null, true)
    setConnections([])
    notifyInfo(t('flows.flushed'))
  }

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
        if (targets.length > 0) await handleTestGroup(targets)
        return
      }
      case 'probe_services': {
        await runServiceProbe(false)
        await runOutboundIpProbe(false)
        return
      }
      case 'toggle_bypass_app': {
        const pkg = String(proposal.params.packageName || '')
        if (!pkg) throw new Error('Missing packageName')
        handleToggleBypass(pkg)
        return
      }
      case 'toggle_tailscale': {
        handleUpdateVpnSettings({ tailscaleEnabled: Boolean(proposal.params.enabled) })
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

  const handleApplyCompose = async (recipeId: string, payload: Record<string, unknown>) => {
    try {
      const res = await concordRpc.applyComposeRecipe(recipeId, payload)
      if (res.compose) setComposeReport(res.compose)
      if (res.warnings) setWarnings(res.warnings)
      notifySuccess(t('toast.composeApplied'))
    } catch (err) {
      notifyError('Compose override failed', {
        description: err instanceof Error ? err.message : undefined,
      })
      throw err
    }
  }

  const handleExportPreferences = () => {
    const safeVpnSettings = sanitizeVpnSettingsForExport(
      vpnSettings as VpnSettings & Record<string, unknown>
    )
    const bundle = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      language: langPref,
      optical: prefs,
      vpnSettings: safeVpnSettings,
      homeLayout,
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'prisme-concord-preferences.json'
    a.click()
    URL.revokeObjectURL(url)
    notifySuccess(t('toast.settingsExported'))
  }

  const handleImportPreferences = (jsonText: string) => {
    try {
      const parsed = JSON.parse(jsonText) as {
        language?: LanguagePreference
        optical?: Partial<OpticalPreferences>
        vpnSettings?: Partial<VpnSettings>
        homeLayout?: unknown
      }
      if (parsed.language) setLangPref(parsed.language)
      if (parsed.optical) updatePrefs(parsed.optical)
      if (parsed.vpnSettings) handleUpdateVpnSettings(parsed.vpnSettings)
      if (parsed.homeLayout !== undefined) {
        handleChangeHomeLayout(normalizeHomeLayout(parsed.homeLayout))
      }
      notifySuccess(t('toast.settingsImported'))
    } catch {
      notifyError(t('toast.settingsInvalid'))
    }
  }

  const handleImportPackZipFile = async (file: File) => {
    try {
      const parsed = await parseBrowserPackZip(file)
      setPacks((prev) => {
        const existing = prev.find((p) => p.id === parsed.id)
        if (existing) revokePackAssets(existing)
        return [parsed, ...prev.filter((p) => p.id !== parsed.id)]
      })
      setActivePackId(parsed.id)
      notifySuccess(`${t('toast.packActivated')}: ${parsed.name}`)
    } catch (err) {
      notifyError(t('toast.packRejected'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handlePickNativePackZip = async () => {
    try {
      const imported = await concordRpc.pickNativePackZip()
      if (!imported) return
      const refreshed = concordRpc.listNativePacks()
      if (refreshed) {
        setPacks(refreshed.packs)
        setActivePackId(imported.id)
      }
      concordRpc.setNativeActivePack(imported.id)
      notifySuccess(`${t('toast.packActivated')}: ${imported.name}`)
    } catch (err) {
      notifyError(t('toast.packRejected'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handleActivatePack = (packId: string | null) => {
    if (concordRpc.isNative) {
      concordRpc.setNativeActivePack(packId ?? '')
    }
    setActivePackId(packId)
    notifyInfo(packId ? t('toast.packActivated') : t('toast.packRestored'))
  }

  const handleDeletePack = (packId: string) => {
    const target = packs.find((p) => p.id === packId)
    if (target) revokePackAssets(target)
    if (concordRpc.isNative) {
      concordRpc.deleteNativePack(packId)
    }
    setPacks((prev) => prev.filter((p) => p.id !== packId))
    if (activePackId === packId) setActivePackId(null)
    notifyInfo(t('toast.packRemoved'))
  }

  const cycleLanguage = () => {
    const idx = LANG_CYCLE.indexOf(langPref)
    const next = LANG_CYCLE[(idx + 1) % LANG_CYCLE.length]
    setLangPref(next)
  }

  const isCompanionChatActive = activeTab === 'companion' && vpnSettings.aiEnabled
  const showMobileBottomNav = !isCompanionChatActive || !chatInputFocused

  return (
    <div className="relative min-h-dvh">
      <OpticalBackdrop
        isDark={isDark}
        intensity={prefs.backdropIntensity}
        activePack={activePack}
        accentHex={accentHex}
      />

      {isCompanionChatActive ? (
        <CompanionChatView
          activePack={activePack}
          vpnState={vpn.state}
          vpnSettings={vpnSettings}
          accentHex={accentHex}
          isDark={isDark}
          isNative={concordRpc.isNative}
          traffic={traffic}
          activeNodeName={activeNodeName}
          activeDelayMs={delays[activeNodeName] ?? null}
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
              activeDelayMs: delays[activeNodeName] ?? null,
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
          onBack={() => {
            setChatInputFocused(false)
            setActiveTab('overview')
          }}
          onOpenAiSettings={() => {
            setChatInputFocused(false)
            setSettingsInitCategory('general')
            setActiveTab('settings')
          }}
          onOpenStudio={() => {
            setChatInputFocused(false)
            setSettingsInitCategory('appearance')
            setActiveTab('settings')
          }}
          onToggleVpn={handleToggleVpn}
          onQuickProbe={() => {
            void runOutboundIpProbe(false)
            void runServiceProbe(false)
          }}
          onReleaseMemory={handleReleaseMemory}
          onSwitchNode={(nodeName) => {
            void handleSelectProxy(activeGroupName, nodeName)
          }}
          onExecuteAction={handleExecuteAiAction}
        />
      ) : (
        <>
          {/* Sticky Top Bar (data-glass-skip="" preserves zero-lag carried scroll) */}
          <header
        data-glass-skip=""
        className="sticky top-0 z-30 border-b border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-xl"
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

            <GlassButton
              size="lg"
              material={isDark ? 'tinted' : 'clear'}
              aria-label={isDark ? t('app.theme.toLight') : t('app.theme.toDark')}
              className={
                isDark
                  ? 'w-12 !px-0 border border-white/15 bg-white/12 text-amber-200'
                  : 'w-12 !px-0'
              }
              onClick={() => updatePrefs({ themeMode: isDark ? 'light' : 'dark' })}
            >
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </GlassButton>
          </div>
        </div>
      </header>

      {/* Main Content Shell */}
      <div className="mx-auto flex max-w-[1280px] gap-5 px-3.5 pt-4 pb-[calc(var(--safe-bottom)+96px)] sm:px-5 lg:pb-10">
        <aside data-glass-skip="" className="hidden w-[224px] shrink-0 lg:block">
          <nav
            aria-label="Primary navigation"
            className="bento-panel sticky top-24 flex flex-col gap-1.5 rounded-[26px] p-3"
          >
            {navItems.map((item) => {
              const Icon = item.icon
              const active = activeTab === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  data-nav-tab={item.id}
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className="flex min-h-[44px] w-full cursor-pointer items-center gap-3 rounded-2xl px-3.5 text-left text-sm font-medium transition-colors"
                  style={
                    active
                      ? { backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }
                      : undefined
                  }
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="truncate">{t(item.labelKey)}</span>
                </button>
              )
            })}
          </nav>
        </aside>

        <main className="min-w-0 flex-1">
          {activeTab === 'overview' && (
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
              activeDelayMs={delays[activeNodeName] ?? null}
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
              onChangeMode={handleChangeMode}
              onProbeServices={() => void runServiceProbe(false)}
              onProbeOutboundIp={() => void runOutboundIpProbe(false)}
              onReleaseMemory={handleReleaseMemory}
              onOpenStudio={() => {
                setSettingsInitCategory('appearance')
                setActiveTab('settings')
              }}
              onSwitchNode={(nodeName) => {
                void handleSelectProxy(activeGroupName, nodeName)
              }}
              onOpenAiChat={() => setActiveTab('companion')}
            />
          )}

          {activeTab === 'proxies' && (
            <ProxiesView
              proxyGroups={proxyGroups}
              delays={delays}
              pinnedNodes={pinnedNodes}
              accentHex={accentHex}
              onSelectProxy={handleSelectProxy}
              onTestSingle={handleTestSingle}
              onTestGroup={handleTestGroup}
              onTogglePin={handleTogglePin}
            />
          )}

          {activeTab === 'profiles' && (
            <ProfilesBypassView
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
          )}

          {activeTab === 'network' && (
            <NetworkView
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
              onRefreshVpnSettings={() => setVpnSettings(concordRpc.getVpnSettings())}
              onRefreshStats={() => {
                void concordRpc.getCoreStats().then(setStats).catch(() => {})
              }}
              onRestartVpn={handleRestartVpn}
              onCloseConnection={handleCloseConnection}
              onCloseAllConnections={handleCloseAllConnections}
              onRefreshModules={async () => {
                const fresh = await concordRpc.getMitmModuleStatus()
                setModules(fresh)
                notifyInfo(t('mitm.refresh'))
              }}
              onSyncRemoteModules={async () => {
                await concordRpc.fetchMitmModule(null)
                notifySuccess(t('toast.modulesSynced'))
              }}
              onApplyCompose={handleApplyCompose}
              onExportMitmCert={(pem) => {
                const res = concordRpc.exportMitmCertificate(pem)
                if (res.ok) notifySuccess(t('toast.caExported'))
                else notifyError(res.error || 'Export failed')
              }}
              onOpenCertSettings={() => {
                const res = concordRpc.openCaCertificateSettings()
                if (!res.ok && res.error) notifyInfo(res.error)
              }}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              key={settingsInitCategory}
              initialCategory={settingsInitCategory}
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
              onRefreshVpnSettings={() => setVpnSettings(concordRpc.getVpnSettings())}
              onOpenAiChat={() => setActiveTab('companion')}
              onClearDnsCache={async () => {
                await concordRpc.dnsClearCache()
                notifySuccess(t('toast.dnsCleared'))
              }}
              onFlushFakeIp={async () => {
                await concordRpc.dnsFlushFakeIp()
                notifySuccess(t('toast.fakeIpFlushed'))
              }}
              onUpdateGeoDb={async () => {
                await concordRpc.geoUpdate('MMDB')
                await concordRpc.geoUpdate('GEOSITE')
                notifySuccess(t('toast.geoUpdated'))
              }}
              onSetPressure={async (level) => {
                await concordRpc.setPressure(level)
                void concordRpc.getProcessMemoryInfoAsync().then(setProcessMem).catch(() => {})
                notifyInfo(`core.setPressure(${level})`)
              }}
              onReleaseMemory={handleReleaseMemory}
              onRefreshMemory={() => {
                void concordRpc.getProcessMemoryInfoAsync().then(setProcessMem).catch(() => {})
              }}
              onExportPreferences={handleExportPreferences}
              onImportPreferences={handleImportPreferences}
              onImportPackZipFile={handleImportPackZipFile}
              onPickNativePackZip={handlePickNativePackZip}
              onActivatePack={handleActivatePack}
              onDeletePack={handleDeletePack}
            />
          )}
        </main>
      </div>
        </>
      )}

      {/* Fixed Bottom Dock for Mobile & Foldables (5 tabs default; 6 tabs when AI enabled; hides only during <720px chat input focus) */}
      {showMobileBottomNav && (
        <nav
          data-glass-skip=""
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-xl lg:hidden"
          style={{ paddingBottom: 'var(--safe-bottom)' }}
        >
          <div
            className={`mx-auto grid max-w-[680px] py-1.5 ${
              navItems.length === 6 ? 'grid-cols-6 gap-0.5 px-1' : 'grid-cols-5 gap-1 px-2'
            }`}
          >
            {navItems.map((item) => {
              const Icon = item.icon
              const active = activeTab === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  data-mobile-nav-tab={item.id}
                  onClick={() => {
                    setChatInputFocused(false)
                    setActiveTab(item.id)
                  }}
                  aria-current={active ? 'page' : undefined}
                  className="flex min-h-[48px] min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-2xl px-0.5 text-[10px] font-medium transition-colors sm:text-[11px]"
                  style={
                    active
                      ? { backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }
                      : { color: 'var(--prisme-ink-muted)' }
                  }
                >
                  <Icon className="size-4 shrink-0 sm:size-4.5" />
                  <span className="max-w-full truncate whitespace-nowrap leading-tight">
                    {t(item.shortKey)}
                  </span>
                </button>
              )
            })}
          </div>
        </nav>
      )}

      <GlassToaster side="top" align="end" gather={false} maxVisible={2} />
    </div>
  )
}

export default App
