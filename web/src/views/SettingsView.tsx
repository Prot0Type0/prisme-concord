import { memo, useEffect, useRef, useState } from 'react'
import {
  Check,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FolderArchive,
  Globe,
  KeyRound,
  Languages,
  Layers,
  Palette,
  RefreshCw,
  Shield,
  Sparkles,
  SunMoon,
  Trash2,
  Upload,
} from 'lucide-react'
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassCard } from '@/components/liquid-glass/glass-card'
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
import { GlassToggle } from '@/components/GlassToggle'
import { ScrollSafeSlider } from '@/components/ScrollSafeSlider'
import { concordRpc, validateAiBaseUrl } from '@/lib/concord-rpc'
import { formatBytes } from '@/lib/format'
import { useI18n, type LanguagePreference } from '@/lib/i18n'
import { notifyError, notifySuccess } from '@/lib/notify'
import { ACCENT_PRESETS, applyLiteMode, applyOpticalSurfaceVars } from '@/lib/theme'
import type {
  AiProvider,
  AppMetaInfo,
  BypassMode,
  FindProcessMode,
  InstalledPack,
  LogLevel,
  OpticalPreferences,
  ProcessMemoryInfo,
  ThemeMode,
  UpdateCheckResult,
  VpnSettings,
} from '@/lib/types'

export type SettingsCategory = 'general' | 'vpn' | 'core' | 'appearance'

function isValidDelayTestUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (trimmed.length > 512 || /[\s\\]/.test(trimmed) || trimmed.includes('@')) return false
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.username || u.password || u.hash) return false
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    if (!host || host === 'localhost' || host.endsWith('.localhost')) return false
    if (
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^198\.1[89]\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      /^fe[89ab][0-9a-f]:/.test(host) ||
      /^f[cd][0-9a-f]{2}:/.test(host)
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

interface SettingsViewProps {
  initialCategory?: SettingsCategory
  categorySignal?: { category: SettingsCategory; seq: number }
  coreResetKey?: number
  prefs: OpticalPreferences
  vpnSettings: VpnSettings
  processMem: ProcessMemoryInfo | null
  isDark: boolean
  accentHex: string
  packs: InstalledPack[]
  activePackId: string | null
  isNative: boolean
  savedAt: number
  onUpdatePrefs: (patch: Partial<OpticalPreferences>) => void
  onUpdateVpnSettings: (patch: Partial<VpnSettings>) => boolean | Promise<boolean> | void
  onRefreshVpnSettings: () => void
  onOpenAiChat?: () => void
  onClearDnsCache: () => Promise<void>
  onFlushFakeIp: () => Promise<void>
  onUpdateGeoDb: () => Promise<void>
  onSetPressure: (level: 0 | 1 | 2 | 3) => Promise<void>
  onReleaseMemory: () => Promise<void>
  onRefreshMemory: () => void
  onExportPreferences: () => void
  onImportPreferences: (jsonText: string) => void
  onImportPackZipFile: (file: File) => Promise<void>
  onPickNativePackZip: () => Promise<void>
  onActivatePack: (packId: string | null) => void
  onDeletePack: (packId: string) => void
}

const FOLLOW_DEFAULT_URL_SENTINEL = '__follow__'

const DELAY_URL_PRESETS = [
  { value: 'https://www.gstatic.com/generate_204', label: 'Google gstatic (HTTPS 204 · FlClash)' },
  { value: 'http://www.gstatic.com/generate_204', label: 'Google gstatic (HTTP 204 · CMFA)' },
  { value: 'https://cp.cloudflare.com/generate_204', label: 'Cloudflare (HTTPS 204)' },
  { value: 'https://captive.apple.com/hotspot-detect.html', label: 'Apple Captive' },
]

export const SettingsView = memo(function SettingsView({
  initialCategory = 'general',
  categorySignal,
  coreResetKey = 0,
  prefs,
  vpnSettings,
  processMem,
  isDark,
  accentHex,
  packs,
  activePackId,
  isNative,
  savedAt,
  onUpdatePrefs,
  onUpdateVpnSettings,
  onRefreshVpnSettings,
  onOpenAiChat,
  onClearDnsCache,
  onFlushFakeIp,
  onUpdateGeoDb,
  onSetPressure,
  onReleaseMemory,
  onRefreshMemory,
  onExportPreferences,
  onImportPreferences,
  onImportPackZipFile,
  onPickNativePackZip,
  onActivatePack,
  onDeletePack,
}: SettingsViewProps) {
  const { t, langPref, setLangPref } = useI18n()
  const renderCountRef = useRef(0)
  renderCountRef.current += 1
  const [category, setCategory] = useState<SettingsCategory>(
    categorySignal?.category ?? initialCategory
  )
  useEffect(() => {
    if (categorySignal && categorySignal.seq > 0) {
      setCategory(categorySignal.category)
    }
  }, [categorySignal])
  const [pressureLevel, setPressureLevel] = useState<'0' | '1' | '2' | '3'>('0')
  useEffect(() => {
    setPressureLevel('0')
  }, [coreResetKey])
  const [pendingDeletePack, setPendingDeletePack] = useState<InstalledPack | null>(null)
  const [showSavedBadge, setShowSavedBadge] = useState(false)
  const [appMeta] = useState<AppMetaInfo>(() => concordRpc.getAppMeta())
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)
  const [importingPack, setImportingPack] = useState(false)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const jsonInputRef = useRef<HTMLInputElement | null>(null)

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true)
    try {
      const res = await concordRpc.checkForUpdatesAsync()
      setUpdateResult(res)
    } finally {
      setCheckingUpdate(false)
    }
  }

  // Local draft states + 220ms debounce prevent synchronous IPC/storage write storms while dragging sliders or typing
  const [draftTimeoutMs, setDraftTimeoutMs] = useState(vpnSettings.testTimeoutMs)
  const [draftConcurrency, setDraftConcurrency] = useState(vpnSettings.testConcurrency)
  const [draftTestUrl, setDraftTestUrl] = useState(vpnSettings.testUrl)
  const [draftMixedPort, setDraftMixedPort] = useState(String(vpnSettings.mixedPort))
  const [draftGlassTint, setDraftGlassTint] = useState(prefs.glassTint)
  const [draftBackdrop, setDraftBackdrop] = useState(prefs.backdropIntensity)
  const [draftGlassBlur, setDraftGlassBlur] = useState(prefs.glassBlur)
  // BYOK AI Companion drafts (explicit Save prevents mid-typing validation noise)
  const [draftAiBaseUrl, setDraftAiBaseUrl] = useState(vpnSettings.aiBaseUrl)
  const [draftAiModel, setDraftAiModel] = useState(vpnSettings.aiModel)
  const [draftAiPrompt, setDraftAiPrompt] = useState(vpnSettings.aiSystemPrompt)
  const [draftAiKey, setDraftAiKey] = useState('')
  const [savingAiKey, setSavingAiKey] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [customModelMode, setCustomModelMode] = useState(false)

  const vpnDebounceRef = useRef<number | null>(null)
  const pendingVpnPatchRef = useRef<Partial<VpnSettings>>({})
  const prefsDebounceRef = useRef<number | null>(null)
  const pendingPrefsPatchRef = useRef<Partial<OpticalPreferences>>({})
  const modelsFetchSeqRef = useRef(0)
  const vpnSettingsRef = useRef(vpnSettings)
  vpnSettingsRef.current = vpnSettings
  const onUpdateVpnRef = useRef(onUpdateVpnSettings)
  onUpdateVpnRef.current = onUpdateVpnSettings
  const onUpdatePrefsRef = useRef(onUpdatePrefs)
  onUpdatePrefsRef.current = onUpdatePrefs

  const resyncVpnDrafts = (failedPatch: Partial<VpnSettings>) => {
    const cur = vpnSettingsRef.current
    if ('testTimeoutMs' in failedPatch) setDraftTimeoutMs(cur.testTimeoutMs)
    if ('testConcurrency' in failedPatch) setDraftConcurrency(cur.testConcurrency)
    if ('testUrl' in failedPatch) setDraftTestUrl(cur.testUrl)
    if ('mixedPort' in failedPatch) setDraftMixedPort(String(cur.mixedPort))
    if ('aiBaseUrl' in failedPatch) setDraftAiBaseUrl(cur.aiBaseUrl)
    if ('aiModel' in failedPatch) setDraftAiModel(cur.aiModel)
    if ('aiSystemPrompt' in failedPatch) setDraftAiPrompt(cur.aiSystemPrompt)
  }

  const commitVpnSettings = async (patch: Partial<VpnSettings>): Promise<boolean> => {
    const res = await onUpdateVpnRef.current(patch)
    if (res === false) {
      resyncVpnDrafts(patch)
      return false
    }
    return true
  }

  useEffect(() => setDraftTimeoutMs(vpnSettings.testTimeoutMs), [vpnSettings.testTimeoutMs])
  useEffect(() => setDraftConcurrency(vpnSettings.testConcurrency), [vpnSettings.testConcurrency])
  useEffect(() => setDraftTestUrl(vpnSettings.testUrl), [vpnSettings.testUrl])
  useEffect(() => setDraftMixedPort(String(vpnSettings.mixedPort)), [vpnSettings.mixedPort])
  useEffect(() => setDraftGlassTint(prefs.glassTint), [prefs.glassTint])
  useEffect(() => setDraftBackdrop(prefs.backdropIntensity), [prefs.backdropIntensity])
  useEffect(() => setDraftGlassBlur(prefs.glassBlur), [prefs.glassBlur])
  useEffect(() => setDraftAiBaseUrl(vpnSettings.aiBaseUrl), [vpnSettings.aiBaseUrl])
  useEffect(() => setDraftAiModel(vpnSettings.aiModel), [vpnSettings.aiModel])
  useEffect(() => setDraftAiPrompt(vpnSettings.aiSystemPrompt), [vpnSettings.aiSystemPrompt])
  useEffect(() => {
    modelsFetchSeqRef.current += 1
    setFetchingModels(false)
    setFetchedModels((prev) => (prev.length === 0 ? prev : []))
    setCustomModelMode(false)
  }, [vpnSettings.aiProvider])

  const handleSaveAiKey = async (keyToSave: string, autoFetchModels = true): Promise<boolean> => {
    setSavingAiKey(true)
    try {
      const res = await concordRpc.setAiApiKey(keyToSave)
      if (!res.ok) {
        notifyError(res.error || 'Failed to save AI API key')
        return false
      }
      setDraftAiKey('')
      onRefreshVpnSettings()
      notifySuccess(res.aiHasApiKey ? t('settings.ai.apiKeySaved') : t('settings.ai.apiKeyUnset'))
      if (res.aiHasApiKey && autoFetchModels) {
        void handleFetchAiModels(true)
      } else if (!res.aiHasApiKey) {
        setFetchedModels([])
      }
      return true
    } finally {
      setSavingAiKey(false)
    }
  }

  const handleFetchAiModels = async (silent = false) => {
    const providerAtStart = vpnSettingsRef.current.aiProvider
    if (draftAiKey.trim()) {
      const keyOk = await handleSaveAiKey(draftAiKey, false)
      if (!keyOk) return
    }
    const cleanBase = draftAiBaseUrl.trim()
    if (cleanBase !== vpnSettingsRef.current.aiBaseUrl) {
      const baseCheck = validateAiBaseUrl(cleanBase)
      if (!baseCheck.ok) {
        if (!silent) notifyError(baseCheck.error || 'Invalid AI Base URL')
        return
      }
      if (!(await commitVpnSettings({ aiBaseUrl: cleanBase }))) return
    }
    const seq = ++modelsFetchSeqRef.current
    setFetchingModels(true)
    try {
      const res = await concordRpc.listAiModels()
      if (seq !== modelsFetchSeqRef.current || vpnSettingsRef.current.aiProvider !== providerAtStart) {
        return
      }
      setFetchedModels(res.models)
      if (draftAiModel && !res.models.includes(draftAiModel)) {
        setCustomModelMode(true)
      } else {
        setCustomModelMode(false)
      }
      if (!silent) {
        notifySuccess(`${res.models.length} ${t('settings.ai.modelsFetched')}`)
      }
    } catch (err) {
      if (seq !== modelsFetchSeqRef.current || vpnSettingsRef.current.aiProvider !== providerAtStart) {
        return
      }
      if (!silent) {
        notifyError(err instanceof Error ? err.message : 'Failed to fetch AI models')
      }
    } finally {
      if (seq === modelsFetchSeqRef.current) {
        setFetchingModels(false)
      }
    }
  }

  const handleSaveAiConfig = async (): Promise<boolean> => {
    if (draftAiKey.trim()) {
      const keyOk = await handleSaveAiKey(draftAiKey, false)
      if (!keyOk) return false
    }
    const cleanBase = draftAiBaseUrl.trim()
    const baseCheck = validateAiBaseUrl(cleanBase)
    if (!baseCheck.ok) {
      notifyError(baseCheck.error || 'Invalid AI Base URL')
      return false
    }
    const cleanPrompt = draftAiPrompt.trim()
    if (cleanPrompt.length > 800) {
      notifyError('System prompt must be 800 characters or fewer.')
      return false
    }
    return commitVpnSettings({
      aiBaseUrl: cleanBase,
      aiModel: draftAiModel.trim(),
      aiSystemPrompt: cleanPrompt,
    })
  }

  const handleOpenAiChatWithAutoSave = async () => {
    if (draftAiKey.trim()) {
      const keyOk = await handleSaveAiKey(draftAiKey, false)
      if (!keyOk) return
    }
    const dirty =
      draftAiBaseUrl.trim() !== vpnSettings.aiBaseUrl ||
      draftAiModel.trim() !== vpnSettings.aiModel ||
      draftAiPrompt.trim() !== vpnSettings.aiSystemPrompt
    if (dirty && !(await handleSaveAiConfig())) {
      return
    }
    onOpenAiChat?.()
  }

  const scheduleVpnPatch = (patch: Partial<VpnSettings>) => {
    pendingVpnPatchRef.current = { ...pendingVpnPatchRef.current, ...patch }
    if (vpnDebounceRef.current !== null) window.clearTimeout(vpnDebounceRef.current)
    vpnDebounceRef.current = window.setTimeout(() => {
      vpnDebounceRef.current = null
      const toCommit = pendingVpnPatchRef.current
      pendingVpnPatchRef.current = {}
      if (Object.keys(toCommit).length > 0) void commitVpnSettings(toCommit)
    }, 220)
  }

  const schedulePrefsPatch = (patch: Partial<OpticalPreferences>) => {
    pendingPrefsPatchRef.current = { ...pendingPrefsPatchRef.current, ...patch }
    if (prefsDebounceRef.current !== null) window.clearTimeout(prefsDebounceRef.current)
    prefsDebounceRef.current = window.setTimeout(() => {
      prefsDebounceRef.current = null
      const toCommit = pendingPrefsPatchRef.current
      pendingPrefsPatchRef.current = {}
      if (Object.keys(toCommit).length > 0) onUpdatePrefsRef.current(toCommit)
    }, 180)
  }

  useEffect(() => {
    return () => {
      if (vpnDebounceRef.current !== null) {
        window.clearTimeout(vpnDebounceRef.current)
        const pending = pendingVpnPatchRef.current
        pendingVpnPatchRef.current = {}
        if (Object.keys(pending).length > 0) onUpdateVpnRef.current(pending)
      }
      if (prefsDebounceRef.current !== null) {
        window.clearTimeout(prefsDebounceRef.current)
        const pending = pendingPrefsPatchRef.current
        pendingPrefsPatchRef.current = {}
        if (Object.keys(pending).length > 0) onUpdatePrefsRef.current(pending)
      }
    }
  }, [])

  useEffect(() => {
    if (!savedAt) return
    setShowSavedBadge(true)
    const timer = window.setTimeout(() => setShowSavedBadge(false), 1500)
    return () => window.clearTimeout(timer)
  }, [savedAt])

  const handleImportPack = async () => {
    if (isNative) {
      setImportingPack(true)
      try {
        await onPickNativePackZip()
      } finally {
        setImportingPack(false)
      }
      return
    }
    zipInputRef.current?.click()
  }

  const categories: Array<{ id: SettingsCategory; label: string; icon: typeof Globe }> = [
    { id: 'general', label: t('settings.cat.general'), icon: Languages },
    { id: 'vpn', label: t('settings.cat.vpn'), icon: Shield },
    { id: 'core', label: t('settings.cat.core'), icon: Cpu },
    { id: 'appearance', label: t('settings.cat.appearance'), icon: Palette },
  ]

  const trimmedTestUrl = vpnSettings.testUrl.trim()
  const isPresetDelayUrl = DELAY_URL_PRESETS.some((p) => p.value === trimmedTestUrl)
  const delayPresetSelectValue =
    trimmedTestUrl === ''
      ? FOLLOW_DEFAULT_URL_SENTINEL
      : isPresetDelayUrl
        ? trimmedTestUrl
        : 'custom'

  return (
    <div
      data-settings-view=""
      data-render-count={renderCountRef.current}
      className="flex flex-col gap-4"
    >
      {/* FlClash-style clear category header */}
      <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight">{t('settings.title')}</h1>
            <p className="text-xs text-[var(--prisme-ink-muted)]">{t('settings.sub')}</p>
          </div>
          <span
            aria-live="polite"
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-700 transition-opacity duration-200 dark:text-emerald-300 ${
              showSavedBadge ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <Check className="size-3" />
            <span>{t('settings.savedBadge')}</span>
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {categories.map((cat) => {
            const Icon = cat.icon
            const active = category === cat.id
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(cat.id)}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border px-4 text-xs font-medium transition-colors"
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
                <Icon className="size-3.5 shrink-0" />
                <span>{cat.label}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* Category 1: General & Language */}
      {category === 'general' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-5 rounded-[26px] p-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <Languages className="size-4" style={{ color: accentHex }} />
                {t('settings.general.langTitle')}
              </h2>
              <p className="text-xs text-[var(--prisme-ink-muted)]">
                {t('settings.general.langDesc')}
              </p>
            </div>

            <GlassSelect
              label={t('app.lang.label')}
              className="w-full"
              value={langPref}
              onValueChange={(v) => {
                if (v) setLangPref(v as LanguagePreference)
              }}
              options={[
                { value: 'auto', label: t('app.lang.auto') },
                { value: 'zh-CN', label: t('app.lang.zh') },
                { value: 'en', label: t('app.lang.en') },
                { value: 'ja', label: t('app.lang.ja') },
              ]}
            />

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.general.autoConnect')}
                description={t('settings.general.autoConnectDesc')}
                color={accentHex}
                checked={vpnSettings.autoConnect}
                onChange={(checked) => onUpdateVpnSettings({ autoConnect: checked })}
              />
              <GlassToggle
                label={t('settings.general.notifSpeed')}
                description={t('settings.general.notifSpeedDesc')}
                color={accentHex}
                checked={vpnSettings.showNotificationSpeed}
                onChange={(checked) => onUpdateVpnSettings({ showNotificationSpeed: checked })}
              />
            </div>

            <div className="flex flex-col gap-3 border-t border-[var(--prisme-border)] pt-4">
              <div>
                <h3 className="text-sm font-semibold">{t('settings.general.backupTitle')}</h3>
                <p className="text-xs text-[var(--prisme-ink-muted)]">
                  {t('settings.general.backupDesc')}
                </p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <GlassPillButton
                  size="md"
                  icon={<Download className="size-4" />}
                  onClick={onExportPreferences}
                >
                  {t('settings.general.exportJson')}
                </GlassPillButton>
                <GlassPillButton
                  size="md"
                  icon={<Upload className="size-4" />}
                  onClick={() => jsonInputRef.current?.click()}
                >
                  {t('settings.general.importJson')}
                </GlassPillButton>
                <input
                  ref={jsonInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    const reader = new FileReader()
                    reader.onload = () => {
                      if (typeof reader.result === 'string') onImportPreferences(reader.result)
                    }
                    reader.readAsText(file)
                    e.target.value = ''
                  }}
                />
              </div>
            </div>
          </section>

          <section data-delay-settings-card="" className="bento-panel flex flex-col gap-5 rounded-[26px] p-5">
            <h2 className="text-base font-semibold">{t('settings.general.delayTitle')}</h2>

            <GlassSelect
              label={t('settings.general.delayPreset')}
              className="w-full"
              value={delayPresetSelectValue}
              onValueChange={(v) => {
                if (!v || v === 'custom') return
                const nextUrl = v === FOLLOW_DEFAULT_URL_SENTINEL ? '' : v
                setDraftTestUrl(nextUrl)
                delete pendingVpnPatchRef.current.testUrl
                void commitVpnSettings({ testUrl: nextUrl })
              }}
              options={[
                {
                  value: FOLLOW_DEFAULT_URL_SENTINEL,
                  label: t('settings.general.delayFollowDefault'),
                },
                ...DELAY_URL_PRESETS,
                { value: 'custom', label: t('settings.general.delayCustomUrl') },
              ]}
            />

            <div className="flex flex-col gap-1.5">
              <label htmlFor="delay-url-input" className="text-xs font-medium text-[var(--prisme-ink-muted)]">
                {t('settings.general.delayCustomUrl')}
              </label>
              <GlassField
                id="delay-url-input"
                size="lg"
                className="w-full"
                type="url"
                placeholder={t('settings.general.delayFollowPlaceholder')}
                value={draftTestUrl}
                onValueChange={(v) => {
                  setDraftTestUrl(v)
                  const trimmed = v.trim()
                  if (trimmed === '' || isValidDelayTestUrl(trimmed)) {
                    scheduleVpnPatch({ testUrl: trimmed })
                  } else {
                    delete pendingVpnPatchRef.current.testUrl
                  }
                }}
                onBlur={() => {
                  const trimmed = draftTestUrl.trim()
                  delete pendingVpnPatchRef.current.testUrl
                  if (!isValidDelayTestUrl(trimmed)) {
                    notifyError('Delay test URL must be a valid public http:// or https:// URL.')
                    setDraftTestUrl(vpnSettingsRef.current.testUrl)
                    return
                  }
                  if (trimmed !== vpnSettingsRef.current.testUrl) {
                    void commitVpnSettings({ testUrl: trimmed })
                  }
                }}
                clearable
              />
            </div>

            <ScrollSafeSlider
              label={t('settings.general.delayTimeout')}
              min={1500}
              max={15000}
              step={500}
              value={draftTimeoutMs}
              color={accentHex}
              formatValue={(v) => `${v} ms`}
              onChange={(v) => {
                setDraftTimeoutMs(v)
                scheduleVpnPatch({ testTimeoutMs: v })
              }}
            />

            <ScrollSafeSlider
              label={t('settings.general.delayConcurrency')}
              min={1}
              max={32}
              step={1}
              value={draftConcurrency}
              color={accentHex}
              onChange={(v) => {
                setDraftConcurrency(v)
                scheduleVpnPatch({ testConcurrency: v })
              }}
            />
          </section>

          {/* Optional BYOK AI Companion (Default OFF · Isolated Native HTTPS · Explicit Confirmation) */}
          <section
            data-ai-settings-card=""
            className="bento-panel flex flex-col gap-4 rounded-[26px] p-5 min-[720px]:col-span-2"
          >
            <div className="flex flex-col gap-2 min-[560px]:flex-row min-[560px]:items-start min-[560px]:justify-between">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                  <Sparkles className="size-4 shrink-0" style={{ color: accentHex }} />
                  <span>{t('settings.ai.title')}</span>
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
                  {t('settings.ai.sub')}
                </p>
              </div>
              {vpnSettings.aiHasApiKey && (
                <span
                  data-ai-key-badge="saved"
                  className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                >
                  <KeyRound className="size-3" />
                  <span>{t('settings.ai.apiKeySaved')}</span>
                </span>
              )}
            </div>

            <div className="bento-subpanel rounded-2xl p-4">
              <GlassToggle
                label={t('settings.ai.enable')}
                description={t('settings.ai.enableDesc')}
                color={accentHex}
                checked={vpnSettings.aiEnabled}
                onChange={(checked) => onUpdateVpnSettings({ aiEnabled: checked })}
              />
            </div>

            {vpnSettings.aiEnabled && (
              <div
                data-ai-settings-body=""
                className="grid grid-cols-1 gap-4 border-t border-[var(--prisme-border)] pt-4 min-[720px]:grid-cols-2"
              >
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium">{t('settings.ai.provider')}</span>
                    <div className="w-fit max-w-full">
                      <GlassTabs<AiProvider>
                        aria-label={t('settings.ai.provider')}
                        size="md"
                        value={vpnSettings.aiProvider}
                        onValueChange={(v) => {
                          if (!v || v === vpnSettings.aiProvider) return
                          modelsFetchSeqRef.current += 1
                          setDraftAiBaseUrl('')
                          setDraftAiModel('')
                          commitVpnSettings({ aiProvider: v, aiBaseUrl: '', aiModel: '' })
                        }}
                        options={[
                          { value: 'openai', label: t('settings.ai.providerOpenai') },
                          { value: 'deepseek', label: t('settings.ai.providerDeepseek') },
                          { value: 'gemini', label: t('settings.ai.providerGemini') },
                        ]}
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="ai-base-url-input" className="text-xs font-medium">
                      {t('settings.ai.baseUrl')}
                    </label>
                    <GlassField
                      id="ai-base-url-input"
                      size="md"
                      className="w-full"
                      placeholder={
                        vpnSettings.aiProvider === 'gemini'
                          ? t('settings.ai.baseUrlPlaceholderGemini')
                          : vpnSettings.aiProvider === 'deepseek'
                            ? t('settings.ai.baseUrlPlaceholderDeepseek')
                            : t('settings.ai.baseUrlPlaceholderOpenai')
                      }
                      value={draftAiBaseUrl}
                      onValueChange={setDraftAiBaseUrl}
                      clearable
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="ai-model-input" className="text-xs font-medium">
                        {t('settings.ai.model')}
                      </label>
                      <GlassPillButton
                        size="sm"
                        data-ai-fetch-models=""
                        disabled={fetchingModels}
                        icon={<RefreshCw className={fetchingModels ? 'size-3.5 animate-spin' : 'size-3.5'} />}
                        onClick={() => void handleFetchAiModels(false)}
                      >
                        {fetchingModels ? t('settings.ai.fetchingModels') : t('settings.ai.fetchModels')}
                      </GlassPillButton>
                    </div>

                    {fetchedModels.length > 0 && (
                      <div data-ai-model-select-wrap="">
                        <GlassSelect
                          label={t('settings.ai.modelSelectLabel')}
                          className="w-full"
                          value={
                            customModelMode
                              ? '__custom__'
                              : draftAiModel === ''
                                ? ''
                                : fetchedModels.includes(draftAiModel)
                                  ? draftAiModel
                                  : '__custom__'
                          }
                          onValueChange={(v) => {
                            if (v === '__custom__') {
                              setCustomModelMode(true)
                              return
                            }
                            setCustomModelMode(false)
                            const nextModel = v ?? ''
                            setDraftAiModel(nextModel)
                            commitVpnSettings({ aiModel: nextModel })
                          }}
                          options={[
                            { value: '', label: t('settings.ai.modelDefault') },
                            ...fetchedModels.map((id) => ({ value: id, label: id })),
                            { value: '__custom__', label: t('settings.ai.modelCustom') },
                          ]}
                        />
                      </div>
                    )}

                    {(fetchedModels.length === 0 || customModelMode) && (
                      <GlassField
                        id="ai-model-input"
                        size="md"
                        className="w-full"
                        placeholder={
                          vpnSettings.aiProvider === 'gemini'
                            ? t('settings.ai.modelPlaceholderGemini')
                            : vpnSettings.aiProvider === 'deepseek'
                              ? t('settings.ai.modelPlaceholderDeepseek')
                              : t('settings.ai.modelPlaceholderOpenai')
                        }
                        value={draftAiModel}
                        onValueChange={setDraftAiModel}
                      />
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-3">
                  {/* Write-only API Key */}
                  <div className="bento-subpanel flex flex-col gap-2.5 rounded-2xl p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="ai-api-key-input" className="text-xs font-semibold">
                        {t('settings.ai.apiKey')}
                      </label>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          vpnSettings.aiHasApiKey
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]'
                        }`}
                      >
                        {vpnSettings.aiHasApiKey
                          ? t('settings.ai.apiKeySaved')
                          : t('settings.ai.apiKeyUnset')}
                      </span>
                    </div>

                    <GlassField
                      id="ai-api-key-input"
                      type="password"
                      autoComplete="off"
                      size="md"
                      className="w-full"
                      placeholder={t('settings.ai.apiKeyPlaceholder')}
                      value={draftAiKey}
                      onValueChange={setDraftAiKey}
                    />

                    <div className="flex flex-wrap gap-2">
                      <GlassPillButton
                        size="sm"
                        disabled={savingAiKey || !draftAiKey.trim()}
                        onClick={() => void handleSaveAiKey(draftAiKey)}
                      >
                        {t('settings.ai.apiKeySave')}
                      </GlassPillButton>
                      {vpnSettings.aiHasApiKey && (
                        <GlassPillButton
                          size="sm"
                          disabled={savingAiKey}
                          icon={<Trash2 className="size-3.5" />}
                          onClick={() => void handleSaveAiKey('')}
                        >
                          {t('settings.ai.apiKeyClear')}
                        </GlassPillButton>
                      )}
                    </div>

                    <p className="text-[11px] leading-snug text-[var(--prisme-ink-muted)]">
                      {t('settings.ai.apiKeyHint')}
                    </p>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="ai-system-prompt-input" className="text-xs font-medium">
                      {t('settings.ai.systemPrompt')}
                    </label>
                    <textarea
                      id="ai-system-prompt-input"
                      rows={2}
                      maxLength={800}
                      value={draftAiPrompt}
                      onChange={(e) => setDraftAiPrompt(e.target.value)}
                      placeholder={t('settings.ai.systemPromptPlaceholder')}
                      className="w-full rounded-2xl border border-[var(--prisme-border)] bg-black/[0.03] p-2.5 text-xs text-[var(--prisme-ink)] outline-none focus:border-[var(--prisme-accent)] dark:bg-white/[0.04]"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <GlassPillButton size="sm" onClick={() => void handleSaveAiConfig()}>
                      {t('settings.ai.saveConfig')}
                    </GlassPillButton>
                    {onOpenAiChat && (
                      <GlassPillButton
                        size="sm"
                        tone="accent"
                        accentHex={accentHex}
                        icon={<Sparkles className="size-3.5" />}
                        onClick={() => void handleOpenAiChatWithAutoSave()}
                      >
                        {t('companion.aiOpen')}
                      </GlassPillButton>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* GPL-3.0 §5(d) License, Open-Source Credits, Update Check & GitHub Link */}
          <section
            data-about-update-card=""
            className="bento-panel flex flex-col gap-3 rounded-[26px] p-5 min-[720px]:col-span-2"
          >
            <div className="flex flex-col gap-3 min-[560px]:flex-row min-[560px]:items-start min-[560px]:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold tracking-tight">{t('settings.about.title')}</h2>
                  <span
                    className="rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono text-[10px] font-semibold"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                  >
                    v{appMeta.versionName}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed font-medium text-[var(--prisme-ink)]">
                  {t('settings.about.license')}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <GlassPillButton
                  size="md"
                  disabled={checkingUpdate}
                  icon={<RefreshCw className={checkingUpdate ? 'size-4 animate-spin' : 'size-4'} />}
                  onClick={() => void handleCheckUpdates()}
                >
                  {checkingUpdate ? t('settings.about.checking') : t('settings.about.checkUpdates')}
                </GlassPillButton>

                {appMeta.githubUrl && (
                  <GlassPillButton
                    size="md"
                    icon={<ExternalLink className="size-4" />}
                    onClick={() => {
                      const res = concordRpc.openExternalUrl(appMeta.githubUrl)
                      if (!res.ok) notifyError(res.error || 'Unable to open link')
                    }}
                  >
                    {t('settings.about.openGithub')}
                  </GlassPillButton>
                )}
              </div>
            </div>

            {updateResult && (
              <div
                data-update-status={updateResult.status}
                className="bento-subpanel flex flex-col gap-2 rounded-2xl p-3.5 text-xs"
              >
                {updateResult.status === 'up_to_date' && (
                  <p className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-300">
                    <Check className="size-4 shrink-0" />
                    <span>
                      {t('settings.about.upToDate')} (v{updateResult.currentVersion})
                    </span>
                  </p>
                )}

                {updateResult.status === 'update_available' && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold" style={{ color: accentHex }}>
                        {t('settings.about.updateAvailable')}: v{updateResult.latestVersion}
                      </span>
                      {updateResult.releaseUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            const res = concordRpc.openExternalUrl(updateResult.releaseUrl!)
                            if (!res.ok) notifyError(res.error || 'Unable to open link')
                          }}
                          className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors"
                          style={{
                            borderColor: accentHex,
                            backgroundColor: 'var(--prisme-accent-soft)',
                            color: accentHex,
                          }}
                        >
                          <ExternalLink className="size-3.5" />
                          <span>{t('settings.about.openRelease')}</span>
                        </button>
                      )}
                    </div>
                    {updateResult.notes && (
                      <p className="line-clamp-4 whitespace-pre-line text-[11px] leading-relaxed text-[var(--prisme-ink-muted)]">
                        {updateResult.notes}
                      </p>
                    )}
                  </>
                )}

                {updateResult.status === 'no_release' && (
                  <p className="text-[var(--prisme-ink-muted)]">{t('settings.about.noRelease')}</p>
                )}

                {updateResult.status === 'unconfigured' && (
                  <p className="text-[var(--prisme-ink-muted)]">{t('settings.about.unconfigured')}</p>
                )}

                {updateResult.status === 'error' && (
                  <p className="text-rose-700 dark:text-rose-300">
                    {t('settings.about.updateError')}
                    {updateResult.error ? `: ${updateResult.error}` : ''}
                  </p>
                )}
              </div>
            )}

            <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
              {t('settings.about.warranty')}
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--prisme-ink-subtle)]">
              {t('settings.about.credits')}
            </p>
          </section>
        </div>
      )}

      {/* Category 2: VPN & Network */}
      {category === 'vpn' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-5 rounded-[26px] p-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <Shield className="size-4" style={{ color: accentHex }} />
                {t('settings.vpn.routingTitle')}
              </h2>
              <p className="text-xs text-[var(--prisme-ink-muted)]">
                {t('settings.vpn.routingDesc')}
              </p>
            </div>

            <div className="w-fit max-w-full">
              <GlassTabs<BypassMode>
                aria-label={t('settings.vpn.routingTitle')}
                size="lg"
                value={vpnSettings.bypassMode}
                onValueChange={(v) => {
                  if (v) commitVpnSettings({ bypassMode: v })
                }}
                options={[
                  { value: 'blacklist', label: 'Blacklist' },
                  { value: 'whitelist', label: 'Whitelist' },
                ]}
              />
            </div>

            <GlassSelect
              label={t('settings.vpn.mtuLabel')}
              className="w-full"
              value={String(vpnSettings.mtu)}
              onValueChange={(v) => {
                if (v) commitVpnSettings({ mtu: Number(v) })
              }}
              options={[
                { value: '1500', label: '1500 (Standard Mobile)' },
                { value: '1400', label: '1400 (PPPoE / Cellular Safe)' },
                { value: '1380', label: '1380 (Strict Tunnel)' },
                { value: '9000', label: '9000 (Jumbo Frame)' },
              ]}
            />

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.vpn.ipv6')}
                description={t('settings.vpn.ipv6Desc')}
                color={accentHex}
                checked={vpnSettings.ipv6}
                onChange={(checked) => commitVpnSettings({ ipv6: checked })}
              />
              <GlassToggle
                label={t('settings.vpn.bypassLan')}
                description={t('settings.vpn.bypassLanDesc')}
                color={accentHex}
                checked={vpnSettings.bypassLan}
                onChange={(checked) => commitVpnSettings({ bypassLan: checked })}
              />
              <GlassToggle
                label={t('settings.vpn.allowLan')}
                description={t('settings.vpn.allowLanDesc')}
                color={accentHex}
                checked={vpnSettings.allowLan}
                onChange={(checked) => commitVpnSettings({ allowLan: checked })}
              />
            </div>

            <div className="flex flex-col gap-2.5 border-t border-[var(--prisme-border)] pt-4">
              <GlassPopoverSelect
                label={t('settings.vpn.mixedPort')}
                className="w-full"
                value={
                  vpnSettings.mixedPort === 0 ||
                  vpnSettings.mixedPort === 7890 ||
                  vpnSettings.mixedPort === 7891
                    ? String(vpnSettings.mixedPort)
                    : 'custom'
                }
                onValueChange={(v) => {
                  if (v === '0' || v === '7890' || v === '7891') {
                    const num = Number(v)
                    setDraftMixedPort(v)
                    commitVpnSettings({ mixedPort: num })
                  }
                }}
                options={[
                  { value: '0', label: t('settings.vpn.mixedPortInherit') },
                  { value: '7890', label: '7890' },
                  { value: '7891', label: '7891' },
                  { value: 'custom', label: t('settings.vpn.mixedPortCustom') },
                ]}
              />

              <div className="flex flex-col gap-1">
                <label htmlFor="mixed-port-input" className="text-[11px] text-[var(--prisme-ink-muted)]">
                  {t('settings.vpn.mixedPortDesc')}
                </label>
                <GlassField
                  id="mixed-port-input"
                  size="md"
                  className="w-full"
                  inputMode="numeric"
                  placeholder="0"
                  value={draftMixedPort}
                  onValueChange={(raw) => {
                    const digits = raw.replace(/[^0-9]/g, '').slice(0, 5)
                    setDraftMixedPort(digits)
                    if (digits === '') return
                    const parsed = Number.parseInt(digits, 10)
                    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) {
                      scheduleVpnPatch({ mixedPort: parsed })
                    }
                  }}
                  onBlur={() => {
                    if (vpnDebounceRef.current !== null && pendingVpnPatchRef.current.mixedPort !== undefined) {
                      window.clearTimeout(vpnDebounceRef.current)
                      vpnDebounceRef.current = null
                      const toCommit = pendingVpnPatchRef.current
                      pendingVpnPatchRef.current = {}
                      if (Object.keys(toCommit).length > 0) commitVpnSettings(toCommit)
                    }
                    const parsed = Number.parseInt(draftMixedPort, 10)
                    if (
                      draftMixedPort === '' ||
                      !Number.isFinite(parsed) ||
                      parsed < 0 ||
                      parsed > 65535
                    ) {
                      setDraftMixedPort(String(vpnSettingsRef.current.mixedPort))
                    } else if (parsed !== vpnSettingsRef.current.mixedPort) {
                      setDraftMixedPort(String(parsed))
                      commitVpnSettings({ mixedPort: parsed })
                    }
                  }}
                />
              </div>
            </div>
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Database className="size-4" style={{ color: accentHex }} />
              {t('settings.vpn.maintTitle')}
            </h2>

            <div className="flex flex-wrap gap-3">
              <GlassPillButton size="lg" onClick={() => void onClearDnsCache()}>
                {t('settings.vpn.clearDns')}
              </GlassPillButton>
              <GlassPillButton size="lg" onClick={() => void onFlushFakeIp()}>
                {t('settings.vpn.flushFakeIp')}
              </GlassPillButton>
            </div>

            <div className="border-t border-[var(--prisme-border)] pt-4">
              <GlassActionButton
                size="lg"
                material="tinted"
                resetAfter={2200}
                pendingLabel={t('settings.vpn.updatingGeo')}
                successLabel={t('settings.vpn.updatedGeo')}
                className="bg-neutral-900 text-white dark:bg-[#EFE7DA] dark:text-neutral-950"
                onAction={onUpdateGeoDb}
              >
                {t('settings.vpn.updateGeo')}
              </GlassActionButton>
            </div>
          </section>
        </div>
      )}

      {/* Category 3: Core & Isolated :vpn Memory */}
      {category === 'core' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-5 rounded-[26px] p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Cpu className="size-4" style={{ color: accentHex }} />
              {t('settings.core.runtimeTitle')}
            </h2>

            <GlassSelect
              label={t('settings.core.logLevel')}
              className="w-full"
              value={vpnSettings.logLevel}
              onValueChange={(v) => {
                if (v) onUpdateVpnSettings({ logLevel: v as LogLevel })
              }}
              options={[
                { value: 'silent', label: 'Silent' },
                { value: 'error', label: 'Error' },
                { value: 'warning', label: 'Warning' },
                { value: 'info', label: 'Info' },
                { value: 'debug', label: 'Debug' },
              ]}
            />

            <GlassSelect
              label={t('settings.core.findProcess')}
              className="w-full"
              value={vpnSettings.findProcessMode}
              onValueChange={(v) => {
                if (v) onUpdateVpnSettings({ findProcessMode: v as FindProcessMode })
              }}
              options={[
                { value: 'strict', label: 'Strict (Recommended)' },
                { value: 'always', label: 'Always' },
                { value: 'off', label: 'Off' },
              ]}
            />

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.core.unifiedDelay')}
                description={t('settings.core.unifiedDelayDesc')}
                color={accentHex}
                checked={vpnSettings.unifiedDelay}
                onChange={(checked) => onUpdateVpnSettings({ unifiedDelay: checked })}
              />
              <GlassToggle
                label={t('settings.core.tcpConcurrent')}
                description={t('settings.core.tcpConcurrentDesc')}
                color={accentHex}
                checked={vpnSettings.tcpConcurrent}
                onChange={(checked) => onUpdateVpnSettings({ tcpConcurrent: checked })}
              />
            </div>
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
            <div className="flex flex-col gap-3 min-[480px]:flex-row min-[480px]:items-start min-[480px]:justify-between">
              <div className="min-w-0">
                <h2 className="text-base font-semibold">{t('settings.core.memoryTitle')}</h2>
                <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
                  {t('settings.core.memoryDesc')}
                </p>
              </div>
              <GlassPillButton
                size="sm"
                icon={<RefreshCw className="size-3.5" />}
                onClick={onRefreshMemory}
              >
                {t('settings.core.refreshMem')}
              </GlassPillButton>
            </div>

            {processMem && (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="bento-subpanel rounded-2xl p-3.5">
                  <div className="flex items-center justify-between text-[11px] text-[var(--prisme-ink-muted)]">
                    <span>{t('overview.vpnPss')}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                        processMem.vpnProcess.running
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                          : 'bg-neutral-500/15'
                      }`}
                    >
                      {processMem.vpnProcess.running
                        ? t('settings.core.vpnAlive')
                        : t('settings.core.vpnIdle')}
                    </span>
                  </div>
                  <p className="mt-1.5 text-lg font-semibold tabular-nums">
                    {formatBytes(processMem.vpnProcess.totalPssKb * 1024)}
                  </p>
                  <p className="text-[11px] tabular-nums text-[var(--prisme-ink-subtle)]">
                    Native {formatBytes(processMem.vpnProcess.nativePssKb * 1024)} · PID{' '}
                    {processMem.vpnProcess.pid}
                  </p>
                </div>

                <div className="bento-subpanel rounded-2xl p-3.5">
                  <div className="text-[11px] text-[var(--prisme-ink-muted)]">
                    {t('overview.uiPss')}
                  </div>
                  <p className="mt-1.5 text-lg font-semibold tabular-nums">
                    {formatBytes(processMem.uiProcess.totalPssKb * 1024)}
                  </p>
                  <p className="text-[11px] tabular-nums text-[var(--prisme-ink-subtle)]">
                    WebGL {formatBytes(processMem.uiProcess.graphicsPssKb * 1024)} · PID{' '}
                    {processMem.uiProcess.pid}
                  </p>
                </div>
              </div>
            )}

            <GlassSelect
              label={t('settings.core.pressureLabel')}
              className="w-full"
              value={pressureLevel}
              onValueChange={(v) => {
                if (v === '0' || v === '1' || v === '2' || v === '3') {
                  setPressureLevel(v)
                  void onSetPressure(Number(v) as 0 | 1 | 2 | 3)
                }
              }}
              options={[
                { value: '0', label: t('settings.core.pressure0') },
                { value: '1', label: t('settings.core.pressure1') },
                { value: '2', label: t('settings.core.pressure2') },
                { value: '3', label: t('settings.core.pressure3') },
              ]}
            />

            <div>
              <GlassActionButton
                size="lg"
                material="tinted"
                resetAfter={1800}
                pendingLabel={t('settings.core.releasing')}
                successLabel={t('settings.core.released')}
                className="bg-neutral-900 text-white dark:bg-[#EFE7DA] dark:text-neutral-950"
                onAction={onReleaseMemory}
              >
                {t('settings.core.releaseMem')}
              </GlassActionButton>
            </div>
          </section>
        </div>
      )}

      {/* Category 4: Appearance & Open `.zip` Companion Packs */}
      {category === 'appearance' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <section className="bento-panel flex flex-col gap-5 rounded-[26px] p-5">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                  <Palette className="size-4" style={{ color: accentHex }} />
                  {t('studio.title')}
                </h2>
                <p className="text-xs text-[var(--prisme-ink-muted)]">{t('studio.sub')}</p>
              </div>

              <div className="flex flex-col gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--prisme-ink-muted)]">
                  <SunMoon className="size-3.5" />
                  {t('studio.appearanceMode')}
                </span>
                <div className="w-fit max-w-full">
                  <GlassTabs<ThemeMode>
                    aria-label={t('studio.appearanceMode')}
                    size="lg"
                    value={prefs.themeMode}
                    onValueChange={(next) => {
                      if (next) onUpdatePrefs({ themeMode: next })
                    }}
                    options={[
                      { value: 'light', label: t('studio.light') },
                      { value: 'dark', label: t('studio.dark') },
                      { value: 'system', label: t('studio.system') },
                    ]}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2.5">
                <span className="text-xs font-medium text-[var(--prisme-ink-muted)]">
                  {t('studio.accent')}
                </span>
                <div className="flex flex-wrap items-center gap-2.5">
                  {ACCENT_PRESETS.map((preset) => {
                    const swatch = isDark ? preset.darkHex : preset.lightHex
                    const selected = prefs.accentId === preset.id
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-label={preset.name}
                        aria-pressed={selected}
                        onClick={() => onUpdatePrefs({ accentId: preset.id })}
                        className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-medium transition-colors"
                        style={{
                          borderColor: selected ? swatch : 'var(--prisme-border)',
                          backgroundColor: selected
                            ? `color-mix(in srgb, ${swatch} 16%, transparent)`
                            : 'transparent',
                        }}
                      >
                        <span
                          className="grid size-4 place-items-center rounded-full text-white"
                          style={{ backgroundColor: swatch }}
                        >
                          {selected && <Check className="size-2.5" />}
                        </span>
                        <span>{preset.name.split(' ')[0]}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-5 border-t border-[var(--prisme-border)] pt-4">
                <div data-optical-slider="backdrop">
                  <ScrollSafeSlider
                    label={t('studio.backdrop')}
                    min={0}
                    max={100}
                    step={2}
                    value={draftBackdrop}
                    color={accentHex}
                    formatValue={(v) => `${v}%`}
                    onChange={(v) => {
                      setDraftBackdrop(v)
                      applyOpticalSurfaceVars(isDark, {
                        glassTint: draftGlassTint,
                        glassBlur: draftGlassBlur,
                        backdropIntensity: v,
                      })
                      schedulePrefsPatch({ backdropIntensity: v })
                    }}
                  />
                </div>
                <div data-optical-slider="tint">
                  <ScrollSafeSlider
                    label={t('studio.glassTint')}
                    min={18}
                    max={92}
                    step={2}
                    value={draftGlassTint}
                    color={accentHex}
                    formatValue={(v) => `${v}%`}
                    onChange={(v) => {
                      setDraftGlassTint(v)
                      applyOpticalSurfaceVars(isDark, {
                        glassTint: v,
                        glassBlur: draftGlassBlur,
                        backdropIntensity: draftBackdrop,
                      })
                      schedulePrefsPatch({ glassTint: v })
                    }}
                  />
                </div>
                <div data-optical-slider="blur">
                  <ScrollSafeSlider
                    label={t('studio.blur')}
                    min={0}
                    max={12}
                    step={1}
                    value={draftGlassBlur}
                    color={accentHex}
                    formatValue={(v) => `${v} px`}
                    onChange={(v) => {
                      setDraftGlassBlur(v)
                      applyOpticalSurfaceVars(isDark, {
                        glassTint: draftGlassTint,
                        glassBlur: v,
                        backdropIntensity: draftBackdrop,
                      })
                      schedulePrefsPatch({ glassBlur: v })
                    }}
                  />
                </div>

                <GlassToggle
                  label={t('studio.batterySaver')}
                  description={t('studio.batterySaverDesc')}
                  color={accentHex}
                  checked={prefs.reducedEffects}
                  onChange={(checked) => {
                    applyLiteMode(checked)
                    onUpdatePrefs({ reducedEffects: checked })
                  }}
                />
              </div>

              <div
                className="relative overflow-hidden rounded-3xl p-5"
                style={{
                  background: isDark
                    ? `linear-gradient(135deg, color-mix(in srgb, ${accentHex} 42%, #111827), #1e293b 55%, #0f172a)`
                    : `linear-gradient(135deg, color-mix(in srgb, ${accentHex} 34%, #f7f0e4), #e9dfd0 55%, #f5ede2)`,
                }}
              >
                <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                  <span
                    className="absolute -top-6 -left-4 size-28 rounded-full opacity-70"
                    style={{ backgroundColor: accentHex }}
                  />
                  <span className="absolute right-4 -bottom-8 size-32 rounded-full bg-sky-400/50" />
                </div>

                <GlassCard
                  tint={Math.max(0.18, Math.min(0.92, draftGlassTint / 100))}
                  blur={draftGlassBlur}
                  optics={
                    isDark
                      ? { tintColor: '#121824', borderColor: '#ffffff', borderAlpha: 0.14 }
                      : { tintColor: '#fffdf9', borderColor: '#2d241a', borderAlpha: 0.1 }
                  }
                  className="relative flex items-center justify-between gap-3 rounded-2xl p-4"
                >
                  <div>
                    <p className="text-xs font-semibold">{t('studio.previewTitle')}</p>
                    <p className="mt-0.5 text-[11px] opacity-70">
                      {draftBackdrop}% · {draftGlassTint}% · {draftGlassBlur}px
                    </p>
                  </div>
                  <Sparkles className="size-4 shrink-0" />
                </GlassCard>
              </div>
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                  <FolderArchive className="size-4" style={{ color: accentHex }} />
                  {t('studio.packsTitle')}
                </h2>
                <p className="text-xs text-[var(--prisme-ink-muted)]">{t('studio.packsSub')}</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <GlassButton
                  size="lg"
                  material="tinted"
                  disabled={importingPack}
                  className="bg-neutral-900 text-white dark:bg-[#EFE7DA] dark:text-neutral-950"
                  onClick={() => void handleImportPack()}
                >
                  {importingPack ? t('studio.importing') : t('studio.importPack')}
                </GlassButton>

                <input
                  ref={zipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (!file) return
                    setImportingPack(true)
                    try {
                      await onImportPackZipFile(file)
                    } finally {
                      setImportingPack(false)
                    }
                  }}
                />
              </div>

              <div className="flex flex-col gap-2.5">
                <div
                  className="bento-subpanel flex flex-col gap-3 rounded-2xl p-4 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between"
                  style={
                    activePackId === null
                      ? {
                          borderColor: accentHex,
                          boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 40%, transparent)`,
                        }
                      : undefined
                  }
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{t('studio.builtinName')}</span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-black/[0.06] px-2 py-0.5 text-[10px] font-medium dark:bg-white/[0.1]">
                        {t('studio.builtinTag')}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--prisme-ink-muted)]">
                      {t('studio.builtinDesc')}
                    </p>
                  </div>

                  <GlassPillButton
                    size="md"
                    tone={activePackId === null ? 'active' : 'default'}
                    onClick={() => onActivatePack(null)}
                  >
                    {activePackId === null ? t('profiles.active') : t('studio.use')}
                  </GlassPillButton>
                </div>

                {packs.map((pack) => {
                  const isActive = pack.id === activePackId
                  const hasWallpapers = Boolean(
                    pack.manifest.wallpapers && Object.values(pack.manifest.wallpapers).some(Boolean)
                  )
                  const hasLive2d = Boolean(
                    pack.manifest.companion?.live2dManifest ||
                      (pack.manifest.companion?.variants?.length ?? 0) > 0
                  )
                  return (
                    <div
                      key={pack.id}
                      className="bento-subpanel flex flex-col gap-3 rounded-2xl p-4"
                      style={
                        isActive
                          ? {
                              borderColor: accentHex,
                              boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 40%, transparent)`,
                            }
                          : undefined
                      }
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{pack.name}</p>
                        <p className="mt-0.5 text-xs text-[var(--prisme-ink-muted)]">
                          {pack.author || t('stage.localArchive')} · v{pack.manifest.schemaVersion}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {hasWallpapers && (
                            <span className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[10px] font-medium dark:bg-white/[0.1]">
                              Multi-Aspect Wallpaper
                            </span>
                          )}
                          {hasLive2d && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                            >
                              <Layers className="size-2.5" />
                              WebGL Live2D
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--prisme-border)] pt-2.5">
                        <GlassPillButton
                          size="sm"
                          tone={isActive ? 'active' : 'default'}
                          onClick={() => onActivatePack(isActive ? null : pack.id)}
                        >
                          {isActive ? t('profiles.active') : t('studio.activate')}
                        </GlassPillButton>
                        <GlassPillButton
                          size="sm"
                          icon={<Trash2 className="size-3.5" />}
                          onClick={() => setPendingDeletePack(pack)}
                        >
                          {t('studio.remove')}
                        </GlassPillButton>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="bento-subpanel rounded-2xl p-4 text-xs">
                <p className="font-semibold">{t('studio.specTitle')}</p>
                <pre className="mt-2 overflow-x-auto rounded-xl bg-black/[0.05] p-3 font-mono text-[11px] leading-relaxed dark:bg-white/[0.06]">
{`my-pack.zip
├── pack.json         # schemaVersion: 1
├── wallpapers/       # desktop/fold/mobile .webp
└── companion/
    ├── manifest.json # Soft-mesh Live2D rig
    └── layers/*.webp # RGBA textures <= 512px`}
                </pre>
                <p className="mt-2 text-[11px] text-[var(--prisme-ink-muted)]">
                  {t('studio.specFoot')}
                </p>
              </div>
            </section>
          </div>
        </div>
      )}

      <GlassDialog
        alert
        open={pendingDeletePack !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeletePack(null)
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>
            {t('studio.removeTitle')} ({pendingDeletePack?.name ?? ''})
          </GlassDialogTitle>
          <GlassDialogDescription>{t('studio.removeDesc')}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose
              variant="solid"
              onClick={() => {
                if (pendingDeletePack) onDeletePack(pendingDeletePack.id)
                setPendingDeletePack(null)
              }}
            >
              {t('studio.removeConfirm')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  )
})
