import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  MemoryStick,
  Plus,
  Radar,
  Radio,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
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
import { GlassInput } from '@/components/liquid-glass/glass-input'
import {
  CompanionStage,
  type CompanionExternalImpulse,
  type CompanionExternalMood,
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
  onToggleVpn,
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
  const [localStageMood, setLocalStageMood] = useState<CompanionExternalMood>(null)
  const [stageImpulse, setStageImpulse] = useState<CompanionExternalImpulse | null>(null)
  const [forceLocalMode, setForceLocalMode] = useState(false)
  const [composerFocused, setComposerFocused] = useState(false)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [actionStates, setActionStates] = useState<
    Record<string, 'running' | 'done' | 'dismissed'>
  >({})
  const threadEndRef = useRef<HTMLDivElement | null>(null)
  const blurTimerRef = useRef<number | null>(null)
  const localMoodTimerRef = useRef<number | null>(null)
  const composerBoxRef = useRef<HTMLDivElement | null>(null)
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
      onComposerFocusChangeRef.current?.(false)
      if (!isActive) {
        if (localMoodTimerRef.current !== null) {
          window.clearTimeout(localMoodTimerRef.current)
          localMoodTimerRef.current = null
        }
        setConfirmClearOpen(false)
        setLocalStageMood(null)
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

  useEffect(() => {
    if (isActive) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [turns.length, sending, isActive])

  useEffect(() => {
    if (!replyPulse) return
    const timer = window.setTimeout(() => setReplyPulse(false), 2200)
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
  const engineBadgeText =
    engineMode === 'local'
      ? t('companion.localBadge')
      : engineMode === 'local-llm'
        ? `${activeModelLabel} · ${t('companion.localLlmBadge')}`
        : modelPillText

  const privacyCaption =
    engineMode === 'local' ? t('companion.localPrivacy') : t('companion.aiSub')

  const companionTitle =
    activePack?.manifest.companion?.displayName || activePack?.name || t('companion.aiTitle')

  // Without a pack visual the >=720px stage pane would only frame an empty box, so the
  // thread collapses into a single centred column with a compact context strip instead.
  const hasPackVisual = packHasCompanionVisual(activePack)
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

  const triggerLocalStageReaction = useCallback(
    (mood: CompanionExternalMood, reaction?: 'headPat' | 'poke' | null) => {
      if (localMoodTimerRef.current !== null) {
        window.clearTimeout(localMoodTimerRef.current)
        localMoodTimerRef.current = null
      }
      setLocalStageMood(mood)
      setReplyPulse(true)
      if (reaction === 'headPat' || reaction === 'poke') {
        setStageImpulse((prev) => ({ kind: reaction, seq: (prev?.seq ?? 0) + 1 }))
      }
      localMoodTimerRef.current = window.setTimeout(() => {
        localMoodTimerRef.current = null
        setLocalStageMood(null)
      }, 2600)
    },
    []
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
    setLocalStageMood(null)
    setTurns([])
    setActionStates({})
    setSending(false)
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
  }

  const handleSend = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? input).trim()
    if (!text || sendingRef.current) return

    const useLocal = engineMode === 'local' || isLocalSlashCommand(text)
    const gen = ++sendGenRef.current
    setPlusMenuOpen(false)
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

  const handleComposerBlur = () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null
      inputFocusedRef.current = false
      setComposerFocused(false)
      onComposerFocusChangeRef.current?.(false)
    }, 180)
  }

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

  const stageMood: CompanionExternalMood = sending
    ? 'thinking'
    : localStageMood
      ? localStageMood
      : replyPulse
        ? 'interact'
        : null

  return (
    <div
      data-companion-chat-page=""
      className={`relative z-10 flex h-dvh flex-col overflow-hidden ${
        bottomNavVisible ? 'pb-[calc(var(--safe-bottom)+88px)] min-[720px]:pb-0' : ''
      }`}
    >
      {/* Desktop / Unfolded (>= 720px) Floating Rounded Header Bar */}
      <header
        data-glass-skip=""
        data-blur-chrome=""
        className={`hidden shrink-0 border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-md min-[720px]:mt-[calc(var(--safe-top)+12px)] min-[720px]:block min-[720px]:rounded-[var(--r-panel)] min-[720px]:border ${
          hasPackVisual ? '' : 'min-[720px]:mx-auto min-[720px]:w-full min-[720px]:max-w-[720px]'
        }`}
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
                      style={engineMode === 'local' ? { color: accentHex, fontWeight: 600 } : undefined}
                    >
                      {t('companion.modeLocal')}
                    </span>
                    <span aria-hidden="true" className="opacity-45">
                      /
                    </span>
                    <span
                      style={engineMode !== 'local' ? { color: accentHex, fontWeight: 600 } : undefined}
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
      </header>

      {/* Mobile (< 720px) Soft Top Gradient Scrim so scrolling messages tuck softly without hiding custom wallpaper */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-gradient-to-b from-[color-mix(in_srgb,var(--prisme-bg)_58%,transparent)] via-[color-mix(in_srgb,var(--prisme-bg)_24%,transparent)] to-transparent min-[720px]:hidden"
      />

      {/* Mobile (< 720px) Floating Top Left Back + Top Right 2-Icon Liquid Glass Capsule (Muse-style) */}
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

      {/* Main Content Layout:
          - < 720px: Single floating top-center Medallion + Full-bleed frameless message canvas
          - >= 720px with a pack visual: Left 38% Live2D Stage + Right 62% frameless thread & pill composer
          - >= 720px without a pack visual: single centred 680px column with a compact context strip
          Strictly 1 WebGL context mounted across both breakpoints (and 0 while tab is inactive)! */}
      <div className="relative mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col min-[720px]:flex-row min-[720px]:gap-5 min-[720px]:px-0 min-[720px]:pt-4 min-[720px]:pb-4">
        {/* Single Live2D Stage Pane (unmounted when tab hidden to enforce live2dCanvasCount <= 1) */}
        <aside
          data-chat-stage-pane=""
          data-chat-stage-hidden={composerFocused ? 'true' : 'false'}
          data-chat-stage-visual={hasPackVisual ? 'pack' : 'none'}
          className={`pointer-events-none absolute inset-x-0 top-0 z-30 flex flex-col items-center pt-[calc(var(--safe-top)+24px)] min-[720px]:pointer-events-auto min-[720px]:static min-[720px]:inset-auto min-[720px]:z-auto min-[720px]:w-[38%] min-[720px]:shrink-0 min-[720px]:overflow-y-auto min-[720px]:pt-0 ${
            hasPackVisual ? 'min-[720px]:block' : 'min-[720px]:hidden'
          }`}
        >
          {isActive && (
            <CompanionStage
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
              chatMode
              companionTitle={companionTitle}
              activeModelLabel={engineBadgeText}
              medallionCollapsed={composerFocused}
              externalMood={stageMood}
              externalImpulse={stageImpulse}
              compact={false}
              onOpenStudio={onOpenStudio}
              onToggleVpn={onToggleVpn}
              onQuickProbe={onQuickProbe}
              onReleaseMemory={onReleaseMemory}
              onSwitchNode={onSwitchNode}
            />
          )}
        </aside>

        {/* Frameless Full-Bleed Message Canvas + Muse Floating Pill Composer */}
        <section
          data-chat-section=""
          className={`flex min-h-0 w-full flex-1 flex-col overflow-x-clip ${
            hasPackVisual ? '' : 'min-[720px]:mx-auto min-[720px]:max-w-[720px]'
          }`}
        >
          {/* >=720px without a pack visual: compact medallion + live context strip (replaces the empty 38% box) */}
          {!hasPackVisual && (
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
          )}

          {/* Scrollable Message Thread */}
          <div
            data-chat-thread=""
            className={`flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-3 transition-[padding-top] duration-200 min-[720px]:px-0 min-[720px]:pt-2 ${
              composerFocused
                ? 'pt-[calc(var(--safe-top)+64px)]'
                : 'pt-[calc(var(--safe-top)+138px)]'
            }`}
          >
            {turns.length === 0 ? (
              <div
                data-chat-empty=""
                className="my-auto flex flex-col items-center gap-3 py-4 text-center"
              >
                {/* Adaptive live-telemetry greeting bubble */}
                <p
                  data-chat-empty-greeting=""
                  className="bento-tile max-w-md rounded-[22px] !bg-[var(--prisme-bg-elevated)] px-4 py-2.5 text-xs leading-relaxed text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_58%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_45%,transparent),0_8px_22px_-12px_rgba(0,0,0,0.22)] sm:text-[13px]"
                >
                  {emptyGreeting}
                </p>

                {/* Adaptive quick diagnostic starter chips */}
                <div className="flex max-w-md flex-wrap justify-center gap-2">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => void handleSend(prompt)}
                      className="min-h-[44px] cursor-pointer rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-xs font-medium text-[var(--prisme-ink)] shadow-[0_4px_14px_-8px_rgba(0,0,0,0.16)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:hover:bg-white/[0.08]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>

                {/* Discreet frosted privacy caption at bottom of empty state only */}
                <p
                  data-chat-empty-privacy=""
                  className="block max-w-sm rounded-full bg-[color-mix(in_srgb,var(--prisme-bg)_55%,transparent)] px-3 py-1 text-center text-[11px] leading-snug text-[var(--prisme-ink-muted)] [text-wrap:balance] [word-break:auto-phrase] min-[720px]:max-w-md"
                >
                  <span>
                    <ShieldCheck className="mr-1 inline-block size-3.5 align-[-0.2em] text-emerald-600/80 dark:text-emerald-400/80" />
                    {privacyCaption}
                  </span>
                </p>
              </div>
            ) : (
              turns.map((turn) => (
                <div
                  key={turn.id}
                  data-chat-turn-source={turn.source}
                  className={`flex flex-col gap-2.5 ${
                    turn.role === 'user' ? 'items-end' : 'items-start'
                  }`}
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

                  {/* Instant offline fallback CTA when a cloud/remote request fails */}
                  {turn.role === 'assistant' && turn.offlineFallbackPrompt && (
                    <button
                      type="button"
                      data-chat-offline-fallback=""
                      disabled={sending}
                      onClick={() =>
                        handleOfflineFallback(turn.id, turn.offlineFallbackPrompt || '')
                      }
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

                  {/* Editorial Document Confirmation Cards (full non-truncated JSON & explicit manual confirmation preserved) */}
                  {turn.actions && turn.actions.length > 0 && (
                    <div className="flex w-full max-w-[96%] flex-col gap-2.5">
                      {turn.actions.map((proposal) => {
                        const key = `${turn.id}:${proposal.id}`
                        const status = actionStates[key]
                        if (status === 'dismissed') return null
                        return (
                          <div
                            key={proposal.id}
                            data-ai-action-card={proposal.type}
                            className="bento-tile flex flex-col gap-2.5 rounded-[22px] !bg-[var(--prisme-bg-elevated)] p-3.5 text-xs shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_58%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_45%,transparent),0_8px_22px_-12px_rgba(0,0,0,0.22)]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-[var(--prisme-ink)]">
                                {proposal.label}
                              </span>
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
                              <p className="rounded-[var(--r-inset)] bg-black/[0.04] px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--prisme-ink-muted)] dark:bg-white/[0.06]">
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
                                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-4 text-xs font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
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
                                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] px-3.5 text-xs text-[var(--prisme-ink-muted)] transition-transform duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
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
                  )}

                  {/* Read-only UI navigation pills */}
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
                            onClick={() =>
                              onNavigateTab(chip.tab, chip.settingsCategory, chip.labSubTab)
                            }
                            className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] dark:hover:bg-white/[0.08]"
                          >
                            <span>{chip.label}</span>
                            <ArrowUpRight className="size-3.5 shrink-0" style={{ color: accentHex }} />
                          </button>
                        ))}
                      </div>
                    )}

                  {/* Clickable follow-up suggestion chips */}
                  {turn.role === 'assistant' && turn.followUps && turn.followUps.length > 0 && (
                    <div className="flex max-w-[92%] flex-wrap gap-1.5">
                      {turn.followUps.map((followUp) => (
                        <button
                          key={followUp}
                          type="button"
                          data-chat-followup=""
                          disabled={sending}
                          onMouseDown={(e) => e.preventDefault()}
                          onPointerDown={(e) => e.preventDefault()}
                          onClick={() => void handleSend(followUp)}
                          className="min-h-[36px] cursor-pointer rounded-full border border-[var(--prisme-border)] bg-black/[0.03] px-3 text-[11px] font-medium text-[var(--prisme-ink-muted)] transition-[transform,background-color,color] duration-150 hover:bg-black/[0.06] hover:text-[var(--prisme-ink)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
                        >
                          {followUp}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={threadEndRef} />
          </div>

          {/* Muse-Style Floating Bottom Liquid Glass Composer + Upward '+' Quick Popover */}
          <div
            ref={composerBoxRef}
            data-chat-composer=""
            className={`relative shrink-0 px-3 pt-2 min-[720px]:px-0 ${
              bottomNavVisible
                ? 'pb-2.5 min-[720px]:pb-[calc(var(--safe-bottom)+10px)]'
                : 'pb-[calc(var(--safe-bottom)+10px)]'
            }`}
          >
            {plusMenuOpen && (
              <div
                data-chat-plus-popover=""
                data-blur-chrome=""
                className="absolute right-3 bottom-full left-3 z-40 mb-2.5 flex flex-col gap-2.5 rounded-[24px] border border-[var(--prisme-border-strong)] bg-[rgba(252,248,241,0.96)] p-3.5 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.65)] backdrop-blur-md dark:bg-[rgba(14,19,29,0.96)] dark:shadow-[0_24px_60px_-14px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.1)] min-[720px]:right-0 min-[720px]:left-0"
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
                        style={engineMode === 'local' ? { color: accentHex, fontWeight: 600 } : undefined}
                      >
                        {t('companion.modeLocal')}
                      </span>
                      <span aria-hidden="true" className="opacity-45">
                        /
                      </span>
                      <span
                        style={engineMode !== 'local' ? { color: accentHex, fontWeight: 600 } : undefined}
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
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => void handleSend(prompt)}
                      className="min-h-[44px] cursor-pointer rounded-full border border-[var(--prisme-border-strong)] bg-black/[0.03] px-3.5 text-xs font-medium text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.06] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.05] dark:hover:bg-white/[0.1]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>

                <p className="flex items-center gap-1.5 border-t border-[var(--prisme-border)] pt-2 text-[10px] leading-snug text-[var(--prisme-ink-subtle)]">
                  <ShieldCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{privacyCaption}</span>
                </p>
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
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => e.preventDefault()}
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
        </section>
      </div>

      {/* Guard against accidental history wipes from the trash icon next to the settings gear */}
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
    </div>
  )
})
