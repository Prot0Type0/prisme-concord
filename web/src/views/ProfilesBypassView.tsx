import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  EyeOff,
  FileUp,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react'
import { Switch } from '@/components/liquid-glass/controls/Switch'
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
import { GlassSwitchControl, GlassToggle } from '@/components/GlassToggle'
import { concordRpc } from '@/lib/concord-rpc'
import { formatBytes, formatRelativeTime, formatSubscriptionExpiry } from '@/lib/format'
import { GLASS_TAB_HIGHLIGHT, MODAL_OPTICS } from '@/lib/glass-optics'
import { useI18n } from '@/lib/i18n'
import { notifyError, notifySuccess } from '@/lib/notify'
import type { BypassMode, CoreWarning, InstalledAppInfo, ProfileRecord, VpnState } from '@/lib/types'

interface ProfilesBypassViewProps {
  isActive?: boolean
  tabSettled?: boolean
  appHidden?: boolean
  reducedEffects?: boolean
  profiles: ProfileRecord[]
  activeProfileId: string | null
  warnings: CoreWarning[]
  apps: InstalledAppInfo[]
  /** True while the installed-app list is still being fetched (shows a spinner instead of "no match"). */
  appsLoading?: boolean
  bypassPackages: string[]
  bypassMode: BypassMode
  vpnState: VpnState
  bypassDirty: boolean
  isNative: boolean
  accentHex: string
  onImportUrl: (name: string, url: string) => Promise<void>
  onImportYaml: (name: string, yaml: string) => void
  onPickNativeFile: () => Promise<void>
  onSelectProfile: (id: string) => void
  onRefreshProfile: (id: string) => Promise<void>
  onRefreshAllProfiles?: () => Promise<void>
  onDeleteProfile: (id: string) => void
  /** May return `false` when the native write failed. */
  onToggleBypass: (pkg: string) => boolean | void
  /** Single atomic IPC clear for all selected bypass packages. */
  onClearBypass?: () => boolean | void
  /** Bulk update for per-app split tunneling batch actions. */
  onSetBypassPackagesBulk?: (nextPackages: string[]) => Promise<void>
  onChangeBypassMode: (mode: BypassMode) => void
  onRestartVpn: () => Promise<void>
}

type AppFilter = 'all' | 'bypassed'

const DISMISSED_WARNINGS_KEY = 'prisme-dismissed-warnings-v1'
const APP_PAGE_SIZE = 48
const ANDROID_PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/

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

function computeWarningFingerprint(warnings: CoreWarning[]): string {
  return warnings.map((w) => `${w.code || ''}|${w.path}|${w.message}`).join(';;')
}

function loadDismissedWarnings(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DISMISSED_WARNINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return parsed as Record<string, string>
    }
  } catch {
    // ignore
  }
  return {}
}

function saveDismissedWarnings(map: Record<string, string>): void {
  try {
    localStorage.setItem(DISMISSED_WARNINGS_KEY, JSON.stringify(map))
  } catch {
    // ignore
  }
}

const nearViewportCallbacks = new WeakMap<Element, (inView: boolean) => void>()
let sharedNearViewportObserver: IntersectionObserver | null = null

function getNearViewportObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null
  if (!sharedNearViewportObserver) {
    sharedNearViewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          nearViewportCallbacks.get(entry.target)?.(entry.isIntersecting)
        }
      },
      { rootMargin: '320px 0px' }
    )
  }
  return sharedNearViewportObserver
}

function useNearViewport(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [inView, setInView] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setInView(false)
      return
    }
    const el = ref.current
    const observer = getNearViewportObserver()
    if (!el || !observer) {
      setInView(false)
      return
    }
    const callback = (next: boolean) => {
      setInView(next)
    }
    nearViewportCallbacks.set(el, callback)
    observer.observe(el)
    return () => {
      observer.unobserve(el)
      nearViewportCallbacks.delete(el)
    }
  }, [ref, enabled])

  return enabled && inView
}

interface BypassAppRowProps {
  app: InstalledAppInfo
  selected: boolean
  accentHex: string
  glassLive: boolean
  appHidden: boolean
  onToggle: (pkg: string) => boolean | void
}

