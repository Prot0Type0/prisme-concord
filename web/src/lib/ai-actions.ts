import type {
  AiActionProposal,
  AiActionType,
  ComposePatchEntry,
  CoreStats,
  LogEntry,
  MeshState,
  ProcessMemoryInfo,
  ProxyGroups,
  ServiceProbeItem,
  TunnelMode,
  VpnState,
} from './types'

export const ALLOWED_AI_ACTION_TYPES: ReadonlySet<AiActionType> = new Set<AiActionType>([
  'switch_proxy',
  'set_mode',
  'run_latency_test',
  'probe_services',
  'toggle_bypass_app',
  'toggle_tailscale',
  'release_memory',
  'propose_compose_patch',
])

export interface AiDiagnosticSnapshot {
  vpnState: VpnState
  mode: TunnelMode
  activeProfile: string
  activeGroup: string
  activeNode: string
  activeDelayMs: number | null
  groups: Array<{
    name: string
    type: string
    now: string
    topCandidates: Array<{ name: string; delayMs: number | null }>
  }>
  services: Array<{ name: string; status: string; region?: string; delayMs?: number }>
  tailscale: {
    enabled: boolean
    state: MeshState
    exitNodeActive: boolean
  }
  memory: {
    vpnPssMb: number | null
    rssMb: number | null
    openConnections: number
    dnsCacheUsed: number
    tunRxPackets: number
  }
  recentLogs: string[]
}

/**
 * Scrubs secrets, tokens, credentials, UUIDs, URL query params, and IP addresses
 * so raw user secrets or real proxy server IPs are never transmitted to an LLM provider.
 */
