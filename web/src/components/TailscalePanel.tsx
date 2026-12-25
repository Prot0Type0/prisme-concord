import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  LogOut,
  Network,
  Radar,
  RefreshCw,
  Server,
  Shield,
  SlidersHorizontal,
  Trash2,
  Wifi,
} from 'lucide-react'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { GlassField } from '@/components/GlassField'
import { GlassPillButton } from '@/components/GlassPillButton'
import { GlassPopoverSelect } from '@/components/GlassPopoverSelect'
import { GlassToggle } from '@/components/GlassToggle'
import { MODAL_OPTICS } from '@/lib/glass-optics'
import { concordRpc, validateExternalUrl } from '@/lib/concord-rpc'
import { formatBytes } from '@/lib/format'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { notifyError, notifyInfo, notifySuccess } from '@/lib/notify'
import type {
  CoreStats,
  MeshPeer,
  MeshPingResult,
  MeshState,
  MeshStatus,
  ProxyGroups,
  VpnSettings,
  VpnState,
} from '@/lib/types'

interface TailscalePanelProps {
  isActive?: boolean
  glassLive?: boolean
  vpnState: VpnState
  vpnSettings: VpnSettings
  stats: CoreStats | null
  proxyGroups: ProxyGroups
  accentHex: string
  bypassDirty: boolean
  onUpdateVpnSettings: (patch: Partial<VpnSettings>) => boolean | Promise<boolean> | void
  onRefreshVpnSettings: () => void
  onRefreshStats: () => void
  onRestartVpn: () => Promise<void>
}

const STATE_BADGE_STYLE: Record<MeshState, { dot: string; tone: string }> = {
  running: {
    dot: 'bg-emerald-500',
    tone: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  starting: {
    dot: 'bg-amber-500 animate-pulse',
    tone: 'bg-amber-500/12 text-amber-800 dark:text-amber-300',
  },
  needsLogin: {
    dot: 'bg-amber-500',
    tone: 'bg-amber-500/12 text-amber-800 dark:text-amber-300',
  },
  needsApproval: {
    dot: 'bg-amber-500',
    tone: 'bg-amber-500/12 text-amber-800 dark:text-amber-300',
  },
  failed: {
    dot: 'bg-rose-500',
    tone: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  },
  stopped: {
    dot: 'bg-neutral-400',
    tone: 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]',
  },
}

const EMPTY_MESH_STATUS: MeshStatus = {
  network: 'tailscale',
  state: 'stopped',
  login: { state: 'idle' },
  error: null,
  name: '',
  own: null,
  exitNode: '',
  peers: [],
}

function isPeerActiveExitNode(peer: MeshPeer, mesh: MeshStatus, configuredExit: string): boolean {
  if (mesh.exitNode && mesh.exitNode === peer.id) return true
  const trimmed = configuredExit.trim()
  if (!trimmed) return false
  return trimmed === peer.id || trimmed === peer.name || peer.addrs.includes(trimmed)
}

