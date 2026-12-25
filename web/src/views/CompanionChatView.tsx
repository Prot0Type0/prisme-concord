import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  History,
  MemoryStick,
  Plus,
  Radar,
  Radio,
  RotateCcw,
  Send,
  Settings2,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react'
import { GlassPopoverMenu, type GlassPopoverOption } from '@/components/GlassPopoverSelect'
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
import { GlassInput } from '@/components/liquid-glass/glass-input'
import {
  COMPANION_VARIANT_CHANGE_EVENT,
  CompanionStage,
  type CompanionExternalImpulse,
  type CompanionExternalMood,
  type CompanionSpeakingPulse,
  type CompanionStageControlHandle,
  type CompanionStageUiState,
  type CompanionTouchZone,
  type CompanionVariantChangeDetail,
} from '@/components/CompanionStage'
import {
  buildAiSystemPrompt,
  parseAiReplyWithActions,
  type AiDiagnosticSnapshot,
} from '@/lib/ai-actions'
import { concordRpc } from '@/lib/concord-rpc'
import { formatSpeed } from '@/lib/format'
import { MODAL_OPTICS } from '@/lib/glass-optics'
import { useI18n, type MessageKey } from '@/lib/i18n'
import {
  buildLocalGreeting,
  getAdaptiveQuickPrompts,
  isLocalSlashCommand,
  isLoopbackAiBaseUrl,
  resolveCompanionEngineMode,
  runLocalCompanionTurn,
  type CompanionEngineMode,
  type LocalCompanionContext,
  type LocalLabSubTab,
  type LocalNavChip,
  type LocalSettingsCategory,
} from '@/lib/local-companion'
import { notifyError, notifySuccess } from '@/lib/notify'
import { packHasCompanionVisual } from '@/lib/pack-loader'
import type {
  AiActionProposal,
  AiChatMessage,
  InstalledPack,
  NavTab,
  TrafficSample,
  TunnelMode,
  VpnSettings,
  VpnState,
} from '@/lib/types'

const ZERO_TRAFFIC: TrafficSample = { up: 0, down: 0, totalUp: 0, totalDown: 0 }
const MAX_CHAT_TURNS = 60
const SLASH_QUICK_CHIPS = ['/diag', '/fastest', '/memory'] as const
const AUTO_THEME_VARIANT_KEY = 'prisme-companion-auto-variant-v1'
const VARIANT_STORAGE_KEY = 'prisme-companion-variant-v1'

export type CompanionCoreEmotion =
  | 'calm'
  | 'happy'
  | 'affectionate'
  | 'curious'
  | 'thinking'
  | 'excited'
  | 'alert'
  | 'sleepy'

export interface InferCompanionEmotionInput {
  sending: boolean
  touchReaction?: CompanionTouchZone | null
  localStageMood?: CompanionExternalMood
  replyPulse?: boolean
  latestAssistantText?: string
  latestUserText?: string
  vpnState: VpnState
  activeDelayMs: number | null
  trafficDownBps: number
  nowDate?: Date
}

const ALERT_KEYWORDS_RE =
  /\b(error|fail|failed|timeout|disconnect|disconnected|blocked|elevated|high latency|drop|dropped)\b|异常|失败|超时|断连|丢包|阻塞|偏高|異常|失敗|エラー|タイムアウト|切断|遅延が高/i
const AFFECTION_KEYWORDS_RE =
  /\b(thank|thanks|glad|gentle|warm|welcome|sweet|care)\b|谢谢|感谢|温柔|开心|陪伴|辛苦了|ありがとう|嬉しい|穏やか|優しい|お疲れ/i
const CURIOUS_KEYWORDS_RE =
  /[?？]|\b(why|how|what|which|explain|inspect|curious)\b|为什么|怎么|如何|哪个|是什么|なぜ|どうして|どれ|とは/i
const EXCITED_KEYWORDS_RE =
  /\b(fastest|cruising|full speed|surge|blazing|great|awesome|optimal)\b|极速|最快|飞快|充沛|流畅无阻|最速|高速|快適|非常に良好/i
const HAPPY_KEYWORDS_RE =
  /\b(steady|aligned|passed|healthy|smooth|calibrated|clear|ready)\b|稳定|校准|顺畅|通过|正常|良好|安定|整いました|完了/i

export function inferCompanionEmotion({
  sending,
  touchReaction,
  localStageMood,
  replyPulse,
  latestAssistantText,
  latestUserText,
  vpnState,
  activeDelayMs,
  trafficDownBps,
  nowDate,
}: InferCompanionEmotionInput): CompanionCoreEmotion {
  if (sending) return 'thinking'

  if (touchReaction === 'headPat' || touchReaction === 'cheekTouch') return 'affectionate'
  if (touchReaction === 'armTap') return 'curious'
  if (touchReaction === 'poke') return 'excited'

  if (localStageMood) {
    if (localStageMood === 'interact') return 'affectionate'
    return localStageMood
  }

  const combinedRecent = `${latestUserText ?? ''}\n${latestAssistantText ?? ''}`.trim()
  if (replyPulse && combinedRecent) {
    if (ALERT_KEYWORDS_RE.test(combinedRecent)) return 'alert'
    if (AFFECTION_KEYWORDS_RE.test(combinedRecent)) return 'affectionate'
    if (EXCITED_KEYWORDS_RE.test(combinedRecent)) return 'excited'
    if (latestUserText && CURIOUS_KEYWORDS_RE.test(latestUserText)) return 'curious'
    if (HAPPY_KEYWORDS_RE.test(combinedRecent)) return 'happy'
  }

  if (
    vpnState === 'ERROR' ||
    (vpnState === 'CONNECTED' &&
      typeof activeDelayMs === 'number' &&
      (activeDelayMs < 0 || activeDelayMs > 340))
  ) {
    return 'alert'
  }

  if (vpnState === 'STARTING' || vpnState === 'STOPPING') {
    return 'thinking'
  }

  if (vpnState === 'CONNECTED' && trafficDownBps >= 2_000_000) {
    return 'excited'
  }

  const now = nowDate ?? new Date()
  const minutesOfDay = now.getHours() * 60 + now.getMinutes()
  if (minutesOfDay < 330 && trafficDownBps < 500_000) {
    return 'sleepy'
  }

  if (replyPulse) return 'happy'

  if (
    vpnState === 'CONNECTED' &&
    typeof activeDelayMs === 'number' &&
    activeDelayMs > 0 &&
    activeDelayMs <= 120
  ) {
    return 'happy'
  }

  return 'calm'
}

const EMOTION_DOT_CLASS: Record<CompanionCoreEmotion, string> = {
  calm: 'bg-emerald-500',
  happy: 'bg-amber-400',
  affectionate: 'bg-rose-400',
  curious: 'bg-sky-400',
  thinking: 'bg-indigo-400 animate-pulse',
  excited: 'bg-amber-500',
  alert: 'bg-rose-500',
  sleepy: 'bg-violet-400',
}

function readAutoVariantPref(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_THEME_VARIANT_KEY)
    if (raw === '0' || raw === 'false') return false
    if (raw === '1' || raw === 'true') return true
  } catch {
    // ignore
  }
  return true
}