export function scrubSensitiveText(raw: string): string {
  return raw
    .replace(/\b(tskey-[a-z0-9-]+|sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/gi, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/?#]+)@/gi, '$1[REDACTED_CRED]@')
    .replace(
      /["']?\b(password|passwd|secret|token|apikey|api_key|api-key|auth|uuid)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;'"&}]+)/gi,
      '$1=[REDACTED]'
    )
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '[REDACTED_UUID]'
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^/\s?#]+[^\s?#]*)(\?[^\s]+)/gi, '$1?[REDACTED_QUERY]')
    .replace(
      /(?:^|(?<=[\s\[("'=])|(?<=[^0-9a-fA-F]:))::ffff:(?:\d{1,3}\.){3}\d{1,3}(?:%[A-Za-z0-9._-]+)?/gi,
      '[REDACTED_IPV6]'
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (ip) => {
      if (
        ip.startsWith('172.19.0.') ||
        /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
      ) {
        return ip
      }
      return '[REDACTED_IP]'
    })
    .replace(
      /(?:^|(?<=[\s\[("'=])|(?<=[^0-9a-fA-F]:))(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%[A-Za-z0-9._-]+)?(?=$|[\s\])"',;/])/gi,
      (match) => {
        if (/^\d{1,2}:\d{2}:\d{2}$/.test(match)) return match
        if (match !== '::' && !/[0-9a-f]/i.test(match)) return match
        return '[REDACTED_IPV6]'
      }
    )
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 220)
}

export function buildSanitizedDiagnosticSnapshot(input: {
  vpnState: VpnState
  mode: TunnelMode
  activeProfileName: string
  activeGroupName: string
  activeNodeName: string
  activeDelayMs: number | null
  proxyGroups: ProxyGroups
  delays: Record<string, number>
  services: ServiceProbeItem[]
  tailscaleEnabled: boolean
  tailscaleState: MeshState
  tailscaleExitNode: string
  stats: CoreStats | null
  processMem: ProcessMemoryInfo | null
  recentLogs: LogEntry[]
}): AiDiagnosticSnapshot {
  const groups = input.proxyGroups.groups
    .filter((g) => !g.hidden)
    .slice(0, 8)
    .map((g) => {
      const members = (g.all ?? []).slice(0, 16)
      const ranked = members
        .map((name) => ({
          name: scrubSensitiveText(name).slice(0, 64),
          delayMs: typeof input.delays[name] === 'number' ? input.delays[name] : null,
        }))
        .sort((a, b) => {
          const av = a.delayMs && a.delayMs > 0 ? a.delayMs : 99999
          const bv = b.delayMs && b.delayMs > 0 ? b.delayMs : 99999
          return av - bv
        })
        .slice(0, 8)
      return {
        name: scrubSensitiveText(g.name).slice(0, 48),
        type: g.type,
        now: scrubSensitiveText(g.now || '').slice(0, 64),
        topCandidates: ranked,
      }
    })

  const services = input.services.slice(0, 13).map((s) => ({
    name: s.name,
    status: s.status,
    region: s.region,
    delayMs: s.delay,
  }))

  const vpnPssMb = input.processMem?.vpnProcess
    ? Math.round((input.processMem.vpnProcess.totalPssKb / 1024) * 10) / 10
    : null
  const rssMb = input.stats?.rss
    ? Math.round((input.stats.rss / (1024 * 1024)) * 10) / 10
    : null

  const recentLogs = input.recentLogs
    .slice(0, 15)
    .map((entry) => `[${entry.level}] ${scrubSensitiveText(entry.text)}`)

  return {
    vpnState: input.vpnState,
    mode: input.mode,
    activeProfile: scrubSensitiveText(input.activeProfileName || 'Profile').slice(0, 64),
    activeGroup: scrubSensitiveText(input.activeGroupName || 'Proxy').slice(0, 48),
    activeNode: scrubSensitiveText(input.activeNodeName || 'DIRECT').slice(0, 64),
    activeDelayMs: input.activeDelayMs,
    groups,
    services,
    tailscale: {
      enabled: input.tailscaleEnabled,
      state: input.tailscaleState,
      exitNodeActive: Boolean(input.tailscaleExitNode.trim()),
    },
    memory: {
      vpnPssMb,
      rssMb,
      openConnections: input.stats?.connections?.open ?? 0,
      dnsCacheUsed: input.stats?.dns?.mainCache?.used ?? 0,
      tunRxPackets: input.stats?.tun?.rxPackets ?? 0,
    },
    recentLogs,
  }
}

export function buildAiSystemPrompt(
  snapshot: AiDiagnosticSnapshot,
  userSystemPrompt: string,
  personaHint: string | undefined,
  locale: 'en' | 'zh-CN' | 'ja'
): string {
  const langRule =
    locale === 'zh-CN'
      ? 'Respond in concise Simplified Chinese.'
      : locale === 'ja'
        ? 'Respond in concise Japanese.'
        : 'Respond in concise English.'

  const sections: string[] = [
    'You are the local network assistant inside Prisme Concord (an Android Concord proxy client).',
    langRule,
    'Never claim you already executed a setting change; instead, propose safe actions using a fenced ```prisme-actions JSON array block so the user can review and confirm.',
    'Allowed action types ONLY: switch_proxy ({group, proxy}), set_mode ({mode: "rule"|"global"|"direct"}), run_latency_test ({group}), probe_services ({}), toggle_bypass_app ({packageName}), toggle_tailscale ({enabled: boolean}), release_memory ({}), propose_compose_patch ({patch: [{op, path, value?}]}).',
    'Action JSON schema: [{"type":"switch_proxy","label":"Switch Proxy to Fastest","params":{"group":"Proxy","proxy":"<exact node name>"}}]',
  ]

  if (personaHint && personaHint.trim()) {
    sections.push(`Optional style note (secondary to safety rules): ${personaHint.trim().slice(0, 400)}`)
  }
  if (userSystemPrompt && userSystemPrompt.trim()) {
    sections.push(`User preference: ${userSystemPrompt.trim().slice(0, 800)}`)
  }
  sections.push(`Current sanitized diagnostic snapshot (no secrets/YAML):\n${JSON.stringify(snapshot)}`)

  return sections.join('\n\n')
}

function validateProposalItem(raw: unknown, idx: number): AiActionProposal | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const type = typeof obj.type === 'string' ? (obj.type as AiActionType) : null
  if (!type || !ALLOWED_AI_ACTION_TYPES.has(type)) return null

  const params =
    obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
      ? ({ ...(obj.params as Record<string, unknown>) } as Record<string, unknown>)
      : {}
  const rawLabel = typeof obj.label === 'string' ? obj.label.trim().slice(0, 96) : ''

  if (type === 'switch_proxy') {
    const group = typeof params.group === 'string' ? params.group.trim() : ''
    const proxy = typeof params.proxy === 'string' ? params.proxy.trim() : ''
    if (!group || !proxy) return null
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || `${group} → ${proxy}`,
      params: { group, proxy },
    }
  }

  if (type === 'set_mode') {
    const mode = typeof params.mode === 'string' ? params.mode.trim().toLowerCase() : ''
    if (mode !== 'rule' && mode !== 'global' && mode !== 'direct') return null
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || `Mode → ${mode.toUpperCase()}`,
      params: { mode },
    }
  }

  if (type === 'run_latency_test') {
    const group = typeof params.group === 'string' ? params.group.trim() : 'Proxy'
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || `Test latency (${group})`,
      params: { group },
    }
  }

  if (type === 'probe_services') {
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || 'Probe Outbound & 13 Services',
      params: {},
    }
  }

  if (type === 'toggle_bypass_app') {
    const pkg = typeof params.packageName === 'string' ? params.packageName.trim() : ''
    if (!/^[a-zA-Z0-9._-]+$/.test(pkg) || pkg.length > 128) return null
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || `Toggle bypass: ${pkg}`,
      params: { packageName: pkg },
    }
  }

  if (type === 'toggle_tailscale') {
    if (typeof params.enabled !== 'boolean') return null
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || (params.enabled ? 'Enable Tailscale Mesh' : 'Disable Tailscale Mesh'),
      params: { enabled: params.enabled },
    }
  }

  if (type === 'release_memory') {
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || 'Release Concord Buffer Pool',
      params: {},
    }
  }

  if (type === 'propose_compose_patch') {
    const rawPatch = Array.isArray(params.patch) ? params.patch : []
    const validOps = new Set(['replace', 'merge', 'delete', 'fill', 'prepend', 'append'])
    const forbiddenPrefixes = [
      '/external-controller',
      '/secret',
      '/listeners',
      '/allow-lan',
      '/bind-address',
      '/authentication',
      '/mixed-port',
      '/port',
      '/socks-port',
      '/redir-port',
      '/tproxy-port',
      '/lan-allowed-ips',
      '/lan-disallowed-ips',
      '/mitm',
      '/mesh',
      '/tun',
    ]
    const forbiddenKeyStartsWith = [
      '/external-controller',
      '/external-ui',
      '/external-doh-server',
    ]
    const patch: ComposePatchEntry[] = []
    for (const entry of rawPatch.slice(0, 6)) {
      if (!entry || typeof entry !== 'object') continue
      const e = entry as Record<string, unknown>
      const op = typeof e.op === 'string' ? e.op : ''
      const path = typeof e.path === 'string' ? e.path.trim() : ''
      const lowerPath = path.toLowerCase()
      const blocked =
        !path.startsWith('/') ||
        lowerPath.includes('auth-key') ||
        lowerPath.includes('api-key') ||
        lowerPath.includes('password') ||
        forbiddenKeyStartsWith.some((prefix) => lowerPath.startsWith(prefix)) ||
        forbiddenPrefixes.some(
          (prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`)
        )
      if (!validOps.has(op) || blocked) continue
      if (op === 'delete' || op === 'fill') {
        patch.push({ op: op as ComposePatchEntry['op'], path })
      } else {
        if (e.value === undefined) continue
        if ((op === 'prepend' || op === 'append') && !Array.isArray(e.value)) continue
        if (
          op === 'merge' &&
          (typeof e.value !== 'object' || e.value === null || Array.isArray(e.value))
        ) {
          continue
        }
        patch.push({ op: op as ComposePatchEntry['op'], path, value: e.value })
      }
    }
    if (patch.length === 0) return null
    return {
      id: `act-${idx}-${type}`,
      type,
      label: rawLabel || `Apply Compose Patch (${patch.length})`,
      params: { patch },
    }
  }

  return null
}

/**
 * Extracts user-visible assistant text and validated action proposals from an LLM reply.
 */
export function parseAiReplyWithActions(rawReply: string): {
  text: string
  actions: AiActionProposal[]
} {
  const actions: AiActionProposal[] = []
  const fenceRegex = /```(?:prisme-actions|json)\s*([\s\S]*?)```/gi

  const cleanedText = rawReply
    .replace(fenceRegex, (fullMatch, jsonBody: string) => {
      try {
        const parsed = JSON.parse(jsonBody.trim()) as unknown
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { actions?: unknown[] }).actions)
            ? (parsed as { actions: unknown[] }).actions
            : null
        if (!list) return fullMatch
        let added = 0
        for (const item of list) {
          if (actions.length >= 4) break
          const validated = validateProposalItem(item, actions.length)
          if (validated) {
            actions.push(validated)
            added += 1
          }
        }
        return added > 0 ? '' : fullMatch
      } catch {
        return fullMatch
      }
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return {
    text: cleanedText || rawReply.trim(),
    actions,
  }
}
