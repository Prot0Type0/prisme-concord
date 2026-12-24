import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  ArrowDownUp,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileCode2,
  Globe,
  KeyRound,
  Layers,
  ListFilter,
  Loader2,
  Network,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Terminal,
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
import { GlassField } from '@/components/GlassField'
import { GlassPillButton } from '@/components/GlassPillButton'
import { GlassPopoverSelect } from '@/components/GlassPopoverSelect'
import { TailscalePanel } from '@/components/TailscalePanel'
import { concordRpc } from '@/lib/concord-rpc'
import { formatBytes } from '@/lib/format'
import { GLASS_TAB_HIGHLIGHT, MODAL_OPTICS } from '@/lib/glass-optics'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { notifyError, notifySuccess } from '@/lib/notify'
import type {
  ComposeOp,
  ComposePatchEntry,
  ComposeReport,
  ConnectionInfo,
  CoreStats,
  DnsQueryResult,
  DnsWatchEntry,
  LogEntry,
  LogLevel,
  MitmCertificateInfo,
  MitmModuleStatus,
  MitmModuleView,
  MitmQueryAnswer,
  MitmScriptOutput,
  ProxyGroups,
  RuleEntry,
  VpnSettings,
  VpnState,
} from '@/lib/types'

type LabSubTab = 'connections' | 'rules' | 'logs' | 'modules' | 'compose' | 'tailscale'

interface NetworkViewProps {
  isActive?: boolean
  tabSettled?: boolean
  appHidden?: boolean
  reducedEffects?: boolean
  onBackToSettings?: () => void
  initialSubTabSignal?: { subTab: LabSubTab; seq: number }
  /**
   * Optional legacy snapshot. The view subscribes to `connection.watch` itself while it is
   * visible on the Flows sub-tab, so the shell no longer needs a global 1Hz subscription.
   */
  connections?: ConnectionInfo[]
  /** Optional pre-fetched rules; when omitted or empty, rules are lazily fetched on Rules tab entry. */
  rules?: RuleEntry[]
  rulesCount?: number
  onRulesCountChange?: (count: number) => void
  modules: MitmModuleStatus[]
  composeReport: ComposeReport | null
  vpnState: VpnState
  vpnSettings: VpnSettings
  stats: CoreStats | null
  proxyGroups: ProxyGroups
  bypassDirty: boolean
  accentHex: string
  isNative: boolean
  onUpdateVpnSettings: (patch: Partial<VpnSettings>) => boolean | Promise<boolean> | void
  onRefreshVpnSettings: () => void
  onRefreshStats: () => void
  onRestartVpn: () => Promise<void>
  onCloseConnection: (id: number) => Promise<void>
  onCloseAllConnections: () => Promise<void>
  onRefreshModules: () => Promise<void>
  onSyncRemoteModules: () => Promise<void>
  onApplyCompose: (recipeId: string, payload: Record<string, unknown>) => Promise<void>
  onExportMitmCert: (pem: string) => void
  onOpenCertSettings: () => void
}

type ConnSortMode = 'newest' | 'traffic'

const LAB_SUBTAB_STORAGE_KEY = 'prisme-lab-subtab-v1'
const VALID_LAB_SUBTABS: ReadonlySet<string> = new Set<LabSubTab>([
  'connections',
  'rules',
  'logs',
  'modules',
  'compose',
  'tailscale',
])
const RULES_PAGE_SIZE = 60
const EMPTY_CONNECTIONS: ConnectionInfo[] = []
const EMPTY_RULES: RuleEntry[] = []

function loadInitialLabSubTab(): LabSubTab {
  try {
    const saved = sessionStorage.getItem(LAB_SUBTAB_STORAGE_KEY)
    if (saved && VALID_LAB_SUBTABS.has(saved)) {
      return saved as LabSubTab
    }
  } catch {
    // ignore storage errors
  }
  return 'connections'
}

function saveLabSubTab(tab: LabSubTab): void {
  try {
    sessionStorage.setItem(LAB_SUBTAB_STORAGE_KEY, tab)
  } catch {
    // ignore storage errors
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand when WebView clipboard API rejects.
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    }
  } catch {
    // ignore
  }
  return false
}

const COMPOSE_RECIPES: Array<{
  id: string
  labelKey: MessageKey
  descKey: MessageKey
  source: { inbounds?: boolean; system?: boolean }
  hostEffects: boolean
  patch: ComposePatchEntry[]
}> = [
  {
    id: 'mobile-tun',
    labelKey: 'compose.recipe.mobileTun.label',
    descKey: 'compose.recipe.mobileTun.desc',
    source: { inbounds: false, system: true },
    hostEffects: true,
    patch: [{ op: 'replace', path: '/dns/enhanced-mode', value: 'fake-ip' }],
  },
  {
    id: 'strict-dns',
    labelKey: 'compose.recipe.strictDns.label',
    descKey: 'compose.recipe.strictDns.desc',
    source: { inbounds: true, system: true },
    hostEffects: true,
    patch: [{ op: 'replace', path: '/sniffer/enable', value: true }],
  },
  {
    id: 'lan-direct',
    labelKey: 'compose.recipe.lanDirect.label',
    descKey: 'compose.recipe.lanDirect.desc',
    source: { inbounds: true, system: false },
    hostEffects: true,
    patch: [],
  },
]

const COMPOSE_OPS: ComposeOp[] = ['replace', 'merge', 'delete', 'fill', 'prepend', 'append']

/** Strips internal RPC identifiers such as "(mitm.readModule)" from user-facing titles. */
function stripRpcSuffix(label: string): string {
  return label.replace(/\s*[(（][a-z]+\.[A-Za-z]+[)）]\s*$/, '').trim()
}

/** Splits "1. foo  2. bar  3. baz" into ["foo", "bar", "baz"] for an ordered list. */
function splitNumberedSteps(raw: string): string[] {
  return raw
    .split(/\s*(?=\b\d+\.\s)/)
    .map((step) => step.replace(/^\d+\.\s*/, '').trim())
    .filter(Boolean)
}

function LiteLabActionButton({
  children,
  onAction,
  onActionError,
  pendingLabel,
  successLabel,
  resetAfter = 1600,
  size = 'md',
  disabled = false,
  className = '',
}: {
  children: ReactNode
  onAction: () => unknown
  onActionError?: (err: unknown) => void
  pendingLabel?: ReactNode
  successLabel?: ReactNode
  resetAfter?: number
  size?: 'md' | 'lg'
  disabled?: boolean
  className?: string
}) {
  const [status, setStatus] = useState<'idle' | 'pending' | 'success'>('idle')
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    if (status !== 'success' || !resetAfter) return
    const timer = window.setTimeout(() => {
      if (aliveRef.current) setStatus('idle')
    }, resetAfter)
    return () => window.clearTimeout(timer)
  }, [status, resetAfter])

  const handleClick = async () => {
    if (disabled || status !== 'idle') return
    setStatus('pending')
    try {
      await onAction()
      if (aliveRef.current) setStatus('success')
    } catch (err) {
      if (aliveRef.current) setStatus('idle')
      onActionError?.(err)
    }
  }

  return (
    <button
      type="button"
      disabled={disabled || status === 'pending'}
      onClick={() => void handleClick()}
      className={`lg-press inline-flex cursor-pointer items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap shadow-sm transition-[transform,color,background-color,opacity] duration-150 select-none active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 ${
        size === 'lg' ? 'h-12 px-5 text-[15px]' : 'h-10 px-4 text-sm'
      } ${className}`}
    >
      {status === 'pending' ? (
        <Loader2 className="size-4 shrink-0 animate-spin" />
      ) : status === 'success' ? (
        <CheckCircle2 className="size-4 shrink-0" />
      ) : null}
      <span>
        {status === 'pending'
          ? (pendingLabel ?? children)
          : status === 'success'
            ? (successLabel ?? children)
            : children}
      </span>
    </button>
  )
}