function readSavedPackVariant(packId: string | null | undefined): string | null {
  if (!packId) return null
  try {
    const raw = localStorage.getItem(VARIANT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const val = parsed?.[packId]
    return typeof val === 'string' && val.trim() ? val : null
  } catch {
    return null
  }
}

function writeSavedPackVariant(packId: string, variantId: string): void {
  try {
    const raw = localStorage.getItem(VARIANT_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {}
    const next =
      parsed && typeof parsed === 'object'
        ? { ...parsed, [packId]: variantId }
        : { [packId]: variantId }
    localStorage.setItem(VARIANT_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
}

const VPN_STATE_LABEL_KEY: Record<VpnState, MessageKey> = {
  OFF: 'vpn.state.OFF',
  STARTING: 'vpn.state.STARTING',
  CONNECTED: 'vpn.state.CONNECTED',
  STOPPING: 'vpn.state.STOPPING',
  ERROR: 'vpn.state.ERROR',
}

const VPN_STATE_DOT_CLASS: Record<VpnState, string> = {
  OFF: 'bg-neutral-400',
  STARTING: 'bg-amber-500',
  CONNECTED: 'bg-emerald-500',
  STOPPING: 'bg-amber-500',
  ERROR: 'bg-rose-500',
}

interface ChatTurn {
  id: string
  role: 'user' | 'assistant'
  text: string
  source: 'local' | 'byok'
  actions?: AiActionProposal[]
  navChips?: LocalNavChip[]
  followUps?: string[]
  offlineFallbackPrompt?: string
}

interface CompanionChatViewProps {
  isActive?: boolean
  tabSettled?: boolean
  appHidden?: boolean
  activePack: InstalledPack | null
  presetAvatarEnabled?: boolean
  builtinPresetPack?: InstalledPack
  installedPacks?: InstalledPack[]
  customActivePackId?: string | null
  onSelectPack?: (id: string | null) => void
  onSetPresetAvatarEnabled?: (enabled: boolean) => void
  vpnState: VpnState
  vpnSettings: VpnSettings
  accentHex: string
  isDark: boolean
  isNative: boolean
  /** Optional: omit to avoid 1Hz parent re-renders; the stage falls back to an idle sample. */
  traffic?: TrafficSample
  reducedEffects?: boolean
  mode?: TunnelMode
  selectableGroupNow?: string
  activeNodeName: string
  activeDelayMs: number | null
  favoriteNodes: string[]
  fastestAltNode: { name: string; delayMs: number } | null
  bottomNavVisible?: boolean
  buildSnapshot: () => AiDiagnosticSnapshot
  buildLocalContext?: () => LocalCompanionContext
  onNavigateTab?: (
    tab: NavTab,
    settingsCategory?: LocalSettingsCategory,
    labSubTab?: LocalLabSubTab
  ) => void
  onComposerFocusChange?: (focused: boolean) => void
  onBack: () => void
  onOpenAiSettings: () => void
  onOpenStudio: () => void
  onToggleVpn: () => Promise<void>
  onQuickProbe: () => void
  onReleaseMemory: () => Promise<void>
  onSwitchNode: (nodeName: string) => void
  onExecuteAction: (proposal: AiActionProposal) => Promise<void>
}

export const CompanionChatView = memo(function CompanionChatView({
  isActive = true,
  tabSettled = true,
  appHidden = false,
  activePack,
  presetAvatarEnabled,
  builtinPresetPack,
  installedPacks,
  customActivePackId,
  onSelectPack,
  onSetPresetAvatarEnabled,
  vpnState,
  vpnSettings,
  accentHex,
  isDark,
  isNative,
  traffic = ZERO_TRAFFIC,
  reducedEffects = false,
  mode,
  selectableGroupNow,
  activeNodeName,
  activeDelayMs,
  favoriteNodes,
  fastestAltNode,
  bottomNavVisible = false,
  buildSnapshot,
  buildLocalContext,
  onNavigateTab,
  onComposerFocusChange,
  onBack,
  onOpenAiSettings,
  onOpenStudio,
  onToggleVpn: _onToggleVpn,
  onQuickProbe,
  onReleaseMemory,
  onSwitchNode,
  onExecuteAction,
}: CompanionChatViewProps) {
  const { t, locale } = useI18n()
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [replyPulse, setReplyPulse] = useState(false)
  const [speakingPulse, setSpeakingPulse] = useState<CompanionSpeakingPulse | null>(null)
  const [localStageMood, setLocalStageMood] = useState<CompanionExternalMood>(null)
  const [stageImpulse, setStageImpulse] = useState<CompanionExternalImpulse | null>(null)
  const [activeTouchCue, setActiveTouchCue] = useState<CompanionTouchZone | null>(null)
  const [pureStageMode, setPureStageMode] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [stageUiState, setStageUiState] = useState<CompanionStageUiState>({
    gyroEnabled: false,
    framingOpen: false,
    canRenderWebgl: false,
    isFramingModified: false,
  })
  const [forceLocalMode, setForceLocalMode] = useState(false)
  const [composerFocused, setComposerFocused] = useState(false)
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false)
  const [liteAvatarMenuOpen, setLiteAvatarMenuOpen] = useState(false)
  const [autoVariantPref, setAutoVariantPref] = useState<boolean>(() => readAutoVariantPref())
  const [manualVariantId, setManualVariantId] = useState<string | null>(() =>
    readSavedPackVariant(activePack?.id)
  )
  const [resolvedRigVariants, setResolvedRigVariants] = useState<
    Array<{ id: string; label: string; themeHint?: 'light' | 'dark' | 'any' }>
  >([])
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [actionStates, setActionStates] = useState<
    Record<string, 'running' | 'done' | 'dismissed'>
  >({})
  const threadEndRef = useRef<HTMLDivElement | null>(null)
  const historyEndRef = useRef<HTMLDivElement | null>(null)
  const blurTimerRef = useRef<number | null>(null)
  const localMoodTimerRef = useRef<number | null>(null)
  const touchCueTimerRef = useRef<number | null>(null)
  const composerBoxRef = useRef<HTMLDivElement | null>(null)
  const inputWrapRef = useRef<HTMLDivElement | null>(null)
  const avatarMenuAnchorRef = useRef<HTMLButtonElement | null>(null)
  const stageControlRef = useRef<CompanionStageControlHandle | null>(null)
  const mountedRef = useRef(true)
  const clearGenRef = useRef(0)
  const sendGenRef = useRef(0)
  const sendingRef = useRef(false)
  const inFlightActionsRef = useRef<Set<string>>(new Set())
  const inputFocusedRef = useRef(false)
  const trafficRef = useRef(traffic)
  trafficRef.current = traffic
  const turnsRef = useRef(turns)
  turnsRef.current = turns
  const onComposerFocusChangeRef = useRef(onComposerFocusChange)
  onComposerFocusChangeRef.current = onComposerFocusChange

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
      if (localMoodTimerRef.current !== null) window.clearTimeout(localMoodTimerRef.current)
      if (touchCueTimerRef.current !== null) window.clearTimeout(touchCueTimerRef.current)
      onComposerFocusChangeRef.current?.(false)
    }
  }, [])

  const canToggleEngine = vpnSettings.aiHasApiKey || isLoopbackAiBaseUrl(vpnSettings.aiBaseUrl)

  useEffect(() => {
    if (!canToggleEngine) {
      setForceLocalMode(false)
    }
  }, [canToggleEngine])

  useEffect(() => {
    if (!isActive || appHidden) {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current)
        blurTimerRef.current = null
      }
      inputFocusedRef.current = false
      setComposerFocused(false)
      setPlusMenuOpen(false)
      setAvatarMenuOpen(false)
      setLiteAvatarMenuOpen(false)
      onComposerFocusChangeRef.current?.(false)
      if (!isActive) {
        if (localMoodTimerRef.current !== null) {
          window.clearTimeout(localMoodTimerRef.current)
          localMoodTimerRef.current = null
        }
        if (touchCueTimerRef.current !== null) {
          window.clearTimeout(touchCueTimerRef.current)
          touchCueTimerRef.current = null
        }
        setConfirmClearOpen(false)
        setHistoryOpen(false)
        setPureStageMode(false)
        setLocalStageMood(null)
        setActiveTouchCue(null)
      }
    }
  }, [isActive, appHidden])

  useEffect(() => {
    const syncCompactFocus = () => {
      const next = isActive && !appHidden && inputFocusedRef.current && window.innerWidth < 720
      setComposerFocused(next)
      onComposerFocusChangeRef.current?.(next)
    }
    window.addEventListener('resize', syncCompactFocus, { passive: true })
    return () => window.removeEventListener('resize', syncCompactFocus)
  }, [isActive, appHidden])

  const hasPackVisual = packHasCompanionVisual(activePack)

  useEffect(() => {
    if (!hasPackVisual) {
      setHistoryOpen(false)
      setPureStageMode(false)
    }
  }, [hasPackVisual])

  useEffect(() => {
    if (!isActive) return
    if (!hasPackVisual) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    } else if (historyOpen) {
      historyEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [turns.length, sending, isActive, hasPackVisual, historyOpen])

  useEffect(() => {
    if (!historyOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmClearOpen || e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setHistoryOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [historyOpen, confirmClearOpen])

  useEffect(() => {
    if (!replyPulse) return
    const timer = window.setTimeout(() => setReplyPulse(false), 2400)
    return () => window.clearTimeout(timer)
  }, [replyPulse])

  // Prune orphaned actionStates whenever turns are trimmed at MAX_CHAT_TURNS
  useEffect(() => {
    setActionStates((prev) => {
      const keys = Object.keys(prev)
      if (keys.length === 0) return prev
      const validIds = new Set(turns.map((item) => item.id))
      let pruned = false
      const next: Record<string, 'running' | 'done' | 'dismissed'> = {}
      for (const k of keys) {
        const sep = k.indexOf(':')
        const turnId = sep >= 0 ? k.slice(0, sep) : k
        if (validIds.has(turnId)) {
          next[k] = prev[k]
        } else {
          pruned = true
        }
      }
      return pruned ? next : prev
    })
  }, [turns])

  useEffect(() => {
    if (!plusMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (composerBoxRef.current && !composerBoxRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlusMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [plusMenuOpen])

  const personaHint =
    activePack?.live2dRig?.personaHint ?? activePack?.manifest.companion?.personaHint

  const activeModelLabel =
    vpnSettings.aiModel.trim() ||
    (vpnSettings.aiProvider === 'gemini'
      ? 'gemini-2.5-flash'
      : vpnSettings.aiProvider === 'deepseek'
        ? 'deepseek-chat'
        : 'gpt-4o-mini')

  const modelPillText = isNative ? activeModelLabel : `${activeModelLabel} · Demo`
  const engineMode: CompanionEngineMode = resolveCompanionEngineMode(vpnSettings, forceLocalMode)

  useEffect(() => {
    setManualVariantId(
      readSavedPackVariant(activePack?.id) ?? activePack?.manifest.companion?.defaultVariant ?? null
    )
    setResolvedRigVariants([])
  }, [activePack?.id, activePack?.manifest.companion?.defaultVariant])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onVariantChange = (ev: Event) => {
      const detail = (ev as CustomEvent<CompanionVariantChangeDetail>).detail
      if (detail?.source === 'chat') return
      setAutoVariantPref(typeof detail?.auto === 'boolean' ? detail.auto : readAutoVariantPref())
      if (activePack && (!detail?.packId || detail.packId === activePack.id)) {
        setManualVariantId(
          detail?.variantId ??
            readSavedPackVariant(activePack.id) ??
            activePack.manifest.companion?.defaultVariant ??
            null
        )
      }
    }
    window.addEventListener(COMPANION_VARIANT_CHANGE_EVENT, onVariantChange)
    return () => window.removeEventListener(COMPANION_VARIANT_CHANGE_EVENT, onVariantChange)
  }, [activePack])

  const engineBadgeText =
    engineMode === 'local'
      ? t('companion.localBadge')
      : engineMode === 'local-llm'
        ? `${activeModelLabel} · ${t('companion.localLlmBadge')}`
        : modelPillText

  const companionTitle =
    activePack?.manifest.companion?.displayName || activePack?.name || t('companion.aiTitle')
  const canClearChat = turns.length > 0 || sending

  const resolveLocalContext = useCallback(
    (includeLiveTraffic: boolean): LocalCompanionContext => {
      if (buildLocalContext) {
        const provided = buildLocalContext()
        return {
          ...provided,
          traffic: includeLiveTraffic ? (provided.traffic ?? trafficRef.current) : provided.traffic,
          turnCount: provided.turnCount ?? turnsRef.current.length,
        }
      }
      const snapshot = buildSnapshot()
      const variantLabels = activePack?.live2dRig?.variants
        ? Object.values(activePack.live2dRig.variants).map((v) => v.label)
        : undefined
      return {
        locale,
        snapshot,
        traffic: includeLiveTraffic ? trafficRef.current : undefined,
        selectableGroupName: snapshot.activeGroup || undefined,
        selectableGroupNow: selectableGroupNow || undefined,
        fastestAltNode,
        favoriteNodes,
        hasApiKey: vpnSettings.aiHasApiKey,
        turnCount: turnsRef.current.length,
        activePack: activePack
          ? {
              id: activePack.id,
              name: activePack.name,
              displayName: activePack.manifest.companion?.displayName,
              personaHint,
              dialogues:
                activePack.live2dRig?.dialogues ?? activePack.manifest.companion?.dialogues,
              hasVisual: hasPackVisual,
              variantLabels,
            }
          : null,
      }
    },
    [
      buildLocalContext,
      buildSnapshot,
      locale,
      selectableGroupNow,
      fastestAltNode,
      favoriteNodes,
      vpnSettings.aiHasApiKey,
      activePack,
      personaHint,
      hasPackVisual,
    ]
  )

  const triggerSpeakingPulse = useCallback((durationMs: number) => {
    setSpeakingPulse((prev) => ({
      seq: (prev?.seq ?? 0) + 1,
      durationMs,
    }))
  }, [])

  const triggerReplyLipSync = useCallback(
    (replyText: string) => {
      const durationMs = Math.min(4800, Math.max(1200, replyText.length * 55))
      triggerSpeakingPulse(durationMs)
    },
    [triggerSpeakingPulse]
  )

  const triggerTouchCue = useCallback((zone: CompanionTouchZone) => {
    if (touchCueTimerRef.current !== null) {
      window.clearTimeout(touchCueTimerRef.current)
    }
    setActiveTouchCue(zone)
    touchCueTimerRef.current = window.setTimeout(() => {
      touchCueTimerRef.current = null
      setActiveTouchCue(null)
    }, 2600)
  }, [])

  const handleStageZoneReaction = useCallback(
    (zone: CompanionTouchZone) => {
      triggerTouchCue(zone)
    },
    [triggerTouchCue]
  )

  const handleDialogueChipTap = useCallback(() => {
    triggerSpeakingPulse(1400)
  }, [triggerSpeakingPulse])

  const triggerLocalStageReaction = useCallback(
    (mood: CompanionExternalMood, reaction?: CompanionTouchZone | null) => {
      if (localMoodTimerRef.current !== null) {
        window.clearTimeout(localMoodTimerRef.current)
        localMoodTimerRef.current = null
      }
      setLocalStageMood(mood)
      setReplyPulse(true)
      if (reaction) {
        setStageImpulse((prev) => ({ kind: reaction, seq: (prev?.seq ?? 0) + 1 }))
        triggerTouchCue(reaction)
      }
      localMoodTimerRef.current = window.setTimeout(() => {
        localMoodTimerRef.current = null
        setLocalStageMood(null)
      }, 2600)
    },
    [triggerTouchCue]
  )

  const handleClearChat = () => {
    clearGenRef.current += 1
    sendGenRef.current += 1
    sendingRef.current = false
    inFlightActionsRef.current.clear()
    if (localMoodTimerRef.current !== null) {
      window.clearTimeout(localMoodTimerRef.current)
      localMoodTimerRef.current = null
    }
    if (touchCueTimerRef.current !== null) {
      window.clearTimeout(touchCueTimerRef.current)
      touchCueTimerRef.current = null
    }
    setLocalStageMood(null)
    setActiveTouchCue(null)
    setSpeakingPulse(null)
    setTurns([])
    setActionStates({})
    setSending(false)
    setHistoryOpen(false)
  }

  const handleOfflineFallback = (failedTurnId: string, promptText: string) => {
    if (sendingRef.current || !promptText.trim()) return
    const gen = ++sendGenRef.current
    const ctx = resolveLocalContext(true)
    const localReply = runLocalCompanionTurn(promptText, ctx)
    const replyTurn: ChatTurn = {
      id: `a-local-${gen}-${Date.now()}`,
      role: 'assistant',
      text: localReply.text,
      source: 'local',
      actions: localReply.actions,
      navChips: localReply.navChips,
      followUps: localReply.followUps,
    }
    setTurns((prev) =>
      [
        ...prev.map((item) =>
          item.id === failedTurnId ? { ...item, offlineFallbackPrompt: undefined } : item
        ),
        replyTurn,
      ].slice(-MAX_CHAT_TURNS)
    )
    triggerLocalStageReaction(localReply.stageMood, localReply.stageReaction)
    triggerReplyLipSync(localReply.text)
  }

  const handleSend = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? input).trim()
    if (!text || sendingRef.current) return

    const useLocal = engineMode === 'local' || isLocalSlashCommand(text)
    const gen = ++sendGenRef.current
    setPlusMenuOpen(false)
    if (pureStageMode) setPureStageMode(false)
    if (!overridePrompt) setInput('')

    if (useLocal) {
      const ctx = resolveLocalContext(true)
      const localReply = runLocalCompanionTurn(text, ctx)
      const nowTs = Date.now()
      const userTurn: ChatTurn = {
        id: `u-${gen}-${nowTs}`,
        role: 'user',
        text,
        source: 'local',
      }
      const assistantTurn: ChatTurn = {
        id: `a-${gen}-${nowTs + 1}`,
        role: 'assistant',
        text: localReply.text,
        source: 'local',
        actions: localReply.actions,
        navChips: localReply.navChips,
        followUps: localReply.followUps,
      }
      setTurns((prev) => [...prev, userTurn, assistantTurn].slice(-MAX_CHAT_TURNS))
      triggerLocalStageReaction(localReply.stageMood, localReply.stageReaction)
      triggerReplyLipSync(localReply.text)
      return
    }

    sendingRef.current = true
    const userTurn: ChatTurn = {
      id: `u-${gen}-${Date.now()}`,
      role: 'user',
      text,
      source: 'byok',
    }
    const nextHistory = [...turnsRef.current, userTurn].slice(-MAX_CHAT_TURNS)
    setTurns(nextHistory)
    setSending(true)

    try {
      const snapshot = buildSnapshot()
      const systemPrompt = buildAiSystemPrompt(
        snapshot,
        vpnSettings.aiSystemPrompt,
        personaHint,
        locale
      )
      // Strict privacy barrier: exclude local-only diagnostic turns from outgoing BYOK / remote LLM history
      const messages: AiChatMessage[] = nextHistory
        .filter((item) => item.source !== 'local')
        .slice(-10)
        .map((item) => ({
          role: item.role,
          content: item.text,
        }))
      const res = await concordRpc.aiCompanionChat({
        provider: vpnSettings.aiProvider,
        baseUrl: vpnSettings.aiBaseUrl,
        model: vpnSettings.aiModel,
        systemPrompt,
        messages,
        temperature: 0.4,
      })
      if (!mountedRef.current || gen !== sendGenRef.current) return
      const parsed = parseAiReplyWithActions(res.reply)
      setTurns((prev) =>
        [
          ...prev,
          {
            id: `a-${gen}-${Date.now()}`,
            role: 'assistant' as const,
            text: parsed.text,
            source: 'byok' as const,
            actions: parsed.actions,
          },
        ].slice(-MAX_CHAT_TURNS)
      )
      setReplyPulse(true)
      triggerReplyLipSync(parsed.text)
    } catch (err) {
      if (!mountedRef.current || gen !== sendGenRef.current) return
      const errMsg = err instanceof Error ? err.message : t('errors.aiRequestFailed')
      notifyError(errMsg)
      setTurns((prev) =>
        [
          ...prev.map((item) =>
            item.id === userTurn.id ? { ...item, source: 'local' as const } : item
          ),
          {
            id: `a-err-${gen}-${Date.now()}`,
            role: 'assistant' as const,
            text: `${t('errors.aiRequestFailed')}: ${errMsg}`,
            source: 'local' as const,
            offlineFallbackPrompt: text,
          },
        ].slice(-MAX_CHAT_TURNS)
      )
      triggerLocalStageReaction('alert', null)
    } finally {
      if (mountedRef.current && gen === sendGenRef.current) {
        sendingRef.current = false
        setSending(false)
      }
    }
  }

  const handleConfirmAction = async (turnId: string, proposal: AiActionProposal) => {
    const key = `${turnId}:${proposal.id}`
    if (inFlightActionsRef.current.has(key) || actionStates[key]) return
    inFlightActionsRef.current.add(key)
    const clearGen = clearGenRef.current
    setActionStates((prev) => ({ ...prev, [key]: 'running' }))
    try {
      await onExecuteAction(proposal)
      if (!mountedRef.current || clearGen !== clearGenRef.current) return
      setActionStates((prev) => ({ ...prev, [key]: 'done' }))
      setReplyPulse(true)
      notifySuccess(`${t('companion.aiExecuted')}: ${proposal.label}`)
    } catch (err) {
      if (!mountedRef.current || clearGen !== clearGenRef.current) return
      setActionStates((prev) => {
        const copy = { ...prev }
        delete copy[key]
        return copy
      })
      notifyError(err instanceof Error ? err.message : t('errors.aiActionFailed'))
    } finally {
      inFlightActionsRef.current.delete(key)
    }
  }

  const handleComposerFocus = () => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current)
      blurTimerRef.current = null
    }
    inputFocusedRef.current = true
    if (typeof window !== 'undefined' && window.innerWidth < 720) {
      setComposerFocused(true)
      onComposerFocusChangeRef.current?.(true)
    }
  }

  const avatarMenuOpenRef = useRef(false)
  avatarMenuOpenRef.current = avatarMenuOpen || liteAvatarMenuOpen

  const handleComposerBlur = () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null
      if (!mountedRef.current) return
      if (avatarMenuOpenRef.current) return
      if (
        inputWrapRef.current &&
        typeof document !== 'undefined' &&
        document.activeElement &&
        inputWrapRef.current.contains(document.activeElement)
      ) {
        return
      }
      inputFocusedRef.current = false
      setComposerFocused(false)
      onComposerFocusChangeRef.current?.(false)
    }, 160)
  }

  // Defer composer-blur stage expansion until any open avatar dropdown has closed,
  // preventing focus changes from unmounting an active popup mid-interaction.
  useEffect(() => {
    if (avatarMenuOpen || liteAvatarMenuOpen || !composerFocused) return
    if (
      inputWrapRef.current &&
      typeof document !== 'undefined' &&
      document.activeElement &&
      inputWrapRef.current.contains(document.activeElement)
    ) {
      return
    }
    inputFocusedRef.current = false
    setComposerFocused(false)
    onComposerFocusChangeRef.current?.(false)
  }, [avatarMenuOpen, liteAvatarMenuOpen, composerFocused])

  const { emptyGreeting, quickPrompts } = useMemo(() => {
    const ctx = resolveLocalContext(false)
    return {
      emptyGreeting: buildLocalGreeting(ctx),
      quickPrompts: getAdaptiveQuickPrompts(ctx, engineMode),
    }
  }, [
    resolveLocalContext,
    engineMode,
    vpnState,
    mode,
    activeNodeName,
    activeDelayMs,
    fastestAltNode,
  ])

  const [isWideViewport, setIsWideViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 720px)').matches
      : false
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(min-width: 720px)')
    const sync = () => setIsWideViewport(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  const canSend = !sending && input.trim().length > 0
  const staticGlassLive = Boolean(isActive && !appHidden && !reducedEffects)
  const composerGlassLive = Boolean(staticGlassLive && tabSettled)
  const desktopChromeGlassLive = composerGlassLive && isWideViewport
  const mobileChromeGlassLive = composerGlassLive && !isWideViewport
  const mobileImeCompact = composerFocused && !isWideViewport

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const notifyGlass = () => {
      const hosts = document.querySelectorAll('[data-companion-chat-page] [data-glass-host]')
      for (const host of hosts) {
        host.dispatchEvent(new Event('glass-measure'))
      }
    }
    const raf = window.requestAnimationFrame(notifyGlass)
    const timer = window.setTimeout(notifyGlass, 260)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [mobileImeCompact])

  const latestAssistantTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === 'assistant') return turns[i]
    }
    return null
  }, [turns])

  const latestUserTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].role === 'user') return turns[i]
    }
    return null
  }, [turns])

  const currentEmotion = useMemo(
    () =>
      inferCompanionEmotion({
        sending,
        touchReaction: activeTouchCue,
        localStageMood,
        replyPulse,
        latestAssistantText: latestAssistantTurn?.text,
        latestUserText: latestUserTurn?.text,
        vpnState,
        activeDelayMs,
        trafficDownBps: traffic.down,
      }),
    [
      sending,
      activeTouchCue,
      localStageMood,
      replyPulse,
      latestAssistantTurn?.text,
      latestUserTurn?.text,
      vpnState,
      activeDelayMs,
      traffic.down,
    ]
  )

  const stageMood: CompanionExternalMood = currentEmotion
  const emotionCueKey: MessageKey = activeTouchCue
    ? (`companion.cue.${activeTouchCue}` as MessageKey)
    : (`companion.cue.${currentEmotion}` as MessageKey)
  const emotionCueText = t(emotionCueKey)

  const customInstalledPacks = useMemo(
    () =>
      (installedPacks ?? []).filter(
        (p) => p.source !== 'preset' && (!builtinPresetPack || p.id !== builtinPresetPack.id)
      ),
    [installedPacks, builtinPresetPack]
  )

  const availableVariants = useMemo(() => {
    if (resolvedRigVariants.length > 0) return resolvedRigVariants
    if (activePack?.live2dRig?.variants) {
      return Object.entries(activePack.live2dRig.variants).map(([id, def]) => ({
        id,
        label: def.label || id,
        themeHint: def.themeHint,
      }))
    }
    if (activePack?.manifest.companion?.variants) {
      return activePack.manifest.companion.variants.map((def) => ({
        id: def.id,
        label: def.label || def.id,
        themeHint: def.themeHint,
      }))
    }
    return []
  }, [resolvedRigVariants, activePack])

  const hasThemeHintVariants = useMemo(
    () => availableVariants.some((v) => v.themeHint === 'light' || v.themeHint === 'dark'),
    [availableVariants]
  )

  const effectiveManualVariantId = useMemo(() => {
    const validIds = new Set(availableVariants.map((v) => v.id))
    if (manualVariantId && (validIds.size === 0 || validIds.has(manualVariantId))) {
      return manualVariantId
    }
    return activePack?.manifest.companion?.defaultVariant ?? availableVariants[0]?.id ?? null
  }, [manualVariantId, availableVariants, activePack])

  const isPresetSelected = Boolean(
    activePack &&
      (activePack.source === 'preset' ||
        (builtinPresetPack && activePack.id === builtinPresetPack.id) ||
        (!customActivePackId && presetAvatarEnabled))
  )
  const isNoneSelected = !activePack

  const avatarPillLabel = activePack
    ? activePack.manifest.companion?.displayName || activePack.name
    : t('companion.avatarNone')

  const handleSelectPresetHime = () => {
    if (isPresetSelected) return
    onSelectPack?.(null)
    onSetPresetAvatarEnabled?.(true)
  }

  const handleSelectCustomPack = (packId: string) => {
    if (activePack && activePack.id === packId && activePack.source !== 'preset') return
    onSelectPack?.(packId)
  }

  const handleSelectNoneAvatar = () => {
    if (isNoneSelected) return
    onSelectPack?.(null)
    onSetPresetAvatarEnabled?.(false)
  }

  const handleApplyVariantFromMenu = (modeChoice: 'auto' | 'manual', nextVarId?: string) => {
    const packId = activePack?.id ?? null
    if (modeChoice === 'auto') {
      setAutoVariantPref(true)
      try {
        localStorage.setItem(AUTO_THEME_VARIANT_KEY, '1')
      } catch {
        // ignore
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<CompanionVariantChangeDetail>(COMPANION_VARIANT_CHANGE_EVENT, {
            detail: {
              packId,
              auto: true,
              variantId: effectiveManualVariantId,
              source: 'chat',
            },
          })
        )
      }
      return
    }
    if (!nextVarId) return
    setAutoVariantPref(false)
    setManualVariantId(nextVarId)
    try {
      localStorage.setItem(AUTO_THEME_VARIANT_KEY, '0')
    } catch {
      // ignore
    }
    if (packId) writeSavedPackVariant(packId, nextVarId)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent<CompanionVariantChangeDetail>(COMPANION_VARIANT_CHANGE_EVENT, {
          detail: {
            packId,
            auto: false,
            variantId: nextVarId,
            source: 'chat',
          },
        })
      )
    }
  }

  const currentLiteAvatarValue = isNoneSelected
    ? 'avatar:none'
    : isPresetSelected
      ? 'avatar:preset'
      : activePack
        ? `avatar:pack:${activePack.id}`
        : 'avatar:none'

  const liteAvatarOptions = useMemo<GlassPopoverOption[]>(() => {
    const opts: GlassPopoverOption[] = [
      { value: 'avatar:preset', label: t('studio.presetHimeName') },
      ...customInstalledPacks.map((p) => ({
        value: `avatar:pack:${p.id}`,
        label: p.manifest.companion?.displayName
          ? `${p.manifest.companion.displayName} · ${p.name}`
          : p.name,
      })),
      { value: 'avatar:none', label: `${t('companion.avatarSwitch')}: ${t('companion.avatarNone')}` },
    ]
    if (activePack && availableVariants.length > 1) {
      for (const v of availableVariants) {
        const active = !autoVariantPref && effectiveManualVariantId === v.id
        opts.push({
          value: `variant:${v.id}`,
          label: `${t('stage.variant')}: ${v.label}${active ? ' ✓' : ''}`,
        })
      }
      if (hasThemeHintVariants) {
        opts.push({
          value: 'variant:auto',
          label: `${t('stage.variant')}: ${t('companion.themeAuto')}${autoVariantPref ? ' ✓' : ''}`,
        })
      }
    }
    return opts
  }, [
    t,
    customInstalledPacks,
    activePack,
    availableVariants,
    autoVariantPref,
    effectiveManualVariantId,
    hasThemeHintVariants,
  ])

  const handleLiteAvatarPick = (picked: string) => {
    if (picked === 'avatar:preset') {
      handleSelectPresetHime()
      return
    }
    if (picked === 'avatar:none') {
      handleSelectNoneAvatar()
      return
    }
    if (picked.startsWith('avatar:pack:')) {
      handleSelectCustomPack(picked.slice('avatar:pack:'.length))
      return
    }
    if (picked === 'variant:auto') {
      handleApplyVariantFromMenu('auto')
      return
    }
    if (picked.startsWith('variant:')) {
      handleApplyVariantFromMenu('manual', picked.slice('variant:'.length))
    }
  }

  const renderAvatarMenuPill = (placement: 'ryza' | 'compact' | 'desktop') => {
    const useLiveGlass =
      placement === 'desktop'
        ? desktopChromeGlassLive
        : placement === 'ryza'
          ? composerGlassLive
          : mobileChromeGlassLive
    const ariaText = `${t('companion.avatarSwitch')}: ${avatarPillLabel}`
    const sizeLimitClass =
      placement === 'ryza'
        ? 'max-w-[92px] min-[390px]:max-w-[128px] min-[720px]:max-w-[180px]'
        : placement === 'compact'
          ? 'max-w-[144px]'
          : 'max-w-[180px]'

    if (useLiveGlass) {
      return (
        <GlassDropdownMenu open={avatarMenuOpen} onOpenChange={setAvatarMenuOpen}>
          <GlassDropdownMenuTrigger
            data-companion-avatar-menu=""
            aria-label={ariaText}
            className={`!h-9 !min-h-[36px] min-w-0 shrink !justify-start !gap-1.5 !rounded-full !border-[var(--prisme-border-strong)] !bg-[var(--prisme-bg-elevated)] !px-2.5 !py-1 !text-xs !font-semibold !text-[var(--prisme-ink)] [&>span]:min-w-0 [&>span]:max-w-full ${sizeLimitClass}`}
          >
            <span
              data-glass-skip=""
              className={`size-1.5 shrink-0 rounded-full ${VPN_STATE_DOT_CLASS[vpnState]}`}
            />
            <span className="min-w-0 truncate">{avatarPillLabel}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" />
          </GlassDropdownMenuTrigger>
          <GlassDropdownMenuContent
            align={placement === 'desktop' ? 'end' : 'start'}
            sideOffset={8}
            aria-label={t('companion.avatarSwitch')}
            className="z-[90] !min-w-[228px] max-w-[292px]"
          >
            <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide opacity-55">
              {t('companion.avatarSwitch')}
            </div>
            <GlassDropdownMenuItem
              data-avatar-option="preset-hime"
              onSelect={handleSelectPresetHime}
              className="!h-auto !min-h-[40px] !py-1.5"
            >
              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium">
                  {t('studio.presetHimeName')}
                </span>
                {isPresetSelected && (
                  <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                )}
              </div>
            </GlassDropdownMenuItem>

            {customInstalledPacks.map((packItem) => {
              const selected = Boolean(
                activePack && activePack.id === packItem.id && activePack.source !== 'preset'
              )
              const packLabel = packItem.manifest.companion?.displayName
                ? `${packItem.manifest.companion.displayName} · ${packItem.name}`
                : packItem.name
              return (
                <GlassDropdownMenuItem
                  key={packItem.id}
                  data-avatar-option={`pack:${packItem.id}`}
                  onSelect={() => handleSelectCustomPack(packItem.id)}
                  className="!h-auto !min-h-[40px] !py-1.5"
                >
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium">{packLabel}</span>
                    {selected && (
                      <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                    )}
                  </div>
                </GlassDropdownMenuItem>
              )
            })}

            <GlassDropdownMenuItem
              data-avatar-option="none"
              onSelect={handleSelectNoneAvatar}
              className="!h-auto !min-h-[40px] !py-1.5"
            >
              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium">
                  {t('companion.avatarNone')}
                </span>
                {isNoneSelected && (
                  <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                )}
              </div>
            </GlassDropdownMenuItem>

            {activePack && availableVariants.length > 1 && (
              <>
                <GlassDropdownMenuSeparator />
                <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide opacity-55">
                  {t('stage.variant')}
                </div>
                {availableVariants.map((v) => {
                  const active = !autoVariantPref && effectiveManualVariantId === v.id
                  return (
                    <GlassDropdownMenuItem
                      key={v.id}
                      data-variant-option={v.id}
                      onSelect={() => handleApplyVariantFromMenu('manual', v.id)}
                      className="!h-auto !min-h-[38px] !py-1.5"
                    >
                      <div className="flex w-full min-w-0 items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium">{v.label}</span>
                        {active && (
                          <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                        )}
                      </div>
                    </GlassDropdownMenuItem>
                  )
                })}
                {hasThemeHintVariants && (
                  <GlassDropdownMenuItem
                    data-variant-option="auto"
                    onSelect={() => handleApplyVariantFromMenu('auto')}
                    className="!h-auto !min-h-[38px] !py-1.5"
                  >
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium">
                        {t('companion.themeAuto')}
                      </span>
                      {autoVariantPref && (
                        <Check className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      )}
                    </div>
                  </GlassDropdownMenuItem>
                )}
              </>
            )}
          </GlassDropdownMenuContent>
        </GlassDropdownMenu>
      )
    }

    return (
      <>
        <button
          ref={avatarMenuAnchorRef}
          type="button"
          data-companion-avatar-menu=""
          aria-label={ariaText}
          aria-haspopup="listbox"
          aria-expanded={liteAvatarMenuOpen}
          onClick={() => setLiteAvatarMenuOpen((v) => !v)}
          className={`crystal-capsule lg-press relative inline-flex h-9 min-h-[36px] min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-[var(--prisme-ink)] after:absolute after:-inset-y-1 after:inset-x-0 active:scale-[0.97] ${sizeLimitClass}`}
        >
          <span
            data-glass-skip=""
            className={`size-1.5 shrink-0 rounded-full ${VPN_STATE_DOT_CLASS[vpnState]}`}
          />
          <span className="min-w-0 truncate">{avatarPillLabel}</span>
          <ChevronDown
            className={`size-3 shrink-0 opacity-70 transition-transform duration-150 ${
              liteAvatarMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
        <GlassPopoverMenu
          open={liteAvatarMenuOpen}
          onOpenChange={setLiteAvatarMenuOpen}
          anchorRef={avatarMenuAnchorRef}
          ariaLabel={t('companion.avatarSwitch')}
          align={placement === 'desktop' ? 'end' : 'start'}
          minWidth={228}
          glassLive={false}
          value={currentLiteAvatarValue}
          options={liteAvatarOptions}
          onValueChange={handleLiteAvatarPick}
        />
      </>
    )
  }

  const emptySlashChips = useMemo(() => {
    const existing = new Set(quickPrompts.map((p) => p.trim().toLowerCase()))
    return SLASH_QUICK_CHIPS.filter((cmd) => !existing.has(cmd))
  }, [quickPrompts])

  const hudQuickStripChips = useMemo(() => {
    const base =
      latestAssistantTurn?.followUps && latestAssistantTurn.followUps.length > 0
        ? latestAssistantTurn.followUps
        : quickPrompts
    const seen = new Set<string>()
    const merged: string[] = []
    for (const item of [...base, ...SLASH_QUICK_CHIPS]) {
      const key = item.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
    return merged
  }, [latestAssistantTurn?.followUps, quickPrompts])

  const renderProposalCards = (turn: ChatTurn) => {
    if (!turn.actions || turn.actions.length === 0) return null
    const visibleProposals = turn.actions.filter(
      (proposal) => actionStates[`${turn.id}:${proposal.id}`] !== 'dismissed'
    )
    if (visibleProposals.length === 0) return null
    return (
      <div className="flex w-full flex-col gap-2">
        {visibleProposals.map((proposal) => {
          const key = `${turn.id}:${proposal.id}`
          const status = actionStates[key]
          return (
            <div
              key={proposal.id}
              data-ai-action-card={proposal.type}
              className="bento-tile flex flex-col gap-2 rounded-[20px] !bg-[var(--prisme-bg-elevated)] p-3 text-xs shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_58%,transparent),0_8px_22px_-12px_rgba(0,0,0,0.22)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--prisme-ink)]">{proposal.label}</span>
                <span
                  className="rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    backgroundColor: 'var(--prisme-accent-soft)',
                    color: accentHex,
                  }}
                >
                  {status === 'done'
                    ? t('companion.aiExecuted')
                    : t('companion.aiProposalBadge')}
                </span>
              </div>

              {Object.keys(proposal.params).length > 0 && (
                <p className="rounded-[var(--r-inset)] bg-black/[0.04] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--prisme-ink-muted)] dark:bg-white/[0.06]">
                  {proposal.type} · {JSON.stringify(proposal.params, null, 2)}
                </p>
              )}

              {status === 'done' ? (
                <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="size-4" />
                  <span>{t('companion.aiExecuted')}</span>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-ai-confirm-action={proposal.type}
                    disabled={status === 'running'}
                    onClick={() => void handleConfirmAction(turn.id, proposal)}
                    className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
                    style={{
                      borderColor: accentHex,
                      backgroundColor: 'var(--prisme-accent-soft)',
                      color: accentHex,
                    }}
                  >
                    <CheckCircle2 className="size-3.5" />
                    <span>{t('companion.aiConfirmRun')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={status === 'running'}
                    onClick={() =>
                      setActionStates((prev) => ({ ...prev, [key]: 'dismissed' }))
                    }
                    className="inline-flex min-h-[40px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] px-3 text-xs text-[var(--prisme-ink-muted)] transition-transform duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <X className="size-3.5" />
                    <span>{t('companion.aiDismiss')}</span>
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  const renderTurnRow = (turn: ChatTurn) => (
    <div
      key={turn.id}
      data-chat-turn-source={turn.source}
      className={`flex flex-col gap-2.5 ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
    >
      <div
        className={`max-w-[86%] px-4 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words sm:text-sm ${
          turn.role === 'user'
            ? 'rounded-[22px] rounded-tr-[8px] text-white shadow-[0_8px_20px_-10px_rgba(0,0,0,0.3)] dark:text-neutral-950'
            : 'bento-tile rounded-[22px] rounded-tl-[8px] !bg-[var(--prisme-bg-elevated)] text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_58%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_45%,transparent),0_8px_22px_-12px_rgba(0,0,0,0.22)]'
        }`}
        style={turn.role === 'user' ? { backgroundColor: accentHex } : undefined}
      >
        {turn.text}
      </div>

      {turn.role === 'assistant' && turn.offlineFallbackPrompt && (
        <button
          type="button"
          data-chat-offline-fallback=""
          disabled={sending}
          onClick={() => handleOfflineFallback(turn.id, turn.offlineFallbackPrompt || '')}
          className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
          style={{
            borderColor: accentHex,
            backgroundColor: 'var(--prisme-accent-soft)',
            color: accentHex,
          }}
        >
          <WifiOff className="size-3.5 shrink-0" />
          <span>{t('companion.answerOffline')}</span>
        </button>
      )}

      {turn.actions && turn.actions.length > 0 && (
        <div className="w-full max-w-[96%]">{renderProposalCards(turn)}</div>
      )}

      {turn.role === 'assistant' &&
        turn.navChips &&
        turn.navChips.length > 0 &&
        onNavigateTab && (
          <div className="flex max-w-[92%] flex-wrap gap-1.5">
            {turn.navChips.map((chip) => (
              <button
                key={`${chip.tab}:${chip.settingsCategory ?? ''}:${chip.labSubTab ?? ''}:${chip.label}`}
                type="button"
                data-chat-nav-chip={chip.tab}
                data-chat-nav-subtab={chip.labSubTab}
                onClick={() => {
                  setHistoryOpen(false)
                  onNavigateTab(chip.tab, chip.settingsCategory, chip.labSubTab)
                }}
                className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
              >
                <span>{chip.label}</span>
                <ArrowUpRight className="size-3.5 shrink-0" style={{ color: accentHex }} />
              </button>
            ))}
          </div>
        )}

      {turn.role === 'assistant' && turn.followUps && turn.followUps.length > 0 && (
        <div className="flex max-w-[92%] flex-wrap gap-1.5">
          {turn.followUps.map((followUp) => (
            <button
              key={followUp}
              type="button"
              data-chat-followup=""
              disabled={sending}
              onMouseDown={(e) => {
                if (composerFocused) e.preventDefault()
              }}
              onPointerDown={(e) => {
                if (composerFocused) e.preventDefault()
              }}
              onClick={() => void handleSend(followUp)}
              className="min-h-[36px] cursor-pointer rounded-full border border-[var(--prisme-border)] bg-black/[0.03] px-3 text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.06] hover:text-[var(--prisme-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
            >
              {followUp}
            </button>
          ))}
        </div>
      )}
    </div>
  )

  const renderComposerArea = (inFullPageStage: boolean) => (
    <div
      ref={composerBoxRef}
      data-chat-composer=""
      className={
        inFullPageStage
          ? 'pointer-events-auto relative shrink-0'
          : `relative shrink-0 px-3 pt-2 min-[720px]:px-0 ${
              bottomNavVisible
                ? 'pb-2.5 min-[720px]:pb-[calc(var(--safe-bottom)+10px)]'
                : 'pb-[calc(var(--safe-bottom)+10px)]'
            }`
      }
    >
      {plusMenuOpen && (
        <div
          data-chat-plus-popover=""
          data-blur-chrome=""
          className={`absolute bottom-full z-40 mb-2.5 flex flex-col gap-2.5 rounded-[24px] border border-[var(--prisme-border-strong)] bg-[rgba(252,248,241,0.96)] p-3.5 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.65)] backdrop-blur-md dark:bg-[rgba(14,19,29,0.96)] dark:shadow-[0_24px_60px_-14px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.1)] ${
            inFullPageStage ? 'inset-x-0' : 'right-3 left-3 min-[720px]:right-0 min-[720px]:left-0'
          }`}
        >
          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--prisme-ink-muted)]">
            <span
              data-chat-plus-engine-badge={engineMode}
              className="rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono font-semibold"
              style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
            >
              {engineBadgeText}
            </span>
            {canToggleEngine && (
              <button
                type="button"
                data-chat-plus-engine-toggle={engineMode}
                aria-pressed={forceLocalMode}
                onClick={() => setForceLocalMode((v) => !v)}
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-black/[0.03] px-3 py-1 text-[10px] font-medium text-[var(--prisme-ink)] dark:bg-white/[0.06]"
              >
                <span
                  style={
                    engineMode === 'local' ? { color: accentHex, fontWeight: 600 } : undefined
                  }
                >
                  {t('companion.modeLocal')}
                </span>
                <span aria-hidden="true" className="opacity-45">
                  /
                </span>
                <span
                  style={
                    engineMode !== 'local' ? { color: accentHex, fontWeight: 600 } : undefined
                  }
                >
                  {vpnSettings.aiHasApiKey
                    ? t('companion.modeCloud')
                    : t('companion.localLlmBadge')}
                </span>
              </button>
            )}
            <span className="inline-flex min-w-0 items-center gap-1 rounded-full border border-[var(--prisme-border)] px-2 py-0.5">
              <Radio className="size-3 shrink-0" style={{ color: accentHex }} />
              <span className="max-w-[160px] truncate font-medium text-[var(--prisme-ink)]">
                {activeNodeName}
              </span>
              {typeof activeDelayMs === 'number' && activeDelayMs > 0 && (
                <span className="font-mono tabular-nums">· {activeDelayMs}ms</span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onMouseDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => void handleSend(prompt)}
                className="min-h-[40px] cursor-pointer rounded-full border border-[var(--prisme-border-strong)] bg-black/[0.03] px-3.5 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.06] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
              >
                {prompt}
              </button>
            ))}
            {emptySlashChips.map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={sending}
                onMouseDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => void handleSend(cmd)}
                className="min-h-[40px] cursor-pointer rounded-full border border-[var(--prisme-border)] bg-black/[0.03] px-3 font-mono text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.06] hover:text-[var(--prisme-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
              >
                {cmd}
              </button>
            ))}
          </div>
        </div>
      )}

      <form
        data-chat-composer-pill=""
        onSubmit={(e) => {
          e.preventDefault()
          void handleSend()
        }}
        className="flex items-center gap-2"
      >
        <div
          className="shrink-0"
          onMouseDown={(e) => {
            if (composerFocused) e.preventDefault()
          }}
          onPointerDown={(e) => {
            if (composerFocused) e.preventDefault()
          }}
        >
          {composerGlassLive ? (
            <GlassButton
              size="lg"
              material={plusMenuOpen ? 'tinted' : 'clear'}
              data-chat-plus-btn=""
              aria-expanded={plusMenuOpen}
              aria-label={t('companion.chatQuickMenu')}
              className={`size-12 min-h-[44px] min-w-[44px] !px-0 ${
                plusMenuOpen
                  ? 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                  : ''
              }`}
              onClick={() => setPlusMenuOpen((v) => !v)}
            >
              <Plus
                className={`size-4.5 transition-transform duration-200 ${
                  plusMenuOpen ? 'rotate-45' : ''
                }`}
              />
            </GlassButton>
          ) : (
            <button
              type="button"
              data-chat-plus-btn=""
              aria-expanded={plusMenuOpen}
              aria-label={t('companion.chatQuickMenu')}
              onClick={() => setPlusMenuOpen((v) => !v)}
              className={`inline-flex size-12 min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full px-0 transition-transform duration-150 active:scale-[0.97] ${
                plusMenuOpen
                  ? 'border border-transparent bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] shadow-sm'
                  : 'crystal-capsule text-[var(--prisme-ink)]'
              }`}
            >
              <Plus
                className={`size-4.5 transition-transform duration-200 ${
                  plusMenuOpen ? 'rotate-45' : ''
                }`}
              />
            </button>
          )}
        </div>

        <div
          ref={inputWrapRef}
          data-chat-input-wrap=""
          className="min-w-0 flex-1"
          onFocusCapture={handleComposerFocus}
          onBlurCapture={handleComposerBlur}
        >
          {staticGlassLive ? (
            <GlassInput
              size="lg"
              className="w-full"
              placeholder={
                engineMode === 'local'
                  ? t('companion.localPlaceholder')
                  : t('companion.shortPlaceholder')
              }
              aria-label={
                engineMode === 'local'
                  ? t('companion.localPlaceholder')
                  : t('companion.aiPlaceholder')
              }
              value={input}
              onValueChange={setInput}
            />
          ) : (
            <div className="crystal-capsule relative inline-flex h-12 w-full shrink-0 cursor-text items-center gap-2 rounded-full px-[18px] text-[16px] text-[var(--prisme-ink)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--prisme-accent)]">
              <input
                type="text"
                className="h-full min-w-0 flex-1 bg-transparent font-medium text-[var(--prisme-ink)] outline-none placeholder:font-normal placeholder:text-[var(--prisme-ink-subtle)]"
                placeholder={
                  engineMode === 'local'
                    ? t('companion.localPlaceholder')
                    : t('companion.shortPlaceholder')
                }
                aria-label={
                  engineMode === 'local'
                    ? t('companion.localPlaceholder')
                    : t('companion.aiPlaceholder')
                }
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
              {input.length > 0 && (
                <button
                  type="button"
                  aria-label={t('a11y.clear')}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => setInput('')}
                  className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.06] hover:text-[var(--prisme-ink)] dark:hover:bg-white/[0.1]"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        <div
          data-chat-send-wrap=""
          className="shrink-0"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => e.preventDefault()}
        >
          {composerGlassLive ? (
            <GlassButton
              size="lg"
              material={canSend ? 'tinted' : 'clear'}
              data-chat-send-btn=""
              data-chat-send-ready={canSend ? 'true' : 'false'}
              aria-label={sending ? t('companion.aiThinking') : t('companion.aiSend')}
              disabled={!canSend}
              className={`size-12 min-h-[44px] min-w-[44px] !px-0 ${
                canSend
                  ? 'bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)]'
                  : '!text-[var(--prisme-ink-subtle)] disabled:!opacity-70'
              }`}
              onClick={() => void handleSend()}
            >
              <Send className={`size-4 ${sending ? 'animate-pulse' : ''}`} />
            </GlassButton>
          ) : (
            <button
              type="button"
              data-chat-send-btn=""
              data-chat-send-ready={canSend ? 'true' : 'false'}
              aria-label={sending ? t('companion.aiThinking') : t('companion.aiSend')}
              disabled={!canSend}
              onClick={() => void handleSend()}
              className={`inline-flex size-12 min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full px-0 transition-transform duration-150 active:scale-[0.97] disabled:cursor-not-allowed ${
                canSend
                  ? 'border border-transparent bg-[var(--prisme-primary-fill)] text-[var(--prisme-on-primary)] shadow-sm'
                  : 'crystal-capsule text-[var(--prisme-ink-subtle)] disabled:opacity-70'
              }`}
            >
              <Send className={`size-4 ${sending ? 'animate-pulse' : ''}`} />
            </button>
          )}
        </div>
      </form>
    </div>
  )

  const renderConfirmClearDialog = () => (
    <GlassDialog
      alert
      open={confirmClearOpen}
      onOpenChange={(open) => {
        if (!open) setConfirmClearOpen(false)
      }}
    >
      <GlassDialogContent optics={MODAL_OPTICS}>
        <GlassDialogTitle>{t('companion.confirmClear')}</GlassDialogTitle>
        <GlassDialogDescription>{t('companion.confirmClearDesc')}</GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
          <GlassDialogClose
            variant="destructive"
            data-chat-clear-confirm=""
            onClick={() => {
              handleClearChat()
              setConfirmClearOpen(false)
            }}
          >
            {t('companion.chatClear')}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  )

  // =========================================================================
  // Full-Page Ryza-Chat-AI Immersive 2D Live Stage (when activePack has visual)
  // =========================================================================
  if (hasPackVisual) {
    const hudHiddenByPureStage = pureStageMode && !composerFocused
    return (
      <div
        data-companion-chat-page=""
        className="relative z-10 flex h-dvh w-full flex-col overflow-hidden min-[720px]:my-3 min-[720px]:h-[calc(100dvh-24px)] min-[720px]:rounded-[28px] min-[720px]:border min-[720px]:border-[var(--prisme-border-strong)] min-[720px]:shadow-[0_24px_60px_-20px_rgba(0,0,0,0.4)]"
      >
        <div
          data-companion-ryza-stage=""
          className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden"
        >
          {/* Layer 0: Full-Page Background Live2D Stage (single WebGL context, 0 remounts across breakpoints/IME/drawers) */}
          {isActive && (
            <CompanionStage
              fullPage
              chatMode
              imeFocused={mobileImeCompact}
              isActive={isActive && !appHidden}
              glassLive={composerGlassLive}
              activePack={activePack}
              vpnState={vpnState}
              accentHex={accentHex}
              isDark={isDark}
              traffic={traffic}
              activeDelayMs={activeDelayMs}
              activeNodeName={activeNodeName}
              selectableGroupNow={selectableGroupNow || undefined}
              mode={mode}
              reducedEffects={reducedEffects}
              favoriteNodes={favoriteNodes}
              fastestAltNode={fastestAltNode}
              aiEnabled={false}
              companionTitle={companionTitle}
              activeModelLabel={engineBadgeText}
              externalMood={stageMood}
              externalImpulse={stageImpulse}
              speakingPulse={speakingPulse}
              stageControlRef={stageControlRef}
              onStageUiStateChange={setStageUiState}
              onReactionTrigger={handleStageZoneReaction}
              onDialogueTap={handleDialogueChipTap}
              onVariantsResolved={setResolvedRigVariants}
              compact={false}
              onOpenStudio={onOpenStudio}
              onToggleVpn={_onToggleVpn}
              onQuickProbe={onQuickProbe}
              onReleaseMemory={onReleaseMemory}
              onSwitchNode={onSwitchNode}
            />
          )}

          {/* Layer 1: Top Floating Minimal Chrome (compact sizing so zero horizontal overflow at 360px) */}
          <header
            data-glass-skip=""
            data-chat-floating-chrome=""
            className="pointer-events-none relative z-20 flex shrink-0 items-center justify-between gap-1.5 px-2.5 min-[400px]:px-3.5 min-[720px]:px-4 min-[720px]:pt-3.5"
            style={
              !isWideViewport ? { paddingTop: 'calc(var(--safe-top) + 10px)' } : undefined
            }
          >
            {/* Left: Back Button + Avatar/Variant Switcher */}
            <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5">
              {composerGlassLive ? (
                <GlassButton
                  material="clear"
                  size="sm"
                  data-chat-back-btn=""
                  aria-label={t('companion.chatBack')}
                  onClick={onBack}
                  className="!size-9 !min-h-[36px] !min-w-[36px] shrink-0 !p-0 min-[400px]:!size-10 [&_svg]:!size-4"
                >
                  <ArrowLeft className="size-4" />
                </GlassButton>
              ) : (
                <button
                  type="button"
                  data-chat-back-btn=""
                  aria-label={t('companion.chatBack')}
                  onClick={onBack}
                  className="crystal-capsule lg-press relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] after:absolute after:-inset-1 active:scale-[0.97] min-[400px]:size-10"
                >
                  <ArrowLeft className="size-4" />
                </button>
              )}

              {renderAvatarMenuPill('ryza')}
            </div>

            {/* Right: Compact Crystal Capsule Toolbar (Gyro, Framing, Pure Stage, History, Clear, Settings) */}
            <div
              role="toolbar"
              data-blur-chrome=""
              aria-label={t('companion.chatSettings')}
              className="crystal-capsule pointer-events-auto inline-flex shrink-0 items-center rounded-full bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_80%,transparent)] p-0.5 backdrop-blur-md"
            >
              <button
                type="button"
                data-companion-gyro={stageUiState.gyroEnabled ? 'on' : 'off'}
                aria-pressed={stageUiState.gyroEnabled}
                aria-label={
                  stageUiState.gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')
                }
                title={stageUiState.gyroEnabled ? t('companion.gyroOn') : t('companion.gyroOff')}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => stageControlRef.current?.toggleGyro()}
                className="lg-press relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full transition-[transform,background-color,color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] min-[400px]:size-8 min-[720px]:size-9 dark:hover:bg-white/[0.08]"
                style={
                  stageUiState.gyroEnabled
                    ? {
                        backgroundColor: 'var(--prisme-accent-soft)',
                        color: accentHex,
                      }
                    : { color: 'var(--prisme-ink-muted)' }
                }
              >
                <Smartphone className="size-3.5 shrink-0" />
              </button>

              {stageUiState.canRenderWebgl && (
                <button
                  type="button"
                  data-companion-framing-toggle={stageUiState.framingOpen ? 'open' : 'closed'}
                  aria-expanded={stageUiState.framingOpen}
                  aria-label={t('companion.framing')}
                  title={t('companion.framing')}
                  onPointerDown={(e) => {
                    if (composerFocused) e.preventDefault()
                  }}
                  onClick={() => stageControlRef.current?.toggleFraming()}
                  className="lg-press relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full transition-[transform,background-color,color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] min-[400px]:size-8 min-[720px]:size-9 dark:hover:bg-white/[0.08]"
                  style={
                    stageUiState.framingOpen
                      ? {
                          backgroundColor: 'var(--prisme-accent-soft)',
                          color: accentHex,
                        }
                      : { color: 'var(--prisme-ink-muted)' }
                  }
                >
                  <SlidersHorizontal className="size-3.5 shrink-0" />
                </button>
              )}

              {stageUiState.canRenderWebgl &&
                stageUiState.isFramingModified &&
                !stageUiState.framingOpen && (
                  <button
                    type="button"
                    data-companion-framing-reset=""
                    aria-label={t('companion.framingReset')}
                    title={t('companion.framingReset')}
                    onPointerDown={(e) => {
                      if (composerFocused) e.preventDefault()
                    }}
                    onClick={() => stageControlRef.current?.resetFraming()}
                    className="lg-press relative hidden size-8 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] hover:text-[var(--prisme-ink)] active:scale-[0.96] min-[440px]:inline-flex min-[720px]:size-9 dark:hover:bg-white/[0.08]"
                  >
                    <RotateCcw className="size-3.5 shrink-0" />
                  </button>
                )}

              <button
                type="button"
                data-companion-pure-stage-toggle=""
                aria-pressed={pureStageMode}
                aria-label={
                  pureStageMode ? t('companion.pureStageOn') : t('companion.pureStageOff')
                }
                title={pureStageMode ? t('companion.pureStageOn') : t('companion.pureStageOff')}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => {
                  setPureStageMode((v) => !v)
                  setHistoryOpen(false)
                  setPlusMenuOpen(false)
                }}
                className="lg-press relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full transition-[transform,background-color,color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] min-[400px]:size-8 min-[720px]:size-9 dark:hover:bg-white/[0.08]"
                style={
                  pureStageMode
                    ? {
                        backgroundColor: 'var(--prisme-accent-soft)',
                        color: accentHex,
                      }
                    : { color: 'var(--prisme-ink-muted)' }
                }
              >
                {pureStageMode ? (
                  <EyeOff className="size-3.5 shrink-0" />
                ) : (
                  <Eye className="size-3.5 shrink-0" />
                )}
              </button>

              <button
                type="button"
                data-companion-history-toggle=""
                aria-expanded={historyOpen}
                aria-label={t('companion.historyToggle')}
                title={t('companion.historyToggle')}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => {
                  setHistoryOpen((v) => !v)
                  if (pureStageMode) setPureStageMode(false)
                }}
                className="lg-press relative inline-flex h-[30px] min-w-[30px] cursor-pointer items-center justify-center gap-0.5 rounded-full px-1.5 text-[10px] font-semibold transition-[transform,background-color,color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] min-[400px]:h-8 min-[400px]:min-w-8 min-[720px]:h-9 min-[720px]:min-w-9 dark:hover:bg-white/[0.08]"
                style={
                  historyOpen
                    ? {
                        backgroundColor: 'var(--prisme-accent-soft)',
                        color: accentHex,
                      }
                    : { color: 'var(--prisme-ink-muted)' }
                }
              >
                <History className="size-3.5 shrink-0" />
                {turns.length > 0 && (
                  <span className="font-mono text-[9.5px] leading-none tabular-nums">
                    {turns.length}
                  </span>
                )}
              </button>

              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-current opacity-20" />

              <button
                type="button"
                data-chat-clear-btn=""
                aria-label={t('companion.chatClear')}
                aria-haspopup="dialog"
                disabled={!canClearChat}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={() => setConfirmClearOpen(true)}
                className="lg-press relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-35 min-[400px]:size-8 min-[720px]:size-9 dark:hover:bg-white/[0.08]"
              >
                <Trash2 className="size-3.5 shrink-0" />
              </button>

              <button
                type="button"
                data-chat-settings-btn=""
                aria-label={t('companion.chatSettings')}
                onPointerDown={(e) => {
                  if (composerFocused) e.preventDefault()
                }}
                onClick={onOpenAiSettings}
                className="lg-press relative inline-flex size-[30px] cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 after:absolute after:-inset-y-1.5 after:inset-x-0 hover:bg-black/[0.05] active:scale-[0.96] min-[400px]:size-8 min-[720px]:size-9 dark:hover:bg-white/[0.08]"
              >
                <Settings2 className="size-3.5 shrink-0" />
              </button>
            </div>
          </header>

          {/* Layer 2: Center Open Touch Zone (unobstructed direct tapping & gaze dragging across character body) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none flex-1 ${
              mobileImeCompact ? 'min-h-[56px]' : 'min-h-[100px]'
            }`}
          />

          {/* Layer 3: Lower-Third Floating Prisme Liquid Glass HUD */}
          <section
            data-chat-section=""
            aria-hidden={hudHiddenByPureStage}
            className={`pointer-events-none relative z-20 mx-auto flex w-full max-w-[680px] shrink-0 flex-col gap-2 px-3 transition-[opacity,transform] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] min-[720px]:px-5 ${
              bottomNavVisible
                ? 'pb-[calc(var(--safe-bottom)+84px)] min-[720px]:pb-4'
                : 'pb-[calc(var(--safe-bottom)+10px)] min-[720px]:pb-4'
            } ${
              hudHiddenByPureStage
                ? 'translate-y-3 opacity-0'
                : 'translate-y-0 opacity-100'
            }`}
            style={
              !isWideViewport
                ? {
                    paddingBottom: bottomNavVisible
                      ? 'max(calc(var(--safe-bottom) + 84px), calc(var(--safe-bottom) + var(--ime-bottom, 0px) + 12px))'
                      : 'calc(var(--safe-bottom) + var(--ime-bottom, 0px) + 12px)',
                  }
                : undefined
            }
          >
            {!mobileImeCompact && (
              <>
                {/* 1. Emotion & Telemetry Whisper Strip */}
            <button
              type="button"
              data-companion-emotion-cue={currentEmotion}
              data-blur-chrome=""
              tabIndex={hudHiddenByPureStage ? -1 : 0}
              onPointerDown={(e) => {
                if (composerFocused) e.preventDefault()
              }}
              onClick={handleDialogueChipTap}
              className={`${
                hudHiddenByPureStage ? 'pointer-events-none' : 'pointer-events-auto'
              } inline-flex max-w-full cursor-pointer items-center gap-2 self-start rounded-full border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_76%,transparent)] px-3 py-1 text-left text-[11px] leading-snug text-[var(--prisme-ink-muted)] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.26)] backdrop-blur-md transition-transform duration-150 active:scale-[0.98]`}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${EMOTION_DOT_CLASS[currentEmotion]}`}
              />
              <span className="line-clamp-1">{emotionCueText}</span>
            </button>

            {/* 2. Translucent Prisme Liquid Glass Dialogue Card */}
            <div
              data-companion-dialogue-card=""
              data-blur-chrome=""
              className={`${
                hudHiddenByPureStage ? 'pointer-events-none' : 'pointer-events-auto'
              } flex flex-col gap-2 rounded-[24px] border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_78%,transparent)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_62%,transparent),0_18px_44px_-16px_rgba(0,0,0,0.34)] backdrop-blur-md ${
                mobileImeCompact ? 'px-3.5 py-2' : 'px-4 py-3'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />
                  <span className="truncate text-xs font-semibold text-[var(--prisme-ink)]">
                    {companionTitle}
                  </span>
                  <span
                    data-chat-engine-badge={engineMode}
                    className="hidden shrink-0 rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono text-[9.5px] font-medium min-[420px]:inline-block"
                    style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                  >
                    {engineBadgeText}
                  </span>
                  {canToggleEngine && !mobileImeCompact && (
                    <button
                      type="button"
                      data-chat-engine-toggle={engineMode}
                      aria-pressed={forceLocalMode}
                      onClick={() => setForceLocalMode((v) => !v)}
                      className="inline-flex min-h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-black/[0.03] px-2 py-0.5 text-[10px] font-medium text-[var(--prisme-ink)] dark:bg-white/[0.06]"
                    >
                      <span
                        style={
                          engineMode === 'local'
                            ? { color: accentHex, fontWeight: 600 }
                            : undefined
                        }
                      >
                        {t('companion.modeLocal')}
                      </span>
                      <span aria-hidden="true" className="opacity-45">
                        /
                      </span>
                      <span
                        style={
                          engineMode !== 'local'
                            ? { color: accentHex, fontWeight: 600 }
                            : undefined
                        }
                      >
                        {vpnSettings.aiHasApiKey
                          ? t('companion.modeCloud')
                          : t('companion.localLlmBadge')}
                      </span>
                    </button>
                  )}
                </div>

                <div className="flex min-w-0 items-center gap-1.5">
                  {latestUserTurn && !mobileImeCompact && (
                    <span
                      title={latestUserTurn.text}
                      className="max-w-[140px] truncate rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[10.5px] text-[var(--prisme-ink-muted)] min-[480px]:max-w-[200px] dark:bg-white/[0.08]"
                    >
                      {latestUserTurn.text}
                    </span>
                  )}

                  {turns.length > 0 && (
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        if (composerFocused) e.preventDefault()
                      }}
                      onClick={() => setHistoryOpen(true)}
                      className="inline-flex min-h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] bg-black/[0.03] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--prisme-ink-muted)] transition-colors hover:text-[var(--prisme-ink)] dark:bg-white/[0.06]"
                    >
                      <History className="size-3 shrink-0" />
                      <span>{t('companion.historyToggle')}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Latest Reply / Empty Greeting Body */}
              {sending && (!latestAssistantTurn || turns[turns.length - 1]?.role === 'user') ? (
                <p className="animate-pulse text-xs font-medium text-[var(--prisme-ink-muted)]">
                  {t('companion.aiThinking')}
                </p>
              ) : latestAssistantTurn ? (
                <div
                  className={
                    mobileImeCompact
                      ? 'line-clamp-2 text-xs leading-snug text-[var(--prisme-ink)]'
                      : 'max-h-[18dvh] overflow-y-auto text-[13.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--prisme-ink)]'
                  }
                >
                  {latestAssistantTurn.text}
                </div>
              ) : (
                <p
                  data-chat-empty-greeting=""
                  className={
                    mobileImeCompact
                      ? 'line-clamp-2 text-xs leading-snug text-[var(--prisme-ink)]'
                      : 'text-[13px] leading-relaxed text-[var(--prisme-ink)]'
                  }
                >
                  {emptyGreeting}
                </p>
              )}

              {!mobileImeCompact && latestAssistantTurn?.offlineFallbackPrompt && (
                <div>
                  <button
                    type="button"
                    data-chat-offline-fallback=""
                    disabled={sending}
                    onClick={() =>
                      handleOfflineFallback(
                        latestAssistantTurn.id,
                        latestAssistantTurn.offlineFallbackPrompt || ''
                      )
                    }
                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
                    style={{
                      borderColor: accentHex,
                      backgroundColor: 'var(--prisme-accent-soft)',
                      color: accentHex,
                    }}
                  >
                    <WifiOff className="size-3.5 shrink-0" />
                    <span>{t('companion.answerOffline')}</span>
                  </button>
                </div>
              )}

              {!mobileImeCompact && latestAssistantTurn && renderProposalCards(latestAssistantTurn)}

              {!mobileImeCompact &&
                latestAssistantTurn?.navChips &&
                latestAssistantTurn.navChips.length > 0 &&
                onNavigateTab && (
                  <div className="flex flex-wrap gap-1.5">
                    {latestAssistantTurn.navChips.map((chip) => (
                      <button
                        key={`${chip.tab}:${chip.settingsCategory ?? ''}:${chip.labSubTab ?? ''}:${chip.label}`}
                        type="button"
                        data-chat-nav-chip={chip.tab}
                        data-chat-nav-subtab={chip.labSubTab}
                        onClick={() =>
                          onNavigateTab(chip.tab, chip.settingsCategory, chip.labSubTab)
                        }
                        className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                      >
                        <span>{chip.label}</span>
                        <ArrowUpRight className="size-3.5 shrink-0" style={{ color: accentHex }} />
                      </button>
                    ))}
                  </div>
                )}
            </div>
              </>
            )}

            {/* 3. Compact 1-Row Quick-Action / Slash Strip */}
            {!mobileImeCompact && hudQuickStripChips.length > 0 && (
              <div
                className={`${
                  hudHiddenByPureStage ? 'pointer-events-none' : 'pointer-events-auto'
                } no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5`}
              >
                {hudQuickStripChips.map((chipText) => {
                  const isSlash = chipText.startsWith('/')
                  return (
                    <button
                      key={chipText}
                      type="button"
                      data-chat-slash-chip={isSlash ? chipText : undefined}
                      disabled={sending}
                      tabIndex={hudHiddenByPureStage ? -1 : 0}
                      onMouseDown={(e) => {
                        if (composerFocused) e.preventDefault()
                      }}
                      onPointerDown={(e) => {
                        if (composerFocused) e.preventDefault()
                      }}
                      onClick={() => void handleSend(chipText)}
                      className={`inline-flex min-h-[34px] shrink-0 cursor-pointer items-center rounded-full border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_76%,transparent)] px-3 text-xs font-medium text-[var(--prisme-ink)] backdrop-blur-md transition-[transform,background-color] duration-150 hover:bg-[var(--prisme-bg-elevated)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 ${
                        isSlash ? 'font-mono text-[11px]' : ''
                      }`}
                    >
                      {chipText}
                    </button>
                  )
                })}
              </div>
            )}

            {/* 4. 3-Surface WebGL2 Liquid Glass Bottom Composer */}
            <div className={hudHiddenByPureStage ? 'pointer-events-none' : 'pointer-events-auto'}>
              {renderComposerArea(true)}
            </div>
          </section>

          {/* Layer 4: Slide-Up Translucent History Sheet (lower 58dvh, leaving character upper body visible above) */}
          {historyOpen && (
            <div className="absolute inset-0 z-40 flex flex-col justify-end">
              <div
                aria-hidden="true"
                onClick={() => setHistoryOpen(false)}
                className="absolute inset-0 bg-black/15 transition-opacity dark:bg-black/35"
              />
              <div
                role="dialog"
                aria-modal="false"
                aria-label={t('companion.historyTitle')}
                data-companion-history-sheet=""
                data-blur-chrome=""
                className={`relative z-10 mx-auto flex max-h-[58dvh] w-full max-w-[680px] flex-col overflow-hidden rounded-t-[28px] border-x border-t border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_90%,var(--prisme-bg))] shadow-[0_-20px_54px_-16px_rgba(0,0,0,0.42)] backdrop-blur-xl ${
                  bottomNavVisible
                    ? 'pb-[calc(var(--safe-bottom)+86px)] min-[720px]:pb-4'
                    : 'pb-[calc(var(--safe-bottom)+14px)]'
                }`}
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--prisme-border)] px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <History className="size-4 shrink-0" style={{ color: accentHex }} />
                    <h2 className="truncate text-xs font-semibold tracking-tight text-[var(--prisme-ink)]">
                      {t('companion.historyTitle')}
                    </h2>
                    {turns.length > 0 && (
                      <span className="rounded-full bg-black/[0.05] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]">
                        {turns.length}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {canClearChat && (
                      <button
                        type="button"
                        aria-label={t('companion.chatClear')}
                        onClick={() => setConfirmClearOpen(true)}
                        className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.05] hover:text-[var(--prisme-ink)] dark:hover:bg-white/[0.08]"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={t('a11y.close')}
                      onClick={() => setHistoryOpen(false)}
                      className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.05] hover:text-[var(--prisme-ink)] dark:hover:bg-white/[0.08]"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                </div>

                <div
                  data-chat-thread=""
                  className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3.5"
                >
                  {turns.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[var(--prisme-ink-muted)]">
                      {emptyGreeting}
                    </p>
                  ) : (
                    turns.map(renderTurnRow)
                  )}
                  <div ref={historyEndRef} />
                </div>
              </div>
            </div>
          )}
        </div>

        {renderConfirmClearDialog()}
      </div>
    )
  }

  // =========================================================================
  // Minimal Centered Chat Thread Layout (when activePack === null / None)
  // =========================================================================
  return (
    <div
      data-companion-chat-page=""
      className={`relative z-10 flex h-dvh flex-col overflow-hidden ${
        bottomNavVisible ? 'pb-[calc(var(--safe-bottom)+88px)] min-[720px]:pb-0' : ''
      }`}
      style={
        !isWideViewport
          ? {
              paddingBottom: bottomNavVisible
                ? 'max(calc(var(--safe-bottom) + 88px), calc(var(--safe-bottom) + var(--ime-bottom, 0px) + 8px))'
                : 'calc(var(--safe-bottom) + var(--ime-bottom, 0px) + 8px)',
            }
          : undefined
      }
    >
      {/* Desktop / Unfolded (>= 720px) Floating Rounded Header Bar */}
      <header
        data-glass-skip=""
        data-blur-chrome=""
        className="hidden shrink-0 border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-md min-[720px]:mx-auto min-[720px]:mt-[calc(var(--safe-top)+12px)] min-[720px]:block min-[720px]:w-full min-[720px]:max-w-[720px] min-[720px]:rounded-[var(--r-panel)] min-[720px]:border"
      >
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-2 px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {desktopChromeGlassLive ? (
              <GlassButton
                material="clear"
                size="sm"
                data-chat-back-desktop=""
                aria-label={t('companion.chatBack')}
                icon={<ArrowLeft className="size-4 shrink-0" />}
                iconPosition="start"
                onClick={onBack}
                className="!h-11 !min-h-[44px] !min-w-[44px] !px-3 text-xs font-medium"
              >
                {t('companion.chatBack')}
              </GlassButton>
            ) : (
              <button
                type="button"
                data-chat-back-desktop=""
                aria-label={t('companion.chatBack')}
                onClick={onBack}
                className="crystal-capsule lg-press inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full px-3 text-xs font-medium text-[var(--prisme-ink)] active:scale-[0.97]"
              >
                <ArrowLeft className="size-4 shrink-0" />
                <span>{t('companion.chatBack')}</span>
              </button>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />
                <h1 className="truncate text-sm font-semibold tracking-tight">{companionTitle}</h1>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--prisme-ink-muted)]">
                <span
                  data-chat-engine-badge={engineMode}
                  className="shrink-0 rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono font-medium"
                  style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                >
                  {engineBadgeText}
                </span>
                {canToggleEngine && (
                  <button
                    type="button"
                    data-chat-engine-toggle={engineMode}
                    aria-pressed={forceLocalMode}
                    onClick={() => setForceLocalMode((v) => !v)}
                    className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-panel)] px-3 py-1 text-[10px] font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
                  >
                    <span
                      style={
                        engineMode === 'local' ? { color: accentHex, fontWeight: 600 } : undefined
                      }
                    >
                      {t('companion.modeLocal')}
                    </span>
                    <span aria-hidden="true" className="opacity-45">
                      /
                    </span>
                    <span
                      style={
                        engineMode !== 'local' ? { color: accentHex, fontWeight: 600 } : undefined
                      }
                    >
                      {vpnSettings.aiHasApiKey
                        ? t('companion.modeCloud')
                        : t('companion.localLlmBadge')}
                    </span>
                  </button>
                )}
                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                  <Radio className="size-3 shrink-0" />
                  <span className="max-w-[180px] truncate">{activeNodeName}</span>
                  {typeof activeDelayMs === 'number' && activeDelayMs > 0 && (
                    <span className="shrink-0 font-mono tabular-nums">· {activeDelayMs}ms</span>
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isWideViewport && renderAvatarMenuPill('desktop')}

            {desktopChromeGlassLive ? (
              <GlassButtonGroup
                material="clear"
                size="sm"
                aria-label={t('companion.chatSettings')}
                className="!p-0.5"
              >
                <GlassButtonGroupItem
                  data-chat-clear-desktop=""
                  aria-label={t('companion.chatClear')}
                  aria-haspopup="dialog"
                  disabled={!canClearChat}
                  onClick={() => setConfirmClearOpen(true)}
                  className="!size-11 !min-h-[44px] !min-w-11 !px-0"
                >
                  <Trash2 className="size-4" />
                </GlassButtonGroupItem>
                <GlassButtonGroupSeparator />
                <GlassButtonGroupItem
                  data-chat-settings-desktop=""
                  aria-label={t('companion.chatSettings')}
                  onClick={onOpenAiSettings}
                  className="!size-11 !min-h-[44px] !min-w-11 !px-0"
                >
                  <Settings2 className="size-4" />
                </GlassButtonGroupItem>
              </GlassButtonGroup>
            ) : (
              <div
                role="group"
                aria-label={t('companion.chatSettings')}
                className="crystal-capsule inline-flex shrink-0 items-center rounded-full p-0.5"
              >
                <button
                  type="button"
                  data-chat-clear-desktop=""
                  aria-label={t('companion.chatClear')}
                  aria-haspopup="dialog"
                  disabled={!canClearChat}
                  onClick={() => setConfirmClearOpen(true)}
                  className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 hover:bg-black/[0.05] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/[0.08]"
                >
                  <Trash2 className="size-4" />
                </button>
                <span aria-hidden="true" className="h-4 w-px bg-current opacity-20" />
                <button
                  type="button"
                  data-chat-settings-desktop=""
                  aria-label={t('companion.chatSettings')}
                  onClick={onOpenAiSettings}
                  className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 hover:bg-black/[0.05] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                >
                  <Settings2 className="size-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Mobile (< 720px) Soft Top Gradient Scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-gradient-to-b from-[color-mix(in_srgb,var(--prisme-bg)_58%,transparent)] via-[color-mix(in_srgb,var(--prisme-bg)_24%,transparent)] to-transparent min-[720px]:hidden"
      />

      {/* Mobile (< 720px) Floating Top Left Back + Top Right 2-Icon Liquid Glass Capsule */}
      <div
        data-glass-skip=""
        data-chat-floating-chrome=""
        className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-start justify-between px-3.5 min-[720px]:hidden"
        style={{ paddingTop: 'calc(var(--safe-top) + 12px)' }}
      >
        {mobileChromeGlassLive ? (
          <GlassButton
            material="clear"
            size="sm"
            data-chat-back-btn=""
            aria-label={t('companion.chatBack')}
            onClick={onBack}
            className="pointer-events-auto !size-11 !min-h-[44px] !min-w-[44px] !p-0 [&_svg]:!size-4.5"
          >
            <ArrowLeft className="size-4.5" />
          </GlassButton>
        ) : (
          <button
            type="button"
            data-chat-back-btn=""
            aria-label={t('companion.chatBack')}
            onClick={onBack}
            className="crystal-capsule lg-press pointer-events-auto inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] active:scale-[0.97]"
          >
            <ArrowLeft className="size-4.5" />
          </button>
        )}

        {mobileChromeGlassLive ? (
          <GlassButtonGroup
            material="clear"
            size="sm"
            data-chat-right-capsule=""
            aria-label={t('companion.chatSettings')}
            className="pointer-events-auto !p-0.5"
          >
            <GlassButtonGroupItem
              data-chat-clear-btn=""
              aria-label={t('companion.chatClear')}
              aria-haspopup="dialog"
              disabled={!canClearChat}
              onClick={() => setConfirmClearOpen(true)}
              className="!size-11 !min-h-[44px] !min-w-11 !px-0"
            >
              <Trash2 className="size-4" />
            </GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem
              data-chat-settings-btn=""
              aria-label={t('companion.chatSettings')}
              onClick={onOpenAiSettings}
              className="!size-11 !min-h-[44px] !min-w-11 !px-0"
            >
              <Settings2 className="size-4" />
            </GlassButtonGroupItem>
          </GlassButtonGroup>
        ) : (
          <div
            role="group"
            data-chat-right-capsule=""
            aria-label={t('companion.chatSettings')}
            className="crystal-capsule pointer-events-auto inline-flex items-center rounded-full p-0.5"
          >
            <button
              type="button"
              data-chat-clear-btn=""
              aria-label={t('companion.chatClear')}
              aria-haspopup="dialog"
              disabled={!canClearChat}
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.05] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/[0.08]"
            >
              <Trash2 className="size-4" />
            </button>
            <span aria-hidden="true" className="h-4 w-px bg-current opacity-20" />
            <button
              type="button"
              data-chat-settings-btn=""
              aria-label={t('companion.chatSettings')}
              onClick={onOpenAiSettings}
              className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.05] active:scale-[0.97] dark:hover:bg-white/[0.08]"
            >
              <Settings2 className="size-4" />
            </button>
          </div>
        )}
      </div>

      <div className="relative mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col min-[720px]:pt-4 min-[720px]:pb-4">
        {/* <720px Compact Top Bar so user can re-select Hime or an imported pack anytime */}
        {isActive && !isWideViewport && (
          <aside
            data-chat-stage-pane=""
            data-chat-stage-visual="none"
            className="relative z-20 flex w-full shrink-0 flex-col pt-[var(--safe-top)] min-[720px]:hidden"
          >
            <div
              data-companion-compact-bar=""
              className="mt-2 flex h-[52px] w-full items-center justify-center pr-[112px] pl-[66px]"
            >
              {renderAvatarMenuPill('compact')}
            </div>
          </aside>
        )}

        <section
          data-chat-section=""
          className="flex min-h-0 w-full flex-1 flex-col overflow-x-clip min-[720px]:mx-auto min-[720px]:max-w-[720px]"
        >
          <div
            data-chat-context-card=""
            className="mb-1 hidden shrink-0 items-center gap-3 rounded-[var(--r-tile)] border border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] px-3.5 py-2.5 min-[720px]:flex"
          >
            <span
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-full ring-1 ring-[color-mix(in_srgb,var(--prisme-accent)_40%,transparent)]"
              style={{
                background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${accentHex} 26%, transparent), var(--prisme-bg-elevated) 72%)`,
                color: accentHex,
              }}
            >
              <Sparkles className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--prisme-ink)]">
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${VPN_STATE_DOT_CLASS[vpnState]}`}
                />
                <span className="truncate">{t(VPN_STATE_LABEL_KEY[vpnState])}</span>
              </p>
              <p className="mt-0.5 truncate text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
                ↓ {formatSpeed(traffic.down)} · ↑ {formatSpeed(traffic.up)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-chat-context-probe=""
                onClick={onQuickProbe}
                className="prisme-chip !min-h-[44px]"
              >
                <Radar className="size-3.5 shrink-0" style={{ color: accentHex }} />
                <span>{t('companion.quickProbe')}</span>
              </button>
              <button
                type="button"
                data-chat-context-trim=""
                onClick={() => {
                  void Promise.resolve(onReleaseMemory()).catch(() => {})
                }}
                className="prisme-chip !min-h-[44px]"
              >
                <MemoryStick className="size-3.5 shrink-0" />
                <span>{t('companion.quickTrim')}</span>
              </button>
            </div>
          </div>

          <div
            data-chat-thread=""
            className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pt-2 pb-3 min-[720px]:px-0"
          >
            {turns.length === 0 ? (
              <div
                data-chat-empty=""
                className="my-auto flex flex-col items-center gap-3 py-3 text-center"
              >
                <p
                  data-chat-empty-greeting=""
                  className="bento-tile max-w-md rounded-[22px] !bg-[var(--prisme-bg-elevated)] px-4 py-2.5 text-xs leading-relaxed text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_58%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_45%,transparent),0_8px_22px_-12px_rgba(0,0,0,0.22)] sm:text-[13px]"
                >
                  {emptyGreeting}
                </p>

                <div className="flex max-w-md flex-wrap justify-center gap-2">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onMouseDown={(e) => {
                        if (composerFocused) e.preventDefault()
                      }}
                      onPointerDown={(e) => {
                        if (composerFocused) e.preventDefault()
                      }}
                      onClick={() => void handleSend(prompt)}
                      className="min-h-[40px] cursor-pointer rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-xs font-medium text-[var(--prisme-ink)] shadow-[0_4px_14px_-8px_rgba(0,0,0,0.16)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/[0.08]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>

                {emptySlashChips.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {emptySlashChips.map((cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        data-chat-slash-chip={cmd}
                        disabled={sending}
                        onMouseDown={(e) => {
                          if (composerFocused) e.preventDefault()
                        }}
                        onPointerDown={(e) => {
                          if (composerFocused) e.preventDefault()
                        }}
                        onClick={() => void handleSend(cmd)}
                        className="prisme-chip font-mono !text-[11px]"
                      >
                        {cmd}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              turns.map(renderTurnRow)
            )}
            <div ref={threadEndRef} />
          </div>

          {renderComposerArea(false)}
        </section>
      </div>

      {renderConfirmClearDialog()}
    </div>
  )
})
