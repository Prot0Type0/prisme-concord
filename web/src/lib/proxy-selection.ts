import type { GroupInfo, OutboundIpResult, ProxyGroups, TunnelMode } from './types'

export interface PrimaryProxyResolution {
  /** Authoritative top-level group for the current tunnel mode (respecting `order` and `!hidden`). */
  primaryGroup: GroupInfo | null
  /** Deepest `Selector` group along the active resolution chain (safe target for `proxy.select`). */
  selectableGroup: GroupInfo | null
  selectableGroupName: string
  /** Resolved leaf node (or active group fallback) displayed in the Overview top-left node pill. */
  displayNodeName: string
  /** Target passed to `probe.outboundIp` / `probe.services` (`''` routes via active rules when no group is loaded). */
  probeTarget: string
  /** Resolution path from top-level group to leaf node (cycle-guarded). */
  chain: string[]
}

export interface ParsedOutboundIpSummary {
  ip: string
  cc: string
  org: string
  delayMs: number | null
  meta: string
  error: string | null
}

export function getOrderedProxyGroups(proxyGroups: ProxyGroups): GroupInfo[] {
  const byName = new Map<string, GroupInfo>()
  for (const g of proxyGroups.groups) {
    byName.set(g.name, g)
  }
  const ordered: GroupInfo[] = []
  const seen = new Set<string>()
  for (const name of proxyGroups.order) {
    const g = byName.get(name)
    if (g && !seen.has(g.name)) {
      seen.add(g.name)
      ordered.push(g)
    }
  }
  for (const g of proxyGroups.groups) {
    if (!seen.has(g.name)) {
      seen.add(g.name)
      ordered.push(g)
    }
  }
  return ordered
}

export function hasProxyMembers(group: GroupInfo): boolean {
  return Array.isArray(group.all) && group.all.some((m) => m !== 'DIRECT' && m !== 'REJECT')
}

function pickPrimaryGroup(ordered: GroupInfo[], mode: TunnelMode): GroupInfo | null {
  if (ordered.length === 0) return null

  if (mode === 'global') {
    const globalGroup = ordered.find((g) => g.name === 'GLOBAL')
    if (globalGroup) return globalGroup
  }

  const visible = ordered.filter((g) => !g.hidden)
  const pool = visible.length > 0 ? visible : ordered
  const nonGlobal = pool.filter((g) => g.name !== 'GLOBAL')

  if (nonGlobal.length > 0) {
    // Prefer the first visible non-GLOBAL Selector carrying real proxy members (preserves YAML order).
    const usefulSelector = nonGlobal.find((g) => g.type === 'Selector' && hasProxyMembers(g))
    if (usefulSelector) return usefulSelector
    const usefulAny = nonGlobal.find((g) => hasProxyMembers(g))
    if (usefulAny) return usefulAny
    return nonGlobal[0]
  }

  return pool[0] ?? null
}

/**
 * Shared default policy-group selector for both Overview and ProxiesView (respecting
 * `proxyGroups.order`, `!hidden`, `mode`, and `hasProxyMembers`).
 */
export function pickDefaultProxyGroup(proxyGroups: ProxyGroups, mode: TunnelMode): GroupInfo | null {
  return pickPrimaryGroup(getOrderedProxyGroups(proxyGroups), mode)
}

function isKnownGroupTarget(
  group: GroupInfo,
  candidate: string,
  groupMap: Map<string, GroupInfo>,
  nodeSet: Set<string>
): boolean {
  if (!candidate) return false
  if (Array.isArray(group.all) && group.all.length > 0) {
    return group.all.includes(candidate)
  }
  return (
    groupMap.has(candidate) ||
    nodeSet.has(candidate) ||
    candidate === 'DIRECT' ||
    candidate === 'REJECT'
  )
}

/**
 * Reverse-walks a resolved proxy chain (leaf -> intermediate groups -> root group) and returns
 * the first available numeric delay entry, supporting 3+ level nested groups.
 */
export function resolveActiveDelayMs(
  chain: ReadonlyArray<string>,
  delays: Readonly<Record<string, number>>
): number | null {
  for (let i = chain.length - 1; i >= 0; i--) {
    const name = chain[i]
    if (!name) continue
    const ms = delays[name]
    if (typeof ms === 'number' && Number.isFinite(ms)) {
      return ms
    }
  }
  return null
}

