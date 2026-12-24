import { describe, expect, it, vi } from 'vitest'
import {
  buildSanitizedDiagnosticSnapshot,
  validateProposalItem,
  type AiDiagnosticSnapshot,
} from '../ai-actions'
import {
  buildLocalGreeting,
  getAdaptiveQuickPrompts,
  isLocalSlashCommand,
  isLoopbackAiBaseUrl,
  resolveCompanionEngineMode,
  runLocalCompanionTurn,
  type LocalCompanionContext,
} from '../local-companion'
import type { AiActionProposal } from '../types'

function makeSnapshot(overrides: Partial<AiDiagnosticSnapshot> = {}): AiDiagnosticSnapshot {
  const base = buildSanitizedDiagnosticSnapshot({
    vpnState: 'CONNECTED',
    mode: 'rule',
    activeProfileName: 'Tokyo Mesh',
    activeGroupName: 'Proxy',
    activeNodeName: 'JP-Tokyo-01',
    activeDelayMs: 58,
    proxyGroups: {
      order: ['Proxy'],
      groups: [
        {
          name: 'Proxy',
          type: 'Selector',
          now: 'JP-Tokyo-01',
          all: [
            'JP-Tokyo-01',
            'HK-Central-02',
            'SG-Marina-03',
            'US-West-04',
            'TW-Taipei-05',
            'DE-Frank-06',
            'DIRECT',
          ],
          testUrl: 'https://www.gstatic.com/generate_204',
          hidden: false,
          icon: '',
          emptyFallback: 'DIRECT',
        },
      ],
      nodes: [],
    },
    delays: {
      'JP-Tokyo-01': 58,
      'HK-Central-02': 24,
      'SG-Marina-03': 72,
      'US-West-04': 165,
      'TW-Taipei-05': 41,
      'DE-Frank-06': 210,
    },
    services: [
      { name: 'google', status: 'available', region: 'JP', delay: 48, checkedAt: 1, epoch: 1, version: 1 },
      { name: 'chatgpt', status: 'available', region: 'JP', delay: 62, checkedAt: 1, epoch: 1, version: 1 },
      { name: 'netflix', status: 'restricted', region: 'JP', delay: 75, checkedAt: 1, epoch: 1, version: 1 },
    ],
    tailscaleEnabled: false,
    tailscaleState: 'stopped',
    tailscaleExitNode: '',
    stats: {
      rss: 48 * 1024 * 1024,
      connections: { open: 12, udpFlows: 2, natSlots: 14 },
      dns: { mainCache: { used: 120, limit: 2048 } },
      tun: { rxPackets: 4200, rxDropped: 0, txErrors: 0, tcpActive: 10, udpSessions: 2, dnsHijacked: 88 },
    },
    processMem: {
      multiProcess: true,
      uiProcess: { pid: 101, totalPssKb: 145 * 1024, nativePssKb: 60 * 1024, dalvikPssKb: 30 * 1024, graphicsPssKb: 25 * 1024 },
      vpnProcess: { pid: 102, running: true, totalPssKb: 58 * 1024, nativePssKb: 40 * 1024, dalvikPssKb: 12 * 1024, otherPssKb: 6 * 1024 },
    },
    recentLogs: [],
  })
  return { ...base, ...overrides }
}

function makeCtx(overrides: Partial<LocalCompanionContext> = {}): LocalCompanionContext {
  return {
    locale: 'en',
    nowMs: new Date(2026, 4, 15, 10, 30, 0).getTime(),
    snapshot: makeSnapshot(),
    vpnError: null,
    uptimeSec: 1840,
    profilesCount: 2,
    rulesCount: 1420,
    warnings: [],
    traffic: { up: 120_000, down: 950_000, totalUp: 42_000_000, totalDown: 380_000_000 },
    outboundIp: {
      ip: '198.51.100.42',
      cc: 'JP',
      org: 'Example Fiber',
      delayMs: 49,
      meta: 'JP · Example Fiber · 49ms',
      error: null,
    },
    proxyChain: ['Proxy', 'JP-Tokyo-01'],
    selectableGroupName: 'Proxy',
    selectableGroupNow: 'JP-Tokyo-01',
    fastestAltNode: { name: 'HK-Central-02', delayMs: 24 },
    favoriteNodes: ['JP-Tokyo-01', 'HK-Central-02'],
    bypassMode: 'blacklist',
    bypassCount: 3,
    uiPssMb: 145,
    backgroundMemoryTrim: true,
    hasApiKey: false,
    turnCount: 0,
    ...overrides,
  }
}