const BypassAppRow = memo(function BypassAppRow({
  app,
  selected,
  accentHex,
  glassLive,
  appHidden,
  onToggle,
}: BypassAppRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const nearViewport = useNearViewport(rowRef, glassLive)
  const liveSwitch = glassLive && nearViewport
  const handleToggle = useCallback(() => {
    onToggle(app.packageName)
  }, [onToggle, app.packageName])
  const handleSwitchChange = useCallback(
    (next: boolean) => {
      if (next !== selected) onToggle(app.packageName)
    },
    [onToggle, app.packageName, selected]
  )
  const initials = app.label.slice(0, 2).toUpperCase()
  const [iconFailed, setIconFailed] = useState(false)
  useEffect(() => {
    setIconFailed(false)
  }, [app.iconUrl])

  return (
    <div
      ref={rowRef}
      data-bypass-app-row={app.packageName}
      className={`bento-tile flex h-[62px] items-center justify-between gap-3 rounded-[var(--r-tile)] !bg-[var(--prisme-bg-panel)] px-3.5 py-2 ${
        liveSwitch ? 'relative focus-within:z-20 active:z-20' : 'prisme-cv-app'
      }`}
    >
      <div className="flex min-w-0 items-center gap-3">
        {app.iconUrl && !appHidden && !iconFailed ? (
          <img
            src={app.iconUrl}
            alt=""
            width={36}
            height={36}
            loading="lazy"
            decoding="async"
            onError={() => setIconFailed(true)}
            className="size-9 shrink-0 rounded-[var(--r-inset)] object-cover"
          />
        ) : (
          <div
            className="grid size-9 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)] text-xs font-semibold"
            style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
          >
            {initials}
          </div>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{app.label}</p>
          <p className="truncate font-mono text-[11px] text-[var(--prisme-ink-subtle)]">
            {app.packageName}
          </p>
        </div>
      </div>

      {liveSwitch ? (
        <span className="shrink-0 [&_label]:sr-only">
          <Switch
            size="sm"
            color={accentHex}
            checked={selected}
            label={`${app.label} (${app.packageName})`}
            onChange={handleSwitchChange}
          />
        </span>
      ) : (
        <GlassSwitchControl
          size="sm"
          checked={selected}
          color={accentHex}
          ariaLabel={`${app.label} (${app.packageName})`}
          onChange={handleToggle}
        />
      )}
    </div>
  )
})

export const ProfilesBypassView = memo(function ProfilesBypassView({
  isActive = true,
  tabSettled = true,
  appHidden = false,
  reducedEffects = false,
  profiles,
  activeProfileId,
  warnings,
  apps,
  appsLoading = false,
  bypassPackages,
  bypassMode,
  vpnState,
  bypassDirty,
  isNative,
  accentHex,
  onImportUrl,
  onImportYaml,
  onPickNativeFile,
  onSelectProfile,
  onRefreshProfile,
  onRefreshAllProfiles,
  onDeleteProfile,
  onToggleBypass,
  onClearBypass,
  onSetBypassPackagesBulk,
  onChangeBypassMode,
  onRestartVpn,
}: ProfilesBypassViewProps) {
  const { t, locale } = useI18n()
  const controlsGlassLive = Boolean(isActive && !appHidden && !reducedEffects)
  const staticGlassLive = controlsGlassLive
  const glassLive = staticGlassLive && tabSettled
  const [subName, setSubName] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [importExpanded, setImportExpanded] = useState(() => profiles.length === 0)
  const prevProfilesLenRef = useRef(profiles.length)
  const [importingUrl, setImportingUrl] = useState(false)
  const [confirmClearSelected, setConfirmClearSelected] = useState(false)
  const importingUrlRef = useRef(false)
  const mountedRef = useRef(true)
  const [appQuery, setAppQuery] = useState('')
  const [appFilter, setAppFilter] = useState<AppFilter>('all')
  const [showSystemApps, setShowSystemApps] = useState(false)
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(() => new Set())
  const [refreshingAll, setRefreshingAll] = useState(false)
  const refreshingAllRef = useRef(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  const bulkBusyRef = useRef(false)
  const [pendingDelete, setPendingDelete] = useState<ProfileRecord | null>(null)
  const [warningsExpanded, setWarningsExpanded] = useState(false)
  const [dismissedWarnings, setDismissedWarnings] = useState<Record<string, string>>(
    loadDismissedWarnings
  )
  const [visibleAppCount, setVisibleAppCount] = useState(APP_PAGE_SIZE)
  const [isWideLayout, setIsWideLayout] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 720px)').matches
      : false
  )
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const appListRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const prevLen = prevProfilesLenRef.current
    prevProfilesLenRef.current = profiles.length
    if (profiles.length === 0) {
      setImportExpanded(true)
    } else if (prevLen === 0 && profiles.length > 0) {
      setImportExpanded(false)
    }
  }, [profiles.length])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(min-width: 720px)')
    const sync = () => setIsWideLayout(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  const profileKey = activeProfileId || '__default__'
  const warningFingerprint = useMemo(() => computeWarningFingerprint(warnings), [warnings])
  const warningsDismissed =
    warnings.length === 0 || dismissedWarnings[profileKey] === warningFingerprint

  useEffect(() => {
    setWarningsExpanded(false)
  }, [profileKey, warningFingerprint])

  const handleDismissWarnings = () => {
    const next = { ...dismissedWarnings, [profileKey]: warningFingerprint }
    setDismissedWarnings(next)
    saveDismissedWarnings(next)
    setWarningsExpanded(false)
  }
  const bypassPackagesRef = useRef(bypassPackages)
  bypassPackagesRef.current = bypassPackages

  // Freeze sort order while user checks/unchecks apps so rows never jump mid-tap.
  // Refreshes on view mount, tab re-entry, initial app list arrival, filter tab switch, mode switch, or system-apps toggle.
  const [sortSnapshot, setSortSnapshot] = useState<Set<string>>(() => new Set(bypassPackages))
  const prevAppsLenRef = useRef(apps.length)
  const prevActiveRef = useRef(isActive)

  useEffect(() => {
    if (!isActive) {
      setPendingDelete(null)
      setConfirmClearSelected(false)
      // Release decoded offscreen /app-icon/ images beyond the initial page when hidden.
      setVisibleAppCount(APP_PAGE_SIZE)
    }
    if (!prevActiveRef.current && isActive) {
      setSortSnapshot(new Set(bypassPackagesRef.current))
    }
    prevActiveRef.current = isActive
  }, [isActive])

  useEffect(() => {
    if (prevAppsLenRef.current === 0 && apps.length > 0) {
      setSortSnapshot(new Set(bypassPackagesRef.current))
    }
    prevAppsLenRef.current = apps.length
  }, [apps.length])

  useEffect(() => {
    setSortSnapshot(new Set(bypassPackagesRef.current))
  }, [appFilter, bypassMode, showSystemApps])

  useEffect(() => {
    setVisibleAppCount(APP_PAGE_SIZE)
    if (appListRef.current) {
      appListRef.current.scrollTop = 0
    }
  }, [appQuery, appFilter, bypassMode, showSystemApps])

  const bypassSet = useMemo(() => new Set(bypassPackages), [bypassPackages])

  const filteredApps = useMemo(() => {
    const q = appQuery.trim().toLowerCase()
    return apps
      .filter((app) => {
        const isInUnion = sortSnapshot.has(app.packageName) || bypassSet.has(app.packageName)
        if (!showSystemApps && app.isSystem && !isInUnion) return false
        if (appFilter === 'bypassed' && !isInUnion) return false
        if (!q) return true
        return (
          app.label.toLowerCase().includes(q) ||
          app.packageName.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => {
        const aOn = sortSnapshot.has(a.packageName) ? 0 : 1
        const bOn = sortSnapshot.has(b.packageName) ? 0 : 1
        if (aOn !== bOn) return aOn - bOn
        return a.label.localeCompare(b.label)
      })
  }, [apps, appQuery, appFilter, showSystemApps, sortSnapshot, bypassSet])

  const visibleApps = useMemo(
    () => filteredApps.slice(0, visibleAppCount),
    [filteredApps, visibleAppCount]
  )
  const hasMoreApps = visibleAppCount < filteredApps.length

  useEffect(() => {
    if (!isActive || appHidden || !hasMoreApps) return
    const sentinel = loadMoreRef.current
    const rootEl = appListRef.current
    if (!sentinel || typeof IntersectionObserver === 'undefined') return
    // On <720px mobile the app list flows directly in window scroll (no nested scroll container);
    // on >=720px desktop/fold it scrolls inside `appListRef` outside `.bento-panel`.
    // Keep `visibleAppCount` out of deps so the observer is never torn down/recreated mid-scroll.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleAppCount((prev) => Math.min(filteredApps.length, prev + APP_PAGE_SIZE))
        }
      },
      { root: isWideLayout ? rootEl : null, rootMargin: isWideLayout ? '160px' : '240px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [isActive, appHidden, hasMoreApps, filteredApps.length, isWideLayout])

  const handleLocalYamlPick = () => {
    if (isNative) {
      void onPickNativeFile()
      return
    }
    fileInputRef.current?.click()
  }

  const handlePasteUrl = async () => {
    try {
      const text = (await concordRpc.readClipboardText()).trim()
      if (!text) {
        notifyError(t('errors.clipboardEmpty'))
        return
      }
      if (mountedRef.current) setSubUrl(text)
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined
      if (code === 'clipboard_unavailable') {
        notifyError(t('errors.clipboardUnavailable'))
        return
      }
      notifyError(t('errors.clipboardReadFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    }
  }

  const handleImportUrl = async () => {
    const url = subUrl.trim()
    if (!url || importingUrlRef.current) return
    importingUrlRef.current = true
    setImportingUrl(true)
    try {
      await onImportUrl(subName, url)
      if (!mountedRef.current) return
      setSubName('')
      setSubUrl('')
    } catch (err) {
      notifyError(t('errors.urlImportFailed'), {
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    } finally {
      importingUrlRef.current = false
      if (mountedRef.current) setImportingUrl(false)
    }
  }

  const handleRefreshProfile = async (id: string) => {
    setRefreshingIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    try {
      await onRefreshProfile(id)
    } finally {
      if (mountedRef.current) {
        setRefreshingIds((prev) => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }
    }
  }

  const handleRefreshAll = async () => {
    if (!onRefreshAllProfiles || refreshingAllRef.current || refreshingIds.size > 0) return
    refreshingAllRef.current = true
    setRefreshingAll(true)
    try {
      await onRefreshAllProfiles()
    } catch {
      // Per-profile refresh errors are already surfaced by handleRefreshProfile.
    } finally {
      refreshingAllRef.current = false
      if (mountedRef.current) setRefreshingAll(false)
    }
  }

  const handleCopyProfileUrl = async (url: string) => {
    const ok = await copyTextToClipboard(url)
    if (ok) {
      notifySuccess(t('profiles.urlCopied'))
    } else {
      notifyError(t('errors.clipboardUnavailable'))
    }
  }

  const handleSelectVisible = async () => {
    if (!onSetBypassPackagesBulk || bulkBusyRef.current || filteredApps.length === 0) return
    bulkBusyRef.current = true
    setBulkBusy(true)
    try {
      const next = new Set(bypassPackagesRef.current)
      for (const app of filteredApps) {
        next.add(app.packageName)
      }
      await onSetBypassPackagesBulk(Array.from(next))
    } catch {
      // Error toast is already surfaced by onSetBypassPackagesBulk.
    } finally {
      bulkBusyRef.current = false
      if (mountedRef.current) setBulkBusy(false)
    }
  }

  const handleInvertVisible = async () => {
    if (!onSetBypassPackagesBulk || bulkBusyRef.current || filteredApps.length === 0) return
    bulkBusyRef.current = true
    setBulkBusy(true)
    try {
      const next = new Set(bypassPackagesRef.current)
      for (const app of filteredApps) {
        if (next.has(app.packageName)) next.delete(app.packageName)
        else next.add(app.packageName)
      }
      await onSetBypassPackagesBulk(Array.from(next))
    } catch {
      // Error toast is already surfaced by onSetBypassPackagesBulk.
    } finally {
      bulkBusyRef.current = false
      if (mountedRef.current) setBulkBusy(false)
    }
  }

  const handleCopyPackages = async () => {
    if (bypassPackages.length === 0) return
    const ok = await copyTextToClipboard(bypassPackages.join('\n'))
    if (ok) {
      notifySuccess(t('profiles.packagesCopied'))
    } else {
      notifyError(t('errors.clipboardUnavailable'))
    }
  }

  const handlePastePackages = async () => {
    if (!onSetBypassPackagesBulk || bulkBusyRef.current) return
    bulkBusyRef.current = true
    setBulkBusy(true)
    try {
      let text = ''
      try {
        text = (await concordRpc.readClipboardText()).trim()
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? (err as { code?: unknown }).code
            : undefined
        if (code === 'clipboard_unavailable') {
          notifyError(t('errors.clipboardUnavailable'))
        } else {
          notifyError(t('errors.clipboardReadFailed'), {
            description: err instanceof Error ? err.message : undefined,
          })
        }
        return
      }
      if (!text) {
        notifyError(t('errors.clipboardEmpty'))
        return
      }
      const parsed = Array.from(
        new Set(
          text
            .split(/[\s,;]+/)
            .map((token) => token.trim())
            .filter((token) => ANDROID_PACKAGE_RE.test(token) && token !== 'dev.prisme.concord')
        )
      )
      if (parsed.length === 0) {
        notifyError(t('errors.clipboardReadFailed'))
        return
      }
      try {
        await onSetBypassPackagesBulk(parsed)
      } catch {
        // Error toast is already surfaced by onSetBypassPackagesBulk.
        return
      }
      if (mountedRef.current) {
        setSortSnapshot(new Set(parsed))
        notifySuccess(t('profiles.packagesImported'))
      }
    } finally {
      bulkBusyRef.current = false
      if (mountedRef.current) setBulkBusy(false)
    }
  }

  const handleClearSelected = () => {
    if (onClearBypass) {
      if (onClearBypass() !== false) {
        setSortSnapshot(new Set())
      }
      return
    }
    let ok = true
    for (const pkg of [...bypassPackages]) {
      if (onToggleBypass(pkg) === false) {
        ok = false
        break
      }
    }
    if (ok) {
      setSortSnapshot(new Set())
    }
  }

  const resetAppListScroll = () => {
    setVisibleAppCount(APP_PAGE_SIZE)
    if (appListRef.current && appListRef.current.scrollTop > 0) {
      appListRef.current.scrollTop = 0
    }
  }

  const remoteProfileCount = useMemo(
    () => profiles.filter((p) => Boolean(p.sourceUrl)).length,
    [profiles]
  )
  const tunnelLive = vpnState === 'CONNECTED' || vpnState === 'STARTING'
  const pendingDeleteIsLive = Boolean(
    pendingDelete && pendingDelete.id === activeProfileId && tunnelLive
  )
  const canImportUrl = subUrl.trim().length > 0
  const showAppsLoading = appsLoading && apps.length === 0

  return (
    <div data-profiles-view="" className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
      {/* Left column: Profiles & Syntax Warnings */}
      <div className="flex min-w-0 flex-col gap-4">
        <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">
              {t('profiles.title')}
            </h1>
            <div className="flex shrink-0 items-center gap-2">
              {remoteProfileCount >= 2 && onRefreshAllProfiles && (
                <GlassPillButton
                  size="sm"
                  data-profiles-update-all=""
                  disabled={refreshingAll || refreshingIds.size > 0}
                  className="shrink-0 whitespace-nowrap"
                  icon={<RefreshCw className={`size-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />}
                  onClick={() => void handleRefreshAll()}
                >
                  {refreshingAll ? t('profiles.updatingAll') : t('profiles.updateAll')}
                </GlassPillButton>
              )}
              <GlassPillButton
                size="sm"
                data-toggle-profile-import=""
                aria-expanded={importExpanded}
                className="shrink-0 whitespace-nowrap"
                icon={
                  importExpanded ? (
                    <ChevronUp className="size-3.5" />
                  ) : (
                    <Plus className="size-3.5" />
                  )
                }
                onClick={() => setImportExpanded((prev) => !prev)}
              >
                {importExpanded ? t('profiles.hideImport') : t('profiles.importNew')}
              </GlassPillButton>
            </div>
          </div>

          {profiles.length === 0 && (
            <div
              data-profiles-empty=""
              className="flex items-start gap-3 rounded-[var(--r-tile)] border border-dashed border-[var(--prisme-border-strong)] bg-[var(--prisme-accent-soft)] px-4 py-3.5"
            >
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--prisme-bg-elevated)]"
                style={{ color: accentHex }}
              >
                <Download className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--prisme-ink)]">
                  {t('profiles.emptyTitle')}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
                  {t('profiles.emptyDesc')}
                </p>
              </div>
            </div>
          )}

          {importExpanded && (
            <div
              data-profile-import-panel=""
              className={`flex flex-col gap-3 ${
                profiles.length > 0 ? 'bento-subpanel rounded-[var(--r-tile)] p-3.5' : ''
              }`}
            >
              <div className="flex flex-col gap-2.5">
                <GlassField
                  size="lg"
                  className="w-full"
                  placeholder={t('profiles.namePlaceholder')}
                  value={subName}
                  onValueChange={setSubName}
                  clearable
                />
                <div className="flex items-center gap-2">
                  <GlassField
                    size="lg"
                    className="min-w-0 flex-1"
                    type="url"
                    placeholder={t('profiles.urlPlaceholder')}
                    start={<Link2 className="size-4 opacity-60" />}
                    value={subUrl}
                    onValueChange={setSubUrl}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void handleImportUrl().catch(() => {})
                      }
                    }}
                    clearable
                  />
                  <GlassPillButton
                    size="md"
                    data-profiles-paste=""
                    className="shrink-0"
                    icon={<ClipboardPaste className="size-4" />}
                    onClick={() => void handlePasteUrl()}
                  >
                    {t('profiles.pasteUrl')}
                  </GlassPillButton>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {glassLive && canImportUrl ? (
                  <GlassActionButton
                    size="lg"
                    material="tinted"
                    resetAfter={1800}
                    icon={<Download className="size-4" />}
                    pendingLabel={t('profiles.fetching')}
                    successLabel={t('profiles.imported')}
                    data-profiles-import-url=""
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={handleImportUrl}
                  >
                    {t('profiles.importUrl')}
                  </GlassActionButton>
                ) : (
                  <button
                    type="button"
                    data-profiles-import-url=""
                    disabled={!canImportUrl || importingUrl || appHidden}
                    onClick={() => void handleImportUrl().catch(() => {})}
                    className={`lg-press inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold whitespace-nowrap transition-[transform,color,background-color,border-color,opacity] duration-150 select-none active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 ${
                      canImportUrl
                        ? 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] shadow-sm'
                        : 'crystal-capsule text-[var(--prisme-ink-subtle)]'
                    }`}
                  >
                    {importingUrl ? (
                      <Loader2 className="size-4 shrink-0 animate-spin" />
                    ) : (
                      <Download className="size-4 shrink-0" />
                    )}
                    <span>{importingUrl ? t('profiles.fetching') : t('profiles.importUrl')}</span>
                  </button>
                )}

                <GlassPillButton
                  size="lg"
                  className="!min-h-12 whitespace-nowrap !px-4"
                  icon={<FileUp className="size-4" />}
                  onClick={handleLocalYamlPick}
                >
                  {t('profiles.localYaml')}
                </GlassPillButton>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".yaml,.yml,text/yaml,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    const reader = new FileReader()
                    reader.onload = () => {
                      const text = typeof reader.result === 'string' ? reader.result : ''
                      onImportYaml(file.name.replace(/\.(yaml|yml)$/i, ''), text)
                    }
                    reader.readAsText(file)
                    e.target.value = ''
                  }}
                />
              </div>
            </div>
          )}

          {profiles.length > 0 && (
            <div data-profiles-list="" className="flex flex-col gap-2.5">
            {profiles.map((prof) => {
              const active = prof.id === activeProfileId
              const isRefreshing = refreshingIds.has(prof.id) || refreshingAll
              const hasQuota =
                typeof prof.subscriptionTotal === 'number' && prof.subscriptionTotal > 0
              const usedBytes = hasQuota
                ? Math.max(0, (prof.subscriptionUpload ?? 0) + (prof.subscriptionDownload ?? 0))
                : 0
              const quotaPct = hasQuota
                ? Math.min(100, Math.round((usedBytes / prof.subscriptionTotal!) * 100))
                : 0
              const quotaBarColor =
                quotaPct >= 90 ? 'bg-rose-500' : quotaPct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'
              const expiry = formatSubscriptionExpiry(prof.subscriptionExpire, locale)
              const expiryText = expiry
                ? expiry.expired
                  ? `${t('profiles.quotaExpired')} · ${expiry.label}`
                  : `${t('profiles.quotaExpires')} ${expiry.label}`
                : prof.subscriptionExpire === 0
                  ? t('profiles.quotaUnlimited')
                  : null
              const expiryToneClass = expiry?.expired
                ? 'text-rose-600 dark:text-rose-300'
                : expiry?.soon
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-[var(--prisme-ink-subtle)]'

              return (
                <div
                  key={prof.id}
                  data-profile-card={prof.id}
                  className="bento-subpanel flex flex-col gap-2 rounded-[var(--r-tile)] py-2 pr-2 pl-3.5"
                  style={
                    active
                      ? {
                          borderColor: accentHex,
                          boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 40%, transparent)`,
                        }
                      : undefined
                  }
                >
                  <div className="flex items-start gap-1.5">
                    <button
                      type="button"
                      aria-pressed={active}
                      disabled={isRefreshing}
                      onClick={() => onSelectProfile(prof.id)}
                      className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer flex-col items-start justify-center py-1 text-left transition-transform duration-150 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <div className="flex w-full items-center gap-2">
                        <span className="truncate text-sm font-semibold">{prof.name}</span>
                      </div>
                      <div className="mt-0.5 flex w-full items-center gap-1.5 text-[11px] text-[var(--prisme-ink-muted)]">
                        {active && (
                          <span
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
                            style={{ backgroundColor: accentHex }}
                          >
                            <Check className="size-2.5" />
                            {t('profiles.active')}
                          </span>
                        )}
                        <span className="min-w-0 truncate">
                          {formatBytes(prof.sizeBytes)} · {t('profiles.updated')}{' '}
                          {formatRelativeTime(prof.updatedAt, locale)} ·{' '}
                          {prof.sourceUrl ? t('profiles.subscription') : t('profiles.localFile')}
                        </span>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {prof.sourceUrl && (
                        <>
                          <button
                            type="button"
                            data-profile-copy-url={prof.id}
                            aria-label={`${t('profiles.copyUrl')} (${prof.name})`}
                            title={t('profiles.copyUrl')}
                            onClick={() => void handleCopyProfileUrl(prof.sourceUrl!)}
                            className="grid h-11 w-10 cursor-pointer place-items-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.05] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                          >
                            <Copy className="size-4" />
                          </button>
                          <button
                            type="button"
                            data-profile-refresh={prof.id}
                            aria-label={`${t('profiles.refresh')} (${prof.name})`}
                            title={t('profiles.refresh')}
                            disabled={isRefreshing}
                            onClick={() => void handleRefreshProfile(prof.id)}
                            className="grid h-11 w-10 cursor-pointer place-items-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.05] hover:text-[var(--prisme-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 dark:hover:bg-white/[0.08]"
                          >
                            <RefreshCw className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        data-profile-delete={prof.id}
                        aria-label={`${t('profiles.delete')} (${prof.name})`}
                        title={t('profiles.delete')}
                        disabled={isRefreshing}
                        onClick={() => setPendingDelete(prof)}
                        className="grid h-11 w-10 cursor-pointer place-items-center rounded-full text-rose-600/80 transition-[transform,background-color,color] duration-150 hover:bg-rose-500/10 hover:text-rose-600 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:text-rose-300/80 dark:hover:text-rose-300"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </div>

                  {hasQuota ? (
                    <div
                      data-profile-quota={prof.id}
                      className="flex flex-col gap-1.5 border-t border-[var(--prisme-border)] pt-2 pr-1.5 pb-1"
                    >
                      <div
                        role="progressbar"
                        aria-valuenow={quotaPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${prof.name} ${t('profiles.quotaUsed')}`}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.1]"
                      >
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${quotaBarColor}`}
                          style={{ width: `${quotaPct}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] tabular-nums">
                        <span className="text-[var(--prisme-ink-muted)]">
                          {t('profiles.quotaUsed')} {formatBytes(usedBytes)} /{' '}
                          {formatBytes(prof.subscriptionTotal!)}
                        </span>
                        {expiryText && (
                          <span className={expiryToneClass}>{expiryText}</span>
                        )}
                      </div>
                    </div>
                  ) : expiryText ? (
                    <div
                      data-profile-quota={prof.id}
                      className={`border-t border-[var(--prisme-border)] pt-1.5 pr-1.5 pb-0.5 text-[11px] tabular-nums ${expiryToneClass}`}
                    >
                      {expiryText}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
          )}

          {!warningsDismissed && (
            <div
              data-warnings-banner=""
              className="rounded-[var(--r-tile)] border border-amber-500/20 bg-amber-500/8 text-xs"
            >
              <button
                type="button"
                data-warnings-toggle=""
                aria-expanded={warningsExpanded}
                onClick={() => setWarningsExpanded((v) => !v)}
                className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left"
              >
                <span className="flex min-w-0 items-center gap-2 font-medium text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span className="truncate">
                    {warnings.length} {t('profiles.warningsHint')}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-800/80 dark:text-amber-300/80">
                  <span>{warningsExpanded ? t('profiles.warningsHide') : t('profiles.warningsShow')}</span>
                  {warningsExpanded ? (
                    <ChevronUp className="size-3.5" />
                  ) : (
                    <ChevronDown className="size-3.5" />
                  )}
                </span>
              </button>

              {warningsExpanded && (
                <div
                  data-warnings-details=""
                  className="flex flex-col gap-2.5 border-t border-amber-500/20 px-3.5 pt-2.5 pb-3"
                >
                  <ul className="flex flex-col gap-1.5 text-[var(--prisme-ink)]">
                    {warnings.map((w, idx) => (
                      <li key={`${w.path}-${idx}`} className="leading-relaxed">
                        <code className="mr-1.5 rounded bg-black/8 px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/10">
                          {w.path}
                        </code>
                        {w.message}
                      </li>
                    ))}
                  </ul>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-warnings-dismiss=""
                      onClick={handleDismissWarnings}
                      className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full border border-amber-600/30 px-3 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-500/15 dark:text-amber-200"
                    >
                      <EyeOff className="size-3.5 shrink-0" />
                      <span>{t('profiles.warningsDismiss')}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Right column: Android Native Per-App VPN Control (Blacklist / Whitelist) */}
      <div className="flex min-w-0 flex-col gap-4">
        <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold tracking-tight">{t('bypass.title')}</h2>
              <p className="text-xs tabular-nums text-[var(--prisme-ink-muted)]">
                {bypassPackages.length} {t('bypass.selectedCount')}
              </p>
            </div>
            <Smartphone className="mt-1 size-5 shrink-0 text-[var(--prisme-ink-muted)]" />
          </div>

          <div className="flex flex-col gap-2.5">
            <div data-bypass-mode-chips="" className="w-fit max-w-full">
              {staticGlassLive ? (
                <GlassTabs<BypassMode>
                  aria-label={t('settings.vpn.routingTitle')}
                  size="md"
                  highlightClassName={GLASS_TAB_HIGHLIGHT}
                  className="max-w-full [&>button]:px-3 [&>[role='radio']]:px-3"
                  value={bypassMode}
                  onValueChange={(v) => {
                    if (v && v !== bypassMode) {
                      resetAppListScroll()
                      onChangeBypassMode(v)
                    }
                  }}
                  options={[
                    { value: 'blacklist', label: t('profiles.blacklistAction') },
                    { value: 'whitelist', label: t('profiles.whitelistAction') },
                  ]}
                />
              ) : (
                <div
                  role="radiogroup"
                  aria-label={t('settings.vpn.routingTitle')}
                  className="relative isolate inline-flex max-w-full items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
                >
                  {(
                    [
                      { value: 'blacklist' as BypassMode, label: t('profiles.blacklistAction') },
                      { value: 'whitelist' as BypassMode, label: t('profiles.whitelistAction') },
                    ] as const
                  ).map((opt) => {
                    const selected = bypassMode === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          if (opt.value !== bypassMode) {
                            resetAppListScroll()
                            onChangeBypassMode(opt.value)
                          }
                        }}
                        className={`relative inline-flex h-8 cursor-pointer items-center justify-center rounded-full px-3 text-[13px] font-semibold whitespace-nowrap transition-[transform,color,background-color,box-shadow] duration-200 select-none active:scale-[0.97] ${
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

            {(onSetBypassPackagesBulk || bypassPackages.length > 0) && (
              <div
                data-bypass-batch-tools=""
                className="flex flex-wrap items-center gap-1.5"
              >
                {onSetBypassPackagesBulk && (
                  <>
                    <button
                      type="button"
                      data-bypass-select-visible=""
                      disabled={bulkBusy || filteredApps.length === 0}
                      onClick={() => void handleSelectVisible()}
                      className="prisme-chip !min-h-[38px] !px-2.5 text-[11px]"
                    >
                      <CheckSquare className="size-3.5 shrink-0" />
                      <span>{t('profiles.selectVisible')}</span>
                    </button>
                    <button
                      type="button"
                      data-bypass-invert-visible=""
                      disabled={bulkBusy || filteredApps.length === 0}
                      onClick={() => void handleInvertVisible()}
                      className="prisme-chip !min-h-[38px] !px-2.5 text-[11px]"
                    >
                      <ArrowLeftRight className="size-3.5 shrink-0" />
                      <span>{t('profiles.invertVisible')}</span>
                    </button>
                    <button
                      type="button"
                      data-bypass-copy-packages=""
                      disabled={bulkBusy || bypassPackages.length === 0}
                      onClick={() => void handleCopyPackages()}
                      className="prisme-chip !min-h-[38px] !px-2.5 text-[11px]"
                    >
                      <Copy className="size-3.5 shrink-0" />
                      <span>{t('profiles.copyPackages')}</span>
                    </button>
                    <button
                      type="button"
                      data-bypass-paste-packages=""
                      disabled={bulkBusy}
                      onClick={() => void handlePastePackages()}
                      className="prisme-chip !min-h-[38px] !px-2.5 text-[11px]"
                    >
                      <ClipboardPaste className="size-3.5 shrink-0" />
                      <span>{t('profiles.pastePackages')}</span>
                    </button>
                  </>
                )}

                {bypassPackages.length > 0 && (
                  <button
                    type="button"
                    data-bypass-clear-selected=""
                    aria-haspopup="dialog"
                    onClick={() => setConfirmClearSelected(true)}
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-rose-500/10 hover:text-rose-600 active:scale-[0.97] dark:hover:text-rose-300"
                  >
                    <XCircle className="size-3.5 shrink-0" />
                    <span>{t('profiles.clearSelected')}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {bypassMode === 'whitelist' && bypassPackages.length === 0 && (
            <p
              role="status"
              data-bypass-whitelist-zero=""
              className="flex items-start gap-2 rounded-[var(--r-tile)] border border-amber-500/20 bg-amber-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 [word-break:auto-phrase] dark:text-amber-300"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{t('profiles.whitelistZeroWarning')}</span>
            </p>
          )}

          {bypassDirty && vpnState === 'CONNECTED' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] border border-amber-500/20 bg-amber-500/8 px-3.5 py-2.5 text-xs">
              <span className="flex min-w-[200px] flex-1 items-center gap-2 text-amber-800 dark:text-amber-300">
                <ShieldAlert className="size-4 shrink-0" />
                {t('bypass.reconnectBanner')}
              </span>
              <GlassPillButton
                size="sm"
                tone="warning"
                icon={<RotateCcw className="size-3.5" />}
                onClick={() => void onRestartVpn()}
              >
                {t('bypass.reconnect')}
              </GlassPillButton>
            </div>
          )}

          <GlassField
            size="lg"
            className="w-full"
            placeholder={t('bypass.searchPlaceholder')}
            start={<Search className="size-4 opacity-60" />}
            value={appQuery}
            onValueChange={(nextQuery) => {
              resetAppListScroll()
              setAppQuery(nextQuery)
            }}
            clearable
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap items-center gap-1.5" role="group" aria-label={t('bypass.title')}>
              {(
                [
                  { value: 'all' as AppFilter, label: `${t('bypass.tabAll')} (${apps.length})` },
                  { value: 'bypassed' as AppFilter, label: `${t('bypass.tabSelected')} (${bypassPackages.length})` },
                ]
              ).map((tab) => {
                const active = appFilter === tab.value
                return (
                  <button
                    key={tab.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      resetAppListScroll()
                      setAppFilter(tab.value)
                    }}
                    className="prisme-chip !min-h-[44px] !px-3.5 tabular-nums"
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <div className="min-w-[160px]">
              {controlsGlassLive ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-[var(--prisme-ink)]">
                    {t('bypass.systemApps')}
                  </span>
                  <span className="shrink-0 [&_label]:sr-only">
                    <Switch
                      size="md"
                      color={accentHex}
                      checked={showSystemApps}
                      label={t('bypass.systemApps')}
                      onChange={(nextShow) => {
                        resetAppListScroll()
                        setShowSystemApps(nextShow)
                      }}
                    />
                  </span>
                </div>
              ) : (
                <GlassToggle
                  label={t('bypass.systemApps')}
                  color={accentHex}
                  checked={showSystemApps}
                  onChange={(nextShow) => {
                    resetAppListScroll()
                    setShowSystemApps(nextShow)
                  }}
                />
              )}
            </div>
          </div>
        </section>

        {/* Rendered outside `.bento-panel` (0 ancestor `backdrop-filter`):
            flows directly in window scroll on <720px phones (0 nested scroll-trapping)
            and uses a dedicated GPU-composited scroller on >=720px tablets/desktops. */}
        <div
          ref={appListRef}
          data-bypass-app-list=""
          data-total-filtered={filteredApps.length}
          data-rendered-apps={visibleApps.length}
          aria-busy={showAppsLoading}
          className="flex flex-col gap-2 min-[720px]:max-h-[min(62dvh,560px)] min-[720px]:overflow-y-auto min-[720px]:overscroll-y-contain min-[720px]:pr-2 min-[720px]:pb-7"
        >
          {showAppsLoading ? (
            <p
              role="status"
              data-bypass-apps-loading=""
              className="bento-tile flex items-center justify-center gap-2 rounded-[var(--r-tile)] !bg-[var(--prisme-bg-panel)] py-8 text-xs text-[var(--prisme-ink-muted)]"
            >
              <Loader2 className="size-4 shrink-0 animate-spin" style={{ color: accentHex }} />
              <span>{t('profiles.loadingApps')}</span>
            </p>
          ) : visibleApps.length === 0 ? (
            <p className="bento-tile rounded-[var(--r-tile)] !bg-[var(--prisme-bg-panel)] py-6 text-center text-xs text-[var(--prisme-ink-muted)]">
              {t('bypass.empty')}
            </p>
          ) : (
            <>
              {visibleApps.map((app) => (
                <BypassAppRow
                  key={app.packageName}
                  app={app}
                  selected={bypassSet.has(app.packageName)}
                  accentHex={accentHex}
                  glassLive={controlsGlassLive}
                  appHidden={appHidden}
                  onToggle={onToggleBypass}
                />
              ))}
              {hasMoreApps && <div ref={loadMoreRef} data-bypass-load-more="" className="h-4 shrink-0" />}
            </>
          )}
        </div>
      </div>

      <GlassDialog
        alert
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
      >
        <GlassDialogContent optics={MODAL_OPTICS}>
          {/* Deleting the profile that currently carries a live tunnel gets the stronger wording */}
          <GlassDialogTitle>
            {pendingDeleteIsLive ? t('profiles.confirmDeleteConnected') : t('profiles.deleteTitle')} (
            {pendingDelete?.name ?? ''})
          </GlassDialogTitle>
          <GlassDialogDescription>
            {pendingDeleteIsLive ? t('profiles.confirmDeleteConnectedDesc') : t('profiles.deleteDesc')}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose
              variant="destructive"
              data-profile-delete-confirm=""
              onClick={() => {
                if (pendingDelete) onDeleteProfile(pendingDelete.id)
                setPendingDelete(null)
              }}
            >
              {t('profiles.deleteConfirm')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassDialog
        alert
        open={confirmClearSelected}
        onOpenChange={(open) => {
          if (!open) setConfirmClearSelected(false)
        }}
      >
        <GlassDialogContent optics={MODAL_OPTICS}>
          <GlassDialogTitle>{t('profiles.clearSelected')}</GlassDialogTitle>
          <GlassDialogDescription>{t('profiles.clearSelectedConfirm')}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose
              variant="destructive"
              data-bypass-clear-confirm=""
              onClick={() => {
                handleClearSelected()
                setConfirmClearSelected(false)
              }}
            >
              {t('profiles.clearSelected')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  )
})