export const NetworkView = memo(function NetworkView({
  isActive = true,
  tabSettled = true,
  appHidden = false,
  reducedEffects = false,
  onBackToSettings,
  initialSubTabSignal,
  connections: connectionsProp,
  rules: rulesProp = EMPTY_RULES,
  rulesCount,
  onRulesCountChange,
  modules,
  composeReport,
  vpnState,
  vpnSettings,
  stats,
  proxyGroups,
  bypassDirty,
  accentHex,
  isNative,
  onUpdateVpnSettings,
  onRefreshVpnSettings,
  onRefreshStats,
  onRestartVpn,
  onCloseConnection,
  onCloseAllConnections,
  onRefreshModules,
  onSyncRemoteModules,
  onApplyCompose,
  onExportMitmCert,
  onOpenCertSettings,
}: NetworkViewProps) {
  const { t } = useI18n()
  const [subTab, setSubTab] = useState<LabSubTab>(() =>
    initialSubTabSignal && initialSubTabSignal.seq > 0
      ? initialSubTabSignal.subTab
      : loadInitialLabSubTab()
  )

  const handleSelectSubTab = (next: LabSubTab) => {
    setSubTab(next)
    saveLabSubTab(next)
  }

  useEffect(() => {
    if (initialSubTabSignal && initialSubTabSignal.seq > 0) {
      handleSelectSubTab(initialSubTabSignal.subTab)
    }
  }, [initialSubTabSignal])

  // Connections state
  const [liveConnections, setLiveConnections] = useState<ConnectionInfo[] | null>(null)
  const [flowsPaused, setFlowsPaused] = useState(false)
  const [connSort, setConnSort] = useState<ConnSortMode>('newest')
  const [selectedConnection, setSelectedConnection] = useState<ConnectionInfo | null>(null)
  const [connQuery, setConnQuery] = useState('')
  const [connProto, setConnProto] = useState<string>('all')

  // Lazy paginated rules state (releases V8 heap when leaving tab or switching sub-tab)
  const [lazyRules, setLazyRules] = useState<RuleEntry[] | null>(null)
  const [rulesLoading, setRulesLoading] = useState(false)
  const [visibleRuleCount, setVisibleRuleCount] = useState(RULES_PAGE_SIZE)
  const [ruleQuery, setRuleQuery] = useState('')
  const [ruleType, setRuleType] = useState<string>('all')
  const rulesSeqRef = useRef(0)
  const onRulesCountChangeRef = useRef(onRulesCountChange)
  onRulesCountChangeRef.current = onRulesCountChange

  const controlsSuspended = !isActive || appHidden
  const staticGlassLive = !controlsSuspended && !reducedEffects
  const glassLive = staticGlassLive && tabSettled

  useEffect(() => {
    if (vpnState !== 'CONNECTED') {
      setLiveConnections(null)
      setSelectedConnection(null)
    }
  }, [vpnState])

  // Subscribe to `connection.watch` ONLY while visible on the Flows sub-tab and unpaused.
  // Releasing `liveConnections` on tab leave / app background frees flow snapshots from RAM.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'connections') {
      setLiveConnections(null)
      setSelectedConnection(null)
      setFlowsPaused(false)
      return
    }
    if (flowsPaused) return
    let active = true
    const unsubscribe = concordRpc.subscribeConnections((conns) => {
      if (active) setLiveConnections(conns)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [controlsSuspended, subTab, flowsPaused])

  const connections = liveConnections ?? connectionsProp ?? EMPTY_CONNECTIONS
  const flowsBadgeCount =
    !controlsSuspended && subTab === 'connections' && liveConnections !== null
      ? liveConnections.length
      : (stats?.connections?.open ?? 0)

  const detailConnection = useMemo(() => {
    if (!selectedConnection) return null
    return connections.find((c) => c.id === selectedConnection.id) ?? selectedConnection
  }, [selectedConnection, connections])

  const propRulesOrNull = rulesProp.length > 0 ? rulesProp : null

  // Lazy-fetch rules only while visible on the Rules sub-tab (when prop rules are empty).
  useEffect(() => {
    if (controlsSuspended || subTab !== 'rules') {
      rulesSeqRef.current += 1
      setLazyRules(null)
      setRulesLoading(false)
      setVisibleRuleCount(RULES_PAGE_SIZE)
      return
    }
    if (propRulesOrNull) {
      setLazyRules(null)
      setRulesLoading(false)
      onRulesCountChangeRef.current?.(propRulesOrNull.length)
      return
    }
    const seq = ++rulesSeqRef.current
    setRulesLoading(true)
    void concordRpc
      .getRules()
      .then((list) => {
        if (seq !== rulesSeqRef.current) return
        setLazyRules(list)
        setRulesLoading(false)
        onRulesCountChangeRef.current?.(list.length)
      })
      .catch(() => {
        if (seq !== rulesSeqRef.current) return
        setLazyRules([])
        setRulesLoading(false)
      })
    return () => {
      rulesSeqRef.current += 1
    }
  }, [controlsSuspended, subTab, propRulesOrNull, vpnState])

  const activeRules = propRulesOrNull ?? lazyRules ?? EMPTY_RULES
  const rulesBadgeCount =
    activeRules.length > 0
      ? activeRules.length
      : typeof rulesCount === 'number' && rulesCount > 0
        ? rulesCount
        : (stats?.rules?.mainCount ?? 0)

  useEffect(() => {
    setVisibleRuleCount(RULES_PAGE_SIZE)
  }, [ruleQuery, ruleType, subTab, isActive])

  // MITM & Modules state
  const [mitmCert, setMitmCert] = useState<MitmCertificateInfo | null>(null)
  const [mitmCapture, setMitmCapture] = useState<MitmQueryAnswer | null>(null)
  const [captureFilter, setCaptureFilter] = useState('')
  const [moduleSnippet, setModuleSnippet] = useState(
    '#!name=Sample Rewrite\n#!desc=Strip tracking query params\n[URL Rewrite]\n^https://example\\.com/track _ reject'
  )
  const [modulePreview, setModulePreview] = useState<MitmModuleView | null>(null)
  const [scriptName, setScriptName] = useState('header-clean')
  const [scriptOutput, setScriptOutput] = useState<MitmScriptOutput | null>(null)

  // Compose state (preset + custom RFC 6901 JSON Patch builder)
  const [selectedRecipe, setSelectedRecipe] = useState<string>(COMPOSE_RECIPES[0].id)
  const [customPatches, setCustomPatches] = useState<ComposePatchEntry[]>(
    () => [...COMPOSE_RECIPES[0].patch]
  )
  const [newOp, setNewOp] = useState<ComposeOp>('replace')
  const [newPath, setNewPath] = useState('/dns/enhanced-mode')
  const [newValue, setNewValue] = useState('"fake-ip"')
  const [patchError, setPatchError] = useState<string | null>(null)

  // Logs & DNS state
  const [logLevel, setLogLevel] = useState<LogLevel>('info')
  const [logsPaused, setLogsPaused] = useState(false)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [dnsEntries, setDnsEntries] = useState<DnsWatchEntry[]>([])
  const [dnsDomain, setDnsDomain] = useState('example.com')
  const [dnsQtype, setDnsQtype] = useState('A')
  const [dnsResult, setDnsResult] = useState<DnsQueryResult | null>(null)

  const captureSeqRef = useRef(0)
  const [captureRefreshSeq, setCaptureRefreshSeq] = useState(0)

  // Defer non-urgent MITM CA fetch by 200ms so it never collides with tab entrance animation.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'modules') return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      void concordRpc
        .getMitmCertificate()
        .then((cert) => {
          if (!cancelled) setMitmCert(cert)
        })
        .catch(() => {})
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [controlsSuspended, subTab])

  // Defer MITM exchange query by 200ms with monotonic sequence guard.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'modules') return
    const seq = ++captureSeqRef.current
    const timer = window.setTimeout(() => {
      if (seq !== captureSeqRef.current) return
      void concordRpc
        .queryMitmExchanges(captureFilter, 24)
        .then((res) => {
          if (seq === captureSeqRef.current) setMitmCapture(res)
        })
        .catch(() => {})
    }, 200)
    return () => {
      window.clearTimeout(timer)
      captureSeqRef.current += 1
    }
  }, [controlsSuspended, subTab, captureFilter, captureRefreshSeq])

  // Subscribe to log.watch & dns.watch ONLY while visible and Logs & DNS tab is active (saves :vpn RAM!)
  useEffect(() => {
    if (controlsSuspended || subTab !== 'logs' || logsPaused) return
    const unsubLogs = concordRpc.subscribeLogs(logLevel, (batch) => {
      setLogs((prev) => [...[...batch].reverse(), ...prev].slice(0, 120))
    })
    const unsubDns = concordRpc.subscribeDns((batch) => {
      setDnsEntries((prev) => [...[...batch].reverse(), ...prev].slice(0, 60))
    })
    return () => {
      unsubLogs()
      unsubDns()
    }
  }, [controlsSuspended, subTab, logLevel, logsPaused])

  const filteredConnections = useMemo(() => {
    const q = connQuery.trim().toLowerCase()
    const filtered = connections.filter((c) => {
      if (connProto !== 'all' && c.network !== connProto) return false
      if (!q) return true
      return (
        (c.host?.toLowerCase().includes(q) ?? false) ||
        (c.sniffHost?.toLowerCase().includes(q) ?? false) ||
        (c.process?.toLowerCase().includes(q) ?? false) ||
        c.chains.some((ch) => ch.toLowerCase().includes(q)) ||
        c.rule.toLowerCase().includes(q)
      )
    })
    if (connSort === 'traffic') {
      return [...filtered].sort((a, b) => b.upload + b.download - (a.upload + a.download))
    }
    return [...filtered].sort((a, b) => b.start - a.start)
  }, [connections, connQuery, connProto, connSort])

  const ruleTypes = useMemo(() => {
    const set = new Set(activeRules.map((r) => r.type))
    return ['all', ...Array.from(set)]
  }, [activeRules])

  useEffect(() => {
    if (ruleType !== 'all' && !ruleTypes.includes(ruleType)) {
      setRuleType('all')
    }
  }, [ruleType, ruleTypes])

  const filteredRules = useMemo(() => {
    const q = ruleQuery.trim().toLowerCase()
    return activeRules.filter((r) => {
      if (ruleType !== 'all' && r.type !== ruleType) return false
      if (!q) return true
      return (
        r.payload.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q)
      )
    })
  }, [activeRules, ruleQuery, ruleType])

  const visibleRules = useMemo(
    () => filteredRules.slice(0, visibleRuleCount),
    [filteredRules, visibleRuleCount]
  )
  const hasMoreRules = visibleRuleCount < filteredRules.length

  const handleCloseSingleConnection = async (id: number) => {
    try {
      await onCloseConnection(id)
      setLiveConnections((prev) => (prev ? prev.filter((c) => c.id !== id) : prev))
      setSelectedConnection((prev) => (prev?.id === id ? null : prev))
    } catch {
      // Error toast is already surfaced by App.handleCloseConnection; keep row intact.
    }
  }

  const handleCloseAllFlows = async () => {
    await onCloseAllConnections()
    setLiveConnections([])
    setSelectedConnection(null)
  }

  const handleCopyFlowHost = async (conn: ConnectionInfo) => {
    const hostText = conn.host || conn.sniffHost || conn.destinationIp || ''
    if (!hostText) return
    const ok = await copyTextToClipboard(hostText)
    if (ok) {
      notifySuccess(t('network.hostCopied'))
    } else {
      notifyError(t('errors.clipboardUnavailable'))
    }
  }

  const activeRecipeObj =
    COMPOSE_RECIPES.find((r) => r.id === selectedRecipe) ?? COMPOSE_RECIPES[0]

  const handleSelectRecipe = (recipeId: string) => {
    setSelectedRecipe(recipeId)
    const found = COMPOSE_RECIPES.find((r) => r.id === recipeId)
    if (found) setCustomPatches([...found.patch])
  }

  const handleAddPatchEntry = () => {
    setPatchError(null)
    const cleanPath = newPath.trim()
    const allowsRootPointer = newOp === 'merge' && cleanPath === ''
    if (!allowsRootPointer && !cleanPath.startsWith('/')) {
      setPatchError(
        newOp === 'merge'
          ? t('compose.err.pointerRootOrSlash')
          : t('compose.err.pointerSlash')
      )
      return
    }
    if (newOp === 'delete' || newOp === 'fill') {
      setCustomPatches((prev) => [...prev, { op: newOp, path: cleanPath }])
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(newValue)
    } catch {
      parsed = newValue.trim()
    }
    if ((newOp === 'prepend' || newOp === 'append') && !Array.isArray(parsed)) {
      setPatchError(t('compose.err.arrayRequired'))
      return
    }
    if (
      newOp === 'merge' &&
      (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    ) {
      setPatchError(t('compose.err.objectRequired'))
      return
    }
    setCustomPatches((prev) => [...prev, { op: newOp, path: cleanPath, value: parsed }])
  }

  const subTabItems: Array<{ id: LabSubTab; label: string }> = [
    {
      id: 'connections',
      label:
        flowsBadgeCount > 0
          ? `${t('lab.tab.flows')} (${flowsBadgeCount})`
          : t('lab.tab.flows'),
    },
    {
      id: 'rules',
      label:
        rulesBadgeCount > 0
          ? `${t('lab.tab.rules')} (${rulesBadgeCount})`
          : t('lab.tab.rules'),
    },
    {
      id: 'logs',
      label: logs.length > 0 ? `${t('lab.tab.logs')} (${logs.length})` : t('lab.tab.logs'),
    },
    { id: 'modules', label: t('lab.tab.modules') },
    { id: 'compose', label: t('lab.tab.compose') },
    { id: 'tailscale', label: t('lab.tab.tailscale') },
  ]

  const mitmInstallSteps = useMemo(
    () => splitNumberedSteps(t('network.mitmInstallSteps')),
    [t]
  )

  return (
    <div className="flex flex-col gap-4">
      <section className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-5">
        {onBackToSettings && (
          <div className="flex items-center">
            <button
              type="button"
              data-lab-back-settings=""
              onClick={onBackToSettings}
              className="crystal-capsule lg-press inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold text-[var(--prisme-ink)] active:scale-[0.97]"
            >
              <ArrowLeft className="size-4 shrink-0 text-[var(--prisme-accent-ink)]" />
              <span>{t('network.backToSettings')}</span>
            </button>
          </div>
        )}
        <h1 className="text-lg font-semibold tracking-tight">{t('lab.title')}</h1>

        {/* Single-row horizontally scrollable sub-tabs (no 2-3 row wrap on 390px) */}
        <div
          data-lab-tabs=""
          role="group"
          aria-label={t('lab.title')}
          className="prisme-scroll-tabs -mx-5 gap-2 px-5 py-0.5"
        >
          {subTabItems.map((item) => {
            const active = subTab === item.id
            return (
              <button
                key={item.id}
                type="button"
                data-lab-tab={item.id}
                aria-pressed={active}
                onClick={(e) => {
                  const reduced =
                    typeof window !== 'undefined' &&
                    typeof window.matchMedia === 'function' &&
                    window.matchMedia('(prefers-reduced-motion: reduce)').matches
                  e.currentTarget.scrollIntoView({
                    behavior: reduced ? 'auto' : 'smooth',
                    block: 'nearest',
                    inline: 'nearest',
                  })
                  handleSelectSubTab(item.id)
                }}
                className="prisme-chip !min-h-[44px] shrink-0 !px-3.5 tabular-nums"
              >
                {item.label}
              </button>
            )
          })}
        </div>
      </section>

      {/* 0. Tailscale / Concord Mesh (`mesh.*`, RPC_CONTRACT §4.9) */}
      {subTab === 'tailscale' && (
        <TailscalePanel
          isActive={!controlsSuspended && subTab === 'tailscale'}
          glassLive={staticGlassLive}
          vpnState={vpnState}
          vpnSettings={vpnSettings}
          stats={stats}
          proxyGroups={proxyGroups}
          accentHex={accentHex}
          bypassDirty={bypassDirty}
          onUpdateVpnSettings={onUpdateVpnSettings}
          onRefreshVpnSettings={onRefreshVpnSettings}
          onRefreshStats={onRefreshStats}
          onRestartVpn={onRestartVpn}
        />
      )}

      {/* 1. Active Connections (`connection.watch` / `connection.close`) */}
      {subTab === 'connections' && (
        <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
          <div className="flex flex-col gap-3 min-[720px]:flex-row min-[720px]:items-end">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <label htmlFor="conn-search-input" className="text-sm font-medium text-[var(--prisme-ink)]">
                {t('flows.searchLabel')}
              </label>
              <GlassField
                id="conn-search-input"
                size="lg"
                className="w-full"
                placeholder={t('flows.searchPlaceholder')}
                start={<Search className="size-4 opacity-60" />}
                value={connQuery}
                onValueChange={setConnQuery}
                clearable
              />
            </div>

            <div className="w-full min-[720px]:w-44">
              <GlassPopoverSelect
                label={t('flows.transport')}
                className="w-full"
                glassLive={staticGlassLive}
                value={connProto}
                onValueChange={(v) => setConnProto(v ?? 'all')}
                options={[
                  { value: 'all', label: t('flows.protoAll') },
                  { value: 'tcp', label: t('flows.protoTcp') },
                  { value: 'udp', label: t('flows.protoUdp') },
                ]}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <GlassPillButton
                size="sm"
                data-flows-pause-toggle=""
                aria-pressed={flowsPaused}
                tone={flowsPaused ? 'accent' : 'default'}
                accentHex={accentHex}
                icon={flowsPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                onClick={() => setFlowsPaused((p) => !p)}
              >
                {flowsPaused ? t('network.resumeFlows') : t('network.pauseFlows')}
              </GlassPillButton>

              <GlassPillButton
                size="sm"
                data-flows-sort-toggle=""
                tone={connSort === 'traffic' ? 'accent' : 'default'}
                accentHex={accentHex}
                icon={<ArrowDownUp className="size-3.5" />}
                onClick={() =>
                  setConnSort((prev) => (prev === 'newest' ? 'traffic' : 'newest'))
                }
              >
                {connSort === 'traffic' ? t('network.sortTraffic') : t('network.sortNewest')}
              </GlassPillButton>
            </div>

            {glassLive ? (
              <GlassActionButton
                size="md"
                material="tinted"
                resetAfter={1600}
                disabled={connections.length === 0 || controlsSuspended}
                pendingLabel={t('flows.closing')}
                successLabel={t('flows.flushed')}
                className="bg-rose-600 text-white"
                onAction={handleCloseAllFlows}
              >
                {t('flows.closeAll')}
              </GlassActionButton>
            ) : (
              <LiteLabActionButton
                size="md"
                resetAfter={1600}
                disabled={connections.length === 0 || controlsSuspended}
                pendingLabel={t('flows.closing')}
                successLabel={t('flows.flushed')}
                className="bg-rose-600 text-white"
                onAction={handleCloseAllFlows}
              >
                {t('flows.closeAll')}
              </LiteLabActionButton>
            )}
          </div>

          {filteredConnections.length === 0 ? (
            <div className="bento-subpanel rounded-[var(--r-tile)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
              {t('flows.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 min-[720px]:grid-cols-2">
              {filteredConnections.map((conn) => {
                const displayHost = conn.host || conn.sniffHost || conn.destinationIp || 'Unknown'
                return (
                  <div
                    key={conn.id}
                    data-flow-card={conn.id}
                    className="bento-subpanel flex flex-col justify-between gap-2 rounded-[var(--r-tile)] p-3.5 transition-colors hover:border-[var(--prisme-border-strong)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        data-flow-inspect={conn.id}
                        aria-haspopup="dialog"
                        onClick={() => setSelectedConnection(conn)}
                        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-2 text-left transition-transform duration-150 active:scale-[0.99]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                            >
                              {conn.network}
                            </span>
                            <p className="truncate text-sm font-semibold">
                              {displayHost}:{conn.destinationPort}
                            </p>
                          </div>
                          <p className="mt-1 truncate font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                            {conn.process || conn.inboundType} · {conn.rule}
                            {conn.rulePayload ? `(${conn.rulePayload})` : ''}
                          </p>
                        </div>

                        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--prisme-border)] pt-2 text-[11px]">
                          <span className="truncate font-medium text-[var(--prisme-ink)]">
                            {conn.chains.join(' → ')}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums text-[var(--prisme-ink-muted)]">
                            ↓ {formatBytes(conn.download)} · ↑ {formatBytes(conn.upload)}
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        data-close-connection={conn.id}
                        aria-label={`${t('a11y.closeConnection')}: ${displayHost}`}
                        onClick={() => void handleCloseSingleConnection(conn.id)}
                        className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-rose-500/12 hover:text-rose-600 active:scale-[0.97] dark:hover:text-rose-300"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* 2. Routing Rules (`rule.list`, lazily loaded & paginated) */}
      {subTab === 'rules' && (
        <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
          <div className="flex flex-col gap-3 min-[720px]:flex-row min-[720px]:items-end">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <label htmlFor="rule-search-input" className="text-sm font-medium text-[var(--prisme-ink)]">
                {t('rules.searchLabel')}
              </label>
              <GlassField
                id="rule-search-input"
                size="lg"
                className="w-full"
                placeholder={t('rules.searchPlaceholder')}
                start={<ListFilter className="size-4 opacity-60" />}
                value={ruleQuery}
                onValueChange={setRuleQuery}
                clearable
              />
            </div>

            <div className="w-full min-[720px]:w-52">
              <GlassPopoverSelect
                label={t('rules.typeLabel')}
                className="w-full"
                glassLive={staticGlassLive}
                value={ruleType}
                onValueChange={(v) => setRuleType(v ?? 'all')}
                options={ruleTypes.map((rt) => ({
                  value: rt,
                  label: rt === 'all' ? t('rules.typeAll') : rt,
                }))}
              />
            </div>
          </div>

          {rulesLoading && activeRules.length === 0 ? (
            <div
              role="status"
              data-rules-loading=""
              className="bento-subpanel flex items-center justify-center gap-2 rounded-[var(--r-tile)] p-8 text-sm text-[var(--prisme-ink-muted)]"
            >
              <Loader2 className="size-4 shrink-0 animate-spin" style={{ color: accentHex }} />
              <span>{t('network.loadingRules')}</span>
            </div>
          ) : filteredRules.length === 0 ? (
            <div className="bento-subpanel rounded-[var(--r-tile)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
              {t('rules.empty')}
            </div>
          ) : (
            <>
              <div
                data-rules-list=""
                data-total-rules={filteredRules.length}
                data-rendered-rules={visibleRules.length}
                className="grid grid-cols-1 gap-2 min-[720px]:grid-cols-2"
              >
                {visibleRules.map((rule, idx) => (
                  <div
                    key={`${rule.type}-${rule.payload}-${idx}`}
                    style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 68px' }}
                    className="bento-subpanel flex items-center justify-between gap-3 rounded-[var(--r-tile)] px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase dark:bg-white/[0.08]">
                        {rule.type}
                      </span>
                      <p className="mt-1 truncate font-mono text-xs">
                        {rule.payload || t('rules.fallback')}
                      </p>
                    </div>
                    <span
                      className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold"
                      style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                    >
                      {rule.target}
                    </span>
                  </div>
                ))}
              </div>

              {hasMoreRules && (
                <div className="flex justify-center pt-1">
                  <GlassPillButton
                    size="md"
                    data-rules-load-more=""
                    onClick={() =>
                      setVisibleRuleCount((prev) =>
                        Math.min(filteredRules.length, prev + RULES_PAGE_SIZE)
                      )
                    }
                  >
                    {t('network.loadMoreRules')} ({visibleRules.length} / {filteredRules.length})
                  </GlassPillButton>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* 3. MITM, Modules, Root CA, Capture & QuickJS Scripts */}
      {subTab === 'modules' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            {/* Installed MITM Modules */}
            <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
              <div className="flex flex-col gap-3">
                <div className="min-w-0">
                  <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                    <Layers className="size-4 shrink-0" style={{ color: accentHex }} />
                    <span>{t('mitm.modulesTitle')}</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--prisme-ink-muted)]">
                    {t('mitm.modulesSub')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <GlassPillButton
                    size="sm"
                    icon={<RefreshCw className="size-3.5" />}
                    onClick={() => void onSyncRemoteModules()}
                  >
                    {t('mitm.fetchAll')}
                  </GlassPillButton>
                  <GlassPillButton size="sm" onClick={() => void onRefreshModules()}>
                    {t('mitm.refresh')}
                  </GlassPillButton>
                </div>
              </div>

              {modules.length === 0 ? (
                <div className="bento-subpanel rounded-[var(--r-tile)] p-6 text-center text-xs text-[var(--prisme-ink-muted)]">
                  {t('mitm.emptyModules')}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {modules.map((mod) => (
                    <div key={mod.name} className="bento-subpanel flex flex-col gap-2.5 rounded-[var(--r-tile)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold">{mod.name}</span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            mod.inForce
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-neutral-500/12 text-[var(--prisme-ink-muted)]'
                          }`}
                        >
                          {mod.inForce ? (
                            <CheckCircle2 className="size-3" />
                          ) : (
                            <XCircle className="size-3" />
                          )}
                          {mod.inForce
                            ? t('mitm.inForce')
                            : mod.enabled
                              ? t('mitm.reqOff')
                              : t('mitm.disabled')}
                        </span>
                      </div>

                      {mod.resources.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {mod.resources.map((res, idx) => (
                            <span
                              key={`${res.url}-${idx}`}
                              className="inline-flex items-center gap-1 rounded-lg bg-black/[0.05] px-2 py-1 font-mono text-[10px] dark:bg-white/[0.08]"
                            >
                              <Cpu className="size-3" />
                              {res.kind}: {res.file || 'remote'} ({res.state})
                            </span>
                          ))}
                        </div>
                      )}

                      {mod.refusedRules.length > 0 && (
                        <div className="flex items-start gap-1.5 rounded-[var(--r-inset)] bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                          <span>
                            Line {mod.refusedRules[0].line}: {mod.refusedRules[0].detail}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Module Snippet Inspector (`mitm.readModule`) */}
            <section className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <FileCode2 className="size-4" style={{ color: accentHex }} />
                  {stripRpcSuffix(t('mitm.readTitle'))}
                </h2>
                <GlassPillButton
                  size="sm"
                  className="shrink-0 whitespace-nowrap"
                  onClick={async () => {
                    try {
                      const view = await concordRpc.readMitmModule(moduleSnippet)
                      setModulePreview(view)
                    } catch (err) {
                      notifyError(t('errors.moduleInspectFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }
                  }}
                >
                  {t('mitm.inspectBtn')}
                </GlassPillButton>
              </div>
              <textarea
                rows={4}
                value={moduleSnippet}
                onChange={(e) => setModuleSnippet(e.target.value)}
                placeholder={t('mitm.readPlaceholder')}
                className="w-full rounded-[var(--r-tile)] border border-[var(--prisme-border)] bg-black/[0.03] p-3 font-mono text-xs text-[var(--prisme-ink)] outline-none focus:border-[var(--prisme-accent)] dark:bg-white/[0.04]"
              />
              {modulePreview && (
                <div className="bento-subpanel flex flex-col gap-1.5 rounded-[var(--r-tile)] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {modulePreview.meta.name || 'Module'} ({modulePreview.format})
                    </span>
                    <span className="font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                      {modulePreview.rules.length} {t('mitm.rulesUnit')} ·{' '}
                      {Object.keys(modulePreview.issues).length} {t('mitm.issuesUnit')}
                    </span>
                  </div>
                  {modulePreview.meta.desc && (
                    <p className="text-[11px] text-[var(--prisme-ink-muted)]">
                      {modulePreview.meta.desc}
                    </p>
                  )}
                </div>
              )}
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            {/* HTTPS MITM Root CA (`mitm.certificate` / `mitm.generateCertificate` + Export) */}
            <section className="bento-panel flex flex-col gap-3.5 rounded-[var(--r-panel)] p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-semibold">
                    <KeyRound className="size-4" style={{ color: accentHex }} />
                    {t('mitm.caTitle')}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
                    {t('mitm.caSub')}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    mitmCert
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'bg-neutral-500/12 text-[var(--prisme-ink-muted)]'
                  }`}
                >
                  {mitmCert ? t('mitm.caReady') : t('mitm.caMissing')}
                </span>
              </div>

              {mitmCert && (
                <div className="bento-subpanel flex flex-col gap-1 rounded-[var(--r-tile)] p-3 text-xs">
                  <p className="truncate font-semibold">{mitmCert.subject}</p>
                  <p className="truncate font-mono text-[10px] text-[var(--prisme-ink-muted)]">
                    SHA-256: {mitmCert.fingerprint}
                  </p>
                  <p className="font-mono text-[10px] text-[var(--prisme-ink-subtle)]">
                    {mitmCert['not-before'].slice(0, 10)} → {mitmCert['not-after'].slice(0, 10)}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                {glassLive ? (
                  <GlassActionButton
                    size="md"
                    material="tinted"
                    resetAfter={1800}
                    disabled={controlsSuspended}
                    pendingLabel="…"
                    successLabel={t('mitm.caReady')}
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={async () => {
                      const cert = await concordRpc.generateMitmCertificate()
                      setMitmCert(cert)
                    }}
                    onActionError={(err) => {
                      notifyError(t('errors.caGenerateFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }}
                  >
                    {t('mitm.caGenerate')}
                  </GlassActionButton>
                ) : (
                  <LiteLabActionButton
                    size="md"
                    resetAfter={1800}
                    disabled={controlsSuspended}
                    pendingLabel="…"
                    successLabel={t('mitm.caReady')}
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={async () => {
                      const cert = await concordRpc.generateMitmCertificate()
                      setMitmCert(cert)
                    }}
                    onActionError={(err) => {
                      notifyError(t('errors.caGenerateFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }}
                  >
                    {t('mitm.caGenerate')}
                  </LiteLabActionButton>
                )}

                {mitmCert && (
                  <GlassPillButton
                    size="md"
                    icon={<Download className="size-3.5" />}
                    onClick={() => onExportMitmCert(mitmCert.pem)}
                  >
                    {t('mitm.caExport')}
                  </GlassPillButton>
                )}

                {isNative && (
                  <GlassPillButton
                    size="md"
                    icon={<Settings2 className="size-3.5" />}
                    onClick={onOpenCertSettings}
                  >
                    {t('mitm.caInstall')}
                  </GlassPillButton>
                )}
              </div>

              {/* Android system-settings walkthrough for trusting the exported user CA */}
              {mitmInstallSteps.length > 0 && (
                <ol
                  data-mitm-install-steps=""
                  className="bento-subpanel flex flex-col gap-1.5 rounded-[var(--r-tile)] p-3.5 text-[11px] leading-relaxed text-[var(--prisme-ink-muted)]"
                >
                  {mitmInstallSteps.map((step, idx) => (
                    <li key={step} className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className="mt-px grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-semibold tabular-nums"
                        style={{ backgroundColor: 'var(--prisme-accent-soft)', color: 'var(--prisme-accent-ink)' }}
                      >
                        {idx + 1}
                      </span>
                      <span className="min-w-0 text-[var(--prisme-ink)]">{step}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {/* Live MITM Capture (`mitm.query`) */}
            <section className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{stripRpcSuffix(t('mitm.captureTitle'))}</h2>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                    {mitmCapture ? `${mitmCapture.matched} / ${mitmCapture.held}` : '0'}
                  </span>
                  <button
                    type="button"
                    aria-label={t('mitm.refresh')}
                    onClick={() => setCaptureRefreshSeq((n) => n + 1)}
                    className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                  >
                    <RefreshCw className="size-3.5" />
                  </button>
                </div>
              </div>
              <GlassField
                size="md"
                className="w-full"
                placeholder={t('mitm.capturePlaceholder')}
                start={<Search className="size-3.5 opacity-60" />}
                value={captureFilter}
                onValueChange={setCaptureFilter}
                clearable
              />
              {!mitmCapture || mitmCapture.exchanges.length === 0 ? (
                <p className="bento-subpanel rounded-[var(--r-tile)] p-4 text-center text-xs text-[var(--prisme-ink-muted)]">
                  {t('mitm.captureEmpty')}
                </p>
              ) : (
                <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
                  {mitmCapture.exchanges.map((ex) => (
                    <div key={ex.id} className="bento-subpanel flex flex-col gap-1 rounded-[var(--r-inset)] px-3 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-semibold dark:bg-white/[0.1]">
                            {ex.method}
                          </span>
                          <span className="truncate font-medium">{ex.host}{ex.path}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-emerald-600 dark:text-emerald-400">
                          {ex.status || '…'} · {ex.duration}ms
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[var(--prisme-ink-subtle)]">
                        <span>{ex.app?.process || ex.kind}</span>
                        <span>
                          {formatBytes(ex['request-size'])} / {formatBytes(ex['response-size'])}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* QuickJS Script Runner (`mitm.runScript`) */}
            <section className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Terminal className="size-4" style={{ color: accentHex }} />
                {stripRpcSuffix(t('mitm.scriptTitle'))}
              </h2>
              <div className="flex flex-wrap items-center gap-2.5">
                <GlassField
                  size="md"
                  className="min-w-0 flex-1"
                  placeholder={t('mitm.scriptPlaceholder')}
                  value={scriptName}
                  onValueChange={setScriptName}
                />
                <GlassPillButton
                  size="md"
                  disabled={!scriptName.trim()}
                  onClick={async () => {
                    try {
                      const out = await concordRpc.runMitmScript(scriptName.trim())
                      setScriptOutput(out)
                    } catch (err) {
                      notifyError(t('errors.scriptRunFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }
                  }}
                >
                  {t('mitm.scriptRun')}
                </GlassPillButton>
              </div>
              {scriptOutput && (
                <pre className="max-h-36 overflow-auto rounded-[var(--r-tile)] bg-black/[0.05] p-3 font-mono text-[11px] leading-relaxed dark:bg-white/[0.06]">
                  {[
                    ...scriptOutput.logs,
                    scriptOutput.result ? `=> ${scriptOutput.result}` : '',
                    scriptOutput.error ? `ERR: ${scriptOutput.error}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              )}
            </section>
          </div>
        </div>
      )}

      {/* 4. Declarative Compose Override (`config.compose` with RFC 6901 JSON Patch Editor) */}
      {subTab === 'compose' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <Sparkles className="size-4" style={{ color: accentHex }} />
                {t('compose.title')}
              </h2>
              <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
                {t('compose.sub')}
              </p>
            </div>

            <GlassPopoverSelect
              label={t('compose.presetLabel')}
              className="w-full"
              glassLive={staticGlassLive}
              value={selectedRecipe}
              onValueChange={(v) => {
                if (v) handleSelectRecipe(v)
              }}
              options={COMPOSE_RECIPES.map((r) => ({ value: r.id, label: t(r.labelKey) }))}
            />

            <p className="bento-subpanel rounded-[var(--r-tile)] p-3.5 text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
              {t(activeRecipeObj.descKey)}
            </p>

            <div className="flex flex-wrap items-center gap-3">
              {glassLive ? (
                <GlassActionButton
                  size="lg"
                  material="tinted"
                  resetAfter={1800}
                  disabled={controlsSuspended}
                  pendingLabel={t('compose.applying')}
                  successLabel={t('compose.applied')}
                  className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                  onAction={() =>
                    onApplyCompose(activeRecipeObj.id, {
                      source: activeRecipeObj.source,
                      'host-effects': activeRecipeObj.hostEffects,
                      patch: customPatches,
                    })
                  }
                >
                  {t('compose.apply')}
                </GlassActionButton>
              ) : (
                <LiteLabActionButton
                  size="lg"
                  resetAfter={1800}
                  disabled={controlsSuspended}
                  pendingLabel={t('compose.applying')}
                  successLabel={t('compose.applied')}
                  className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                  onAction={() =>
                    onApplyCompose(activeRecipeObj.id, {
                      source: activeRecipeObj.source,
                      'host-effects': activeRecipeObj.hostEffects,
                      patch: customPatches,
                    })
                  }
                >
                  {t('compose.apply')}
                </LiteLabActionButton>
              )}

              <GlassPillButton
                size="lg"
                onClick={() => setCustomPatches([...activeRecipeObj.patch])}
              >
                {t('compose.resetEntries')}
              </GlassPillButton>
            </div>

            {composeReport && (
              <div className="bento-subpanel flex flex-col gap-2 rounded-[var(--r-tile)] p-4 text-xs">
                <div className="flex items-center justify-between font-medium">
                  <span className="flex items-center gap-1.5">
                    <Network className="size-3.5" style={{ color: accentHex }} />
                    {t('compose.reportTitle')}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                    {composeReport.inbounds} {t('compose.suppressed')}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {composeReport.hostEffects.map((ef) => (
                    <span
                      key={ef}
                      className="rounded-full px-2.5 py-0.5 font-mono text-[10px]"
                      style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                    >
                      {ef}
                    </span>
                  ))}
                  {composeReport.removed.map((rm) => (
                    <span
                      key={rm}
                      className="rounded-full bg-black/[0.06] px-2.5 py-0.5 font-mono text-[10px] dark:bg-white/[0.08]"
                    >
                      - {rm}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <h2 className="text-base font-semibold tracking-tight">{t('compose.customTitle')}</h2>

            <div className="flex flex-col gap-3">
              <GlassPopoverSelect
                label={t('compose.opLabel')}
                className="w-full"
                glassLive={staticGlassLive}
                value={newOp}
                onValueChange={(v) => {
                  if (v) setNewOp(v as ComposeOp)
                }}
                options={COMPOSE_OPS.map((op) => ({ value: op, label: op }))}
              />

              <GlassField
                size="lg"
                className="w-full"
                placeholder={t('compose.pathPlaceholder')}
                value={newPath}
                onValueChange={setNewPath}
              />

              {newOp !== 'delete' && newOp !== 'fill' && (
                <GlassField
                  size="lg"
                  className="w-full"
                  placeholder={t('compose.valuePlaceholder')}
                  value={newValue}
                  onValueChange={setNewValue}
                />
              )}

              {patchError && (
                <p className="text-xs text-rose-600 dark:text-rose-400">{patchError}</p>
              )}

              <GlassPillButton
                size="lg"
                icon={<Plus className="size-4" />}
                onClick={handleAddPatchEntry}
              >
                {t('compose.addEntry')}
              </GlassPillButton>
            </div>

            <div className="flex flex-col gap-2">
              {customPatches.map((entry, idx) => (
                <div
                  key={`${entry.op}-${entry.path}-${idx}`}
                  className="bento-subpanel flex items-center justify-between gap-2 rounded-[var(--r-tile)] px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 font-mono">
                    <span
                      className="mr-2 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                    >
                      {entry.op}
                    </span>
                    <span className="break-all">{entry.path}</span>
                    {entry.value !== undefined && (
                      <span className="ml-2 text-[var(--prisme-ink-muted)]">
                        = {JSON.stringify(entry.value)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={`${t('a11y.clear')}: ${entry.op} ${entry.path || '/'}`}
                    onClick={() =>
                      setCustomPatches((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-rose-500/12 hover:text-rose-500 active:scale-[0.97]"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* 5. Live Core Logs (`log.watch`) & DNS Lab (`dns.query` + `dns.watch`) */}
      {subTab === 'logs' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-3.5 rounded-[var(--r-panel)] p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold tracking-tight">{t('logs.title')}</h2>
                <p className="text-xs text-[var(--prisme-ink-muted)]">{t('logs.sub')}</p>
              </div>
              <div className="flex items-center gap-2">
                <GlassPillButton
                  size="sm"
                  icon={logsPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  onClick={() => setLogsPaused((p) => !p)}
                >
                  {logsPaused ? t('logs.resume') : t('logs.pause')}
                </GlassPillButton>
                <GlassPillButton size="sm" onClick={() => setLogs([])}>
                  {t('logs.clear')}
                </GlassPillButton>
              </div>
            </div>

            <div className="w-fit max-w-full">
              {staticGlassLive ? (
                <GlassTabs<LogLevel>
                  aria-label={t('logs.levelLabel')}
                  size="sm"
                  highlightClassName={GLASS_TAB_HIGHLIGHT}
                  value={logLevel}
                  onValueChange={(v) => {
                    if (v) setLogLevel(v)
                  }}
                  options={[
                    { value: 'debug', label: 'Debug' },
                    { value: 'info', label: 'Info' },
                    { value: 'warning', label: 'Warn' },
                    { value: 'error', label: 'Error' },
                  ]}
                />
              ) : (
                <div
                  role="radiogroup"
                  aria-label={t('logs.levelLabel')}
                  className="relative isolate inline-flex items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
                >
                  {(
                    [
                      { value: 'debug' as LogLevel, label: 'Debug' },
                      { value: 'info' as LogLevel, label: 'Info' },
                      { value: 'warning' as LogLevel, label: 'Warn' },
                      { value: 'error' as LogLevel, label: 'Error' },
                    ] as const
                  ).map((opt) => {
                    const selected = logLevel === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setLogLevel(opt.value)}
                        className={`relative inline-flex h-7 cursor-pointer items-center justify-center rounded-full px-3 text-xs font-semibold whitespace-nowrap transition-[transform,color,background-color,box-shadow] duration-200 select-none active:scale-[0.97] ${
                          selected
                            ? `${GLASS_TAB_HIGHLIGHT} text-neutral-900 dark:text-white`
                            : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="bento-subpanel flex h-80 flex-col gap-1.5 overflow-y-auto rounded-[var(--r-tile)] p-3 font-mono text-[11px]">
              {logs.length === 0 ? (
                <p className="py-10 text-center text-[var(--prisme-ink-muted)]">{t('logs.empty')}</p>
              ) : (
                logs.map((entry, idx) => (
                  <div key={`${entry.time}-${idx}`} className="leading-relaxed break-words">
                    <span className="mr-1.5 opacity-55">
                      {new Date(entry.time).toLocaleTimeString()}
                    </span>
                    <span
                      className={`mr-1.5 rounded px-1 py-0.5 text-[10px] uppercase ${
                        entry.level === 'error'
                          ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                          : entry.level === 'warning'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-black/[0.06] dark:bg-white/[0.1]'
                      }`}
                    >
                      {entry.level}
                    </span>
                    <span>{entry.text}</span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <Globe className="size-4" style={{ color: accentHex }} />
                {t('dns.queryTitle')}
              </h2>
            </div>

            <div className="flex flex-col gap-3">
              <GlassField
                size="lg"
                className="w-full"
                placeholder={t('dns.domainPlaceholder')}
                value={dnsDomain}
                onValueChange={setDnsDomain}
                clearable
              />

              <div className="flex flex-wrap items-end gap-3">
                <div className="w-36">
                  <GlassPopoverSelect
                    label={t('dns.recordType')}
                    className="w-full"
                    glassLive={staticGlassLive}
                    value={dnsQtype}
                    onValueChange={(v) => {
                      if (v) setDnsQtype(v)
                    }}
                    options={[
                      { value: 'A', label: 'A (IPv4)' },
                      { value: 'AAAA', label: 'AAAA (IPv6)' },
                      { value: 'CNAME', label: 'CNAME' },
                      { value: 'HTTPS', label: 'HTTPS' },
                      { value: 'TXT', label: 'TXT' },
                    ]}
                  />
                </div>

                {glassLive ? (
                  <GlassActionButton
                    size="lg"
                    material="tinted"
                    resetAfter={1400}
                    disabled={!dnsDomain.trim() || controlsSuspended}
                    pendingLabel="…"
                    successLabel="OK"
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={async () => {
                      const res = await concordRpc.dnsQuery(dnsDomain.trim(), dnsQtype)
                      setDnsResult(res)
                    }}
                    onActionError={(err) => {
                      notifyError(t('errors.dnsQueryFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }}
                  >
                    {t('dns.resolve')}
                  </GlassActionButton>
                ) : (
                  <LiteLabActionButton
                    size="lg"
                    resetAfter={1400}
                    disabled={!dnsDomain.trim() || controlsSuspended}
                    pendingLabel="…"
                    successLabel="OK"
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={async () => {
                      const res = await concordRpc.dnsQuery(dnsDomain.trim(), dnsQtype)
                      setDnsResult(res)
                    }}
                    onActionError={(err) => {
                      notifyError(t('errors.dnsQueryFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      })
                    }}
                  >
                    {t('dns.resolve')}
                  </LiteLabActionButton>
                )}
              </div>
            </div>

            {dnsResult && (
              <div className="bento-subpanel flex flex-col gap-1.5 rounded-[var(--r-tile)] p-3 font-mono text-xs">
                <div className="flex justify-between text-[11px] text-[var(--prisme-ink-muted)]">
                  <span>RCODE: {dnsResult.rcode}</span>
                  <span>
                    {dnsResult.answers.length} {t('dns.answersUnit')}
                  </span>
                </div>
                {dnsResult.answers.map((ans, idx) => (
                  <p key={`${ans.data}-${idx}`} className="truncate">
                    {ans.name} → <strong>{ans.data}</strong> (TTL {ans.ttl}s)
                  </p>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2 border-t border-[var(--prisme-border)] pt-3">
              <h3 className="text-xs font-semibold text-[var(--prisme-ink-muted)]">
                {t('dns.streamTitle')}
              </h3>
              <div className="bento-subpanel flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-[var(--r-tile)] p-3 font-mono text-[11px]">
                {dnsEntries.length === 0 ? (
                  <p className="py-4 text-center text-[var(--prisme-ink-muted)]">
                    {t('dns.streamEmpty')}
                  </p>
                ) : (
                  dnsEntries.map((d, idx) => (
                    <div key={`${d.id ?? d.time}-${idx}`} className="flex items-center justify-between gap-2">
                      <span className="truncate">
                        <span className="mr-1.5 opacity-60">{d.type}</span>
                        {d.domain}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--prisme-ink-muted)]">
                        {d.answers[0] || d.rcode || '—'} · {d.delay}ms
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Connection Detail Sheet (`<GlassDialog>` with MODAL_OPTICS) */}
      <GlassDialog
        open={detailConnection !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedConnection(null)
        }}
      >
        <GlassDialogContent optics={MODAL_OPTICS} data-flow-detail-dialog="">
          <GlassDialogTitle>{t('network.flowDetailTitle')}</GlassDialogTitle>
          {detailConnection && (
            <>
              <GlassDialogDescription className="truncate font-mono text-xs">
                {detailConnection.host ||
                  detailConnection.sniffHost ||
                  detailConnection.destinationIp ||
                  'Unknown'}
                :{detailConnection.destinationPort}
              </GlassDialogDescription>

              <div className="flex min-h-0 flex-col gap-2 overflow-y-auto pr-0.5 text-xs">
                <div className="bento-subpanel flex items-center justify-between gap-2 rounded-[var(--r-tile)] px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                        style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                      >
                        {detailConnection.network}
                      </span>
                      <span className="truncate font-mono font-semibold">
                        {detailConnection.host ||
                          detailConnection.sniffHost ||
                          detailConnection.destinationIp ||
                          '—'}
                      </span>
                    </div>
                    {detailConnection.sniffHost &&
                      detailConnection.sniffHost !== detailConnection.host && (
                        <p className="mt-1 truncate font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                          SNI: {detailConnection.sniffHost}
                        </p>
                      )}
                  </div>
                  <GlassPillButton
                    size="sm"
                    data-flow-detail-copy-host=""
                    className="!min-h-[36px] shrink-0 !px-2.5"
                    icon={<Copy className="size-3.5" />}
                    onClick={() => void handleCopyFlowHost(detailConnection)}
                  >
                    {t('network.copyHost')}
                  </GlassPillButton>
                </div>

                <dl className="bento-subpanel grid grid-cols-1 gap-2 rounded-[var(--r-tile)] p-3">
                  <div className="flex items-start justify-between gap-3">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowSource')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono break-all">
                      {detailConnection.sourceIp}:{detailConnection.sourcePort}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowDestination')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono break-all">
                      {detailConnection.destinationIp || '—'}:{detailConnection.destinationPort}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowChain')}
                    </dt>
                    <dd className="min-w-0 text-right font-medium break-words">
                      {detailConnection.chains.join(' → ') || '—'}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowRule')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono break-all">
                      {detailConnection.rule}
                      {detailConnection.rulePayload ? ` (${detailConnection.rulePayload})` : ''}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowProcess')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono break-all">
                      {detailConnection.process || detailConnection.inboundType}
                      {detailConnection.uid != null ? ` · UID ${detailConnection.uid}` : ''}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('network.flowDnsMode')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono">
                      {detailConnection.dnsMode || '—'}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-3 border-t border-[var(--prisme-border)] pt-2">
                    <dt className="shrink-0 text-[var(--prisme-ink-muted)]">
                      {t('overview.download')} / {t('overview.upload')}
                    </dt>
                    <dd className="min-w-0 text-right font-mono tabular-nums">
                      ↓ {formatBytes(detailConnection.download)} · ↑{' '}
                      {formatBytes(detailConnection.upload)}
                    </dd>
                  </div>
                </dl>
              </div>

              <GlassDialogFooter>
                <GlassDialogClose>{t('a11y.close')}</GlassDialogClose>
                <GlassDialogClose
                  variant="destructive"
                  data-flow-detail-close-conn=""
                  onClick={() => {
                    const id = detailConnection.id
                    setSelectedConnection(null)
                    void handleCloseSingleConnection(id)
                  }}
                >
                  {t('a11y.closeConnection')}
                </GlassDialogClose>
              </GlassDialogFooter>
            </>
          )}
        </GlassDialogContent>
      </GlassDialog>
    </div>
  )
})
