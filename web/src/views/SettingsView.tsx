import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Database,
  Download,
  Eraser,
  ExternalLink,
  FlaskConical,
  FolderArchive,
  Globe,
  KeyRound,
  Languages,
  Layers,
  Loader2,
  MemoryStick,
  Palette,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  SunMoon,
  Trash2,
  Upload,
} from 'lucide-react'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button'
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
import { concordRpc, isPublicHttpUrl, validateAiBaseUrl } from '@/lib/concord-rpc'
import { formatBytes } from '@/lib/format'
import { GLASS_TAB_HIGHLIGHT, HERO_OPTICS, MODAL_OPTICS } from '@/lib/glass-optics'
import { useI18n, type LanguagePreference } from '@/lib/i18n'
import type { LocalLabSubTab } from '@/lib/local-companion'
import { notifyError, notifySuccess } from '@/lib/notify'
import {
  ACCENT_PRESETS,
  DEFAULT_OPTICAL_PREFS,
  applyLiteMode,
  applyOpticalSurfaceVars,
} from '@/lib/theme'
import type {
  AiProvider,
  AppMetaInfo,
  BypassMode,
  FindProcessMode,
  InstalledPack,
  LogLevel,
  OpticalPreferences,
  ProcessMemoryInfo,
  TabTransitionStyle,
  ThemeMode,
  UpdateCheckResult,
  VpnSettings,
  VpnState,
} from '@/lib/types'

export type SettingsCategory = 'general' | 'vpn' | 'core' | 'appearance'

type MaintenanceKey = 'dns' | 'fakeIp' | 'geo'
type MaintenanceState = 'idle' | 'busy' | 'done'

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

/** Strips internal RPC identifiers such as "(core.setPressure)" from user-facing labels. */
function stripRpcSuffix(label: string): string {
  return label.replace(/\s*[(（][a-z]+\.[A-Za-z]+[)）]\s*$/, '').trim()
}

/** Mixed port contract shared with the core: 0 inherits the YAML port, otherwise 1024..65535. */
function isValidMixedPort(value: number): boolean {
  return Number.isInteger(value) && (value === 0 || (value >= 1024 && value <= 65535))
}

function isValidDelayTestUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  return isPublicHttpUrl(trimmed)
}

const LITE_TAB_SIZES = {
  sm: 'h-7 px-3 text-xs gap-1.5',
  md: 'h-8 px-3.5 text-[13px] gap-1.5',
  lg: 'h-10 px-4 text-sm gap-2',
} as const

