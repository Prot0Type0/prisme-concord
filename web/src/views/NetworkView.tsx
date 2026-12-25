import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  AppWindow,
  ArrowDownUp,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Download,
  Eraser,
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
import { GlassSelect } from '@/components/liquid-glass/glass-select'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import { GlassField } from '@/components/GlassField'
import { GlassPillButton } from '@/components/GlassPillButton'
import { GlassPopoverSelect } from '@/components/GlassPopoverSelect'
import { TailscalePanel } from '@/components/TailscalePanel'
import { concordRpc } from '@/lib/concord-rpc'
import { formatBytes, formatDuration } from '@/lib/format'
import { GLASS_TAB_HIGHLIGHT, MODAL_OPTICS } from '@/lib/glass-optics'
import { useI18n, type MessageKey } from '@/lib/i18n'
import type { LocalLabSubTab } from '@/lib/local-companion'
import { notifyError, notifySuccess } from '@/lib/notify'
import type {
  ComposeOp,
  ComposePatchEntry,
  ComposeReport,
  ConnectionInfo,
  CoreStats,
  DnsQueryAnswer,
  DnsQueryResult,
  DnsWatchEntry,
  FindProcessMode,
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

type LabSubTab = LocalLabSubTab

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
type FlowsViewMode = 'list' | 'processes'
type DnsFilterMode = 'all' | 'cached' | 'upstream' | 'error'

interface DnsQuerySnapshot {
  domain: string
  qtype: string
  result: DnsQueryResult
  elapsedMs: number
  cached?: boolean
}

interface ProcessGroupSummary {
  key: string
  pkg: string | null
  rawProcess: string | null
  uid: number | null
  label: string
  count: number
  totalDownload: number
  totalUpload: number
  ids: number[]
  primaryChain: string
}

const LAB_SUBTAB_STORAGE_KEY = 'prisme-lab-subtab-v1'
const VALID_LAB_SUBTABS: ReadonlySet<string> = new Set<LabSubTab>([
  'connections',
  'dns',
  'rules',
  'logs',
  'modules',
  'compose',
  'tailscale',
])
const RULES_PAGE_SIZE = 60
const DNS_MAX_EVENTS = 100
const APP_LABEL_BATCH_LIMIT = 64
const SAFE_PACKAGE_NAME_RE = /^[a-zA-Z0-9._-]+$/
const IPV4_LITERAL_RE = /^\d+(?:\.\d+)+$/
const EMPTY_CONNECTIONS: ConnectionInfo[] = []
const EMPTY_RULES: RuleEntry[] = []

const DNS_QTYPES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'A', label: 'A (IPv4)' },
  { value: 'AAAA', label: 'AAAA (IPv6)' },
  { value: 'CNAME', label: 'CNAME' },
  { value: 'HTTPS', label: 'HTTPS' },
  { value: 'TXT', label: 'TXT' },
  { value: 'MX', label: 'MX' },
]

const DNS_RCODE_NAMES: Readonly<Record<number, string>> = {
  0: 'NOERROR',
  1: 'FORMERR',
  2: 'SERVFAIL',
  3: 'NXDOMAIN',
  4: 'NOTIMP',
  5: 'REFUSED',
}

const DNS_RTYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'A',
  2: 'NS',
  5: 'CNAME',
  6: 'SOA',
  12: 'PTR',
  15: 'MX',
  16: 'TXT',
  28: 'AAAA',
  33: 'SRV',
  64: 'SVCB',
  65: 'HTTPS',
}

function isAndroidPackageName(raw?: string | null): raw is string {
  if (!raw) return false
  const pkg = raw.trim()
  if (!pkg || pkg.length > 255 || !pkg.includes('.')) return false
  if (IPV4_LITERAL_RE.test(pkg) || !/[a-zA-Z]/.test(pkg)) return false
  return SAFE_PACKAGE_NAME_RE.test(pkg)
}

function formatDnsRcode(rcode: number | string | undefined): string {
  if (typeof rcode === 'number') {
    return DNS_RCODE_NAMES[rcode] ?? `RCODE ${rcode}`
  }
  const clean = rcode?.trim()
  if (!clean) return 'NOERROR'
  if (/^\d+$/.test(clean)) {
    const n = Number(clean)
    return DNS_RCODE_NAMES[n] ?? `RCODE ${n}`
  }
  return clean.toUpperCase()
}

function formatDnsRtype(rtype: number): string {
  return DNS_RTYPE_NAMES[rtype] ?? `TYPE${rtype}`
}

function isDnsEntryError(entry: DnsWatchEntry): boolean {
  if (entry.error && entry.error.trim().length > 0) return true
  const code = entry.rcode?.trim().toUpperCase()
  return Boolean(code && code !== 'NOERROR' && code !== '0')
}

function isDomainLikeAnswer(value: string): boolean {
  const clean = value.trim().replace(/\.$/, '')
  if (!clean || clean.includes(' ') || clean.includes(':')) return false
  if (IPV4_LITERAL_RE.test(clean)) return false
  return clean.includes('.') && /[a-zA-Z]/.test(clean)
}

function formatConnDuration(startMs: number, nowMs: number): string {
  if (!Number.isFinite(startMs) || startMs <= 0) return '—'
  const start = startMs < 1e11 ? startMs * 1000 : startMs
  return formatDuration(Math.max(0, (nowMs - start) / 1000))
}

