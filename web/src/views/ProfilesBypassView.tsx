import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  FileUp,
  Link2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Smartphone,
  Trash2,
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
import { GlassToggle } from '@/components/GlassToggle'
import { formatBytes, formatRelativeTime } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import { notifyError } from '@/lib/notify'
import type { BypassMode, CoreWarning, InstalledAppInfo, ProfileRecord, VpnState } from '@/lib/types'

interface ProfilesBypassViewProps {
  isActive?: boolean
  profiles: ProfileRecord[]
  activeProfileId: string | null
  warnings: CoreWarning[]
  apps: InstalledAppInfo[]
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
  onDeleteProfile: (id: string) => void
  onToggleBypass: (pkg: string) => void
  onChangeBypassMode: (mode: BypassMode) => void
  onRestartVpn: () => Promise<void>
}

type AppFilter = 'all' | 'bypassed'

const DISMISSED_WARNINGS_KEY = 'prisme-dismissed-warnings-v1'
const APP_PAGE_SIZE = 48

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

export const ProfilesBypassView = memo(function ProfilesBypassView({
  isActive = true,
  profiles,
  activeProfileId,
  warnings,
  apps,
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
  onDeleteProfile,
  onToggleBypass,
  onChangeBypassMode,
  onRestartVpn,
}: ProfilesBypassViewProps) {
  const { t } = useI18n()
  const [subName, setSubName] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [appQuery, setAppQuery] = useState('')
  const [appFilter, setAppFilter] = useState<AppFilter>('all')
  const [showSystemApps, setShowSystemApps] = useState(false)
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(() => new Set())
  const [pendingDelete, setPendingDelete] = useState<ProfileRecord | null>(null)
  const [warningsExpanded, setWarningsExpanded] = useState(false)
  const [dismissedWarnings, setDismissedWarnings] = useState<Record<string, string>>(
    loadDismissedWarnings
  )
  const [visibleAppCount, setVisibleAppCount] = useState(APP_PAGE_SIZE)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const appListRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)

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
    if (!hasMoreApps) return
    const sentinel = loadMoreRef.current
    const rootEl = appListRef.current
    if (!sentinel || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleAppCount((prev) => Math.min(filteredApps.length, prev + APP_PAGE_SIZE))
        }
      },
      { root: rootEl, rootMargin: '400px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  }, [hasMoreApps, filteredApps.length, visibleAppCount])

  const handleLocalYamlPick = () => {
    if (isNative) {
      void onPickNativeFile()
      return
    }
    fileInputRef.current?.click()
  }

  return (
    <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
      {/* Left column: Profiles & Syntax Warnings */}
      <div className="flex min-w-0 flex-col gap-4">
        <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">{t('profiles.title')}</h1>
            <p className="text-xs text-[var(--prisme-ink-muted)]">{t('profiles.sub')}</p>
          </div>

          <div className="flex flex-col gap-2.5">
            <GlassField
              size="lg"
              className="w-full"
              placeholder={t('profiles.namePlaceholder')}
              value={subName}
              onValueChange={setSubName}
              clearable
            />
            <GlassField
              size="lg"
              className="w-full"
              type="url"
              placeholder={t('profiles.urlPlaceholder')}
              start={<Link2 className="size-4 opacity-60" />}
              value={subUrl}
              onValueChange={setSubUrl}
              clearable
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <GlassActionButton
              size="lg"
              material="tinted"
              resetAfter={1800}
              disabled={!subUrl.trim()}
              pendingLabel={t('profiles.fetching')}
              successLabel={t('profiles.imported')}
              className="bg-neutral-900 text-white dark:bg-[#EFE7DA] dark:text-neutral-950"
              onAction={async () => {
                await onImportUrl(subName, subUrl)
                setSubName('')
                setSubUrl('')
              }}
              onActionError={(err) => {
                notifyError('URL import failed', {
                  description: err instanceof Error ? err.message : String(err),
                })
              }}
            >
              {t('profiles.importUrl')}
            </GlassActionButton>

            <GlassPillButton
              size="lg"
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

          {!warningsDismissed && (
            <div
              data-warnings-banner=""
              className="rounded-2xl border border-amber-500/28 bg-amber-500/10 text-xs"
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

          <div className="flex flex-col gap-2.5">
            {profiles.map((prof) => {
              const active = prof.id === activeProfileId
              const isRefreshing = refreshingIds.has(prof.id)
              return (
                <div
                  key={prof.id}
                  className="bento-subpanel flex flex-col gap-3 rounded-2xl p-3.5"
                  style={
                    active
                      ? {
                          borderColor: accentHex,
                          boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 40%, transparent)`,
                        }
                      : undefined
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      disabled={isRefreshing}
                      onClick={() => onSelectProfile(prof.id)}
                      className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer flex-col items-start text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <div className="flex w-full items-center gap-2">
                        <span className="truncate text-sm font-semibold">{prof.name}</span>
                        {active && (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
                            style={{ backgroundColor: accentHex }}
                          >
                            <Check className="size-3" />
                            {t('profiles.active')}
                          </span>
                        )}
                      </div>
                      <span className="mt-1 text-[11px] text-[var(--prisme-ink-muted)]">
                        {formatBytes(prof.sizeBytes)} · {t('profiles.updated')}{' '}
                        {formatRelativeTime(prof.updatedAt)} ·{' '}
                        {prof.sourceUrl ? t('profiles.subscription') : t('profiles.localFile')}
                      </span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--prisme-border)] pt-2.5">
                    {prof.sourceUrl && (
                      <GlassPillButton
                        size="sm"
                        icon={<RefreshCw className={isRefreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />}
                        disabled={isRefreshing}
                        onClick={async () => {
                          setRefreshingIds((prev) => {
                            const next = new Set(prev)
                            next.add(prof.id)
                            return next
                          })
                          try {
                            await onRefreshProfile(prof.id)
                          } finally {
                            setRefreshingIds((prev) => {
                              const next = new Set(prev)
                              next.delete(prof.id)
                              return next
                            })
                          }
                        }}
                      >
                        {t('profiles.refresh')}
                      </GlassPillButton>
                    )}

                    <GlassPillButton
                      size="sm"
                      icon={<Trash2 className="size-3.5" />}
                      disabled={profiles.length <= 1 || isRefreshing}
                      onClick={() => setPendingDelete(prof)}
                    >
                      {t('profiles.delete')}
                    </GlassPillButton>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      </div>

      {/* Right column: Android Native Per-App VPN Control (Blacklist / Whitelist) */}
      <div className="flex min-w-0 flex-col gap-4">
        <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold tracking-tight">{t('bypass.title')}</h2>
              <p className="text-xs text-[var(--prisme-ink-muted)]">
                {bypassMode === 'blacklist' ? t('bypass.modeBlacklist') : t('bypass.modeWhitelist')} ·{' '}
                {bypassPackages.length} {t('bypass.selectedCount')}
              </p>
            </div>
            <Smartphone className="mt-1 size-5 shrink-0 text-[var(--prisme-ink-muted)]" />
          </div>

          <div className="w-fit max-w-full">
            <GlassTabs<BypassMode>
              aria-label={t('settings.vpn.routingTitle')}
              size="md"
              value={bypassMode}
              onValueChange={(v) => {
                if (v) {
                  setVisibleAppCount(APP_PAGE_SIZE)
                  if (appListRef.current) appListRef.current.scrollTop = 0
                  onChangeBypassMode(v)
                }
              }}
              options={[
                { value: 'blacklist', label: 'Blacklist' },
                { value: 'whitelist', label: 'Whitelist' },
              ]}
            />
          </div>

          {bypassDirty && vpnState === 'CONNECTED' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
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
              setVisibleAppCount(APP_PAGE_SIZE)
              if (appListRef.current) appListRef.current.scrollTop = 0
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
                      setVisibleAppCount(APP_PAGE_SIZE)
                      if (appListRef.current) appListRef.current.scrollTop = 0
                      setAppFilter(tab.value)
                    }}
                    className="inline-flex min-h-[44px] cursor-pointer items-center rounded-full border px-3.5 text-xs font-medium transition-colors"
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
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <div className="min-w-[160px]">
              <GlassToggle
                label={t('bypass.systemApps')}
                color={accentHex}
                checked={showSystemApps}
                onChange={(nextShow) => {
                  setVisibleAppCount(APP_PAGE_SIZE)
                  if (appListRef.current) appListRef.current.scrollTop = 0
                  setShowSystemApps(nextShow)
                }}
              />
            </div>
          </div>

          <div
            ref={appListRef}
            data-bypass-app-list=""
            data-total-filtered={filteredApps.length}
            data-rendered-apps={visibleApps.length}
            className="flex max-h-[460px] flex-col gap-2 overflow-y-auto pr-0.5"
          >
            {visibleApps.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--prisme-ink-muted)]">
                {t('bypass.empty')}
              </p>
            ) : (
              <>
                {visibleApps.map((app) => {
                  const selected = bypassSet.has(app.packageName)
                  const initials = app.label.slice(0, 2).toUpperCase()
                  return (
                    <div
                      key={app.packageName}
                      data-bypass-app-row={app.packageName}
                      className="bento-subpanel prisme-cv-app flex min-h-[56px] items-center justify-between gap-3 rounded-2xl px-3.5 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {app.iconUrl ? (
                          <img
                            src={app.iconUrl}
                            alt=""
                            loading="lazy"
                            className="size-9 shrink-0 rounded-xl object-cover"
                          />
                        ) : (
                          <div
                            className="grid size-9 shrink-0 place-items-center rounded-xl border border-[var(--prisme-border)] text-xs font-semibold"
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

                      <button
                        type="button"
                        role="switch"
                        aria-checked={selected}
                        aria-label={`${app.label} (${app.packageName})`}
                        onClick={() => onToggleBypass(app.packageName)}
                        className="relative inline-flex min-h-[44px] min-w-[54px] shrink-0 cursor-pointer items-center justify-end"
                      >
                        <span
                          className="relative inline-flex h-7 w-12 items-center rounded-full p-0.5 transition-colors"
                          style={{
                            backgroundColor: selected ? accentHex : 'rgba(128, 128, 128, 0.28)',
                          }}
                        >
                          <span
                            className={`inline-block size-6 rounded-full bg-white shadow-sm transition-transform ${
                              selected ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </span>
                      </button>
                    </div>
                  )
                })}
                {hasMoreApps && <div ref={loadMoreRef} data-bypass-load-more="" className="h-4 shrink-0" />}
              </>
            )}
          </div>
        </section>
      </div>

      <GlassDialog
        alert
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>
            {t('profiles.deleteTitle')} ({pendingDelete?.name ?? ''})
          </GlassDialogTitle>
          <GlassDialogDescription>{t('profiles.deleteDesc')}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose
              variant="solid"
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
    </div>
  )
})
