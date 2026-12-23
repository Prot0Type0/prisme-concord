import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Radio,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { CompanionStage } from '@/components/CompanionStage'
import {
  buildAiSystemPrompt,
  parseAiReplyWithActions,
  type AiDiagnosticSnapshot,
} from '@/lib/ai-actions'
import { concordRpc } from '@/lib/concord-rpc'
import { useI18n } from '@/lib/i18n'
import { notifyError, notifySuccess } from '@/lib/notify'
import type {
  AiActionProposal,
  AiChatMessage,
  InstalledPack,
  TrafficSample,
  VpnSettings,
  VpnState,
} from '@/lib/types'

interface ChatTurn {
  id: string
  role: 'user' | 'assistant'
  text: string
  actions?: AiActionProposal[]
}

interface CompanionChatViewProps {
  activePack: InstalledPack | null
  vpnState: VpnState
  vpnSettings: VpnSettings
  accentHex: string
  isDark: boolean
  isNative: boolean
  traffic: TrafficSample
  activeNodeName: string
  activeDelayMs: number | null
  favoriteNodes: string[]
  fastestAltNode: { name: string; delayMs: number } | null
  bottomNavVisible?: boolean
  buildSnapshot: () => AiDiagnosticSnapshot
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

export function CompanionChatView({
  activePack,
  vpnState,
  vpnSettings,
  accentHex,
  isDark,
  isNative,
  traffic,
  activeNodeName,
  activeDelayMs,
  favoriteNodes,
  fastestAltNode,
  bottomNavVisible = false,
  buildSnapshot,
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
  const [stageCollapsed, setStageCollapsed] = useState(false)
  const [composerFocused, setComposerFocused] = useState(false)
  const [actionStates, setActionStates] = useState<
    Record<string, 'running' | 'done' | 'dismissed'>
  >({})
  const threadEndRef = useRef<HTMLDivElement | null>(null)
  const blurTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
      onComposerFocusChange?.(false)
    }
  }, [onComposerFocusChange])

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns.length, sending])

  useEffect(() => {
    if (!replyPulse) return
    const timer = window.setTimeout(() => setReplyPulse(false), 2200)
    return () => window.clearTimeout(timer)
  }, [replyPulse])

  const personaHint =
    activePack?.live2dRig?.personaHint ?? activePack?.manifest.companion?.personaHint

  const activeModelLabel =
    vpnSettings.aiModel.trim() ||
    (vpnSettings.aiProvider === 'gemini'
      ? 'gemini-2.5-flash'
      : vpnSettings.aiProvider === 'deepseek'
        ? 'deepseek-chat'
        : 'gpt-4o-mini')

  const companionTitle =
    activePack?.manifest.companion?.displayName || activePack?.name || t('companion.aiTitle')

  const handleSend = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? input).trim()
    if (!text || sending) return
    if (isNative && !vpnSettings.aiHasApiKey) {
      notifyError(t('companion.aiNeedKey'))
      return
    }

    const userTurn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', text }
    const nextHistory = [...turns, userTurn]
    setTurns(nextHistory)
    if (!overridePrompt) setInput('')
    setSending(true)

    try {
      const snapshot = buildSnapshot()
      const systemPrompt = buildAiSystemPrompt(
        snapshot,
        vpnSettings.aiSystemPrompt,
        personaHint,
        locale
      )
      const messages: AiChatMessage[] = nextHistory.slice(-10).map((item) => ({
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
      const parsed = parseAiReplyWithActions(res.reply)
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: parsed.text,
          actions: parsed.actions,
        },
      ])
      setReplyPulse(true)
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'AI request failed')
    } finally {
      setSending(false)
    }
  }

  const handleConfirmAction = async (turnId: string, proposal: AiActionProposal) => {
    const key = `${turnId}:${proposal.id}`
    if (actionStates[key]) return
    setActionStates((prev) => ({ ...prev, [key]: 'running' }))
    try {
      await onExecuteAction(proposal)
      setActionStates((prev) => ({ ...prev, [key]: 'done' }))
      setReplyPulse(true)
      notifySuccess(`${t('companion.aiExecuted')}: ${proposal.label}`)
    } catch (err) {
      setActionStates((prev) => {
        const copy = { ...prev }
        delete copy[key]
        return copy
      })
      notifyError(err instanceof Error ? err.message : 'Action failed')
    }
  }

  const quickPrompts = [
    t('companion.aiQuickSlow'),
    t('companion.aiQuickFastest'),
    t('companion.aiQuickMemory'),
  ]

  const stageMood: 'thinking' | 'interact' | null = sending
    ? 'thinking'
    : replyPulse
      ? 'interact'
      : null

  const mobileStageHidden = stageCollapsed || composerFocused

  return (
    <div
      data-companion-chat-page=""
      className={`relative z-10 flex h-dvh flex-col overflow-hidden ${
        bottomNavVisible ? 'pb-[calc(var(--safe-bottom)+62px)] lg:pb-0' : ''
      }`}
    >
      {/* Dedicated Top Bar (compact on <720px cover screen; unchanged on >=720px unfolded) */}
      <header
        data-glass-skip=""
        className="shrink-0 border-b border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] backdrop-blur-xl"
        style={{ paddingTop: 'var(--safe-top)' }}
      >
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-2 px-3 py-1.5 min-[720px]:px-5 min-[720px]:py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              data-chat-back-btn=""
              aria-label={t('companion.chatBack')}
              onClick={onBack}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border border-[var(--prisme-border-strong)] px-2.5 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            >
              <ArrowLeft className="size-4 shrink-0" />
              <span className="hidden sm:inline">{t('companion.chatBack')}</span>
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-3.5 shrink-0" style={{ color: accentHex }} />
                <h1 className="truncate text-sm font-semibold tracking-tight">{companionTitle}</h1>
              </div>
              <div className="mt-0.5 flex flex-nowrap items-center gap-1.5 overflow-hidden text-[10px] text-[var(--prisme-ink-muted)] min-[720px]:flex-wrap">
                <span
                  className="max-w-full shrink-0 truncate rounded-full border border-[var(--prisme-border)] px-2 py-0.5 font-mono font-medium"
                  style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                >
                  {isNative ? activeModelLabel : `${activeModelLabel} · Demo`}
                </span>
                <span className="hidden min-w-0 items-center gap-1 truncate min-[390px]:inline-flex">
                  <Radio className="size-3 shrink-0" />
                  <span className="max-w-[115px] truncate min-[420px]:max-w-[150px]">
                    {activeNodeName}
                  </span>
                  {typeof activeDelayMs === 'number' && activeDelayMs > 0 && (
                    <span className="shrink-0 font-mono tabular-nums">· {activeDelayMs}ms</span>
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Mobile-only stage collapse button (< 720px) */}
            <button
              type="button"
              data-chat-stage-toggle={stageCollapsed ? 'collapsed' : 'expanded'}
              aria-label={
                stageCollapsed ? t('companion.chatStageShow') : t('companion.chatStageHide')
              }
              onClick={() => setStageCollapsed((v) => !v)}
              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1 rounded-full border border-[var(--prisme-border)] px-2.5 text-[11px] font-medium text-[var(--prisme-ink-muted)] min-[720px]:hidden"
            >
              {stageCollapsed ? (
                <ChevronDown className="size-4 shrink-0" />
              ) : (
                <ChevronUp className="size-4 shrink-0" />
              )}
            </button>

            <button
              type="button"
              data-chat-clear-btn=""
              aria-label={t('companion.chatClear')}
              disabled={turns.length === 0}
              onClick={() => {
                setTurns([])
                setActionStates({})
              }}
              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.04] disabled:opacity-40 dark:hover:bg-white/[0.08]"
            >
              <Trash2 className="size-4" />
            </button>

            <button
              type="button"
              data-chat-settings-btn=""
              aria-label={t('companion.chatSettings')}
              onClick={onOpenAiSettings}
              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border)] text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            >
              <Settings2 className="size-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Responsive Split Lounge: <720px Compact Mini-Bar (auto-hides on input focus) + Tall Thread | >=720px Left 38% Stage + Right 62% Thread */}
      <div className="mx-auto flex min-h-0 w-full max-w-[1280px] flex-1 flex-col gap-2 px-2.5 pt-2 min-[720px]:flex-row min-[720px]:gap-4 min-[720px]:px-5 min-[720px]:pt-3 min-[720px]:pb-4">
        {/* Single Live2D Stage Pane (strictly 1 WebGL context across breakpoints) */}
        <aside
          data-chat-stage-pane=""
          data-chat-stage-hidden={mobileStageHidden ? 'true' : 'false'}
          className={`shrink-0 min-[720px]:block min-[720px]:w-[38%] min-[720px]:overflow-y-auto ${
            mobileStageHidden ? 'hidden' : 'block'
          }`}
        >
          <CompanionStage
            activePack={activePack}
            vpnState={vpnState}
            accentHex={accentHex}
            isDark={isDark}
            traffic={traffic}
            activeDelayMs={activeDelayMs}
            activeNodeName={activeNodeName}
            favoriteNodes={favoriteNodes}
            fastestAltNode={fastestAltNode}
            aiEnabled={false}
            chatMode
            externalMood={stageMood}
            compact={false}
            onOpenStudio={onOpenStudio}
            onToggleVpn={onToggleVpn}
            onQuickProbe={onQuickProbe}
            onReleaseMemory={onReleaseMemory}
            onSwitchNode={onSwitchNode}
          />
        </aside>

        {/* Right 62% (or full width on mobile) Spacious Message Thread + Bottom Composer */}
        <section
          data-chat-section=""
          className="bento-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[24px] min-[720px]:rounded-[26px]"
        >
          {/* Non-secret Privacy Banner (slim 1-line strip on <720px) */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--prisme-border)] px-3 py-1.5 text-[11px] text-[var(--prisme-ink-muted)] min-[720px]:gap-2 min-[720px]:px-4 min-[720px]:py-2.5">
            <ShieldCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="truncate min-[720px]:whitespace-normal min-[720px]:leading-snug">
              {t('companion.aiSub')}
            </span>
          </div>

          {/* Scrollable Message Thread */}
          <div
            data-chat-thread=""
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5 min-[720px]:px-4 min-[720px]:py-4"
          >
            {turns.length === 0 ? (
              <div className="my-auto flex flex-col items-center gap-2.5 py-3 text-center min-[720px]:gap-4 min-[720px]:py-6">
                <div
                  className="grid size-10 place-items-center rounded-2xl border border-[var(--prisme-border)] min-[720px]:size-12"
                  style={{ backgroundColor: 'var(--prisme-accent-soft)', color: accentHex }}
                >
                  <Sparkles className="size-4 min-[720px]:size-5" />
                </div>
                <div className="max-w-sm">
                  <p className="text-sm font-semibold text-[var(--prisme-ink)]">
                    {t('companion.aiTitle')}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
                    {t('companion.aiPlaceholder')}
                  </p>
                </div>

                {/* Quick diagnostic starter chips */}
                <div className="flex flex-wrap justify-center gap-2 pt-0.5 min-[720px]:pt-1">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSend(prompt)}
                      className="min-h-[44px] cursor-pointer rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] disabled:opacity-45 dark:hover:bg-white/[0.08]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => (
                <div
                  key={turn.id}
                  className={`flex flex-col gap-2 ${
                    turn.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words sm:text-sm ${
                      turn.role === 'user'
                        ? 'text-white dark:text-neutral-950'
                        : 'border border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] text-[var(--prisme-ink)]'
                    }`}
                    style={turn.role === 'user' ? { backgroundColor: accentHex } : undefined}
                  >
                    {turn.text}
                  </div>

                  {/* Explicit Confirmation Cards for Every Proposed Action */}
                  {turn.actions && turn.actions.length > 0 && (
                    <div className="flex w-full max-w-[96%] flex-col gap-2">
                      {turn.actions.map((proposal) => {
                        const key = `${turn.id}:${proposal.id}`
                        const status = actionStates[key]
                        if (status === 'dismissed') return null
                        return (
                          <div
                            key={proposal.id}
                            data-ai-action-card={proposal.type}
                            className="flex flex-col gap-2.5 rounded-2xl border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] p-3.5 text-xs"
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
                              <p className="rounded-xl bg-black/[0.04] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--prisme-ink-muted)] dark:bg-white/[0.06]">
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
                                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-4 text-xs font-semibold transition-colors disabled:opacity-45"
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
                                  onClick={() =>
                                    setActionStates((prev) => ({ ...prev, [key]: 'dismissed' }))
                                  }
                                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--prisme-border)] px-3.5 text-xs text-[var(--prisme-ink-muted)]"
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
                </div>
              ))
            )}
            <div ref={threadEndRef} />
          </div>

          {/* Bottom-Pinned Composer (hides bottom nav & top mini-stage on <720px soft-keyboard focus; icon-centric Send button on <720px) */}
          <form
            data-glass-skip=""
            onSubmit={(e) => {
              e.preventDefault()
              void handleSend()
            }}
            className="flex shrink-0 items-center gap-2 border-t border-[var(--prisme-border)] bg-[var(--prisme-bg-elevated)] px-2.5 pt-2 min-[720px]:px-4 min-[720px]:pt-2.5"
            style={{
              paddingBottom: bottomNavVisible ? '10px' : 'calc(var(--safe-bottom) + 10px)',
            }}
          >
            <div
              data-chat-input-wrap=""
              className="min-w-0 flex-1"
              onFocusCapture={() => {
                if (blurTimerRef.current !== null) {
                  window.clearTimeout(blurTimerRef.current)
                  blurTimerRef.current = null
                }
                if (typeof window !== 'undefined' && window.innerWidth < 720) {
                  setComposerFocused(true)
                  onComposerFocusChange?.(true)
                }
              }}
              onBlurCapture={() => {
                if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
                blurTimerRef.current = window.setTimeout(() => {
                  blurTimerRef.current = null
                  setComposerFocused(false)
                  onComposerFocusChange?.(false)
                }, 180)
              }}
            >
              <GlassInput
                size="lg"
                className="w-full"
                placeholder={t('companion.aiPlaceholder')}
                value={input}
                onValueChange={setInput}
              />
            </div>
            <div data-chat-send-wrap="" className="shrink-0" onMouseDown={(e) => e.preventDefault()}>
              <GlassButton
                size="lg"
                aria-label={sending ? t('companion.aiThinking') : t('companion.aiSend')}
                disabled={sending || !input.trim()}
                className="min-h-[44px] w-11 min-w-[44px] !px-0 min-[720px]:w-auto min-[720px]:!px-5"
                onClick={() => void handleSend()}
              >
                <span className="inline-flex items-center justify-center gap-2">
                  <Send className={`size-4 shrink-0 ${sending ? 'animate-pulse' : ''}`} />
                  <span className="hidden min-[720px]:inline">
                    {sending ? t('companion.aiThinking') : t('companion.aiSend')}
                  </span>
                </span>
              </GlassButton>
            </div>
          </form>
        </section>
      </div>
    </div>
  )
}