function AppIcon({
  pkg,
  size = 28,
  className = '',
}: {
  pkg: string | null | undefined
  size?: number
  className?: string
}) {
  const [failedPkg, setFailedPkg] = useState<string | null>(null)
  const validPkg = isAndroidPackageName(pkg) ? pkg.trim() : null
  const iconGlyphClass = size >= 32 ? 'size-4.5' : 'size-3.5'

  if (!concordRpc.isNative || !validPkg || failedPkg === validPkg) {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className={`grid shrink-0 place-items-center rounded-lg border border-[var(--prisme-border)] bg-black/[0.04] text-[var(--prisme-ink-muted)] dark:bg-white/[0.07] ${className}`}
      >
        <AppWindow className={iconGlyphClass} />
      </span>
    )
  }

  return (
    <img
      src={`/app-icon/${encodeURIComponent(validPkg)}`}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      alt=""
      onError={() => setFailedPkg(validPkg)}
      className={`shrink-0 rounded-lg object-cover ${className}`}
    />
  )
}

function DnsRecordSection({
  title,
  records,
  onSelectDomain,
}: {
  title: string
  records: DnsQueryAnswer[]
  onSelectDomain: (domain: string) => void
}) {
  if (records.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5 border-t border-[var(--prisme-border)] pt-2">
      <div className="flex items-center justify-between text-[10px] font-semibold tracking-wide text-[var(--prisme-ink-muted)] uppercase">
        <span>{title}</span>
        <span className="font-mono tabular-nums">{records.length}</span>
      </div>
      {records.map((rec, idx) => {
        const cleanData = rec.data.trim().replace(/\.$/, '')
        const clickable = isDomainLikeAnswer(rec.data)
        return (
          <div
            key={`${rec.name}-${rec.rtype}-${rec.data}-${idx}`}
            className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 font-mono text-[11px]"
          >
            <span className="min-w-0 truncate text-[var(--prisme-ink-muted)]">
              <span className="mr-1.5 rounded bg-black/[0.06] px-1 py-0.5 text-[10px] font-semibold text-[var(--prisme-ink)] dark:bg-white/[0.1]">
                {formatDnsRtype(rec.rtype)}
              </span>
              {rec.name}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              {clickable ? (
                <button
                  type="button"
                  onClick={() => onSelectDomain(cleanData)}
                  className="max-w-[200px] cursor-pointer truncate font-semibold text-[var(--prisme-accent-ink)] hover:underline"
                >
                  {rec.data}
                </button>
              ) : (
                <strong className="max-w-[200px] truncate">{rec.data}</strong>
              )}
              <span className="shrink-0 text-[10px] tabular-nums text-[var(--prisme-ink-subtle)]">
                TTL {rec.ttl}s
              </span>
            </span>
          </div>
        )
      })}
    </div>
  )
}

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

/** Strips trailing "& DNS" suffix from the combined logs label now that DNS has its own tab. */
function stripLogsDnsSuffix(label: string): string {
  return label.replace(/\s*(?:[&＆・]\s*|与\s*)DNS\s*$/i, '').trim()
}