/**
 * Resolves the active primary proxy group, editable `Selector` group, and final leaf node name
 * using `proxyGroups.order`, `hidden` flags, tunnel `mode`, and recursive nested group chasing.
 */
export function resolvePrimaryProxyView(
  proxyGroups: ProxyGroups,
  mode: TunnelMode,
  selections: Record<string, string> = {}
): PrimaryProxyResolution {
  const ordered = getOrderedProxyGroups(proxyGroups)
  const groupMap = new Map<string, GroupInfo>(ordered.map((g) => [g.name, g]))
  const nodeSet = new Set<string>(proxyGroups.nodes.map((n) => n.name))

  const primaryGroup = pickPrimaryGroup(ordered, mode)

  if (mode === 'direct') {
    return {
      primaryGroup,
      selectableGroup: null,
      selectableGroupName: '',
      displayNodeName: 'DIRECT',
      probeTarget: 'DIRECT',
      chain: ['DIRECT'],
    }
  }

  if (!primaryGroup) {
    const fallbackName = selections.Proxy || selections.GLOBAL || 'DIRECT'
    return {
      primaryGroup: null,
      selectableGroup: null,
      selectableGroupName: '',
      displayNodeName: fallbackName,
      // Empty string instructs Concord `probe.*` to route via active rules instead of failing on missing "Proxy".
      probeTarget: '',
      chain: fallbackName ? [fallbackName] : [],
    }
  }

  const chain: string[] = [primaryGroup.name]
  const visited = new Set<string>([primaryGroup.name])
  let cursorGroup: GroupInfo | null = primaryGroup
  let deepestSelector: GroupInfo | null = primaryGroup.type === 'Selector' ? primaryGroup : null
  let resolvedLeaf = ''
  let cycled = false

  while (cursorGroup) {
    const rawNow = cursorGroup.now?.trim() || ''
    const validNow = isKnownGroupTarget(cursorGroup, rawNow, groupMap, nodeSet) ? rawNow : ''

    const rawSelection = selections[cursorGroup.name]?.trim() || ''
    const validSelection = isKnownGroupTarget(cursorGroup, rawSelection, groupMap, nodeSet)
      ? rawSelection
      : ''

    const hasMembers = Array.isArray(cursorGroup.all) && cursorGroup.all.length > 0
    const rawEmptyFallback = !hasMembers ? cursorGroup.emptyFallback?.trim() || '' : ''
    const validEmptyFallback =
      rawEmptyFallback &&
      (groupMap.has(rawEmptyFallback) ||
        nodeSet.has(rawEmptyFallback) ||
        rawEmptyFallback === 'DIRECT' ||
        rawEmptyFallback === 'REJECT')
        ? rawEmptyFallback
        : ''

    const nextName = validNow || validSelection || validEmptyFallback
    if (!nextName) {
      resolvedLeaf = cursorGroup.name
      break
    }
    chain.push(nextName)
    if (visited.has(nextName)) {
      cycled = true
      resolvedLeaf = nextName
      break
    }
    visited.add(nextName)

    const nestedGroup = groupMap.get(nextName)
    if (nestedGroup) {
      if (nestedGroup.type === 'Selector') {
        deepestSelector = nestedGroup
      }
      cursorGroup = nestedGroup
      continue
    }

    resolvedLeaf = nextName
    break
  }

  const primaryValidNow =
    primaryGroup.now?.trim() &&
    isKnownGroupTarget(primaryGroup, primaryGroup.now.trim(), groupMap, nodeSet)
      ? primaryGroup.now.trim()
      : ''
  const displayNodeName = resolvedLeaf || primaryValidNow || primaryGroup.name || 'DIRECT'
  const knownTarget = cycled
    ? ''
    : displayNodeName === 'DIRECT' ||
        nodeSet.has(displayNodeName) ||
        groupMap.has(displayNodeName)
      ? displayNodeName
      : groupMap.has(primaryGroup.name)
        ? primaryGroup.name
        : ''

  return {
    primaryGroup,
    selectableGroup: deepestSelector,
    selectableGroupName: deepestSelector?.name ?? '',
    displayNodeName,
    probeTarget: knownTarget === 'REJECT' ? '' : knownTarget,
    chain,
  }
}