export function TailscalePanel({
  isActive = true,
  glassLive = true,
  vpnState,
  vpnSettings,
  stats,
  proxyGroups,
  accentHex,
  bypassDirty,
  onUpdateVpnSettings,
  onRefreshVpnSettings,
  onRefreshStats,
  onRestartVpn,
}: TailscalePanelProps) {
  const { t } = useI18n()
  const [mesh, setMesh] = useState<MeshStatus>(EMPTY_MESH_STATUS)
  const [refreshing, setRefreshing] = useState(false)
  const [togglingMesh, setTogglingMesh] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const onRefreshStatsRef = useRef(onRefreshStats)
  onRefreshStatsRef.current = onRefreshStats
  const pingEpochRef = useRef(0)

  // Advanced form drafts
  const [draftHostname, setDraftHostname] = useState(vpnSettings.tailscaleHostname)
  const [draftControlUrl, setDraftControlUrl] = useState(vpnSettings.tailscaleControlUrl)
  const [draftAuthKey, setDraftAuthKey] = useState('')
  const [savingAuthKey, setSavingAuthKey] = useState(false)

  // Peer pings & actions
  const [pingingPeer, setPingingPeer] = useState<Record<string, boolean>>({})
  const [pingResults, setPingResults] = useState<Record<string, MeshPingResult & { error?: string }>>({})
  const [busyAuthAction, setBusyAuthAction] = useState(false)
  const busyAuthActionRef = useRef(false)

  // Custom Headscale OAuth confirmation dialog
  const [pendingCustomOAuth, setPendingCustomOAuth] = useState<{
    url: string
    host: string
    controlUrl: string
  } | null>(null)

  useEffect(() => {
    setDraftHostname(vpnSettings.tailscaleHostname)
  }, [vpnSettings.tailscaleHostname])

  useEffect(() => {
    setDraftControlUrl(vpnSettings.tailscaleControlUrl)
  }, [vpnSettings.tailscaleControlUrl])

  // Subscribe to `mesh.watch` only while visible AND Tailscale is enabled (prevents Keep-Alive stream leaks)
  useEffect(() => {
    pingEpochRef.current += 1
    if (!vpnSettings.tailscaleEnabled) {
      setMesh(EMPTY_MESH_STATUS)
      setPingResults({})
      setPingingPeer({})
      setPendingCustomOAuth(null)
      return
    }
    if (!isActive) {
      setPingingPeer({})
      setPendingCustomOAuth(null)
      return
    }
    let active = true
    let receivedStreamEvent = false
    const unsub = concordRpc.subscribeMesh((next) => {
      if (!active) return
      receivedStreamEvent = true
      setMesh(next)
    })
    void concordRpc
      .getMeshStatus()
      .then((snap) => {
        if (active && !receivedStreamEvent && snap) setMesh(snap)
      })
      .catch(() => {})
    return () => {
      active = false
      pingEpochRef.current += 1
      setPingingPeer({})
      setPendingCustomOAuth(null)
      unsub()
    }
  }, [isActive, vpnSettings.tailscaleEnabled])

  // Refresh core.stats immediately once libconcord_tsnet.so finishes async dlopen()
  useEffect(() => {
    if (mesh.state !== 'stopped' && mesh.state !== 'starting') {
      onRefreshStatsRef.current()
    }
  }, [mesh.state])

  const dialerOptions = useMemo(() => {
    const seen = new Set<string>(['', 'TAILSCALE'])
    const list: Array<{ value: string; label: string }> = [
      { value: '', label: t('tailscale.dialerDirect') },
    ]
    for (const g of proxyGroups.groups) {
      if (g.hidden) continue
      const upper = g.name.toUpperCase()
      if (seen.has(upper)) continue
      seen.add(upper)
      list.push({ value: g.name, label: `${g.name} (${g.type})` })
    }
    if (
      vpnSettings.tailscaleDialerProxy &&
      !seen.has(vpnSettings.tailscaleDialerProxy.toUpperCase())
    ) {
      list.push({
        value: vpnSettings.tailscaleDialerProxy,
        label: vpnSettings.tailscaleDialerProxy,
      })
    }
    return list
  }, [proxyGroups.groups, vpnSettings.tailscaleDialerProxy, t])

  const isMeshDirty =
    draftHostname.trim() !== vpnSettings.tailscaleHostname ||
    draftControlUrl.trim() !== vpnSettings.tailscaleControlUrl ||
    draftAuthKey.trim().length > 0

  const validateMeshTextDrafts = (): {
    ok: boolean
    cleanHost: string
    cleanCtrl: string
    dirty: boolean
    controlUrlDirty: boolean
  } => {
    const cleanHost = draftHostname.trim()
    const cleanCtrl = draftControlUrl.trim()
    const controlUrlDirty = cleanCtrl !== vpnSettings.tailscaleControlUrl
    const dirty = cleanHost !== vpnSettings.tailscaleHostname || controlUrlDirty
    if (cleanHost.length > 63) {
      notifyError(t('errors.invalidHostname'))
      return { ok: false, cleanHost, cleanCtrl, dirty, controlUrlDirty }
    }
    if (cleanCtrl) {
      if (cleanCtrl.includes('@')) {
        notifyError(t('errors.invalidControlUrl'))
        return { ok: false, cleanHost, cleanCtrl, dirty, controlUrlDirty }
      }
      try {
        const u = new URL(cleanCtrl)
        if (u.protocol !== 'https:' || u.username || u.password) {
          notifyError(t('errors.invalidControlUrl'))
          return { ok: false, cleanHost, cleanCtrl, dirty, controlUrlDirty }
        }
      } catch {
        notifyError(t('errors.invalidControlUrl'))
        return { ok: false, cleanHost, cleanCtrl, dirty, controlUrlDirty }
      }
    }
    return { ok: true, cleanHost, cleanCtrl, dirty, controlUrlDirty }
  }

  const commitDirtyMeshTextConfig = async (): Promise<{
    ok: boolean
    controlUrl: string
    controlUrlChanged: boolean
  }> => {
    const check = validateMeshTextDrafts()
    if (!check.ok) {
      return { ok: false, controlUrl: vpnSettings.tailscaleControlUrl, controlUrlChanged: false }
    }
    if (!check.dirty) {
      return { ok: true, controlUrl: vpnSettings.tailscaleControlUrl, controlUrlChanged: false }
    }
    const saved = await onUpdateVpnSettings({
      tailscaleHostname: check.cleanHost,
      tailscaleControlUrl: check.cleanCtrl,
    })
    if (saved === false) {
      return { ok: false, controlUrl: vpnSettings.tailscaleControlUrl, controlUrlChanged: false }
    }
    return { ok: true, controlUrl: check.cleanCtrl, controlUrlChanged: check.controlUrlDirty }
  }

  const handleRefreshStatus = async () => {
    setRefreshing(true)
    try {
      const snap = await concordRpc.getMeshStatus()
      setMesh(snap)
      onRefreshStatsRef.current()
    } catch (err) {
      notifyError(t('errors.meshStatusFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setRefreshing(false)
    }
  }

  const handleOpenOAuthUrl = async (rawUrl: string) => {
    if (busyAuthActionRef.current) return
    busyAuthActionRef.current = true
    setBusyAuthAction(true)
    try {
      const committed = await commitDirtyMeshTextConfig()
      if (!committed.ok) return
      // If control server changed, never open the stale pre-change OAuth link; regenerate for the new server.
      if (committed.controlUrlChanged) {
        notifyInfo(t('tailscale.unsavedControlUrlHint'))
        try {
          await concordRpc.meshLogin()
        } catch (err) {
          notifyError(t('errors.meshLoginFailed'), {
            description: err instanceof Error ? err.message : undefined,
          })
        }
        return
      }
      const check = validateExternalUrl(rawUrl, committed.controlUrl)
      if (!check.ok || !check.normalizedUrl || !check.host) {
        notifyError(t('errors.oauthBlocked'), { description: check.error })
        return
      }
      if (check.kind === 'tailscale-custom') {
        setPendingCustomOAuth({
          url: check.normalizedUrl,
          host: check.host,
          controlUrl: committed.controlUrl,
        })
        return
      }
      const res = concordRpc.openExternalUrl(check.normalizedUrl, {
        customControlUrl: committed.controlUrl,
      })
      if (!res.ok) notifyError(t('errors.openBrowserFailed'), { description: res.error })
    } finally {
      busyAuthActionRef.current = false
      setBusyAuthAction(false)
    }
  }

  const handleConfirmCustomOAuth = () => {
    if (!pendingCustomOAuth) return
    const { url: target, controlUrl } = pendingCustomOAuth
    setPendingCustomOAuth(null)
    const res = concordRpc.openExternalUrl(target, {
      customControlUrl: controlUrl,
    })
    if (!res.ok) notifyError(t('errors.openBrowserFailed'), { description: res.error })
  }

  const handleSaveAuthKey = async (keyToSave: string): Promise<boolean> => {
    setSavingAuthKey(true)
    try {
      const res = await concordRpc.setTailscaleAuthKey(keyToSave)
      if (!res.ok) {
        notifyError(t('errors.authKeyFailed'), { description: res.error })
        return false
      }
      setDraftAuthKey('')
      onRefreshVpnSettings()
      notifySuccess(
        res.tailscaleHasAuthKey ? t('tailscale.authKeySaved') : t('tailscale.authKeyUnset')
      )
      return true
    } finally {
      setSavingAuthKey(false)
    }
  }

  const handleNewLoginLink = async () => {
    if (busyAuthActionRef.current) return
    busyAuthActionRef.current = true
    setBusyAuthAction(true)
    try {
      if (draftAuthKey.trim()) {
        const keyOk = await handleSaveAuthKey(draftAuthKey)
        if (!keyOk) return
      }
      const committed = await commitDirtyMeshTextConfig()
      if (!committed.ok) return
      await concordRpc.meshLogin()
      notifyInfo(t('tailscale.authWaiting'))
    } catch (err) {
      notifyError(t('errors.meshLoginFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      busyAuthActionRef.current = false
      setBusyAuthAction(false)
    }
  }

  const handleLogout = async () => {
    if (busyAuthActionRef.current) return
    busyAuthActionRef.current = true
    setBusyAuthAction(true)
    try {
      await concordRpc.meshLogout()
      onRefreshVpnSettings()
      notifyInfo(t('tailscale.loggedOut'))
    } catch (err) {
      notifyError(t('errors.meshLogoutFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      busyAuthActionRef.current = false
      setBusyAuthAction(false)
    }
  }

  const handleSaveMeshTextConfig = async () => {
    const check = validateMeshTextDrafts()
    if (!check.ok) return
    if (draftAuthKey.trim()) {
      const keyOk = await handleSaveAuthKey(draftAuthKey)
      if (!keyOk) return
    }
    if (check.dirty) {
      await onUpdateVpnSettings({
        tailscaleHostname: check.cleanHost,
        tailscaleControlUrl: check.cleanCtrl,
      })
    }
  }

  const handleToggleTailscaleEnabled = async (checked: boolean) => {
    if (togglingMesh) return
    setTogglingMesh(true)
    try {
      if (checked) {
        const check = validateMeshTextDrafts()
        if (!check.ok) return
        if (draftAuthKey.trim()) {
          const keyOk = await handleSaveAuthKey(draftAuthKey)
          if (!keyOk) return
        }
        if (check.dirty) {
          await onUpdateVpnSettings({
            tailscaleHostname: check.cleanHost,
            tailscaleControlUrl: check.cleanCtrl,
            tailscaleEnabled: true,
          })
          return
        }
      }
      await onUpdateVpnSettings({ tailscaleEnabled: checked })
    } finally {
      setTogglingMesh(false)
    }
  }

  const handlePingPeer = async (peer: MeshPeer) => {
    const addr = peer.addrs[0]
    if (!addr) return
    const epoch = pingEpochRef.current
    setPingingPeer((prev) => ({ ...prev, [peer.id]: true }))
    try {
      const res = await concordRpc.meshPing(addr, 3000)
      if (epoch !== pingEpochRef.current) return
      setPingResults((prev) => ({ ...prev, [peer.id]: res }))
    } catch (err) {
      if (epoch !== pingEpochRef.current) return
      setPingResults((prev) => ({
        ...prev,
        [peer.id]: {
          latencyUs: 0,
          path: 'relay',
          via: '',
          error: err instanceof Error ? err.message : 'Ping timeout',
        },
      }))
    } finally {
      if (epoch === pingEpochRef.current) {
        setPingingPeer((prev) => ({ ...prev, [peer.id]: false }))
      }
    }
  }

  const handleToggleExitNode = async (peer: MeshPeer) => {
    if (togglingMesh) return
    setTogglingMesh(true)
    try {
      const active = isPeerActiveExitNode(peer, mesh, vpnSettings.tailscaleExitNode)
      const nextValue = active ? '' : peer.addrs[0] || peer.name
      await onUpdateVpnSettings({ tailscaleExitNode: nextValue })
    } finally {
      setTogglingMesh(false)
    }
  }

  const handleClearExitNode = async () => {
    if (togglingMesh) return
    setTogglingMesh(true)
    try {
      await onUpdateVpnSettings({ tailscaleExitNode: '' })
    } finally {
      setTogglingMesh(false)
    }
  }

  const badge = STATE_BADGE_STYLE[mesh.state] ?? STATE_BADGE_STYLE.stopped
  const goBytes = stats?.tailscale?.goBytes
  const showLoadedMem =
    vpnSettings.tailscaleEnabled && typeof goBytes === 'number' && goBytes > 0
  const showSyncingMem =
    !showLoadedMem && vpnSettings.tailscaleEnabled && mesh.state !== 'stopped'
  const activeExitPeer = mesh.peers.find((p) =>
    isPeerActiveExitNode(p, mesh, vpnSettings.tailscaleExitNode)
  )

  return (
    <div data-tailscale-panel="" className="flex flex-col gap-4">
      {/* 1. Master Switch, Live State & On-demand Go Memory Card */}
      <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
        <div className="flex flex-col gap-3 min-[560px]:flex-row min-[560px]:items-start min-[560px]:justify-between">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Network className="size-4 shrink-0" style={{ color: accentHex }} />
              <span>{t('tailscale.title')}</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-tailscale-state={mesh.state}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${badge.tone}`}
            >
              <span data-glass-skip="" className={`size-2 rounded-full ${badge.dot}`} />
              <span>{t(`tailscale.state.${mesh.state}` as MessageKey)}</span>
            </span>

            <span
              data-tailscale-memory=""
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--prisme-border)] px-3 py-1 font-mono text-[11px] text-[var(--prisme-ink-muted)] tabular-nums"
            >
              {showLoadedMem
                ? `${t('tailscale.memGo')} · ${formatBytes(goBytes)}`
                : showSyncingMem
                  ? t('tailscale.memLoadedSyncing')
                  : t('tailscale.memUnloaded')}
            </span>

            {vpnSettings.tailscaleEnabled && (
              <GlassPillButton
                size="sm"
                disabled={refreshing || togglingMesh}
                icon={<RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />}
                onClick={() => void handleRefreshStatus()}
              >
                {t('tailscale.refresh')}
              </GlassPillButton>
            )}
          </div>
        </div>

        <div className="bento-subpanel rounded-2xl p-4">
          {glassLive ? (
            <div className="flex w-full items-center justify-between gap-3">
              <span className="text-sm font-medium text-[var(--prisme-ink)]">
                {t('tailscale.enable')}
              </span>
              <span className="shrink-0 [&_label]:sr-only">
                <Switch
                  size="md"
                  color={accentHex}
                  disabled={togglingMesh}
                  checked={vpnSettings.tailscaleEnabled}
                  label={t('tailscale.enable')}
                  onChange={(checked) => void handleToggleTailscaleEnabled(checked)}
                />
              </span>
            </div>
          ) : (
            <GlassToggle
              label={t('tailscale.enable')}
              color={accentHex}
              disabled={togglingMesh}
              checked={vpnSettings.tailscaleEnabled}
              onChange={(checked) => void handleToggleTailscaleEnabled(checked)}
            />
          )}
        </div>

        {bypassDirty && vpnState === 'CONNECTED' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
            <span className="flex min-w-[200px] flex-1 items-center gap-2">
              <AlertCircle className="size-4 shrink-0" />
              <span>{t('tailscale.reconnectHint')}</span>
            </span>
            <GlassPillButton size="sm" tone="warning" onClick={() => void onRestartVpn()}>
              {t('bypass.reconnect')}
            </GlassPillButton>
          </div>
        )}

        {mesh.state === 'failed' && mesh.error && (
          <div className="flex items-start gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <span className="break-words">{mesh.error}</span>
          </div>
        )}

        {!vpnSettings.tailscaleEnabled && (
          <p className="text-xs leading-relaxed text-[var(--prisme-ink-muted)] [word-break:auto-phrase]">
            {t('tailscale.disabledHint')}
          </p>
        )}
      </section>

      {/* 2. Authentication / OAuth (progressive disclosure: only shown when enabled) & Collapsible Advanced Settings */}
      <div
        className={`grid grid-cols-1 gap-4 ${
          vpnSettings.tailscaleEnabled ? 'min-[720px]:grid-cols-2' : ''
        }`}
      >
        {/* Login & Auth Card (hidden when Tailscale is disabled) */}
        {vpnSettings.tailscaleEnabled && (
        <section className="bento-panel flex flex-col gap-3.5 rounded-[26px] p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Shield className="size-4 shrink-0" style={{ color: accentHex }} />
              <span>{t('tailscale.authTitle')}</span>
            </h3>
            {vpnSettings.tailscaleHasAuthKey && (
              <span
                data-tailscale-authkey-badge="saved"
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
              >
                <KeyRound className="size-3" />
                <span>{t('tailscale.authKeySaved')}</span>
              </span>
            )}
          </div>

          {(mesh.state === 'needsLogin' || mesh.login.state !== 'idle') && (
            <div
              data-tailscale-oauth-box=""
              className="bento-subpanel flex flex-col gap-3 rounded-2xl p-3.5"
            >
              {mesh.login.state === 'fetching' && (
                <p className="text-xs text-[var(--prisme-ink-muted)]">
                  {t('tailscale.authWaiting')}
                </p>
              )}

              {mesh.login.state === 'failed' && (
                <p className="text-xs text-rose-700 dark:text-rose-300">
                  {t('tailscale.authFailed')}: {mesh.login.error}
                </p>
              )}

              {mesh.login.state === 'ready' && (
                <>
                  <p className="text-xs text-[var(--prisme-ink)]">{t('tailscale.authReady')}</p>
                  <p className="truncate rounded-xl bg-black/[0.04] px-2.5 py-2 font-mono text-[11px] text-[var(--prisme-ink-muted)] dark:bg-white/[0.06]">
                    {mesh.login.url}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <GlassPillButton
                      size="md"
                      tone="accent"
                      accentHex={accentHex}
                      disabled={busyAuthAction || togglingMesh}
                      icon={<ExternalLink className="size-4" />}
                      onClick={() => {
                        if (mesh.login.state === 'ready') void handleOpenOAuthUrl(mesh.login.url)
                      }}
                    >
                      {t('tailscale.openBrowser')}
                    </GlassPillButton>
                    <GlassPillButton
                      size="md"
                      disabled={busyAuthAction || togglingMesh}
                      onClick={() => void handleNewLoginLink()}
                    >
                      {t('tailscale.newLink')}
                    </GlassPillButton>
                  </div>
                </>
              )}

              {mesh.login.state !== 'ready' && (
                <div>
                  <GlassPillButton
                    size="md"
                    disabled={busyAuthAction || togglingMesh}
                    onClick={() => void handleNewLoginLink()}
                  >
                    {t('tailscale.newLink')}
                  </GlassPillButton>
                </div>
              )}
            </div>
          )}

          {(mesh.state === 'running' || mesh.state === 'needsApproval') && (
            <div className="bento-subpanel flex flex-col gap-3 rounded-2xl p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-[var(--prisme-ink-muted)]">
                    {t('tailscale.tailnet')}
                  </p>
                  <p className="truncate text-sm font-semibold">
                    {mesh.name || 'tailscale'}
                  </p>
                </div>
                <GlassPillButton
                  size="sm"
                  disabled={busyAuthAction || togglingMesh}
                  icon={<LogOut className="size-3.5" />}
                  onClick={() => void handleLogout()}
                >
                  {t('tailscale.logout')}
                </GlassPillButton>
              </div>

              {mesh.own && (
                <div className="flex flex-col gap-1 border-t border-[var(--prisme-border)] pt-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {t('tailscale.thisDevice')}: {mesh.own.name}
                    </span>
                    <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/[0.08]">
                      {mesh.own.os || 'android'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {mesh.own.addrs.map((ip) => (
                      <span
                        key={ip}
                        className="rounded-lg bg-black/[0.04] px-2 py-0.5 font-mono text-[11px] tabular-nums dark:bg-white/[0.07]"
                      >
                        {ip}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Active Exit Node Summary + LAN Allow toggle */}
          <div className="bento-subpanel flex flex-col gap-3 rounded-2xl p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] text-[var(--prisme-ink-muted)]">
                  {t('tailscale.activeExitNode')}
                </p>
                <p className="truncate text-xs font-semibold">
                  {activeExitPeer
                    ? `${activeExitPeer.name} (${activeExitPeer.addrs[0] || activeExitPeer.id})`
                    : vpnSettings.tailscaleExitNode
                      ? vpnSettings.tailscaleExitNode
                      : t('tailscale.noExitNode')}
                </p>
              </div>
              {(activeExitPeer || vpnSettings.tailscaleExitNode) && (
                <GlassPillButton
                  size="sm"
                  disabled={togglingMesh}
                  onClick={() => void handleClearExitNode()}
                >
                  {t('tailscale.clearExitNode')}
                </GlassPillButton>
              )}
            </div>

            <GlassToggle
              label={t('tailscale.exitAllowLan')}
              color={accentHex}
              disabled={togglingMesh}
              checked={vpnSettings.tailscaleExitNodeAllowLan}
              onChange={(checked) =>
                onUpdateVpnSettings({ tailscaleExitNodeAllowLan: checked })
              }
            />
          </div>
        </section>
        )}

        {/* Collapsible Advanced Settings Card */}
        <section className="bento-panel flex flex-col gap-3.5 rounded-[26px] p-5">
          <div className="flex flex-col gap-3 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between">
            <div className="min-w-0">
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                <SlidersHorizontal className="size-4 shrink-0" style={{ color: accentHex }} />
                <span>{t('tailscale.advancedTitle')}</span>
                {isMeshDirty && (
                  <span
                    data-tailscale-dirty=""
                    className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                  >
                    {t('common.unsaved')}
                  </span>
                )}
              </h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--prisme-ink-muted)]">
                {t('tailscale.advancedSub')}
              </p>
            </div>

            <button
              type="button"
              data-tailscale-advanced-toggle=""
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
              className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3.5 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.08]"
            >
              <span>
                {advancedOpen ? t('tailscale.advancedHide') : t('tailscale.advancedShow')}
              </span>
              {advancedOpen ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
          </div>

          {advancedOpen && (
            <div data-tailscale-advanced-body="" className="flex flex-col gap-4 border-t border-[var(--prisme-border)] pt-3.5">
              {/* Write-only Auth Key */}
              <div className="bento-subpanel flex flex-col gap-2.5 rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="ts-auth-key-input" className="text-xs font-semibold">
                    {t('tailscale.authKeyLabel')}
                  </label>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      vpnSettings.tailscaleHasAuthKey
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]'
                    }`}
                  >
                    {vpnSettings.tailscaleHasAuthKey
                      ? t('tailscale.authKeySaved')
                      : t('tailscale.authKeyUnset')}
                  </span>
                </div>

                <GlassField
                  id="ts-auth-key-input"
                  type="password"
                  autoComplete="off"
                  size="md"
                  className="w-full"
                  placeholder={t('tailscale.authKeyPlaceholder')}
                  value={draftAuthKey}
                  onValueChange={setDraftAuthKey}
                />

                <div className="flex flex-wrap gap-2">
                  <GlassPillButton
                    size="sm"
                    disabled={savingAuthKey || !draftAuthKey.trim()}
                    onClick={() => void handleSaveAuthKey(draftAuthKey)}
                  >
                    {t('tailscale.authKeySave')}
                  </GlassPillButton>
                  {vpnSettings.tailscaleHasAuthKey && (
                    <GlassPillButton
                      size="sm"
                      disabled={savingAuthKey}
                      icon={<Trash2 className="size-3.5" />}
                      onClick={() => void handleSaveAuthKey('')}
                    >
                      {t('tailscale.authKeyClear')}
                    </GlassPillButton>
                  )}
                </div>
              </div>

              {/* Hostname & Custom Headscale Control URL */}
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="ts-hostname-input" className="text-xs font-medium">
                    {t('tailscale.hostnameLabel')}
                  </label>
                  <GlassField
                    id="ts-hostname-input"
                    size="md"
                    className="w-full"
                    placeholder={t('tailscale.hostnamePlaceholder')}
                    value={draftHostname}
                    onValueChange={setDraftHostname}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="ts-control-url-input" className="text-xs font-medium">
                    {t('tailscale.controlUrlLabel')}
                  </label>
                  <GlassField
                    id="ts-control-url-input"
                    size="md"
                    className="w-full"
                    placeholder={t('tailscale.controlUrlPlaceholder')}
                    value={draftControlUrl}
                    onValueChange={setDraftControlUrl}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <GlassPillButton
                    size="sm"
                    tone={isMeshDirty ? 'accent' : 'default'}
                    accentHex={accentHex}
                    disabled={togglingMesh || savingAuthKey}
                    onClick={() => void handleSaveMeshTextConfig()}
                  >
                    {t('tailscale.saveConfig')}
                  </GlassPillButton>
                  {isMeshDirty && (
                    <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      {t('common.unsaved')}
                    </span>
                  )}
                </div>
              </div>

              {/* Dialer Proxy (excluding TAILSCALE) */}
              <GlassPopoverSelect
                label={t('tailscale.dialerProxyLabel')}
                className="w-full"
                glassLive={glassLive}
                value={vpnSettings.tailscaleDialerProxy}
                onValueChange={(v) => {
                  const nextVal = v ?? ''
                  if (nextVal.toUpperCase() === 'TAILSCALE') return
                  onUpdateVpnSettings({ tailscaleDialerProxy: nextVal })
                }}
                options={dialerOptions}
              />

              {/* Accept Routes & Ephemeral */}
              <div className="flex flex-col gap-3.5 border-t border-[var(--prisme-border)] pt-3">
                <GlassToggle
                  label={t('tailscale.acceptRoutes')}
                  color={accentHex}
                  disabled={togglingMesh}
                  checked={vpnSettings.tailscaleAcceptRoutes}
                  onChange={(checked) => onUpdateVpnSettings({ tailscaleAcceptRoutes: checked })}
                />
                <GlassToggle
                  label={t('tailscale.ephemeral')}
                  color={accentHex}
                  disabled={togglingMesh}
                  checked={vpnSettings.tailscaleEphemeral}
                  onChange={(checked) => onUpdateVpnSettings({ tailscaleEphemeral: checked })}
                />
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 3. Tailnet Peers Grid (1-tap Ping + Exit Node Toggle) */}
      {vpnSettings.tailscaleEnabled && (
        <section className="bento-panel flex flex-col gap-4 rounded-[26px] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Server className="size-4 shrink-0" style={{ color: accentHex }} />
              <span>
                {t('tailscale.peersTitle')} ({mesh.peers.length})
              </span>
            </h3>
            {mesh.peers.length > 0 && (
              <span className="text-xs text-[var(--prisme-ink-muted)] tabular-nums">
                {mesh.peers.filter((p) => p.online).length} / {mesh.peers.length}{' '}
                {t('tailscale.peerOnline')}
              </span>
            )}
          </div>

          {mesh.peers.length === 0 ? (
            <div className="bento-subpanel rounded-2xl p-6 text-center text-xs text-[var(--prisme-ink-muted)]">
              {t('tailscale.peersEmpty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 min-[720px]:grid-cols-2">
              {mesh.peers.map((peer) => {
                const ping = pingResults[peer.id]
                const isPinging = Boolean(pingingPeer[peer.id])
                const isExit = isPeerActiveExitNode(peer, mesh, vpnSettings.tailscaleExitNode)
                const latencyMs =
                  ping && !ping.error ? (ping.latencyUs / 1000).toFixed(1) : null
                const pathLabel =
                  ping?.path === 'direct'
                    ? t('tailscale.pathDirect')
                    : ping?.path === 'peer'
                      ? t('tailscale.pathPeer')
                      : t('tailscale.pathRelay')

                return (
                  <div
                    key={peer.id}
                    data-tailscale-peer={peer.id}
                    className="bento-subpanel flex flex-col justify-between gap-3 rounded-2xl p-4"
                    style={
                      isExit
                        ? {
                            borderColor: accentHex,
                            boxShadow: `0 0 0 1px color-mix(in srgb, ${accentHex} 45%, transparent)`,
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-block size-2 shrink-0 rounded-full ${
                              peer.online ? 'bg-emerald-500' : 'bg-neutral-400'
                            }`}
                          />
                          <p className="truncate text-sm font-semibold">{peer.name}</p>
                          {peer.os && (
                            <span className="shrink-0 rounded-md bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-white/[0.08]">
                              {peer.os}
                            </span>
                          )}
                        </div>
                        {peer.dnsName && (
                          <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--prisme-ink-muted)]">
                            {peer.dnsName.replace(/\.$/, '')}
                          </p>
                        )}
                      </div>

                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          peer.online
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-black/[0.05] text-[var(--prisme-ink-muted)] dark:bg-white/[0.08]'
                        }`}
                      >
                        {peer.online ? t('tailscale.peerOnline') : t('tailscale.peerOffline')}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {peer.addrs.map((ip) => (
                        <span
                          key={ip}
                          className="rounded-lg bg-black/[0.04] px-2 py-0.5 font-mono text-[11px] tabular-nums dark:bg-white/[0.07]"
                        >
                          {ip}
                        </span>
                      ))}
                      {peer.routes.map((cidr) => (
                        <span
                          key={cidr}
                          className="rounded-lg px-2 py-0.5 font-mono text-[10px]"
                          style={{
                            backgroundColor: 'var(--prisme-accent-soft)',
                            color: accentHex,
                          }}
                        >
                          {cidr}
                        </span>
                      ))}
                    </div>

                    {ping && (
                      <div
                        data-tailscale-ping-result={peer.id}
                        className="flex flex-wrap items-center gap-1.5 rounded-xl bg-black/[0.04] px-2.5 py-1.5 font-mono text-[11px] dark:bg-white/[0.06]"
                      >
                        {ping.error ? (
                          <span className="text-rose-600 dark:text-rose-300">{ping.error}</span>
                        ) : (
                          <>
                            <Wifi className="size-3 shrink-0" style={{ color: accentHex }} />
                            <span className="font-semibold tabular-nums">{latencyMs} ms</span>
                            <span className="text-[var(--prisme-ink-muted)]">· {pathLabel}</span>
                            {ping.via && (
                              <span className="truncate text-[var(--prisme-ink-subtle)]">
                                ({ping.via})
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--prisme-border)] pt-2.5">
                      <span className="font-mono text-[10px] tabular-nums text-[var(--prisme-ink-muted)]">
                        ↓ {formatBytes(peer.rx)} · ↑ {formatBytes(peer.tx)}
                      </span>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-tailscale-ping={peer.id}
                          disabled={isPinging || peer.addrs.length === 0}
                          onClick={() => void handlePingPeer(peer)}
                          className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--prisme-border-strong)] px-3 text-xs font-medium text-[var(--prisme-ink)] transition-colors hover:bg-black/[0.04] disabled:opacity-45 dark:hover:bg-white/[0.08]"
                        >
                          {isPinging ? (
                            <Activity className="size-3.5 animate-pulse" />
                          ) : (
                            <Radar className="size-3.5" style={{ color: accentHex }} />
                          )}
                          <span>{isPinging ? t('tailscale.pinging') : t('tailscale.ping')}</span>
                        </button>

                        {(peer.exitOption || isExit) && (
                          <button
                            type="button"
                            data-tailscale-exit={peer.id}
                            aria-pressed={isExit}
                            disabled={togglingMesh}
                            onClick={() => void handleToggleExitNode(peer)}
                            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-[transform,color,background-color,border-color] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
                            style={
                              isExit
                                ? {
                                    borderColor: accentHex,
                                    backgroundColor: 'var(--prisme-accent-soft)',
                                    color: 'var(--prisme-accent-ink)',
                                  }
                                : {
                                    borderColor: 'var(--prisme-border-strong)',
                                    color: 'var(--prisme-ink)',
                                  }
                            }
                          >
                            {isExit && <CheckCircle2 className="size-3.5" />}
                            <span>
                              {isExit
                                ? t('tailscale.exitNodeActive')
                                : t('tailscale.useExitNode')}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* Custom Headscale OAuth Host Confirmation Dialog */}
      <GlassDialog
        open={pendingCustomOAuth !== null}
        onOpenChange={(open) => {
          if (!open) setPendingCustomOAuth(null)
        }}
      >
        <GlassDialogContent optics={MODAL_OPTICS}>
          <GlassDialogTitle>{t('tailscale.oauthConfirmTitle')}</GlassDialogTitle>
          <GlassDialogDescription>
            {t('tailscale.oauthConfirmDesc')}
          </GlassDialogDescription>
          {pendingCustomOAuth && (
            <div className="my-3 rounded-xl border border-[var(--prisme-border)] bg-black/[0.04] px-3 py-2 font-mono text-xs break-all dark:bg-white/[0.06]">
              https://{pendingCustomOAuth.host}
            </div>
          )}
          <GlassDialogFooter>
            <GlassDialogClose>{t('profiles.cancel')}</GlassDialogClose>
            <GlassDialogClose variant="solid" onClick={handleConfirmCustomOAuth}>
              {t('tailscale.oauthConfirmProceed')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  )
}