/** Strips leading "Concord config.compose · " debug prefix from the compose subtitle. */
function stripComposeRpcPrefix(label: string): string {
  return label.replace(/^Concord\s+config\.compose\s*[·・]\s*/i, '').trim()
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
  const [flowsViewMode, setFlowsViewMode] = useState<FlowsViewMode>('list')
  const [connSort, setConnSort] = useState<ConnSortMode>('newest')
  const [selectedConnection, setSelectedConnection] = useState<ConnectionInfo | null>(null)
  const [connQuery, setConnQuery] = useState('')
  const [connProto, setConnProto] = useState<string>('all')
  const [appLabels, setAppLabels] = useState<Record<string, string>>({})
  const [findProcessMode, setFindProcessMode] = useState<FindProcessMode | null>(null)
  const [enablingFindProcess, setEnablingFindProcess] = useState(false)
  const [closingGroupKey, setClosingGroupKey] = useState<string | null>(null)
  const [copiedPkg, setCopiedPkg] = useState(false)
  const [detailNowMs, setDetailNowMs] = useState<number>(() => Date.now())
  const requestedPkgsRef = useRef<Set<string>>(new Set())
  const copiedPkgTimerRef = useRef<number | null>(null)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (copiedPkgTimerRef.current !== null) {
        window.clearTimeout(copiedPkgTimerRef.current)
        copiedPkgTimerRef.current = null
      }
    }
  }, [])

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

  // Inspect `findProcessMode` on entering Connections (and when settings/VPN state changes)
  // so users can enable persistent process attribution in 1 tap.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'connections') return
    let cancelled = false
    void concordRpc
      .getGeneralState()
      .then((gen) => {
        if (!cancelled && isMountedRef.current) {
          setFindProcessMode(gen.findProcessMode)
        }
      })
      .catch(() => {
        if (!cancelled && isMountedRef.current) {
          setFindProcessMode(vpnSettings.findProcessMode)
        }
      })
    return () => {
      cancelled = true
    }
  }, [controlsSuspended, subTab, vpnSettings.findProcessMode, vpnState])

  // Batch-resolve unseen Android package labels for live connections (capped at 64 per call).
  useEffect(() => {
    if (controlsSuspended || subTab !== 'connections' || connections.length === 0) return
    const unseen: string[] = []
    for (const conn of connections) {
      if (!isAndroidPackageName(conn.process)) continue
      const pkg = conn.process.trim()
      if (requestedPkgsRef.current.has(pkg)) continue
      requestedPkgsRef.current.add(pkg)
      unseen.push(pkg)
      if (unseen.length >= APP_LABEL_BATCH_LIMIT) break
    }
    if (unseen.length === 0) return
    void concordRpc
      .resolveAppLabels(unseen)
      .then((resolved) => {
        if (!isMountedRef.current) return
        const entries = Object.entries(resolved).filter(
          ([, label]) => typeof label === 'string' && label.trim().length > 0
        )
        if (entries.length === 0) return
        setAppLabels((prev) => {
          let changed = false
          const next = { ...prev }
          for (const [pkg, label] of entries) {
            if (next[pkg] !== label) {
              next[pkg] = label
              changed = true
            }
          }
          return changed ? next : prev
        })
      })
      .catch(() => {})
  }, [controlsSuspended, subTab, connections])

  // Tick connection duration only while the flow detail dialog is open and visible.
  useEffect(() => {
    if (controlsSuspended || !detailConnection) {
      setCopiedPkg(false)
      if (copiedPkgTimerRef.current !== null) {
        window.clearTimeout(copiedPkgTimerRef.current)
        copiedPkgTimerRef.current = null
      }
      return
    }
    setDetailNowMs(Date.now())
    const timer = window.setInterval(() => {
      setDetailNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [controlsSuspended, detailConnection?.id])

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

  // Logs state (isolated from DNS)
  const [logLevel, setLogLevel] = useState<LogLevel>('info')
  const [logsPaused, setLogsPaused] = useState(false)
  const [logs, setLogs] = useState<LogEntry[]>([])

  // Dedicated DNS Inspector state
  const [dnsEntries, setDnsEntries] = useState<DnsWatchEntry[]>([])
  const [dnsPaused, setDnsPaused] = useState(false)
  const [dnsQuery, setDnsQuery] = useState('')
  const [dnsFilter, setDnsFilter] = useState<DnsFilterMode>('all')
  const [dnsDomain, setDnsDomain] = useState('example.com')
  const [dnsQtype, setDnsQtype] = useState('A')
  const [dnsResult, setDnsResult] = useState<DnsQuerySnapshot | null>(null)
  const [dnsQueryLoading, setDnsQueryLoading] = useState(false)
  const [dnsMaintBusy, setDnsMaintBusy] = useState<'cache' | 'fakeip' | null>(null)
  const dnsQuerySeqRef = useRef(0)
  const onRefreshStatsRef = useRef(onRefreshStats)
  onRefreshStatsRef.current = onRefreshStats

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

  // Clear buffered DNS events and stale query state whenever leaving the DNS sub-tab or backgrounding.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'dns') {
      setDnsEntries([])
      setDnsPaused(false)
      setDnsResult(null)
      dnsQuerySeqRef.current += 1
      setDnsQueryLoading(false)
      return
    }
    onRefreshStatsRef.current()
  }, [controlsSuspended, subTab])

  // Subscribe to DNS watch ONLY while visible on the DNS sub-tab and unpaused.
  // Supports both sync and Promise-returning unsubscribe functions safely.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'dns' || dnsPaused) return
    let disposed = false
    let unwatchFn: (() => void) | null = null

    const handleBatch = (batch: DnsWatchEntry[]) => {
      if (disposed || batch.length === 0) return
      setDnsEntries((prev) => [...[...batch].reverse(), ...prev].slice(0, DNS_MAX_EVENTS))
    }

    const maybeUnsub: unknown = concordRpc.subscribeDns(handleBatch)
    if (typeof maybeUnsub === 'function') {
      unwatchFn = maybeUnsub as () => void
    } else if (
      maybeUnsub &&
      typeof (maybeUnsub as PromiseLike<unknown>).then === 'function'
    ) {
      void (maybeUnsub as Promise<unknown>).then(
        (resolved) => {
          if (typeof resolved === 'function') {
            if (disposed) {
              ;(resolved as () => void)()
            } else {
              unwatchFn = resolved as () => void
            }
          }
        },
        () => {}
      )
    }

    return () => {
      disposed = true
      const fn = unwatchFn
      unwatchFn = null
      fn?.()
    }
  }, [controlsSuspended, subTab, dnsPaused])

  // Subscribe to log.watch ONLY while visible and Logs sub-tab is active.
  useEffect(() => {
    if (controlsSuspended || subTab !== 'logs' || logsPaused) return
    const unsubLogs = concordRpc.subscribeLogs(logLevel, (batch) => {
      setLogs((prev) => [...[...batch].reverse(), ...prev].slice(0, 120))
    })
    return () => {
      unsubLogs()
    }
  }, [controlsSuspended, subTab, logLevel, logsPaused])

  const filteredConnections = useMemo(() => {
    const q = connQuery.trim().toLowerCase()
    const filtered = connections.filter((c) => {
      if (connProto !== 'all' && c.network !== connProto) return false
      if (!q) return true
      const pkg = isAndroidPackageName(c.process) ? c.process.trim() : null
      const resolvedLabel = pkg ? appLabels[pkg] : undefined
      const uidMatch = q.startsWith('uid:')
        ? c.uid != null && `uid:${c.uid}` === q
        : c.uid != null && String(c.uid) === q
      return (
        (c.host?.toLowerCase().includes(q) ?? false) ||
        (c.sniffHost?.toLowerCase().includes(q) ?? false) ||
        (c.process?.toLowerCase().includes(q) ?? false) ||
        (resolvedLabel?.toLowerCase().includes(q) ?? false) ||
        uidMatch ||
        c.chains.some((ch) => ch.toLowerCase().includes(q)) ||
        c.rule.toLowerCase().includes(q)
      )
    })
    if (connSort === 'traffic') {
      return [...filtered].sort((a, b) => b.upload + b.download - (a.upload + a.download))
    }
    return [...filtered].sort((a, b) => b.start - a.start)
  }, [connections, connQuery, connProto, connSort, appLabels])

  const processGroups = useMemo<ProcessGroupSummary[]>(() => {
    const map = new Map<
      string,
      {
        key: string
        pkg: string | null
        rawProcess: string | null
        uid: number | null
        label: string
        count: number
        totalDownload: number
        totalUpload: number
        ids: number[]
        chainCounts: Map<string, number>
      }
    >()

    for (const c of filteredConnections) {
      const rawProcess = c.process?.trim() || null
      const key = rawProcess || (c.uid != null ? `uid:${c.uid}` : 'system')
      const pkg = isAndroidPackageName(rawProcess) ? rawProcess : null
      let group = map.get(key)
      if (!group) {
        const label =
          (pkg && appLabels[pkg]) ||
          rawProcess ||
          (c.uid != null ? `UID ${c.uid}` : 'System')
        group = {
          key,
          pkg,
          rawProcess,
          uid: c.uid ?? null,
          label,
          count: 0,
          totalDownload: 0,
          totalUpload: 0,
          ids: [],
          chainCounts: new Map(),
        }
        map.set(key, group)
      } else if (group.uid == null && c.uid != null) {
        group.uid = c.uid
      }
      group.count += 1
      group.totalDownload += c.download
      group.totalUpload += c.upload
      group.ids.push(c.id)
      const chainLabel = c.chains[0] || c.chains[c.chains.length - 1] || '—'
      group.chainCounts.set(chainLabel, (group.chainCounts.get(chainLabel) ?? 0) + 1)
    }

    const out: ProcessGroupSummary[] = []
    for (const g of map.values()) {
      let primaryChain = '—'
      let maxCount = -1
      for (const [chain, cnt] of g.chainCounts) {
        if (cnt > maxCount) {
          maxCount = cnt
          primaryChain = chain
        }
      }
      out.push({
        key: g.key,
        pkg: g.pkg,
        rawProcess: g.rawProcess,
        uid: g.uid,
        label: g.label,
        count: g.count,
        totalDownload: g.totalDownload,
        totalUpload: g.totalUpload,
        ids: g.ids,
        primaryChain,
      })
    }

    return out.sort((a, b) => {
      const diff = b.totalDownload + b.totalUpload - (a.totalDownload + a.totalUpload)
      if (diff !== 0) return diff
      if (b.count !== a.count) return b.count - a.count
      return a.label.localeCompare(b.label)
    })
  }, [filteredConnections, appLabels])

  const filteredDnsEntries = useMemo(() => {
    const q = dnsQuery.trim().toLowerCase()
    return dnsEntries.filter((entry) => {
      if (dnsFilter === 'cached' && !entry.cached) return false
      if (dnsFilter === 'upstream' && entry.cached) return false
      if (dnsFilter === 'error' && !isDnsEntryError(entry)) return false
      if (!q) return true
      return (
        entry.domain.toLowerCase().includes(q) ||
        (entry.upstream?.toLowerCase().includes(q) ?? false) ||
        (entry.rcode?.toLowerCase().includes(q) ?? false) ||
        (entry.error?.toLowerCase().includes(q) ?? false) ||
        entry.answers.some((ans) => ans.toLowerCase().includes(q))
      )
    })
  }, [dnsEntries, dnsQuery, dnsFilter])

  const dnsCacheEntries = stats?.dns?.cacheEntries ?? stats?.dns?.mainCache?.used ?? 0
  const dnsHijackedQueries = stats?.tun?.dnsHijacked ?? 0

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

  const handleCloseProcessConnections = async (groupKey: string, ids: number[]) => {
    if (ids.length === 0 || closingGroupKey !== null) return
    setClosingGroupKey(groupKey)
    try {
      await concordRpc.closeConnections(ids, false)
      const closedSet = new Set(ids)
      if (isMountedRef.current) {
        setLiveConnections((prev) => (prev ? prev.filter((c) => !closedSet.has(c.id)) : prev))
        setSelectedConnection((prev) => (prev && closedSet.has(prev.id) ? null : prev))
      }
    } catch (err) {
      if (isMountedRef.current) {
        notifyError(t('errors.connectionCloseFailed'), {
          description: err instanceof Error ? err.message : String(err),
        })
      }
    } finally {
      if (isMountedRef.current) {
        setClosingGroupKey(null)
      }
    }
  }

  const handleEnableFindProcess = async () => {
    if (enablingFindProcess) return
    setEnablingFindProcess(true)
    try {
      const result = await onUpdateVpnSettings({ findProcessMode: 'always' })
      if (result === false) return
      const fresh = await concordRpc.getGeneralState().catch(() => null)
      if (isMountedRef.current) {
        setFindProcessMode(fresh?.findProcessMode ?? 'always')
      }
    } catch (err) {
      if (isMountedRef.current) {
        notifyError(t('errors.settingsUpdateFailed'), {
          description: err instanceof Error ? err.message : String(err),
        })
      }
    } finally {
      if (isMountedRef.current) {
        setEnablingFindProcess(false)
      }
    }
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

  const handleCopyFlowPackage = async (pkg: string) => {
    if (!pkg) return
    const ok = await copyTextToClipboard(pkg)
    if (!isMountedRef.current) return
    if (ok) {
      setCopiedPkg(true)
      if (copiedPkgTimerRef.current !== null) {
        window.clearTimeout(copiedPkgTimerRef.current)
      }
      copiedPkgTimerRef.current = window.setTimeout(() => {
        copiedPkgTimerRef.current = null
        if (isMountedRef.current) setCopiedPkg(false)
      }, 1600)
      notifySuccess(t('flows.pkgCopied'))
    } else {
      notifyError(t('errors.clipboardUnavailable'))
    }
  }

  const executeDnsQuery = async (rawDomain: string, qtype: string) => {
    const domain = rawDomain.trim()
    if (!domain || controlsSuspended) return
    const seq = ++dnsQuerySeqRef.current
    setDnsQueryLoading(true)
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    try {
      const res = await concordRpc.dnsQuery(domain, qtype)
      if (!isMountedRef.current || seq !== dnsQuerySeqRef.current) return
      const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const cachedFlag =
        'cached' in res && typeof (res as { cached?: unknown }).cached === 'boolean'
          ? Boolean((res as { cached?: boolean }).cached)
          : undefined
      setDnsResult({
        domain,
        qtype,
        result: res,
        elapsedMs: Math.max(0, Math.round(endedAt - startedAt)),
        cached: cachedFlag,
      })
    } catch (err) {
      if (!isMountedRef.current || seq !== dnsQuerySeqRef.current) return
      notifyError(t('errors.dnsQueryFailed'), {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      if (isMountedRef.current && seq === dnsQuerySeqRef.current) {
        setDnsQueryLoading(false)
      }
    }
  }

  const handleQueryDnsFromFlow = (conn: ConnectionInfo) => {
    const target = (conn.host || conn.sniffHost || '').trim()
    if (!target) return
    setSelectedConnection(null)
    handleSelectSubTab('dns')
    setDnsDomain(target)
    void executeDnsQuery(target, dnsQtype)
  }

  const handleClearDnsCache = async () => {
    if (dnsMaintBusy !== null) return
    setDnsMaintBusy('cache')
    try {
      await concordRpc.dnsClearCache()
      if (isMountedRef.current) {
        notifySuccess(t('toast.dnsCleared'))
        onRefreshStatsRef.current()
      }
    } catch (err) {
      if (isMountedRef.current) {
        notifyError(t('errors.dnsClearFailed'), {
          description: err instanceof Error ? err.message : String(err),
        })
      }
    } finally {
      if (isMountedRef.current) {
        setDnsMaintBusy(null)
      }
    }
  }

  const handleFlushFakeIp = async () => {
    if (dnsMaintBusy !== null) return
    setDnsMaintBusy('fakeip')
    try {
      await concordRpc.dnsFlushFakeIp()
      if (isMountedRef.current) {
        notifySuccess(t('toast.fakeIpFlushed'))
        onRefreshStatsRef.current()
      }
    } catch (err) {
      if (isMountedRef.current) {
        notifyError(t('errors.fakeIpFlushFailed'), {
          description: err instanceof Error ? err.message : String(err),
        })
      }
    } finally {
      if (isMountedRef.current) {
        setDnsMaintBusy(null)
      }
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

  const logsTabLabel = stripLogsDnsSuffix(t('lab.tab.logs'))

  const subTabItems: Array<{ id: LabSubTab; label: string }> = [
    {
      id: 'connections',
      label:
        flowsBadgeCount > 0
          ? `${t('lab.tab.flows')} (${flowsBadgeCount})`
          : t('lab.tab.flows'),
    },
    {
      id: 'dns',
      label:
        dnsEntries.length > 0
          ? `${t('lab.tab.dns')} (${dnsEntries.length})`
          : t('lab.tab.dns'),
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
      label: logs.length > 0 ? `${logsTabLabel} (${logs.length})` : logsTabLabel,
    },
    { id: 'modules', label: t('lab.tab.modules') },
    { id: 'compose', label: t('lab.tab.compose') },
    { id: 'tailscale', label: t('lab.tab.tailscale') },
  ]

  const detailPkg = detailConnection && isAndroidPackageName(detailConnection.process)
    ? detailConnection.process.trim()
    : null
  const detailRawProcess = detailConnection?.process?.trim() || null
  const detailAppLabel = detailPkg ? appLabels[detailPkg] : undefined
  const detailDnsTarget = (detailConnection?.host || detailConnection?.sniffHost || '').trim()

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
              {staticGlassLive ? (
                <GlassSelect
                  label={t('flows.transport')}
                  className="!w-full"
                  value={connProto}
                  onValueChange={(v) => setConnProto(v ?? 'all')}
                  options={[
                    { value: 'all', label: t('flows.protoAll') },
                    { value: 'tcp', label: t('flows.protoTcp') },
                    { value: 'udp', label: t('flows.protoUdp') },
                  ]}
                />
              ) : (
                <GlassPopoverSelect
                  label={t('flows.transport')}
                  className="w-full"
                  glassLive={false}
                  value={connProto}
                  onValueChange={(v) => setConnProto(v ?? 'all')}
                  options={[
                    { value: 'all', label: t('flows.protoAll') },
                    { value: 'tcp', label: t('flows.protoTcp') },
                    { value: 'udp', label: t('flows.protoUdp') },
                  ]}
                />
              )}
            </div>
          </div>

          {findProcessMode === 'off' && (
            <div className="flex flex-wrap items-center gap-2">
              <GlassPillButton
                size="sm"
                data-enable-find-process=""
                tone="warning"
                disabled={enablingFindProcess}
                icon={
                  enablingFindProcess ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Cpu className="size-3.5" />
                  )
                }
                onClick={() => void handleEnableFindProcess()}
              >
                {t('flows.enableProcessHint')}
              </GlassPillButton>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label={t('flows.viewFlows')} className="inline-flex items-center gap-1.5">
                <GlassPillButton
                  size="sm"
                  data-flows-view-mode="list"
                  aria-pressed={flowsViewMode === 'list'}
                  tone={flowsViewMode === 'list' ? 'accent' : 'default'}
                  accentHex={accentHex}
                  onClick={() => setFlowsViewMode('list')}
                >
                  {t('flows.viewFlows')}
                </GlassPillButton>
                <GlassPillButton
                  size="sm"
                  data-flows-view-mode="processes"
                  aria-pressed={flowsViewMode === 'processes'}
                  tone={flowsViewMode === 'processes' ? 'accent' : 'default'}
                  accentHex={accentHex}
                  onClick={() => setFlowsViewMode('processes')}
                >
                  {t('flows.viewProcesses')}
                </GlassPillButton>
              </div>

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

              {flowsViewMode === 'list' && (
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
              )}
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

          {flowsViewMode === 'processes' ? (
            processGroups.length === 0 ? (
              <div className="bento-subpanel rounded-[var(--r-tile)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
                {t('flows.empty')}
              </div>
            ) : (
              <div
                data-flows-process-grid=""
                className="grid grid-cols-1 gap-2.5 min-[720px]:grid-cols-2"
              >
                {processGroups.map((group) => {
                  const showRawSub = Boolean(group.rawProcess && group.rawProcess !== group.label)
                  const isClosing = closingGroupKey === group.key
                  return (
                    <div
                      key={group.key}
                      data-process-group={group.key}
                      className="bento-subpanel flex flex-col gap-3 rounded-[var(--r-tile)] p-3.5 transition-colors hover:border-[var(--prisme-border-strong)]"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <AppIcon pkg={group.pkg} size={28} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">{group.label}</p>
                            {(showRawSub || group.uid != null) && (
                              <p className="truncate font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                                {showRawSub ? group.rawProcess : ''}
                                {showRawSub && group.uid != null ? ' · ' : ''}
                                {group.uid != null ? `UID ${group.uid}` : ''}
                              </p>
                            )}
                          </div>
                        </div>
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                          style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                        >
                          {group.count} {t('flows.processCountUnit')}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--prisme-border)] pt-2 text-[11px]">
                        <span className="max-w-[55%] truncate rounded-md bg-black/[0.05] px-1.5 py-0.5 font-medium text-[var(--prisme-ink)] dark:bg-white/[0.08]">
                          {group.primaryChain}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-[var(--prisme-ink-muted)]">
                          ↓ {formatBytes(group.totalDownload)} · ↑ {formatBytes(group.totalUpload)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <GlassPillButton
                          size="sm"
                          data-inspect-process={group.key}
                          className="!min-h-[38px]"
                          icon={<ListFilter className="size-3.5" />}
                          onClick={() => {
                            setConnQuery(
                              group.rawProcess || (group.uid != null ? `uid:${group.uid}` : '')
                            )
                            setFlowsViewMode('list')
                          }}
                        >
                          {t('flows.inspectProcess')}
                        </GlassPillButton>
                        <GlassPillButton
                          size="sm"
                          data-close-process={group.key}
                          className="!min-h-[38px] text-rose-600 dark:text-rose-300"
                          disabled={isClosing || closingGroupKey !== null}
                          icon={
                            isClosing ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <X className="size-3.5" />
                            )
                          }
                          onClick={() => void handleCloseProcessConnections(group.key, group.ids)}
                        >
                          {t('flows.closeProcess')}
                        </GlassPillButton>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          ) : filteredConnections.length === 0 ? (
            <div className="bento-subpanel rounded-[var(--r-tile)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
              {t('flows.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 min-[720px]:grid-cols-2">
              {filteredConnections.map((conn) => {
                const displayHost = conn.host || conn.sniffHost || conn.destinationIp || 'Unknown'
                const pkg = isAndroidPackageName(conn.process) ? conn.process.trim() : null
                const appLabel = pkg ? appLabels[pkg] : undefined
                const procLabel = appLabel || conn.process || conn.inboundType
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
                        <div className="flex min-w-0 items-center gap-2.5">
                          <AppIcon pkg={pkg} size={28} />
                          <div className="min-w-0 flex-1">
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
                              {procLabel} · {conn.rule}
                              {conn.rulePayload ? `(${conn.rulePayload})` : ''}
                            </p>
                          </div>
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

      {/* 1b. Dedicated Live DNS Inspector & Query Tool */}
      {subTab === 'dns' && (
        <div className="flex flex-col gap-4">
          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="bento-subpanel inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs">
                  <span className="text-[var(--prisme-ink-muted)]">{t('dns.cacheLabel')}</span>
                  <span
                    data-dns-cache-count=""
                    className="font-mono font-semibold tabular-nums"
                    style={{ color: accentHex }}
                  >
                    {dnsCacheEntries}
                  </span>
                </div>
                <div className="bento-subpanel inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs">
                  <span className="text-[var(--prisme-ink-muted)]">{t('dns.hijackedLabel')}</span>
                  <span
                    data-dns-hijacked-count=""
                    className="font-mono font-semibold tabular-nums text-[var(--prisme-ink)]"
                  >
                    {dnsHijackedQueries}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GlassPillButton
                  size="sm"
                  data-dns-pause-toggle=""
                  aria-pressed={dnsPaused}
                  tone={dnsPaused ? 'accent' : 'default'}
                  accentHex={accentHex}
                  icon={dnsPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  onClick={() => setDnsPaused((p) => !p)}
                >
                  {dnsPaused ? t('logs.resume') : t('logs.pause')}
                </GlassPillButton>
                <GlassPillButton
                  size="sm"
                  data-dns-clear-list=""
                  disabled={dnsEntries.length === 0}
                  onClick={() => setDnsEntries([])}
                >
                  {t('logs.clear')}
                </GlassPillButton>
                <GlassPillButton
                  size="sm"
                  data-dns-clear-cache=""
                  disabled={dnsMaintBusy !== null || controlsSuspended}
                  icon={
                    dnsMaintBusy === 'cache' ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Eraser className="size-3.5" />
                    )
                  }
                  onClick={() => void handleClearDnsCache()}
                >
                  {t('settings.vpn.clearDns')}
                </GlassPillButton>
                <GlassPillButton
                  size="sm"
                  data-dns-flush-fakeip=""
                  disabled={dnsMaintBusy !== null || controlsSuspended}
                  icon={
                    dnsMaintBusy === 'fakeip' ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="size-3.5" />
                    )
                  }
                  onClick={() => void handleFlushFakeIp()}
                >
                  {t('settings.vpn.flushFakeIp')}
                </GlassPillButton>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-4 min-[920px]:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)]">
            <section className="bento-panel flex flex-col gap-3.5 rounded-[var(--r-panel)] p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                  <Globe className="size-4 shrink-0" style={{ color: accentHex }} />
                  <span>{stripRpcSuffix(t('dns.streamTitle'))}</span>
                </h2>
                <span className="font-mono text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
                  {filteredDnsEntries.length} / {dnsEntries.length}
                </span>
              </div>

              <div className="flex flex-col gap-2.5">
                <GlassField
                  size="md"
                  className="w-full"
                  placeholder={t('dns.searchPlaceholder')}
                  start={<Search className="size-3.5 opacity-60" />}
                  value={dnsQuery}
                  onValueChange={setDnsQuery}
                  clearable
                />

                <div
                  role="group"
                  aria-label={t('dns.filterAll')}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {(
                    [
                      { id: 'all' as DnsFilterMode, label: t('dns.filterAll') },
                      { id: 'cached' as DnsFilterMode, label: t('dns.filterCached') },
                      { id: 'upstream' as DnsFilterMode, label: t('dns.filterUpstream') },
                      { id: 'error' as DnsFilterMode, label: t('dns.filterError') },
                    ] as const
                  ).map((pill) => {
                    const active = dnsFilter === pill.id
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        data-dns-filter={pill.id}
                        aria-pressed={active}
                        onClick={() => setDnsFilter(pill.id)}
                        className="prisme-chip !min-h-[36px] !px-3 text-xs"
                      >
                        {pill.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div
                data-dns-feed=""
                className="flex max-h-[520px] flex-col gap-2 overflow-y-auto pr-0.5"
              >
                {filteredDnsEntries.length === 0 ? (
                  <div className="bento-subpanel rounded-[var(--r-tile)] p-8 text-center text-sm text-[var(--prisme-ink-muted)]">
                    {t('dns.streamEmpty')}
                  </div>
                ) : (
                  filteredDnsEntries.map((entry, idx) => {
                    const hasError = isDnsEntryError(entry)
                    const rcodeLabel = formatDnsRcode(entry.rcode)
                    return (
                      <div
                        key={`${entry.id ?? entry.time}-${idx}`}
                        data-dns-entry=""
                        className="bento-subpanel flex flex-col gap-1.5 rounded-[var(--r-tile)] px-3 py-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setDnsDomain(entry.domain)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left hover:opacity-80"
                          >
                            <span
                              className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                            >
                              {entry.type}
                            </span>
                            <span className="truncate font-mono font-semibold text-[var(--prisme-ink)]">
                              {entry.domain}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                hasError
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              }`}
                            >
                              {rcodeLabel}
                            </span>
                            {entry.cached ? (
                              <span className="rounded bg-sky-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                                {t('dns.cachedBadge')}
                              </span>
                            ) : (
                              <span className="font-mono text-[10px] tabular-nums text-[var(--prisme-ink-muted)]">
                                {entry.delay} ms
                              </span>
                            )}
                          </div>
                        </div>

                        {(entry.upstream || entry.error || entry.answers.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {entry.answers.map((ans, ansIdx) => {
                              const cleanAns = ans.trim().replace(/\.$/, '')
                              const clickable = isDomainLikeAnswer(ans)
                              return clickable ? (
                                <button
                                  key={`${ans}-${ansIdx}`}
                                  type="button"
                                  onClick={() => setDnsDomain(cleanAns)}
                                  className="max-w-full cursor-pointer truncate rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-[var(--prisme-accent-ink)] hover:underline dark:bg-white/[0.08]"
                                >
                                  {ans}
                                </button>
                              ) : (
                                <span
                                  key={`${ans}-${ansIdx}`}
                                  className="max-w-full truncate rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-[var(--prisme-ink)] dark:bg-white/[0.08]"
                                >
                                  {ans}
                                </span>
                              )
                            })}
                            {entry.upstream && (
                              <span className="truncate font-mono text-[10px] text-[var(--prisme-ink-subtle)]">
                                {entry.upstream}
                              </span>
                            )}
                            {entry.error && (
                              <span className="truncate font-mono text-[10px] text-rose-600 dark:text-rose-300">
                                {entry.error}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </section>

            <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <Search className="size-4 shrink-0" style={{ color: accentHex }} />
                <span>{stripRpcSuffix(t('dns.queryTitle'))}</span>
              </h2>

              <form
                data-dns-query-form=""
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  void executeDnsQuery(dnsDomain, dnsQtype)
                }}
              >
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
                    {staticGlassLive ? (
                      <GlassSelect
                        label={t('dns.recordType')}
                        className="!w-full"
                        value={dnsQtype}
                        onValueChange={(v) => {
                          if (v) setDnsQtype(v)
                        }}
                        options={[...DNS_QTYPES]}
                      />
                    ) : (
                      <GlassPopoverSelect
                        label={t('dns.recordType')}
                        className="w-full"
                        glassLive={false}
                        value={dnsQtype}
                        onValueChange={(v) => {
                          if (v) setDnsQtype(v)
                        }}
                        options={[...DNS_QTYPES]}
                      />
                    )}
                  </div>

                  <GlassPillButton
                    type="submit"
                    size="lg"
                    tone="accent"
                    accentHex={accentHex}
                    disabled={!dnsDomain.trim() || controlsSuspended || dnsQueryLoading}
                    icon={
                      dnsQueryLoading ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Globe className="size-4" />
                      )
                    }
                  >
                    {t('dns.resolve')}
                  </GlassPillButton>
                </div>
              </form>

              {dnsResult && (
                <div
                  data-dns-query-result=""
                  className="bento-subpanel flex flex-col gap-2 rounded-[var(--r-tile)] p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                        style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                      >
                        {dnsResult.qtype}
                      </span>
                      <span className="truncate font-mono font-semibold">{dnsResult.domain}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold uppercase ${
                          dnsResult.result.rcode === 0
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {formatDnsRcode(dnsResult.result.rcode)}
                      </span>
                      {dnsResult.cached && (
                        <span className="rounded bg-sky-500/12 px-1.5 py-0.5 font-semibold text-sky-700 dark:text-sky-300">
                          {t('dns.cachedBadge')}
                        </span>
                      )}
                      <span className="tabular-nums text-[var(--prisme-ink-muted)]">
                        {dnsResult.elapsedMs} ms
                      </span>
                    </div>
                  </div>

                  {dnsResult.result.answers.length === 0 ? (
                    <p className="border-t border-[var(--prisme-border)] pt-2 font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                      0 {t('dns.answersUnit')}
                    </p>
                  ) : (
                    <DnsRecordSection
                      title={`${dnsResult.result.answers.length} ${t('dns.answersUnit')}`}
                      records={dnsResult.result.answers}
                      onSelectDomain={setDnsDomain}
                    />
                  )}

                  <DnsRecordSection
                    title={t('dns.authorities')}
                    records={dnsResult.result.authorities}
                    onSelectDomain={setDnsDomain}
                  />

                  <DnsRecordSection
                    title={t('dns.additionals')}
                    records={dnsResult.result.additionals}
                    onSelectDomain={setDnsDomain}
                  />
                </div>
              )}
            </section>
          </div>
        </div>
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
                {stripComposeRpcPrefix(t('compose.sub'))}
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

      {/* 5. Live Core Logs */}
      {subTab === 'logs' && (
        <section className="bento-panel flex flex-col gap-3.5 rounded-[var(--r-panel)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold tracking-tight">{t('logs.title')}</h2>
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

          <div className="bento-subpanel flex h-[420px] flex-col gap-1.5 overflow-y-auto rounded-[var(--r-tile)] p-3 font-mono text-[11px] min-[720px]:h-[480px]">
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
                <div className="bento-subpanel flex items-center justify-between gap-2.5 rounded-[var(--r-tile)] px-3 py-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <AppIcon pkg={detailPkg} size={36} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">
                        {detailAppLabel || detailRawProcess || detailConnection.inboundType}
                      </p>
                      {(detailRawProcess || detailConnection.uid != null) && (
                        <p className="truncate font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                          {detailRawProcess || ''}
                          {detailRawProcess && detailConnection.uid != null ? ' · ' : ''}
                          {detailConnection.uid != null ? `UID ${detailConnection.uid}` : ''}
                        </p>
                      )}
                    </div>
                  </div>
                  {detailRawProcess && (
                    <GlassPillButton
                      size="sm"
                      data-copy-flow-pkg=""
                      className="!min-h-[36px] shrink-0 !px-2.5"
                      icon={
                        copiedPkg ? (
                          <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="size-3.5" />
                        )
                      }
                      onClick={() => void handleCopyFlowPackage(detailRawProcess)}
                    >
                      {copiedPkg ? t('flows.pkgCopied') : t('flows.copyPackage')}
                    </GlassPillButton>
                  )}
                </div>

                <div className="bento-subpanel flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                        style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                      >
                        {detailConnection.network}
                      </span>
                      <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]">
                        {detailConnection.inboundType}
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
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {detailDnsTarget && (
                      <GlassPillButton
                        size="sm"
                        data-flow-query-dns=""
                        tone="accent"
                        accentHex={accentHex}
                        className="!min-h-[36px] !px-2.5"
                        icon={<Globe className="size-3.5" />}
                        onClick={() => handleQueryDnsFromFlow(detailConnection)}
                      >
                        {t('flows.queryDns')}
                      </GlassPillButton>
                    )}
                    <GlassPillButton
                      size="sm"
                      data-flow-detail-copy-host=""
                      className="!min-h-[36px] !px-2.5"
                      icon={<Copy className="size-3.5" />}
                      onClick={() => void handleCopyFlowHost(detailConnection)}
                    >
                      {t('network.copyHost')}
                    </GlassPillButton>
                  </div>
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
                    <dt className="flex shrink-0 items-center gap-1 text-[var(--prisme-ink-muted)]">
                      <Clock className="size-3.5 opacity-70" />
                      <span>{t('flows.duration')}</span>
                    </dt>
                    <dd className="min-w-0 text-right font-mono tabular-nums">
                      {formatConnDuration(detailConnection.start, detailNowMs)}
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