function extractString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseCloudflareTrace(body: string): { ip: string; cc: string; org: string } | null {
  const lines = body.split(/\r?\n/)
  const kv = new Map<string, string>()
  for (const line of lines) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (k && v) kv.set(k, v)
  }
  const ip = kv.get('ip')
  if (!ip) return null
  const cc = kv.get('loc') ?? ''
  const warp = kv.get('warp')
  const org = warp && warp !== 'off' ? `Cloudflare (${warp})` : ''
  return { ip, cc, org }
}

const IP_LITERAL_REGEX =
  /(?:^|(?<=[\s\[("'=:,]))(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:))(?=$|[\s\])"',;/])/

/**
 * Parses outbound IP probe responses from JSON endpoints (`api.ip.sb`, `ipwho.is`, `ipapi.co`,
 * `ipinfo.io`, `api.myip.la`) as well as key=value `1.1.1.1/cdn-cgi/trace` and plain-text fallbacks.
 */
export function parseOutboundIpSummary(
  result: OutboundIpResult | null
): ParsedOutboundIpSummary | null {
  if (!result) return null
  const delayMs = typeof result.delay === 'number' && result.delay > 0 ? result.delay : null

  if (result.error) {
    return {
      ip: result.error,
      cc: '',
      org: '',
      delayMs,
      meta: delayMs ? `${delayMs}ms` : '',
      error: result.error,
    }
  }

  const body = (result.body || '').trim()
  if (!body) {
    return {
      ip: '—',
      cc: '',
      org: '',
      delayMs,
      meta: delayMs ? `${delayMs}ms` : '',
      error: null,
    }
  }

  if (body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>
      const jsonError =
        parsed.success === false ||
        parsed.error === true ||
        typeof parsed.error === 'string' ||
        (parsed.error !== null && typeof parsed.error === 'object')
      if (jsonError) {
        const errObj =
          parsed.error && typeof parsed.error === 'object'
            ? (parsed.error as Record<string, unknown>)
            : null
        const errMsg =
          extractString(parsed.message) ||
          extractString(parsed.reason) ||
          (typeof parsed.error === 'string' ? parsed.error.trim() : '') ||
          extractString(errObj?.message) ||
          extractString(errObj?.title) ||
          'Outbound IP lookup failed'
        return {
          ip: errMsg,
          cc: '',
          org: '',
          delayMs,
          meta: delayMs ? `${delayMs}ms` : '',
          error: errMsg,
        }
      }

      const connection =
        parsed.connection && typeof parsed.connection === 'object'
          ? (parsed.connection as Record<string, unknown>)
          : null
      const location =
        parsed.location && typeof parsed.location === 'object'
          ? (parsed.location as Record<string, unknown>)
          : null

      const ip =
        extractString(parsed.ip) ||
        extractString(parsed.query) ||
        extractString(parsed.address) ||
        '—'
      const cc =
        extractString(parsed.country_code) ||
        extractString(location?.country_code) ||
        extractString(parsed.countryCode) ||
        extractString(parsed.country) ||
        ''
      const org =
        extractString(parsed.organization) ||
        extractString(parsed.asn_organization) ||
        extractString(parsed.org) ||
        extractString(connection?.org) ||
        extractString(connection?.isp) ||
        extractString(parsed.isp) ||
        (typeof parsed.asn === 'number' || typeof parsed.asn === 'string'
          ? String(parsed.asn)
          : '')

      return {
        ip,
        cc,
        org,
        delayMs,
        meta: [cc, org, delayMs ? `${delayMs}ms` : ''].filter(Boolean).join(' · '),
        error: null,
      }
    } catch {
      // Fall through to trace / plain text parsing
    }
  }

  const trace = parseCloudflareTrace(body)
  if (trace) {
    return {
      ip: trace.ip,
      cc: trace.cc,
      org: trace.org,
      delayMs,
      meta: [trace.cc, trace.org, delayMs ? `${delayMs}ms` : ''].filter(Boolean).join(' · '),
      error: null,
    }
  }

  const match = body.match(IP_LITERAL_REGEX)
  return {
    ip: match ? match[0] : body.slice(0, 64),
    cc: '',
    org: '',
    delayMs,
    meta: delayMs ? `${delayMs}ms` : '',
    error: null,
  }
}