function LiteSegmentedTabs<T extends string>({
  options,
  value,
  onValueChange,
  'aria-label': ariaLabel,
  size = 'md',
  className = '',
}: {
  options: ReadonlyArray<{ value: T; label: ReactNode }>
  value: T
  onValueChange: (next: T) => void
  'aria-label': string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`relative isolate inline-flex items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08] ${className}`}
    >
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onValueChange(opt.value)}
            className={`relative inline-flex cursor-pointer items-center justify-center rounded-full font-semibold whitespace-nowrap transition-[transform,color,background-color,box-shadow] duration-200 select-none active:scale-[0.97] ${LITE_TAB_SIZES[size]} ${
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
  )
}

function LiteActionButton({
  children,
  onAction,
  pendingLabel,
  successLabel,
  resetAfter = 1800,
  icon,
  disabled = false,
  className = '',
  ...rest
}: {
  children: ReactNode
  onAction: () => unknown
  pendingLabel?: ReactNode
  successLabel?: ReactNode
  resetAfter?: number
  icon?: ReactNode
  disabled?: boolean
  className?: string
  [key: `data-${string}`]: string | undefined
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
    } catch {
      if (aliveRef.current) setStatus('idle')
    }
  }

  return (
    <button
      type="button"
      disabled={disabled || status === 'pending'}
      onClick={() => void handleClick()}
      className={`lg-press inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold whitespace-nowrap shadow-sm transition-[transform,color,background-color,border-color,opacity] duration-150 select-none active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
      {...rest}
    >
      {status === 'pending' ? (
        <Loader2 className="size-4 shrink-0 animate-spin" />
      ) : status === 'success' ? (
        <Check className="size-4 shrink-0" />
      ) : (
        icon && <span className="inline-flex shrink-0 items-center">{icon}</span>
      )}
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

interface SettingsViewProps {
  /** Keep-alive visibility; leaving the tab auto-commits validated AI text drafts. */
  isActive?: boolean
  /** False while a tab switch transition is gliding so WebGL2 hosts defer hydration. */
  tabSettled?: boolean
  appHidden?: boolean
  vpnState?: VpnState
  bypassDirty?: boolean
  initialCategory?: SettingsCategory
  categorySignal?: { category: SettingsCategory; seq: number }
  onCategoryChange?: (category: SettingsCategory) => void
  coreResetKey?: number
  prefs: OpticalPreferences
  vpnSettings: VpnSettings
  processMem: ProcessMemoryInfo | null
  isDark: boolean
  accentHex: string
  packs: InstalledPack[]
  activePackId: string | null
  presetAvatarEnabled?: boolean
  onSetPresetAvatarEnabled?: (enabled: boolean) => void
  builtinPresetPack?: InstalledPack
  bypassCount?: number
  isNative: boolean
  savedAt: number
  onUpdatePrefs: (patch: Partial<OpticalPreferences>) => void
  onUpdateVpnSettings: (patch: Partial<VpnSettings>) => boolean | Promise<boolean> | void
  onRefreshVpnSettings: () => void
  onRestartVpn?: () => Promise<void>
  onResetAppearance?: () => void
  onBuildDiagnosticsSummary?: () => string
  onOpenAiChat?: () => void
  onOpenProfiles?: () => void
  onOpenLab?: () => void
  onOpenNetworkInspector?: (subTab: LocalLabSubTab) => void
  labCardFocusSeq?: number
  onConsumeLabCardFocus?: () => void
  onClearDnsCache: () => Promise<void>
  onFlushFakeIp: () => Promise<void>
  onUpdateGeoDb: () => Promise<void>
  onSetPressure: (level: 0 | 1 | 2 | 3) => Promise<void>
  onReleaseMemory: () => Promise<void>
  onRefreshMemory: () => void
  onExportPreferences: () => void
  onImportPreferences: (jsonText: string) => void
  onPickNativePreferencesJson?: () => Promise<void>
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
  isActive = true,
  tabSettled = true,
  appHidden = false,
  vpnState,
  bypassDirty = false,
  initialCategory = 'general',
  categorySignal,
  onCategoryChange,
  coreResetKey = 0,
  prefs,
  vpnSettings,
  processMem,
  isDark,
  accentHex,
  packs,
  activePackId,
  presetAvatarEnabled,
  onSetPresetAvatarEnabled,
  builtinPresetPack,
  bypassCount = 0,
  isNative,
  savedAt,
  onUpdatePrefs,
  onUpdateVpnSettings,
  onRefreshVpnSettings,
  onRestartVpn,
  onResetAppearance,
  onBuildDiagnosticsSummary,
  onOpenAiChat,
  onOpenProfiles,
  onOpenLab,
  onOpenNetworkInspector,
  labCardFocusSeq = 0,
  onConsumeLabCardFocus,
  onClearDnsCache,
  onFlushFakeIp,
  onUpdateGeoDb,
  onSetPressure,
  onReleaseMemory,
  onRefreshMemory,
  onExportPreferences,
  onImportPreferences,
  onPickNativePreferencesJson,
  onImportPackZipFile,
  onPickNativePackZip,
  onActivatePack,
  onDeletePack,
}: SettingsViewProps) {
  const { t, langPref, setLangPref } = useI18n()
  const staticGlassLive = isActive && !appHidden && !prefs.reducedEffects
  const buttonGlassLive = staticGlassLive && tabSettled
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
  useEffect(() => {
    onCategoryChange?.(category)
  }, [category, onCategoryChange])
  const onConsumeLabCardFocusRef = useRef(onConsumeLabCardFocus)
  onConsumeLabCardFocusRef.current = onConsumeLabCardFocus
  const labCardRef = useRef<HTMLElement | null>(null)
  const handledLabFocusSeqRef = useRef(0)
  const labHighlightTimerRef = useRef<number | null>(null)
  const [labCardHighlighted, setLabCardHighlighted] = useState(false)
  useEffect(() => {
    return () => {
      if (labHighlightTimerRef.current !== null) {
        window.clearTimeout(labHighlightTimerRef.current)
        labHighlightTimerRef.current = null
      }
    }
  }, [])
  useEffect(() => {
    if (!isActive) {
      if (labHighlightTimerRef.current !== null) {
        window.clearTimeout(labHighlightTimerRef.current)
        labHighlightTimerRef.current = null
      }
      setLabCardHighlighted(false)
      return
    }
    if (labCardFocusSeq <= 0 || labCardFocusSeq === handledLabFocusSeqRef.current) return
    const rafId = window.requestAnimationFrame(() => {
      handledLabFocusSeqRef.current = labCardFocusSeq
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      labCardRef.current?.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'center',
      })
      onConsumeLabCardFocusRef.current?.()
      if (labHighlightTimerRef.current !== null) {
        window.clearTimeout(labHighlightTimerRef.current)
      }
      setLabCardHighlighted(true)
      labHighlightTimerRef.current = window.setTimeout(() => {
        labHighlightTimerRef.current = null
        setLabCardHighlighted(false)
      }, 1600)
    })
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [isActive, labCardFocusSeq])
  const [restartingVpn, setRestartingVpn] = useState(false)
  const [pressureLevel, setPressureLevel] = useState<'0' | '1' | '2' | '3'>('0')
  const pressureSeqRef = useRef(0)
  const pressureResetSeqRef = useRef(0)
  const committedPressureRef = useRef<{ seq: number; level: '0' | '1' | '2' | '3' }>({
    seq: 0,
    level: '0',
  })
  useEffect(() => {
    const resetSeq = ++pressureSeqRef.current
    pressureResetSeqRef.current = resetSeq
    committedPressureRef.current = { seq: resetSeq, level: '0' }
    setPressureLevel('0')
  }, [coreResetKey])
  const [pendingDeletePack, setPendingDeletePack] = useState<InstalledPack | null>(null)
  const [showSavedBadge, setShowSavedBadge] = useState(false)
  const [appMeta] = useState<AppMetaInfo>(() => concordRpc.getAppMeta())
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)
  const [importingPack, setImportingPack] = useState(false)
  const [maintenance, setMaintenance] = useState<Record<MaintenanceKey, MaintenanceState>>({
    dns: 'idle',
    fakeIp: 'idle',
    geo: 'idle',
  })
  const maintenanceTimersRef = useRef<Partial<Record<MaintenanceKey, number>>>({})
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
  const draftTestUrlRef = useRef(draftTestUrl)
  draftTestUrlRef.current = draftTestUrl
  const draftMixedPortRef = useRef(draftMixedPort)
  draftMixedPortRef.current = draftMixedPort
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
  const fetchingModelsRef = useRef(false)
  const vpnSettingsRef = useRef(vpnSettings)
  vpnSettingsRef.current = vpnSettings
  const onUpdateVpnRef = useRef(onUpdateVpnSettings)
  onUpdateVpnRef.current = onUpdateVpnSettings
  const onUpdatePrefsRef = useRef(onUpdatePrefs)
  onUpdatePrefsRef.current = onUpdatePrefs
  // Latest AI text & key drafts for blur / tab-leave auto-commit (read from effects without stale closures)
  const aiCardRef = useRef<HTMLElement | null>(null)
  const aiDraftsRef = useRef({
    baseUrl: draftAiBaseUrl,
    model: draftAiModel,
    prompt: draftAiPrompt,
    apiKey: draftAiKey,
  })
  aiDraftsRef.current = {
    baseUrl: draftAiBaseUrl,
    model: draftAiModel,
    prompt: draftAiPrompt,
    apiKey: draftAiKey,
  }
  const aiQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const aiProviderEpochRef = useRef(0)
  const onRefreshVpnRef = useRef(onRefreshVpnSettings)
  onRefreshVpnRef.current = onRefreshVpnSettings
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const enqueueAiOp = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = aiQueueRef.current.then(task, task)
    aiQueueRef.current = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }, [])

  const isAiDirty =
    draftAiBaseUrl.trim() !== vpnSettings.aiBaseUrl ||
    draftAiModel.trim() !== vpnSettings.aiModel ||
    draftAiPrompt.trim() !== vpnSettings.aiSystemPrompt ||
    draftAiKey.trim().length > 0

  const shouldSkipAiBlurCommit = (e: React.FocusEvent): boolean => {
    if (typeof document !== 'undefined' && document.hidden) return true
    const next = e.relatedTarget as HTMLElement | null
    if (!next || !aiCardRef.current?.contains(next)) return false
    return Boolean(
      next.closest(
        '[data-ai-provider-tabs], [data-ai-save-config], [data-ai-open-chat], [data-ai-fetch-models], [data-ai-key-actions]'
      )
    )
  }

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

  const handleRestartVpnFromBanner = async () => {
    if (!onRestartVpn || restartingVpn) return
    setRestartingVpn(true)
    try {
      await onRestartVpn()
    } catch {
      // Error toast is already surfaced by App.handleRestartVpn; banner remains visible on failure.
    } finally {
      if (mountedRef.current) setRestartingVpn(false)
    }
  }

  const saveAiKeyCore = useCallback(
    async (keyToSave: string, autoFetchModels: boolean, silent: boolean): Promise<boolean> => {
      if (mountedRef.current) setSavingAiKey(true)
      try {
        const res = await concordRpc.setAiApiKey(keyToSave)
        if (!res.ok) {
          if (!silent) notifyError(res.error || t('errors.aiKeySaveFailed'))
          return false
        }
        // Invalidate any in-flight model fetch bound to the previous API key before clearing/refetching.
        modelsFetchSeqRef.current += 1
        fetchingModelsRef.current = false
        if (mountedRef.current) {
          setFetchingModels(false)
          setDraftAiKey((prev) => (prev === keyToSave ? '' : prev))
          if (!res.aiHasApiKey) setFetchedModels([])
        }
        if (aiDraftsRef.current.apiKey === keyToSave) {
          aiDraftsRef.current.apiKey = ''
        }
        onRefreshVpnRef.current()
        if (!silent) {
          notifySuccess(
            res.aiHasApiKey ? t('settings.ai.apiKeySaved') : t('settings.ai.apiKeyUnset')
          )
        }
        if (res.aiHasApiKey && autoFetchModels) {
          void handleFetchAiModels(true)
        }
        return true
      } finally {
        if (mountedRef.current) setSavingAiKey(false)
      }
    },
    [t]
  )

  /**
   * Serialized silent auto-commit for validated AI text & API-key drafts on blur / tab leave.
   * Re-reads latest drafts inside the serial queue so rapid edits or provider switches never race.
   */
  const commitValidAiTextDrafts = useCallback((): Promise<void> => {
    const capturedEpoch = aiProviderEpochRef.current
    return enqueueAiOp(async () => {
      if (capturedEpoch !== aiProviderEpochRef.current) return
      const drafts = aiDraftsRef.current
      const pendingKey = drafts.apiKey.trim()
      if (pendingKey.length > 0) {
        await saveAiKeyCore(drafts.apiKey, false, true)
      }
      if (capturedEpoch !== aiProviderEpochRef.current) return
      const latestCur = vpnSettingsRef.current
      const latestDrafts = aiDraftsRef.current
      const patch: Partial<VpnSettings> = {}
      const cleanBase = latestDrafts.baseUrl.trim()
      if (cleanBase !== latestCur.aiBaseUrl && validateAiBaseUrl(cleanBase).ok) {
        patch.aiBaseUrl = cleanBase
      }
      const cleanModel = latestDrafts.model.trim()
      if (cleanModel !== latestCur.aiModel) patch.aiModel = cleanModel
      const cleanPrompt = latestDrafts.prompt.trim()
      if (cleanPrompt !== latestCur.aiSystemPrompt && cleanPrompt.length <= 800) {
        patch.aiSystemPrompt = cleanPrompt
      }
      if (Object.keys(patch).length === 0) return
      await onUpdateVpnRef.current(patch)
    })
  }, [enqueueAiOp, saveAiKeyCore])

  const commitValidAiTextDraftsRef = useRef(commitValidAiTextDrafts)
  commitValidAiTextDraftsRef.current = commitValidAiTextDrafts

  const flushPendingDebouncesAndDrafts = useCallback(() => {
    if (vpnDebounceRef.current !== null) {
      window.clearTimeout(vpnDebounceRef.current)
      vpnDebounceRef.current = null
      const pending = pendingVpnPatchRef.current
      pendingVpnPatchRef.current = {}
      if (Object.keys(pending).length > 0) void commitVpnSettings(pending)
    }
    if (prefsDebounceRef.current !== null) {
      window.clearTimeout(prefsDebounceRef.current)
      prefsDebounceRef.current = null
      const pending = pendingPrefsPatchRef.current
      pendingPrefsPatchRef.current = {}
      if (Object.keys(pending).length > 0) onUpdatePrefsRef.current(pending)
    }
    const trimmedUrl = draftTestUrlRef.current.trim()
    if (!isValidDelayTestUrl(trimmedUrl)) {
      setDraftTestUrl(vpnSettingsRef.current.testUrl)
    }
    const parsedPort =
      draftMixedPortRef.current === '' ? Number.NaN : Number.parseInt(draftMixedPortRef.current, 10)
    if (!isValidMixedPort(parsedPort)) {
      setDraftMixedPort(String(vpnSettingsRef.current.mixedPort))
    }
    void commitValidAiTextDraftsRef.current()
  }, [])

  // Keep-alive hides this tab instead of unmounting it: flush debounces, resync invalid drafts & close dialogs
  const prevIsActiveRef = useRef(isActive)
  useEffect(() => {
    if (prevIsActiveRef.current && !isActive) {
      setPendingDeletePack(null)
      flushPendingDebouncesAndDrafts()
    }
    prevIsActiveRef.current = isActive
  }, [isActive, flushPendingDebouncesAndDrafts])

  // Backgrounding skips blur handlers (`document.hidden === true`), so flush & heal invalid drafts here too
  const prevAppHiddenRef = useRef(appHidden)
  useEffect(() => {
    if (!prevAppHiddenRef.current && appHidden) {
      flushPendingDebouncesAndDrafts()
    }
    prevAppHiddenRef.current = appHidden
  }, [appHidden, flushPendingDebouncesAndDrafts])

  const handleSelectCategory = (next: SettingsCategory) => {
    if (next === category) return
    if (category === 'general') void commitValidAiTextDrafts()
    setCategory(next)
    onCategoryChange?.(next)
  }

  const runMaintenance = async (key: MaintenanceKey, action: () => Promise<void>) => {
    if (maintenance[key] === 'busy') return
    const pendingTimer = maintenanceTimersRef.current[key]
    if (pendingTimer !== undefined) window.clearTimeout(pendingTimer)
    setMaintenance((prev) => ({ ...prev, [key]: 'busy' }))
    try {
      await action()
      setMaintenance((prev) => ({ ...prev, [key]: 'done' }))
      maintenanceTimersRef.current[key] = window.setTimeout(() => {
        delete maintenanceTimersRef.current[key]
        setMaintenance((prev) => ({ ...prev, [key]: 'idle' }))
      }, 1800)
    } catch {
      // The shell handler already surfaces a localized error toast.
      setMaintenance((prev) => ({ ...prev, [key]: 'idle' }))
    }
  }

  const commitMixedPortDraft = () => {
    if (typeof document !== 'undefined' && document.hidden) return
    if (pendingVpnPatchRef.current.mixedPort !== undefined) {
      delete pendingVpnPatchRef.current.mixedPort
      if (vpnDebounceRef.current !== null && Object.keys(pendingVpnPatchRef.current).length === 0) {
        window.clearTimeout(vpnDebounceRef.current)
        vpnDebounceRef.current = null
      }
    }
    const current = vpnSettingsRef.current.mixedPort
    const parsed = draftMixedPort === '' ? Number.NaN : Number.parseInt(draftMixedPort, 10)
    if (!isValidMixedPort(parsed)) {
      notifyError(t('errors.invalidMixedPort'))
      setDraftMixedPort(String(current))
      return
    }
    setDraftMixedPort(String(parsed))
    if (parsed !== current) void commitVpnSettings({ mixedPort: parsed })
  }

  const isInputFocused = (id: string) =>
    typeof document !== 'undefined' && document.activeElement?.id === id

  useEffect(() => {
    if (!('testTimeoutMs' in pendingVpnPatchRef.current)) {
      setDraftTimeoutMs(vpnSettings.testTimeoutMs)
    }
  }, [vpnSettings.testTimeoutMs])
  useEffect(() => {
    if (!('testConcurrency' in pendingVpnPatchRef.current)) {
      setDraftConcurrency(vpnSettings.testConcurrency)
    }
  }, [vpnSettings.testConcurrency])
  useEffect(() => {
    if (!('testUrl' in pendingVpnPatchRef.current) && !isInputFocused('delay-url-input')) {
      setDraftTestUrl(vpnSettings.testUrl)
    }
  }, [vpnSettings.testUrl])
  useEffect(() => {
    if (!('mixedPort' in pendingVpnPatchRef.current) && !isInputFocused('mixed-port-input')) {
      setDraftMixedPort(String(vpnSettings.mixedPort))
    }
  }, [vpnSettings.mixedPort])
  useEffect(() => {
    if (!('glassTint' in pendingPrefsPatchRef.current)) {
      setDraftGlassTint(prefs.glassTint)
    }
  }, [prefs.glassTint])
  useEffect(() => {
    if (!('backdropIntensity' in pendingPrefsPatchRef.current)) {
      setDraftBackdrop(prefs.backdropIntensity)
    }
  }, [prefs.backdropIntensity])
  useEffect(() => {
    if (!('glassBlur' in pendingPrefsPatchRef.current)) {
      setDraftGlassBlur(prefs.glassBlur)
    }
  }, [prefs.glassBlur])
  useEffect(() => {
    if (!isInputFocused('ai-base-url-input')) setDraftAiBaseUrl(vpnSettings.aiBaseUrl)
  }, [vpnSettings.aiBaseUrl])
  useEffect(() => {
    if (!isInputFocused('ai-model-input')) setDraftAiModel(vpnSettings.aiModel)
  }, [vpnSettings.aiModel])
  useEffect(() => {
    if (!isInputFocused('ai-system-prompt-input')) setDraftAiPrompt(vpnSettings.aiSystemPrompt)
  }, [vpnSettings.aiSystemPrompt])
  useEffect(() => {
    modelsFetchSeqRef.current += 1
    fetchingModelsRef.current = false
    setFetchingModels(false)
    setFetchedModels((prev) => (prev.length === 0 ? prev : []))
    setCustomModelMode(false)
  }, [vpnSettings.aiProvider])

  const handleSaveAiKey = (keyToSave: string, autoFetchModels = true): Promise<boolean> =>
    enqueueAiOp(() => saveAiKeyCore(keyToSave, autoFetchModels, false))

  const handleFetchAiModels = async (silent = false) => {
    if (fetchingModelsRef.current) return
    const providerAtStart = vpnSettingsRef.current.aiProvider
    const seq = ++modelsFetchSeqRef.current
    fetchingModelsRef.current = true
    setFetchingModels(true)
    try {
      const prepOk = await enqueueAiOp(async () => {
        if (seq !== modelsFetchSeqRef.current || vpnSettingsRef.current.aiProvider !== providerAtStart) {
          return false
        }
        if (aiDraftsRef.current.apiKey.trim()) {
          const keyOk = await saveAiKeyCore(aiDraftsRef.current.apiKey, false, silent)
          if (!keyOk) return false
        }
        const cleanBase = aiDraftsRef.current.baseUrl.trim()
        if (cleanBase !== vpnSettingsRef.current.aiBaseUrl) {
          const baseCheck = validateAiBaseUrl(cleanBase)
          if (!baseCheck.ok) {
            if (!silent) notifyError(t('errors.invalidAiBaseUrl'))
            return false
          }
          if (!(await commitVpnSettings({ aiBaseUrl: cleanBase }))) return false
        }
        return true
      })
      if (!prepOk || seq !== modelsFetchSeqRef.current || vpnSettingsRef.current.aiProvider !== providerAtStart) {
        return
      }

      const res = await concordRpc.listAiModels()
      if (seq !== modelsFetchSeqRef.current || vpnSettingsRef.current.aiProvider !== providerAtStart) {
        return
      }
      setFetchedModels(res.models)
      if (aiDraftsRef.current.model && !res.models.includes(aiDraftsRef.current.model)) {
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
        notifyError(err instanceof Error ? err.message : t('errors.aiModelsFetchFailed'))
      }
    } finally {
      if (seq === modelsFetchSeqRef.current) {
        fetchingModelsRef.current = false
        if (mountedRef.current) {
          setFetchingModels(false)
        }
      }
    }
  }

  const handleSaveAiConfig = (): Promise<boolean> =>
    enqueueAiOp(async () => {
      if (aiDraftsRef.current.apiKey.trim()) {
        const keyOk = await saveAiKeyCore(aiDraftsRef.current.apiKey, false, false)
        if (!keyOk) return false
      }
      const cleanBase = aiDraftsRef.current.baseUrl.trim()
      const baseCheck = validateAiBaseUrl(cleanBase)
      if (!baseCheck.ok) {
        notifyError(t('errors.invalidAiBaseUrl'))
        return false
      }
      const cleanPrompt = aiDraftsRef.current.prompt.trim()
      if (cleanPrompt.length > 800) {
        notifyError(t('errors.systemPromptTooLong'))
        return false
      }
      const cur = vpnSettingsRef.current
      const cleanModel = aiDraftsRef.current.model.trim()
      if (
        cleanBase === cur.aiBaseUrl &&
        cleanModel === cur.aiModel &&
        cleanPrompt === cur.aiSystemPrompt
      ) {
        return true
      }
      return commitVpnSettings({
        aiBaseUrl: cleanBase,
        aiModel: cleanModel,
        aiSystemPrompt: cleanPrompt,
      })
    })

  const handleOpenAiChatWithAutoSave = async () => {
    const ok = await handleSaveAiConfig()
    if (!ok) return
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
    const maintenanceTimers = maintenanceTimersRef.current
    return () => {
      for (const timer of Object.values(maintenanceTimers)) {
        if (timer !== undefined) window.clearTimeout(timer)
      }
      if (vpnDebounceRef.current !== null) {
        window.clearTimeout(vpnDebounceRef.current)
        vpnDebounceRef.current = null
        const pending = pendingVpnPatchRef.current
        pendingVpnPatchRef.current = {}
        if (Object.keys(pending).length > 0) onUpdateVpnRef.current(pending)
      }
      if (prefsDebounceRef.current !== null) {
        window.clearTimeout(prefsDebounceRef.current)
        prefsDebounceRef.current = null
        const pending = pendingPrefsPatchRef.current
        pendingPrefsPatchRef.current = {}
        if (Object.keys(pending).length > 0) onUpdatePrefsRef.current(pending)
      }
      void commitValidAiTextDraftsRef.current()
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

  const categories: Array<{
    id: SettingsCategory
    label: string
    shortLabel: string
    icon: typeof Globe
  }> = [
    {
      id: 'general',
      label: t('settings.cat.general'),
      shortLabel: t('settings.cat.generalShort'),
      icon: Languages,
    },
    {
      id: 'vpn',
      label: t('settings.cat.vpn'),
      shortLabel: t('settings.cat.vpnShort'),
      icon: Shield,
    },
    {
      id: 'core',
      label: t('settings.cat.core'),
      shortLabel: t('settings.cat.coreShort'),
      icon: Cpu,
    },
    {
      id: 'appearance',
      label: t('settings.cat.appearance'),
      shortLabel: t('settings.cat.appearanceShort'),
      icon: Palette,
    },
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
      {/* Single-row WebGL2 GlassTabs category header (fits comfortably on 360px phones & foldables) */}
      <section className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-4 min-[430px]:p-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">
            {t('settings.title')}
          </h1>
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

        <div data-settings-tabs="" className="w-full py-0.5">
          {staticGlassLive ? (
            <GlassTabs<SettingsCategory>
              key={isDark ? 'd' : 'l'}
              aria-label={t('settings.title')}
              size="sm"
              highlightClassName={GLASS_TAB_HIGHLIGHT}
              className="!flex w-full [&_[role='radio']]:min-h-[36px] [&_[role='radio']]:min-w-0 [&_[role='radio']]:flex-1 [&_[role='radio']]:overflow-hidden [&_[role='radio']]:!px-1.5 [&_[role='radio']]:!text-[12px] [&_[role='radio']>span]:max-w-full [&_[role='radio']>span]:min-w-0 min-[430px]:[&_[role='radio']]:min-h-[38px] min-[430px]:[&_[role='radio']]:!px-2.5 min-[430px]:[&_[role='radio']]:!text-[13px]"
              value={category}
              onValueChange={(next) => {
                if (next) handleSelectCategory(next)
              }}
              options={categories.map((cat) => {
                const Icon = cat.icon
                return {
                  value: cat.id,
                  label: (
                    <span
                      data-settings-tab={cat.id}
                      className="inline-flex max-w-full min-w-0 items-center justify-center gap-1.5 overflow-hidden"
                    >
                      <Icon className="hidden size-3.5 shrink-0 min-[430px]:inline-block" />
                      <span className="truncate min-[430px]:hidden">{cat.shortLabel}</span>
                      <span className="hidden truncate min-[430px]:inline">{cat.label}</span>
                    </span>
                  ),
                }
              })}
            />
          ) : (
            <LiteSegmentedTabs<SettingsCategory>
              aria-label={t('settings.title')}
              size="sm"
              className="!flex w-full [&_[role='radio']]:min-h-[36px] [&_[role='radio']]:min-w-0 [&_[role='radio']]:flex-1 [&_[role='radio']]:overflow-hidden [&_[role='radio']]:!px-1.5 [&_[role='radio']]:!text-[12px] [&_[role='radio']>span]:max-w-full [&_[role='radio']>span]:min-w-0 min-[430px]:[&_[role='radio']]:min-h-[38px] min-[430px]:[&_[role='radio']]:!px-2.5 min-[430px]:[&_[role='radio']]:!text-[13px]"
              value={category}
              onValueChange={handleSelectCategory}
              options={categories.map((cat) => {
                const Icon = cat.icon
                return {
                  value: cat.id,
                  label: (
                    <span
                      data-settings-tab={cat.id}
                      className="inline-flex max-w-full min-w-0 items-center justify-center gap-1.5 overflow-hidden"
                    >
                      <Icon className="hidden size-3.5 shrink-0 min-[430px]:inline-block" />
                      <span className="truncate min-[430px]:hidden">{cat.shortLabel}</span>
                      <span className="hidden truncate min-[430px]:inline">{cat.label}</span>
                    </span>
                  ),
                }
              })}
            />
          )}
        </div>
      </section>

      {/* Category 1: General & Language */}
      {category === 'general' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-5 rounded-[var(--r-panel)] p-5">
            {staticGlassLive ? (
              <GlassSelect
                label={t('settings.general.langTitle')}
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
            ) : (
              <GlassPopoverSelect
                glassLive={false}
                label={t('settings.general.langTitle')}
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
            )}

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.general.autoConnect')}
                color={accentHex}
                checked={vpnSettings.autoConnect}
                onChange={(checked) => onUpdateVpnSettings({ autoConnect: checked })}
              />
              <GlassToggle
                label={t('settings.general.notifSpeed')}
                color={accentHex}
                checked={vpnSettings.showNotificationSpeed}
                onChange={(checked) => onUpdateVpnSettings({ showNotificationSpeed: checked })}
              />
            </div>

            <div className="flex flex-col gap-3 border-t border-[var(--prisme-border)] pt-4">
              <h3 className="text-sm font-semibold">{t('settings.general.backupTitle')}</h3>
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
                  onClick={() => {
                    if (onPickNativePreferencesJson) {
                      void onPickNativePreferencesJson()
                    } else {
                      jsonInputRef.current?.click()
                    }
                  }}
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

          <section data-delay-settings-card="" className="bento-panel flex flex-col gap-5 rounded-[var(--r-panel)] p-5">
            <h2 className="text-base font-semibold">{t('settings.general.delayTitle')}</h2>

            {staticGlassLive ? (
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
            ) : (
              <GlassPopoverSelect
                glassLive={false}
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
            )}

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
                  if (typeof document !== 'undefined' && document.hidden) return
                  const trimmed = draftTestUrl.trim()
                  delete pendingVpnPatchRef.current.testUrl
                  if (!isValidDelayTestUrl(trimmed)) {
                    notifyError(t('errors.invalidTestUrl'))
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

            {staticGlassLive ? (
              <div className="w-full [&>*]:max-w-none">
                <RangeSlider
                  label={t('settings.general.delayTimeout')}
                  min={1500}
                  max={15000}
                  step={500}
                  value={draftTimeoutMs}
                  color={accentHex}
                  size="md"
                  showValue
                  onChange={(v) => {
                    setDraftTimeoutMs(v)
                    if (
                      v !== vpnSettingsRef.current.testTimeoutMs ||
                      'testTimeoutMs' in pendingVpnPatchRef.current
                    ) {
                      scheduleVpnPatch({ testTimeoutMs: v })
                    }
                  }}
                />
              </div>
            ) : (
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
            )}

            {staticGlassLive ? (
              <div className="w-full [&>*]:max-w-none">
                <RangeSlider
                  label={t('settings.general.delayConcurrency')}
                  min={1}
                  max={32}
                  step={1}
                  value={draftConcurrency}
                  color={accentHex}
                  size="md"
                  showValue
                  onChange={(v) => {
                    setDraftConcurrency(v)
                    if (
                      v !== vpnSettingsRef.current.testConcurrency ||
                      'testConcurrency' in pendingVpnPatchRef.current
                    ) {
                      scheduleVpnPatch({ testConcurrency: v })
                    }
                  }}
                />
              </div>
            ) : (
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
            )}
          </section>

          {/* Optional BYOK AI Companion (Default OFF · Isolated Native HTTPS · Explicit Confirmation) */}
          <section
            ref={aiCardRef}
            data-ai-settings-card=""
            className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5 min-[720px]:col-span-2"
          >
            <div className="flex flex-col gap-2 min-[560px]:flex-row min-[560px]:items-start min-[560px]:justify-between">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
                  <Sparkles className="size-4 shrink-0" style={{ color: accentHex }} />
                  <span>{t('settings.ai.title')}</span>
                  {vpnSettings.aiEnabled && isAiDirty && (
                    <span
                      data-ai-unsaved-badge=""
                      className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                    >
                      {t('common.unsaved')}
                    </span>
                  )}
                </h2>
              </div>
              {vpnSettings.aiHasApiKey ? (
                <span
                  data-ai-key-badge="saved"
                  className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                >
                  <KeyRound className="size-3" />
                  <span>{t('settings.ai.apiKeySaved')}</span>
                </span>
              ) : vpnSettings.aiEnabled ? (
                <span
                  data-ai-local-ready-badge=""
                  className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                >
                  <Check className="size-3" />
                  <span>{t('settings.ai.localReadyBadge')}</span>
                </span>
              ) : null}
            </div>

            <div className="bento-subpanel rounded-[var(--r-tile)] p-4">
              <GlassToggle
                label={t('settings.ai.enable')}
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
                    <div data-ai-provider-tabs="" className="w-fit max-w-full">
                      {staticGlassLive ? (
                        <GlassTabs<AiProvider>
                          aria-label={t('settings.ai.provider')}
                          size="md"
                          highlightClassName={GLASS_TAB_HIGHLIGHT}
                          value={vpnSettings.aiProvider}
                          onValueChange={(v) => {
                            if (!v || v === vpnSettings.aiProvider) return
                            aiProviderEpochRef.current += 1
                            modelsFetchSeqRef.current += 1
                            fetchingModelsRef.current = false
                            setFetchingModels(false)
                            aiDraftsRef.current.baseUrl = ''
                            aiDraftsRef.current.model = ''
                            aiDraftsRef.current.apiKey = ''
                            setDraftAiBaseUrl('')
                            setDraftAiModel('')
                            setDraftAiKey('')
                            void enqueueAiOp(() =>
                              commitVpnSettings({ aiProvider: v, aiBaseUrl: '', aiModel: '' })
                            )
                          }}
                          options={[
                            { value: 'openai', label: t('settings.ai.providerOpenai') },
                            { value: 'deepseek', label: t('settings.ai.providerDeepseek') },
                            { value: 'gemini', label: t('settings.ai.providerGemini') },
                          ]}
                        />
                      ) : (
                        <LiteSegmentedTabs<AiProvider>
                          aria-label={t('settings.ai.provider')}
                          size="md"
                          value={vpnSettings.aiProvider}
                          onValueChange={(v) => {
                            if (!v || v === vpnSettings.aiProvider) return
                            aiProviderEpochRef.current += 1
                            modelsFetchSeqRef.current += 1
                            fetchingModelsRef.current = false
                            setFetchingModels(false)
                            aiDraftsRef.current.baseUrl = ''
                            aiDraftsRef.current.model = ''
                            aiDraftsRef.current.apiKey = ''
                            setDraftAiBaseUrl('')
                            setDraftAiModel('')
                            setDraftAiKey('')
                            void enqueueAiOp(() =>
                              commitVpnSettings({ aiProvider: v, aiBaseUrl: '', aiModel: '' })
                            )
                          }}
                          options={[
                            { value: 'openai', label: t('settings.ai.providerOpenai') },
                            { value: 'deepseek', label: t('settings.ai.providerDeepseek') },
                            { value: 'gemini', label: t('settings.ai.providerGemini') },
                          ]}
                        />
                      )}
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
                      onBlur={(e) => {
                        if (!shouldSkipAiBlurCommit(e)) void commitValidAiTextDrafts()
                      }}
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
                        {staticGlassLive ? (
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
                              void enqueueAiOp(() => commitVpnSettings({ aiModel: nextModel }))
                            }}
                            options={[
                              { value: '', label: t('settings.ai.modelDefault') },
                              ...fetchedModels.map((id) => ({ value: id, label: id })),
                              { value: '__custom__', label: t('settings.ai.modelCustom') },
                            ]}
                          />
                        ) : (
                          <GlassPopoverSelect
                            glassLive={false}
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
                              void enqueueAiOp(() => commitVpnSettings({ aiModel: nextModel }))
                            }}
                            options={[
                              { value: '', label: t('settings.ai.modelDefault') },
                              ...fetchedModels.map((id) => ({ value: id, label: id })),
                              { value: '__custom__', label: t('settings.ai.modelCustom') },
                            ]}
                          />
                        )}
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
                        onBlur={(e) => {
                          if (!shouldSkipAiBlurCommit(e)) void commitValidAiTextDrafts()
                        }}
                      />
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-3">
                  {/* Write-only API Key */}
                  <div className="bento-subpanel flex flex-col gap-2.5 rounded-[var(--r-tile)] p-3.5">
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

                    <div data-ai-key-actions="" className="flex flex-wrap gap-2">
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
                      onBlur={(e) => {
                        if (!shouldSkipAiBlurCommit(e)) void commitValidAiTextDrafts()
                      }}
                      placeholder={t('settings.ai.systemPromptPlaceholder')}
                      className="w-full rounded-[var(--r-tile)] border border-[var(--prisme-border)] bg-black/[0.03] p-2.5 text-xs text-[var(--prisme-ink)] outline-none focus:border-[var(--prisme-accent)] dark:bg-white/[0.04]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <GlassPillButton
                      size="sm"
                      data-ai-save-config=""
                      data-ai-dirty={isAiDirty ? 'true' : 'false'}
                      tone={isAiDirty ? 'accent' : 'default'}
                      accentHex={accentHex}
                      disabled={!isAiDirty}
                      icon={isAiDirty ? undefined : <Check className="size-3.5" />}
                      onClick={() => void handleSaveAiConfig()}
                    >
                      {isAiDirty ? t('settings.ai.saveConfig') : t('settings.savedBadge')}
                    </GlassPillButton>
                    {onOpenAiChat && (
                      <GlassPillButton
                        size="sm"
                        data-ai-open-chat=""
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
            className="bento-panel flex flex-col gap-3 rounded-[var(--r-panel)] p-5 min-[720px]:col-span-2"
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
                      if (!res.ok) notifyError(res.error || t('errors.openBrowserFailed'))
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
                className="bento-subpanel flex flex-col gap-2 rounded-[var(--r-tile)] p-3.5 text-xs"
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
                        <GlassPillButton
                          size="sm"
                          tone="accent"
                          accentHex={accentHex}
                          icon={<ExternalLink className="size-3.5" />}
                          onClick={() => {
                            const res = concordRpc.openExternalUrl(updateResult.releaseUrl!)
                            if (!res.ok) notifyError(res.error || t('errors.openBrowserFailed'))
                          }}
                        >
                          {t('settings.about.openRelease')}
                        </GlassPillButton>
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

            <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
              {t('settings.about.warranty')}
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--prisme-ink-subtle)] [word-break:auto-phrase]">
              {t('settings.about.credits')}
            </p>
          </section>
        </div>
      )}

      {/* Category 2: VPN & Network */}
      {category === 'vpn' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          {bypassDirty && (vpnState === 'CONNECTED' || vpnState === 'STARTING') && (
            <div
              role="status"
              data-settings-tun-reconnect=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs min-[720px]:col-span-2"
            >
              <span className="flex min-w-[200px] flex-1 items-center gap-2 font-medium text-amber-800 dark:text-amber-300">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{t('settings.vpn.reconnectRequired')}</span>
              </span>
              {onRestartVpn && (
                <GlassPillButton
                  size="sm"
                  tone="warning"
                  data-settings-tun-reconnect-btn=""
                  disabled={restartingVpn}
                  icon={<RotateCcw className={`size-3.5 ${restartingVpn ? 'animate-spin' : ''}`} />}
                  onClick={() => void handleRestartVpnFromBanner()}
                >
                  {t('settings.vpn.reconnectNow')}
                </GlassPillButton>
              )}
            </div>
          )}

          <section className="bento-panel flex flex-col gap-5 rounded-[var(--r-panel)] p-5">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <Shield className="size-4" style={{ color: accentHex }} />
                  {t('settings.vpn.routingTitle')}
                </h2>
                {onOpenProfiles && (
                  <button
                    type="button"
                    data-settings-manage-profiles=""
                    onClick={onOpenProfiles}
                    className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] bg-[var(--prisme-bg-subpanel)] px-3 text-xs font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.04] hover:text-[var(--prisme-ink)] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                  >
                    <span>{t('settings.vpn.editInProfiles')}</span>
                    <ChevronRight className="size-3.5 shrink-0" />
                  </button>
                )}
              </div>
              <div data-settings-bypass-mode="" className="w-fit max-w-full">
                {staticGlassLive ? (
                  <GlassTabs<BypassMode>
                    aria-label={t('settings.vpn.routingTitle')}
                    size="md"
                    highlightClassName={GLASS_TAB_HIGHLIGHT}
                    className="max-w-full [&>button]:px-3 [&>[role='radio']]:px-3"
                    value={vpnSettings.bypassMode}
                    onValueChange={(v) => {
                      if (v && v !== vpnSettings.bypassMode) {
                        void commitVpnSettings({ bypassMode: v })
                      }
                    }}
                    options={[
                      { value: 'blacklist', label: t('profiles.blacklistAction') },
                      { value: 'whitelist', label: t('profiles.whitelistAction') },
                    ]}
                  />
                ) : (
                  <LiteSegmentedTabs<BypassMode>
                    aria-label={t('settings.vpn.routingTitle')}
                    size="md"
                    className="max-w-full [&_[role='radio']]:px-3"
                    value={vpnSettings.bypassMode}
                    onValueChange={(v) => {
                      if (v && v !== vpnSettings.bypassMode) {
                        void commitVpnSettings({ bypassMode: v })
                      }
                    }}
                    options={[
                      { value: 'blacklist', label: t('profiles.blacklistAction') },
                      { value: 'whitelist', label: t('profiles.whitelistAction') },
                    ]}
                  />
                )}
              </div>

              {vpnSettings.bypassMode === 'whitelist' && bypassCount === 0 && (
                <div
                  role="status"
                  data-settings-whitelist-zero=""
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-tile)] border border-amber-500/20 bg-amber-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300"
                >
                  <span className="flex min-w-[180px] flex-1 items-start gap-2 [word-break:auto-phrase]">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>{t('profiles.whitelistZeroWarning')}</span>
                  </span>
                  {onOpenProfiles && (
                    <button
                      type="button"
                      data-settings-open-profiles=""
                      onClick={onOpenProfiles}
                      className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-900 transition-[transform,color,background-color,border-color] duration-150 hover:bg-amber-500/25 active:scale-[0.97] dark:text-amber-100"
                    >
                      <span>{t('settings.vpn.openProfiles')}</span>
                      <ChevronRight className="size-3.5 shrink-0" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {staticGlassLive ? (
              <GlassSelect
                label={t('settings.vpn.mtuLabel')}
                className="w-full"
                value={String(vpnSettings.mtu)}
                onValueChange={(v) => {
                  if (v) void commitVpnSettings({ mtu: Number(v) })
                }}
                options={[
                  { value: '1500', label: t('settings.vpn.mtu1500') },
                  { value: '1400', label: t('settings.vpn.mtu1400') },
                  { value: '1380', label: t('settings.vpn.mtu1380') },
                  { value: '9000', label: t('settings.vpn.mtu9000') },
                ]}
              />
            ) : (
              <GlassPopoverSelect
                glassLive={false}
                label={t('settings.vpn.mtuLabel')}
                className="w-full"
                value={String(vpnSettings.mtu)}
                onValueChange={(v) => {
                  if (v) void commitVpnSettings({ mtu: Number(v) })
                }}
                options={[
                  { value: '1500', label: t('settings.vpn.mtu1500') },
                  { value: '1400', label: t('settings.vpn.mtu1400') },
                  { value: '1380', label: t('settings.vpn.mtu1380') },
                  { value: '9000', label: t('settings.vpn.mtu9000') },
                ]}
              />
            )}

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.vpn.ipv6')}
                color={accentHex}
                checked={vpnSettings.ipv6}
                onChange={(checked) => commitVpnSettings({ ipv6: checked })}
              />
              <GlassToggle
                label={t('settings.vpn.bypassLan')}
                color={accentHex}
                checked={vpnSettings.bypassLan}
                onChange={(checked) => commitVpnSettings({ bypassLan: checked })}
              />
              <GlassToggle
                label={t('settings.vpn.allowLan')}
                color={accentHex}
                checked={vpnSettings.allowLan}
                onChange={(checked) => commitVpnSettings({ allowLan: checked })}
              />
            </div>

            <div className="flex flex-col gap-2.5 border-t border-[var(--prisme-border)] pt-4">
              {staticGlassLive ? (
                <GlassSelect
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
                      if (pendingVpnPatchRef.current.mixedPort !== undefined) {
                        delete pendingVpnPatchRef.current.mixedPort
                        if (
                          vpnDebounceRef.current !== null &&
                          Object.keys(pendingVpnPatchRef.current).length === 0
                        ) {
                          window.clearTimeout(vpnDebounceRef.current)
                          vpnDebounceRef.current = null
                        }
                      }
                      const num = Number(v)
                      setDraftMixedPort(v)
                      void commitVpnSettings({ mixedPort: num })
                    } else if (v === 'custom') {
                      requestAnimationFrame(() => {
                        document.getElementById('mixed-port-input')?.focus()
                      })
                    }
                  }}
                  options={[
                    { value: '0', label: t('settings.vpn.mixedPortInherit') },
                    { value: '7890', label: '7890' },
                    { value: '7891', label: '7891' },
                    { value: 'custom', label: t('settings.vpn.mixedPortCustom') },
                  ]}
                />
              ) : (
                <GlassPopoverSelect
                  glassLive={false}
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
                      if (pendingVpnPatchRef.current.mixedPort !== undefined) {
                        delete pendingVpnPatchRef.current.mixedPort
                        if (
                          vpnDebounceRef.current !== null &&
                          Object.keys(pendingVpnPatchRef.current).length === 0
                        ) {
                          window.clearTimeout(vpnDebounceRef.current)
                          vpnDebounceRef.current = null
                        }
                      }
                      const num = Number(v)
                      setDraftMixedPort(v)
                      void commitVpnSettings({ mixedPort: num })
                    } else if (v === 'custom') {
                      requestAnimationFrame(() => {
                        document.getElementById('mixed-port-input')?.focus()
                      })
                    }
                  }}
                  options={[
                    { value: '0', label: t('settings.vpn.mixedPortInherit') },
                    { value: '7890', label: '7890' },
                    { value: '7891', label: '7891' },
                    { value: 'custom', label: t('settings.vpn.mixedPortCustom') },
                  ]}
                />
              )}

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
                    const parsed = digits === '' ? Number.NaN : Number.parseInt(digits, 10)
                    // Only valid ports are queued; partial / reserved values wait for blur validation.
                    if (isValidMixedPort(parsed)) {
                      scheduleVpnPatch({ mixedPort: parsed })
                    } else {
                      delete pendingVpnPatchRef.current.mixedPort
                    }
                  }}
                  onBlur={commitMixedPortDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitMixedPortDraft()
                    }
                  }}
                />
              </div>
            </div>
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Database className="size-4" style={{ color: accentHex }} />
              {t('settings.vpn.maintTitle')}
            </h2>

            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <GlassPillButton
                  size="lg"
                  data-maintenance-action="dns"
                  data-maintenance-state={maintenance.dns}
                  disabled={maintenance.dns === 'busy'}
                  icon={
                    maintenance.dns === 'busy' ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : maintenance.dns === 'done' ? (
                      <Check className="size-4" />
                    ) : (
                      <Eraser className="size-4" />
                    )
                  }
                  onClick={() => void runMaintenance('dns', onClearDnsCache)}
                >
                  {t('settings.vpn.clearDns')}
                </GlassPillButton>

                <GlassPillButton
                  size="lg"
                  data-maintenance-action="fakeIp"
                  data-maintenance-state={maintenance.fakeIp}
                  disabled={maintenance.fakeIp === 'busy'}
                  icon={
                    maintenance.fakeIp === 'busy' ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : maintenance.fakeIp === 'done' ? (
                      <Check className="size-4" />
                    ) : (
                      <RefreshCw className="size-4" />
                    )
                  }
                  onClick={() => void runMaintenance('fakeIp', onFlushFakeIp)}
                >
                  {t('settings.vpn.flushFakeIp')}
                </GlassPillButton>

                {buttonGlassLive ? (
                  <GlassActionButton
                    size="lg"
                    material="tinted"
                    resetAfter={1800}
                    icon={<Globe className="size-4" />}
                    data-maintenance-action="geo"
                    pendingLabel={t('settings.vpn.updatingGeo')}
                    successLabel={t('settings.vpn.updatedGeo')}
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={onUpdateGeoDb}
                  >
                    {t('settings.vpn.updateGeo')}
                  </GlassActionButton>
                ) : (
                  <LiteActionButton
                    resetAfter={1800}
                    icon={<Globe className="size-4" />}
                    data-maintenance-action="geo"
                    pendingLabel={t('settings.vpn.updatingGeo')}
                    successLabel={t('settings.vpn.updatedGeo')}
                    className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                    onAction={onUpdateGeoDb}
                  >
                    {t('settings.vpn.updateGeo')}
                  </LiteActionButton>
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Category 3: Core & Isolated :vpn Memory */}
      {category === 'core' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <section className="bento-panel flex flex-col gap-5 rounded-[var(--r-panel)] p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Cpu className="size-4" style={{ color: accentHex }} />
              {t('settings.core.runtimeTitle')}
            </h2>

            {staticGlassLive ? (
              <GlassSelect
                label={t('settings.core.logLevel')}
                className="w-full"
                value={vpnSettings.logLevel}
                onValueChange={(v) => {
                  if (v) onUpdateVpnSettings({ logLevel: v as LogLevel })
                }}
                options={[
                  { value: 'silent', label: t('settings.core.logSilent') },
                  { value: 'error', label: t('settings.core.logError') },
                  { value: 'warning', label: t('settings.core.logWarning') },
                  { value: 'info', label: t('settings.core.logInfo') },
                  { value: 'debug', label: t('settings.core.logDebug') },
                ]}
              />
            ) : (
              <GlassPopoverSelect
                glassLive={false}
                label={t('settings.core.logLevel')}
                className="w-full"
                value={vpnSettings.logLevel}
                onValueChange={(v) => {
                  if (v) onUpdateVpnSettings({ logLevel: v as LogLevel })
                }}
                options={[
                  { value: 'silent', label: t('settings.core.logSilent') },
                  { value: 'error', label: t('settings.core.logError') },
                  { value: 'warning', label: t('settings.core.logWarning') },
                  { value: 'info', label: t('settings.core.logInfo') },
                  { value: 'debug', label: t('settings.core.logDebug') },
                ]}
              />
            )}

            {staticGlassLive ? (
              <GlassSelect
                label={t('settings.core.findProcess')}
                className="w-full"
                value={vpnSettings.findProcessMode}
                onValueChange={(v) => {
                  if (v) onUpdateVpnSettings({ findProcessMode: v as FindProcessMode })
                }}
                options={[
                  { value: 'strict', label: t('settings.core.findProcessStrict') },
                  { value: 'always', label: t('settings.core.findProcessAlways') },
                  { value: 'off', label: t('settings.core.findProcessOff') },
                ]}
              />
            ) : (
              <GlassPopoverSelect
                glassLive={false}
                label={t('settings.core.findProcess')}
                className="w-full"
                value={vpnSettings.findProcessMode}
                onValueChange={(v) => {
                  if (v) onUpdateVpnSettings({ findProcessMode: v as FindProcessMode })
                }}
                options={[
                  { value: 'strict', label: t('settings.core.findProcessStrict') },
                  { value: 'always', label: t('settings.core.findProcessAlways') },
                  { value: 'off', label: t('settings.core.findProcessOff') },
                ]}
              />
            )}

            <div className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-4">
              <GlassToggle
                label={t('settings.core.unifiedDelay')}
                color={accentHex}
                checked={vpnSettings.unifiedDelay}
                onChange={(checked) => onUpdateVpnSettings({ unifiedDelay: checked })}
              />
              <GlassToggle
                label={t('settings.core.tcpConcurrent')}
                color={accentHex}
                checked={vpnSettings.tcpConcurrent}
                onChange={(checked) => onUpdateVpnSettings({ tcpConcurrent: checked })}
              />
            </div>
          </section>

          <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
            <div className="flex flex-col gap-3 min-[480px]:flex-row min-[480px]:items-start min-[480px]:justify-between">
              <h2 className="min-w-0 text-base font-semibold">{t('settings.core.memoryTitle')}</h2>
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
                <div className="bento-subpanel rounded-[var(--r-tile)] p-3.5">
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

                <div className="bento-subpanel rounded-[var(--r-tile)] p-3.5">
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

            <div className="flex flex-col gap-1.5">
              {staticGlassLive ? (
                <GlassSelect
                  label={stripRpcSuffix(t('settings.core.pressureLabel'))}
                  className="w-full"
                  value={pressureLevel}
                  onValueChange={(v) => {
                    if (v === '0' || v === '1' || v === '2' || v === '3') {
                      const seq = ++pressureSeqRef.current
                      setPressureLevel(v)
                      void onSetPressure(Number(v) as 0 | 1 | 2 | 3).then(
                        () => {
                          if (seq > pressureResetSeqRef.current && seq > committedPressureRef.current.seq) {
                            committedPressureRef.current = { seq, level: v }
                          }
                        },
                        () => {
                          if (mountedRef.current && seq === pressureSeqRef.current) {
                            setPressureLevel(committedPressureRef.current.level)
                          }
                        }
                      )
                    }
                  }}
                  options={[
                    { value: '0', label: t('settings.core.pressure0') },
                    { value: '1', label: t('settings.core.pressure1') },
                    { value: '2', label: t('settings.core.pressure2') },
                    { value: '3', label: t('settings.core.pressure3') },
                  ]}
                />
              ) : (
                <GlassPopoverSelect
                  glassLive={false}
                  label={stripRpcSuffix(t('settings.core.pressureLabel'))}
                  className="w-full"
                  value={pressureLevel}
                  onValueChange={(v) => {
                    if (v === '0' || v === '1' || v === '2' || v === '3') {
                      const seq = ++pressureSeqRef.current
                      setPressureLevel(v)
                      void onSetPressure(Number(v) as 0 | 1 | 2 | 3).then(
                        () => {
                          if (seq > pressureResetSeqRef.current && seq > committedPressureRef.current.seq) {
                            committedPressureRef.current = { seq, level: v }
                          }
                        },
                        () => {
                          if (mountedRef.current && seq === pressureSeqRef.current) {
                            setPressureLevel(committedPressureRef.current.level)
                          }
                        }
                      )
                    }
                  }}
                  options={[
                    { value: '0', label: t('settings.core.pressure0') },
                    { value: '1', label: t('settings.core.pressure1') },
                    { value: '2', label: t('settings.core.pressure2') },
                    { value: '3', label: t('settings.core.pressure3') },
                  ]}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {buttonGlassLive ? (
                <GlassActionButton
                  size="lg"
                  material="tinted"
                  resetAfter={1800}
                  icon={<MemoryStick className="size-4" />}
                  pendingLabel={t('settings.core.releasing')}
                  successLabel={t('settings.core.released')}
                  className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                  onAction={onReleaseMemory}
                >
                  {t('settings.core.releaseMem')}
                </GlassActionButton>
              ) : (
                <LiteActionButton
                  resetAfter={1800}
                  icon={<MemoryStick className="size-4" />}
                  pendingLabel={t('settings.core.releasing')}
                  successLabel={t('settings.core.released')}
                  className="bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]"
                  onAction={onReleaseMemory}
                >
                  {t('settings.core.releaseMem')}
                </LiteActionButton>
              )}

              {onBuildDiagnosticsSummary && (
                <GlassPillButton
                  size="lg"
                  data-settings-copy-diagnostics=""
                  icon={<Copy className="size-4" />}
                  onClick={async () => {
                    const summary = onBuildDiagnosticsSummary()
                    const ok = await copyTextToClipboard(summary)
                    if (ok) {
                      notifySuccess(t('settings.core.diagnosticsCopied'))
                    } else {
                      notifyError(t('errors.clipboardUnavailable'))
                    }
                  }}
                >
                  {t('settings.core.copyDiagnostics')}
                </GlassPillButton>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Category 4: Appearance & Open `.zip` Companion Packs */}
      {category === 'appearance' && (
        <div className="grid grid-cols-1 gap-4 min-[720px]:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <section className="bento-panel flex flex-col gap-5 rounded-[var(--r-panel)] p-5">
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <Palette className="size-4" style={{ color: accentHex }} />
                {t('studio.title')}
              </h2>

              <div className="flex flex-col gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--prisme-ink-muted)]">
                  <SunMoon className="size-3.5" />
                  {t('studio.appearanceMode')}
                </span>
                <div className="w-fit max-w-full">
                  {staticGlassLive ? (
                    <GlassTabs<ThemeMode>
                      aria-label={t('studio.appearanceMode')}
                      size="lg"
                      highlightClassName={GLASS_TAB_HIGHLIGHT}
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
                  ) : (
                    <LiteSegmentedTabs<ThemeMode>
                      aria-label={t('studio.appearanceMode')}
                      size="lg"
                      value={prefs.themeMode}
                      onValueChange={(next) => onUpdatePrefs({ themeMode: next })}
                      options={[
                        { value: 'light', label: t('studio.light') },
                        { value: 'dark', label: t('studio.dark') },
                        { value: 'system', label: t('studio.system') },
                      ]}
                    />
                  )}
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
                        className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border px-3.5 py-2 text-xs font-medium transition-[transform,background-color,border-color] duration-150 active:scale-[0.97]"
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
                  color={accentHex}
                  checked={prefs.reducedEffects}
                  onChange={(checked) => {
                    applyLiteMode(checked)
                    onUpdatePrefs({ reducedEffects: checked })
                  }}
                />

                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium text-[var(--prisme-ink-muted)]">
                    {t('settings.appearance.tabMotion')}
                  </span>
                  <div data-settings-tab-motion="" className="w-fit max-w-full">
                    {staticGlassLive ? (
                      <GlassTabs<TabTransitionStyle>
                        aria-label={t('settings.appearance.tabMotion')}
                        size="md"
                        highlightClassName={GLASS_TAB_HIGHLIGHT}
                        value={prefs.tabTransition ?? 'slide'}
                        onValueChange={(next) => {
                          if (next) onUpdatePrefs({ tabTransition: next })
                        }}
                        options={[
                          { value: 'slide', label: t('settings.appearance.tabMotionSlide') },
                          { value: 'fade', label: t('settings.appearance.tabMotionFade') },
                        ]}
                      />
                    ) : (
                      <LiteSegmentedTabs<TabTransitionStyle>
                        aria-label={t('settings.appearance.tabMotion')}
                        size="md"
                        value={prefs.tabTransition ?? 'slide'}
                        onValueChange={(next) => onUpdatePrefs({ tabTransition: next })}
                        options={[
                          { value: 'slide', label: t('settings.appearance.tabMotionSlide') },
                          { value: 'fade', label: t('settings.appearance.tabMotionFade') },
                        ]}
                      />
                    )}
                  </div>
                </div>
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

                {staticGlassLive ? (
                  <GlassCard
                    tint={Math.max(0.18, Math.min(0.92, draftGlassTint / 100))}
                    blur={draftGlassBlur}
                    optics={HERO_OPTICS}
                    className="relative flex items-center justify-between gap-3 rounded-[var(--r-tile)] p-4"
                  >
                    <div>
                      <p className="text-xs font-semibold">{t('studio.previewTitle')}</p>
                      <p className="mt-0.5 text-[11px] opacity-70">
                        {draftBackdrop}% · {draftGlassTint}% · {draftGlassBlur}px
                      </p>
                    </div>
                    <Sparkles className="size-4 shrink-0" />
                  </GlassCard>
                ) : (
                  <div
                    data-settings-preview-lite=""
                    className="relative flex items-center justify-between gap-3 rounded-[var(--r-tile)] border border-[var(--prisme-border-strong)] p-4 text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_66%,transparent),inset_0_-1px_0_var(--lg-rim-lo),var(--lg-e1)]"
                    style={{
                      backgroundColor: isDark
                        ? `rgba(18, 23, 33, ${Math.max(0.18, Math.min(0.92, draftGlassTint / 100))})`
                        : `rgba(255, 248, 238, ${Math.max(0.18, Math.min(0.92, draftGlassTint / 100))})`,
                    }}
                  >
                    <div>
                      <p className="text-xs font-semibold">{t('studio.previewTitle')}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--prisme-ink-muted)]">
                        {draftBackdrop}% · {draftGlassTint}% · {draftGlassBlur}px
                      </p>
                    </div>
                    <Sparkles className="size-4 shrink-0 text-[var(--prisme-accent-ink)]" />
                  </div>
                )}
              </div>

              {onResetAppearance && (
                <div className="flex justify-end border-t border-[var(--prisme-border)] pt-3">
                  <GlassPillButton
                    size="md"
                    data-settings-reset-appearance=""
                    icon={<RotateCcw className="size-3.5" />}
                    onClick={() => {
                      if (prefsDebounceRef.current !== null) {
                        window.clearTimeout(prefsDebounceRef.current)
                        prefsDebounceRef.current = null
                      }
                      pendingPrefsPatchRef.current = {}
                      setDraftGlassTint(DEFAULT_OPTICAL_PREFS.glassTint)
                      setDraftBackdrop(DEFAULT_OPTICAL_PREFS.backdropIntensity)
                      setDraftGlassBlur(DEFAULT_OPTICAL_PREFS.glassBlur)
                      applyOpticalSurfaceVars(isDark, {
                        glassTint: DEFAULT_OPTICAL_PREFS.glassTint,
                        glassBlur: DEFAULT_OPTICAL_PREFS.glassBlur,
                        backdropIntensity: DEFAULT_OPTICAL_PREFS.backdropIntensity,
                      })
                      applyLiteMode(DEFAULT_OPTICAL_PREFS.reducedEffects)
                      onResetAppearance()
                    }}
                  >
                    {t('settings.appearance.reset')}
                  </GlassPillButton>
                </div>
              )}
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <section className="bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5">
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
                <FolderArchive className="size-4" style={{ color: accentHex }} />
                {t('studio.packsTitle')}
              </h2>

              <div className="flex flex-wrap items-center gap-3">
                {buttonGlassLive ? (
                  <GlassActionButton
                    size="lg"
                    material={importingPack ? 'clear' : 'tinted'}
                    resetAfter={1800}
                    disabled={importingPack}
                    icon={<Upload className="size-4" />}
                    pendingLabel={t('studio.importing')}
                    successLabel={t('studio.ready')}
                    className={
                      importingPack
                        ? '!text-[var(--prisme-ink-subtle)]'
                        : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                    }
                    onAction={handleImportPack}
                  >
                    {t('studio.importPack')}
                  </GlassActionButton>
                ) : (
                  <LiteActionButton
                    resetAfter={1800}
                    disabled={importingPack}
                    icon={<Upload className="size-4" />}
                    pendingLabel={t('studio.importing')}
                    successLabel={t('studio.ready')}
                    className={
                      importingPack
                        ? 'crystal-capsule text-[var(--prisme-ink-subtle)]'
                        : 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                    }
                    onAction={handleImportPack}
                  >
                    {t('studio.importPack')}
                  </LiteActionButton>
                )}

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

              {(() => {
                const activePack = packs.find((p) => p.id === activePackId) ?? null
                const isCustomPackActive =
                  activePack !== null &&
                  (activePack.source === 'native' || activePack.source === 'browser')
                const isMinimalActive = !isCustomPackActive && presetAvatarEnabled === false
                const isPresetHimeActive = !isCustomPackActive && presetAvatarEnabled !== false
                const customPacks = packs.filter(
                  (p) =>
                    p.source !== 'preset' &&
                    (!builtinPresetPack || p.id !== builtinPresetPack.id)
                )

                return (
                  <div className="flex flex-col gap-2.5">
                    <button
                      type="button"
                      data-avatar-source="minimal"
                      aria-pressed={isMinimalActive}
                      onClick={() => {
                        onActivatePack(null)
                        onSetPresetAvatarEnabled?.(false)
                      }}
                      className="bento-subpanel flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--r-tile)] px-4 py-3 text-left transition-[transform,border-color,background-color,box-shadow] duration-150 active:scale-[0.99]"
                      style={
                        isMinimalActive
                          ? {
                              borderColor: accentHex,
                              backgroundColor: `color-mix(in srgb, ${accentHex} 10%, transparent)`,
                              boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 38%, transparent)`,
                            }
                          : undefined
                      }
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="grid size-8 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)] bg-black/[0.04] text-[var(--prisme-ink-muted)] dark:bg-white/[0.06]"
                        >
                          <Palette className="size-4" />
                        </span>
                        <span className="min-w-0 truncate text-sm font-semibold text-[var(--prisme-ink)]">
                          {t('studio.minimalModeName')}
                        </span>
                      </span>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
                          isMinimalActive
                            ? 'bg-[var(--prisme-accent-soft)] text-[var(--prisme-accent-ink)]'
                            : 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]'
                        }`}
                      >
                        {isMinimalActive && <Check className="size-3 shrink-0" />}
                        <span>{isMinimalActive ? t('profiles.active') : t('studio.use')}</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      data-avatar-source="preset-hime"
                      aria-pressed={isPresetHimeActive}
                      onClick={() => {
                        onActivatePack(null)
                        onSetPresetAvatarEnabled?.(true)
                      }}
                      className="bento-subpanel flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--r-tile)] px-4 py-3 text-left transition-[transform,border-color,background-color,box-shadow] duration-150 active:scale-[0.99]"
                      style={
                        isPresetHimeActive
                          ? {
                              borderColor: accentHex,
                              backgroundColor: `color-mix(in srgb, ${accentHex} 10%, transparent)`,
                              boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 38%, transparent)`,
                            }
                          : undefined
                      }
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="grid size-8 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)] bg-[var(--prisme-accent-soft)] text-[var(--prisme-accent-ink)]"
                        >
                          <Sparkles className="size-4" />
                        </span>
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-[var(--prisme-ink)]">
                            {t('studio.presetHimeName')}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium whitespace-nowrap"
                            style={{
                              backgroundColor: 'var(--prisme-accent-soft)',
                              color: 'var(--prisme-accent-ink)',
                            }}
                          >
                            {t('studio.presetHimeTag')}
                          </span>
                        </span>
                      </span>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
                          isPresetHimeActive
                            ? 'bg-[var(--prisme-accent-soft)] text-[var(--prisme-accent-ink)]'
                            : 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]'
                        }`}
                      >
                        {isPresetHimeActive && <Check className="size-3 shrink-0" />}
                        <span>{isPresetHimeActive ? t('profiles.active') : t('studio.use')}</span>
                      </span>
                    </button>

                    {customPacks.map((pack) => {
                      const isActive = pack.id === activePackId
                      const hasWallpapers = Boolean(
                        pack.manifest.wallpapers &&
                          Object.values(pack.manifest.wallpapers).some(Boolean)
                      )
                      // Only a declared Live2D rig earns the WebGL badge (unused `variants` must not)
                      const hasLive2d = Boolean(pack.manifest.companion?.live2dManifest)
                      return (
                        <div
                          key={pack.id}
                          data-avatar-source="custom"
                          className="bento-subpanel flex flex-col gap-3 rounded-[var(--r-tile)] p-4"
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
                                  {t('studio.multiAspectWallpaper')}
                                </span>
                              )}
                              {hasLive2d && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: 'var(--prisme-accent-soft)',
                                    color: 'var(--prisme-accent-ink)',
                                  }}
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
                )
              })()}
            </section>
          </div>
        </div>
      )}

      {/* Concord Lab Opt-In Footer Card (visible at the end of Settings across all categories) */}
      <section
        ref={labCardRef}
        data-settings-lab-card=""
        className={`bento-panel flex flex-col gap-4 rounded-[var(--r-panel)] p-5 transition-shadow duration-300 ${
          labCardHighlighted ? 'ring-2 ring-[var(--prisme-accent)]' : ''
        }`}
      >
        <div className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-[var(--r-inset)] border border-[var(--prisme-border)] bg-[var(--prisme-accent-soft)] text-[var(--prisme-accent-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_62%,transparent)]"
          >
            <FlaskConical className="size-4" />
          </div>
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight text-[var(--prisme-ink)]">
            {t('settings.lab.title')}
          </h2>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-settings-open-network=""
            onClick={() => onOpenNetworkInspector?.('connections')}
            className="crystal-glass-btn lg-press flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--r-tile)] px-3.5 text-sm font-semibold text-[var(--prisme-ink)]"
          >
            <span className="relative z-10 flex min-w-0 items-center gap-2">
              <Activity className="size-4 shrink-0 text-[var(--prisme-accent-ink)]" />
              <span className="truncate">{t('lab.tab.flows')}</span>
            </span>
            <ChevronRight className="relative z-10 size-4 shrink-0 text-[var(--prisme-ink-muted)]" />
          </button>

          <button
            type="button"
            data-settings-open-dns=""
            onClick={() => onOpenNetworkInspector?.('dns')}
            className="crystal-glass-btn lg-press flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--r-tile)] px-3.5 text-sm font-semibold text-[var(--prisme-ink)]"
          >
            <span className="relative z-10 flex min-w-0 items-center gap-2">
              <Globe className="size-4 shrink-0 text-[var(--prisme-accent-ink)]" />
              <span className="truncate">{t('lab.tab.dns')}</span>
            </span>
            <ChevronRight className="relative z-10 size-4 shrink-0 text-[var(--prisme-ink-muted)]" />
          </button>
        </div>

        <div className="bento-subpanel rounded-[var(--r-tile)] p-4">
          {staticGlassLive ? (
            <div className="flex w-full items-center justify-between gap-3">
              <span className="text-sm font-medium text-[var(--prisme-ink)]">
                {t('settings.lab.enable')}
              </span>
              <span className="shrink-0 [&_label]:sr-only">
                <Switch
                  size="md"
                  color={accentHex}
                  checked={Boolean(prefs.labEnabled)}
                  label={t('settings.lab.enable')}
                  onChange={(checked) => onUpdatePrefs({ labEnabled: checked })}
                />
              </span>
            </div>
          ) : (
            <GlassToggle
              label={t('settings.lab.enable')}
              color={accentHex}
              checked={Boolean(prefs.labEnabled)}
              onChange={(checked) => onUpdatePrefs({ labEnabled: checked })}
            />
          )}
        </div>

        <div
          aria-hidden={!prefs.labEnabled}
          className={`-mx-2 grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-glass)] motion-reduce:transition-none ${
            prefs.labEnabled
              ? 'grid-rows-[1fr] opacity-100'
              : 'pointer-events-none grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className={prefs.labEnabled ? 'overflow-visible' : 'overflow-hidden'}>
            <div className="px-2 py-1.5">
              <button
                type="button"
                data-settings-open-lab=""
                tabIndex={prefs.labEnabled ? 0 : -1}
                disabled={!prefs.labEnabled}
                onClick={() => onOpenLab?.()}
                className="crystal-glass-btn lg-press flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--r-tile)] px-4 text-sm font-semibold text-[var(--prisme-ink)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span className="relative z-10 flex min-w-0 items-center gap-2.5">
                  <FlaskConical className="size-4 shrink-0 text-[var(--prisme-accent-ink)]" />
                  <span className="truncate">{t('settings.lab.open')}</span>
                </span>
                <ChevronRight className="relative z-10 size-4 shrink-0 text-[var(--prisme-ink-muted)]" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <GlassDialog
        alert
        open={pendingDeletePack !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeletePack(null)
        }}
      >
        <GlassDialogContent optics={MODAL_OPTICS}>
          <GlassDialogTitle>
            {t('studio.removeTitle')} ({pendingDeletePack?.name ?? ''})
          </GlassDialogTitle>
          <GlassDialogDescription>{t('studio.removeDesc')}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose
              variant="destructive"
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