function assertAllProposalsValid(actions: AiActionProposal[]) {
  for (let i = 0; i < actions.length; i++) {
    const revalidated = validateProposalItem(actions[i], i)
    expect(revalidated).not.toBeNull()
    expect(revalidated?.type).toBe(actions[i].type)
    expect(revalidated?.params).toEqual(actions[i].params)
  }
}

describe('local-companion engine mode resolution & loopback validation', () => {
  it('strictly validates loopback AI base URLs in parity with validateAiBaseUrl', () => {
    expect(isLoopbackAiBaseUrl('http://127.0.0.1:11434/v1')).toBe(true)
    expect(isLoopbackAiBaseUrl('https://127.0.0.1:8443/v1')).toBe(true)
    expect(isLoopbackAiBaseUrl('http://localhost:8080/v1')).toBe(true)
    expect(isLoopbackAiBaseUrl('http://localhost.:11434/v1')).toBe(true)

    expect(isLoopbackAiBaseUrl('')).toBe(false)
    expect(isLoopbackAiBaseUrl('not-a-url')).toBe(false)
    expect(isLoopbackAiBaseUrl('https://api.openai.com/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://[::1]:11434/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://0x7f000001:11434/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://127.1:11434/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://127.0.0.1:11434/v1?x=1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://127.0.0.1.evil.com/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://localhost.evil.com/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://user:pass@127.0.0.1:11434/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('http://@localhost:11434/v1')).toBe(false)
    expect(isLoopbackAiBaseUrl('file://localhost/etc/passwd')).toBe(false)
    expect(isLoopbackAiBaseUrl('ws://127.0.0.1:11434')).toBe(false)
  })

  it('resolves companion engine modes cleanly across local, local-llm, and byok', () => {
    expect(resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: '' })).toBe('local')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: 'https://api.openai.com/v1' })
    ).toBe('local')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: 'http://127.0.0.1.evil.com/v1' })
    ).toBe('local')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: 'http://[::1]:8080/v1' })
    ).toBe('local')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: 'http://127.0.0.1:11434/v1' })
    ).toBe('local-llm')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: false, aiBaseUrl: 'http://localhost.:8080/v1' })
    ).toBe('local-llm')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: true, aiBaseUrl: 'https://api.openai.com/v1' })
    ).toBe('byok')
    expect(
      resolveCompanionEngineMode({ aiHasApiKey: true, aiBaseUrl: 'https://api.openai.com/v1' }, true)
    ).toBe('local')
    expect(
      resolveCompanionEngineMode(
        { aiHasApiKey: false, aiBaseUrl: 'http://localhost:11434/v1' },
        true
      )
    ).toBe('local')
  })

  it('detects all 15 local slash commands and ignores unknown commands', () => {
    const valid = [
      '/help',
      '/diag',
      '/fastest',
      '/mode',
      '/mode rule',
      '/vpn on',
      '/test',
      '/probe',
      '/ip',
      '/memory',
      '/tailscale',
      '/traffic',
      '/dns',
      '/geodb',
      '/tips',
      '/pack',
    ]
    for (const cmd of valid) {
      expect(isLocalSlashCommand(cmd)).toBe(true)
    }
    expect(isLocalSlashCommand('  /DIAG  ')).toBe(true)
    expect(isLocalSlashCommand('/unknown')).toBe(false)
    expect(isLocalSlashCommand('diag')).toBe(false)
    expect(isLocalSlashCommand('')).toBe(false)
  })
})

describe('local-companion 7-point diagnostics, intents, and security invariants', () => {
  it('handles 0-profile, VPN ERROR scrubbing, Direct-mode trap, whitelist-0 trap, and GeoDB warnings', () => {
    // Case A: 0 profiles -> alerts user & guides to profiles without starting VPN
    const noProfileReply = runLocalCompanionTurn(
      '/diag',
      makeCtx({
        profilesCount: 0,
        snapshot: makeSnapshot({ vpnState: 'OFF', groups: [] }),
        fastestAltNode: null,
      })
    )
    expect(noProfileReply.intent).toBe('diagnose_health')
    expect(noProfileReply.stageMood).toBe('alert')
    expect(noProfileReply.navChips?.some((c) => c.tab === 'profiles')).toBe(true)
    expect(noProfileReply.actions.some((a) => a.type === 'toggle_vpn')).toBe(false)
    assertAllProposalsValid(noProfileReply.actions)

    // Case B: VPN ERROR with sensitive credentials + Direct mode + whitelist-0 trap + GeoDB warning
    const secretKey = ['sk', 'live1234567890abcdef'].join('-')
    const errReply = runLocalCompanionTurn(
      '为什么连不上',
      makeCtx({
        locale: 'zh-CN',
        vpnError: `dial 203.0.113.55 failed token=${secretKey}`,
        snapshot: makeSnapshot({
          vpnState: 'ERROR',
          mode: 'direct',
          activeDelayMs: -1,
          tailscale: { enabled: true, state: 'needsLogin', exitNodeActive: false },
          memory: { vpnPssMb: 130, rssMb: 140, openConnections: 40, dnsCacheUsed: 950, tunRxPackets: 10 },
        }),
        bypassMode: 'whitelist',
        bypassCount: 0,
        warnings: [{ level: 'warn', code: 'GEODB_MISSING', path: '/geox', message: 'GeoIP MMDB missing' }],
      })
    )
    expect(errReply.intent).toBe('diagnose_health')
    expect(errReply.stageMood).toBe('alert')
    expect(errReply.text).not.toContain('203.0.113.55')
    expect(errReply.text).not.toContain(secretKey)
    expect(errReply.text).toContain('直连模式')
    expect(errReply.text).toContain('白名单')
    expect(errReply.actions.length).toBeGreaterThan(0)
    expect(errReply.actions.length).toBeLessThanOrEqual(3)
    expect(errReply.actions.map((a) => a.type)).toContain('toggle_vpn')
    expect(errReply.actions.map((a) => a.type)).toContain('set_mode')
    assertAllProposalsValid(errReply.actions)

    // Case C: GeoDB warning on otherwise healthy connected tunnel proposes update_geodb
    const geoReply = runLocalCompanionTurn(
      '/diag',
      makeCtx({
        snapshot: makeSnapshot({ activeDelayMs: 32 }),
        fastestAltNode: null,
        warnings: [{ level: 'warn', code: 'GEO', path: '/rules', message: 'GeoSite database outdated' }],
      })
    )
    expect(geoReply.actions.some((a) => a.type === 'update_geodb')).toBe(true)
    assertAllProposalsValid(geoReply.actions)
  })

  it('ranks top 5 tested nodes, warns on Direct or URLTest groups, and never fabricates delays', () => {
    // Ranks top 5 and proposes switching to faster node
    const fastReply = runLocalCompanionTurn('/fastest', makeCtx())
    expect(fastReply.intent).toBe('fastest_node')
    expect(fastReply.text).toContain('1. HK-Central-02 — 24ms')
    expect(fastReply.text).toContain('2. TW-Taipei-05 — 41ms')
    expect(fastReply.text).not.toContain('6. DE-Frank-06')
    expect(fastReply.actions[0]).toMatchObject({
      type: 'switch_proxy',
      params: { group: 'Proxy', proxy: 'HK-Central-02' },
    })
    assertAllProposalsValid(fastReply.actions)

    // Direct mode warning
    const directFast = runLocalCompanionTurn(
      '最速ノードを提案',
      makeCtx({
        locale: 'ja',
        snapshot: makeSnapshot({ mode: 'direct' }),
      })
    )
    expect(directFast.intent).toBe('fastest_node')
    expect(directFast.actions.some((a) => a.type === 'set_mode' && a.params.mode === 'rule')).toBe(
      true
    )
    expect(directFast.actions.some((a) => a.type === 'switch_proxy')).toBe(false)

    // Auto-managed URLTest group with NO tested delays -> never fabricates ms, proposes run_latency_test
    const untestedSnap = makeSnapshot({
      activeGroup: 'Auto-Best',
      activeNode: 'JP-Tokyo-01',
      activeDelayMs: null,
      groups: [
        {
          name: 'Auto-Best',
          type: 'URLTest',
          now: 'JP-Tokyo-01',
          topCandidates: [
            { name: 'JP-Tokyo-01', delayMs: null },
            { name: 'HK-Central-02', delayMs: -1 },
          ],
        },
      ],
    })
    const untestedReply = runLocalCompanionTurn(
      'fastest node',
      makeCtx({
        snapshot: untestedSnap,
        selectableGroupName: '',
        fastestAltNode: null,
      })
    )
    expect(untestedReply.text).toMatch(/URLTest/i)
    expect(untestedReply.text).not.toMatch(/\b\d+ms\b/)
    expect(untestedReply.actions).toHaveLength(1)
    expect(untestedReply.actions[0]).toMatchObject({
      type: 'run_latency_test',
      params: { group: 'Auto-Best' },
    })
    assertAllProposalsValid(untestedReply.actions)
  })

  it('handles mode, VPN power, test, probe/ip, memory, tailscale, traffic, dns/geodb, tips, pack, and fallback across EN/zh-CN/ja', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const baseCtx = makeCtx()

    // Mode switching
    const modeGlobal = runLocalCompanionTurn('/mode global', baseCtx)
    expect(modeGlobal.intent).toBe('set_mode')
    expect(modeGlobal.actions[0]).toMatchObject({ type: 'set_mode', params: { mode: 'global' } })

    const modeSame = runLocalCompanionTurn('规则模式', makeCtx({ locale: 'zh-CN' }))
    expect(modeSame.intent).toBe('set_mode')
    expect(modeSame.actions).toHaveLength(0)

    // VPN idempotent controls
    const vpnStartWhenOff = runLocalCompanionTurn(
      '/vpn on',
      makeCtx({ snapshot: makeSnapshot({ vpnState: 'OFF' }) })
    )
    expect(vpnStartWhenOff.actions[0]).toMatchObject({
      type: 'toggle_vpn',
      params: { target: 'start' },
    })

    const vpnStartWhenConnected = runLocalCompanionTurn('/vpn on', baseCtx)
    expect(vpnStartWhenConnected.actions[0]).toMatchObject({
      type: 'toggle_vpn',
      params: { target: 'restart' },
    })

    const vpnStop = runLocalCompanionTurn('断开 VPN', makeCtx({ locale: 'zh-CN' }))
    expect(vpnStop.actions[0]).toMatchObject({
      type: 'toggle_vpn',
      params: { target: 'stop' },
    })

    // Latency test, outbound IP, memory, tailscale, traffic, dns, geodb, tips, pack, help, unknown
    const testReply = runLocalCompanionTurn('/test', baseCtx)
    expect(testReply.actions[0]).toMatchObject({ type: 'run_latency_test', params: { group: 'Proxy' } })

    const ipReply = runLocalCompanionTurn('/ip', baseCtx)
    expect(ipReply.intent).toBe('outbound_probe')
    expect(ipReply.text).toContain('198.51.100.42')
    expect(ipReply.actions[0]?.type).toBe('probe_services')

    const memReply = runLocalCompanionTurn('Check RAM & Tailscale', baseCtx)
    expect(memReply.intent).toBe('memory_trim')
    expect(memReply.text).toContain('58 MB')
    expect(memReply.text).toContain('Tailscale')
    expect(memReply.actions[0]?.type).toBe('release_memory')

    const tsReply = runLocalCompanionTurn('/tailscale', baseCtx)
    expect(tsReply.intent).toBe('tailscale_mesh')
    expect(tsReply.actions[0]).toMatchObject({ type: 'toggle_tailscale', params: { enabled: true } })

    const trafficReply = runLocalCompanionTurn('/traffic', baseCtx)
    expect(trafficReply.intent).toBe('traffic_connections')
    expect(trafficReply.text).toContain('12')

    const dnsReply = runLocalCompanionTurn('/dns', baseCtx)
    expect(dnsReply.actions[0]?.type).toBe('clear_dns_cache')

    const geoReply = runLocalCompanionTurn('/geodb', baseCtx)
    expect(geoReply.actions[0]?.type).toBe('update_geodb')

    const tipsReply = runLocalCompanionTurn('液态玻璃和分应用技巧', makeCtx({ locale: 'zh-CN' }))
    expect(tipsReply.intent).toBe('feature_tips')
    expect(tipsReply.navChips?.some((c) => c.settingsCategory === 'appearance')).toBe(true)

    const packReply = runLocalCompanionTurn('/pack', baseCtx)
    expect(packReply.intent).toBe('pack_info')

    const helpReply = runLocalCompanionTurn('/help', makeCtx({ locale: 'ja' }))
    expect(helpReply.intent).toBe('help')
    expect(helpReply.text).toContain('/diag')

    const fallbackReply = runLocalCompanionTurn('completely unrelated banana query', baseCtx)
    expect(fallbackReply.intent).toBe('unknown_fallback')
    expect(fallbackReply.followUps).toHaveLength(3)

    // Validate every proposal produced above and ensure ZERO fetch calls
    for (const r of [
      modeGlobal,
      vpnStartWhenOff,
      vpnStartWhenConnected,
      vpnStop,
      testReply,
      ipReply,
      memReply,
      tsReply,
      dnsReply,
      geoReply,
    ]) {
      assertAllProposalsValid(r.actions)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('sanitizes pack displayName, uses pack dialogues & time-of-day greetings, and triggers headPat/poke reactions', () => {
    const packCtx = makeCtx({
      locale: 'en',
      nowMs: new Date(2026, 4, 15, 23, 15, 0).getTime(),
      activePack: {
        id: 'prism-rig',
        name: 'Prism Rig',
        displayName: 'Aria <b>\u202e\u0007Live</b>',
        hasVisual: true,
        variantLabels: ['Daylight', 'Moonlight'],
        dialogues: {
          night: { en: ['Silent night patrol active.'] },
          headPat: { en: ['Purring softly in offline mode!'] },
          poke: { en: ['Hey! Sensors tickle!'] },
        },
      },
    })

    const greeting = buildLocalGreeting(packCtx)
    expect(greeting).toContain('Quiet night shift')
    expect(greeting).toContain('Silent night patrol active.')
    expect(greeting).not.toMatch(/[<>]/)
    expect(greeting).not.toContain('\u202e')
    expect(greeting).not.toContain('\u0007')

    const patReply = runLocalCompanionTurn('head pat', packCtx)
    expect(patReply.intent).toBe('greeting_interact')
    expect(patReply.stageReaction).toBe('headPat')
    expect(patReply.stageMood).toBe('happy')
    expect(patReply.text).toContain('Purring softly in offline mode!')

    const pokeReply = runLocalCompanionTurn('戳一戳', { ...packCtx, locale: 'zh-CN' })
    expect(pokeReply.intent).toBe('greeting_interact')
    expect(pokeReply.stageReaction).toBe('poke')
    expect(pokeReply.stageMood).toBe('interact')

    const promptsDisconnected = getAdaptiveQuickPrompts(
      makeCtx({ locale: 'ja', snapshot: makeSnapshot({ vpnState: 'OFF' }) }),
      'local'
    )
    expect(promptsDisconnected.length).toBeGreaterThanOrEqual(3)
    expect(promptsDisconnected.some((p) => p.includes('VPN'))).toBe(true)
  })

  it('evaluates >16 rawGroups candidates without truncation, keeps exact raw proxy params, and never proposes cross-group switches', () => {
    const rawCandidates = Array.from({ length: 22 }, (_, i) => ({
      name: i === 20 ? 'HK-198.51.100.20-Fast' : `Node-${i + 1}`,
      delayMs: i === 20 ? 31 : 220 + i * 5,
    }))
    const ctx = makeCtx({
      locale: 'en',
      selectableGroupName: 'Proxy',
      selectableGroupNow: 'Node-1',
      rawGroups: [
        {
          name: 'Proxy',
          type: 'Selector',
          now: 'Node-1',
          candidates: rawCandidates,
        },
      ],
    })
    const fastest = runLocalCompanionTurn('/fastest', ctx)
    assertAllProposalsValid(fastest.actions)
    const switchAct = fastest.actions.find((a) => a.type === 'switch_proxy')
    expect(switchAct).toBeDefined()
    expect(switchAct?.params).toEqual({ group: 'Proxy', proxy: 'HK-198.51.100.20-Fast' })

    // Auto-managed targetGroup must NEVER propose switching a node that is absent from selectableGroupName
    const crossCtx = makeCtx({
      locale: 'en',
      selectableGroupName: 'ManualGroup',
      rawGroups: [
        {
          name: 'AutoBest',
          type: 'URLTest',
          now: 'Auto-A',
          candidates: [
            { name: 'Auto-A', delayMs: 90 },
            { name: 'Auto-Only-Node', delayMs: 25 },
          ],
        },
        {
          name: 'ManualGroup',
          type: 'Selector',
          now: 'Manual-1',
          candidates: [{ name: 'Manual-1', delayMs: 120 }],
        },
      ],
      snapshot: makeSnapshot({ activeGroup: 'AutoBest', activeNode: 'Auto-A' }),
    })
    // Point targetGroup at AutoBest explicitly by clearing selectableGroupName match on AutoBest
    const crossReply = runLocalCompanionTurn('/fastest', {
      ...crossCtx,
      selectableGroupName: undefined,
    })
    expect(crossReply.actions.some((a) => a.type === 'switch_proxy')).toBe(false)
  })

  it('populates exact labSubTab targets on all 5 Concord Lab navChips', () => {
    // 1. /diag with Tailscale login alert -> labSubTab: 'tailscale'
    const diagTsAlert = runLocalCompanionTurn(
      '/diag',
      makeCtx({
        snapshot: makeSnapshot({
          tailscale: { enabled: true, state: 'needsLogin', exitNodeActive: false },
        }),
      })
    )
    expect(diagTsAlert.navChips).toContainEqual(
      expect.objectContaining({ tab: 'network', labSubTab: 'tailscale' })
    )

    // 2. /tailscale -> labSubTab: 'tailscale'
    const tsReply = runLocalCompanionTurn('/tailscale', makeCtx())
    expect(tsReply.navChips).toContainEqual(
      expect.objectContaining({ tab: 'network', labSubTab: 'tailscale' })
    )

    // 3. Combined RAM & Tailscale prompt -> labSubTab: 'tailscale'
    const memTsReply = runLocalCompanionTurn('Check RAM & Tailscale', makeCtx())
    expect(memTsReply.navChips).toContainEqual(
      expect.objectContaining({ tab: 'network', labSubTab: 'tailscale' })
    )

    // 4. /traffic -> labSubTab: 'connections'
    const trafficReply = runLocalCompanionTurn('/traffic', makeCtx())
    expect(trafficReply.navChips).toContainEqual(
      expect.objectContaining({ tab: 'network', labSubTab: 'connections' })
    )

    // 5. /dns -> labSubTab: 'logs'
    const dnsReply = runLocalCompanionTurn('/dns', makeCtx())
    expect(dnsReply.navChips).toContainEqual(
      expect.objectContaining({ tab: 'network', labSubTab: 'logs' })
    )
  })
})
