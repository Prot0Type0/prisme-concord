import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConcordRpcClient,
  extractDelaysFromHistory,
  sanitizeVpnSettingsForExport,
  validateAiBaseUrl,
  validateExternalUrl,
} from '../concord-rpc'
import { DEFAULT_VPN_SETTINGS } from '../demo-engine'

interface SentFrame {
  jsonrpc?: string
  id?: number
  method?: string
  params?: Record<string, unknown>
}

describe('ConcordRpcClient native streams, $/credit, $/cancel, and IPC reconnect', () => {
  const sentFrames: SentFrame[] = []
  let origWindow: unknown

  beforeEach(() => {
    sentFrames.length = 0
    origWindow = (globalThis as Record<string, unknown>).window

    const fakeWindow: Record<string, unknown> = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      PrismeConcordBridge: {
        sendRpc: (raw: string) => {
          sentFrames.push(JSON.parse(raw) as SentFrame)
          return ''
        },
        applyCompose: (reqId: string, payloadJson: string) => {
          const parsed = JSON.parse(payloadJson) as { patch?: unknown[] }
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({
                warnings: [],
                compose: {
                  inbounds: 1,
                  removed: ['mixed-port'],
                  'host-effects': ['tun.inherited:fd'],
                  unresolved: Array.isArray(parsed.patch) ? [] : ['none'],
                },
              })
            )
          })
        },
        getProcessMemoryInfoAsync: (reqId: string) => {
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({
                multiProcess: true,
                uiProcess: { pid: 100, totalPssKb: 120000, nativePssKb: 20000, dalvikPssKb: 10000, graphicsPssKb: 40000 },
                vpnProcess: { pid: 101, running: true, totalPssKb: 58000, nativePssKb: 9800, dalvikPssKb: 6000, otherPssKb: 2000 },
              })
            )
          })
        },
        setTailscaleAuthKey: (reqId: string, key: string) => {
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({ ok: true, tailscaleHasAuthKey: key.length > 0 })
            )
          })
        },
        setAiApiKey: (reqId: string, key: string) => {
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({ ok: true, aiHasApiKey: key.length > 0 })
            )
          })
        },
        aiCompanionChatAsync: (reqId: string) => {
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({ text: 'Native AI reply', provider: 'openai', model: 'gpt-4o-mini' })
            )
          })
        },
        listAiModelsAsync: (reqId: string) => {
          queueMicrotask(() => {
            ;(fakeWindow.__prismeBridgeCallback as (id: string, ok: boolean, data: string) => void)(
              reqId,
              true,
              JSON.stringify({ models: ['deepseek-chat', 'deepseek-reasoner'], provider: 'deepseek' })
            )
          })
        },
      },
    }
    ;(globalThis as Record<string, unknown>).window = fakeWindow
  })

  afterEach(() => {
    ;(globalThis as Record<string, unknown>).window = origWindow
  })

  it('delivers stream events, replenishes $/credit {sub, n}, cancels with $/cancel {id}, and auto-resubscribes on __prismeIpcReconnected', () => {
    const client = new ConcordRpcClient()
    const samples: Array<{ up: number; down: number }> = []
    const onReconnect = vi.fn()
    const unsubReconnect = client.onIpcReconnected(onReconnect)

    const unsub = client.subscribeTraffic((sample) => {
      samples.push({ up: sample.up, down: sample.down })
    })

    // 1. Initial subscribe frame with credit: 4
    expect(sentFrames).toHaveLength(1)
    expect(sentFrames[0].method).toBe('traffic.watch')
    expect(sentFrames[0].params?.credit).toBe(4)
    const firstReqId = sentFrames[0].id!

    // 2. Simulate subscription acknowledgement with sub=7
    const w = (globalThis as unknown as { window: Window }).window
    w.__prismeRpcMessage?.(
      JSON.stringify({ jsonrpc: '2.0', id: firstReqId, result: { sub: 7, snapshot: { up: 10, down: 20, totalUp: 10, totalDown: 20 } } })
    )
    expect(samples).toEqual([{ up: 10, down: 20 }])

    // 3. Deliver $/event data batch -> must emit sample and send $/credit { sub: 7, n: 1 }
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        method: '$/event',
        params: { sub: 7, data: [{ up: 55, down: 120, totalUp: 65, totalDown: 140 }] },
      })
    )
    expect(samples).toEqual([
      { up: 10, down: 20 },
      { up: 55, down: 120 },
    ])
    const creditFrame = sentFrames.at(-1)
    expect(creditFrame?.method).toBe('$/credit')
    expect(creditFrame?.params).toEqual({ sub: 7, n: 1 })

    // 4. Simulate IPC reconnect -> must auto-resubscribe traffic.watch with a new request id
    const countBeforeReconnect = sentFrames.length
    w.__prismeIpcReconnected?.(
      JSON.stringify({ ready: true, reconnected: true, generation: 2, reason: 'ipc_reconnected' })
    )
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(sentFrames.length).toBe(countBeforeReconnect + 1)
    const resubFrame = sentFrames.at(-1)!
    expect(resubFrame.method).toBe('traffic.watch')
    expect(resubFrame.id).not.toBe(firstReqId)
    expect(resubFrame.params?.credit).toBe(4)

    // Acknowledge new subscription sub=9, then unsubscribe -> must send $/cancel { id: resubFrame.id }
    w.__prismeRpcMessage?.(JSON.stringify({ jsonrpc: '2.0', id: resubFrame.id, result: { sub: 9 } }))
    unsub()
    unsubReconnect()
    const cancelFrame = sentFrames.at(-1)
    expect(cancelFrame?.method).toBe('$/cancel')
    expect(cancelFrame?.params).toEqual({ id: resubFrame.id })
  })

  it('routes applyCompose and getProcessMemoryInfoAsync through async native bridge callbacks', async () => {
    const client = new ConcordRpcClient()
    const composeRes = await client.applyComposeRecipe('mobile-tun', {
      source: { inbounds: false, system: true },
      'host-effects': true,
      patch: [{ op: 'replace', path: '/dns/enhanced-mode', value: 'fake-ip' }],
    })
    expect(composeRes.compose?.inbounds).toBe(1)
    expect(composeRes.compose?.hostEffects).toEqual(['tun.inherited:fd'])

    const mem = await client.getProcessMemoryInfoAsync()
    expect(mem.multiProcess).toBe(true)
    expect(mem.vpnProcess.totalPssKb).toBe(58000)
  })

  it('enforces strict GitHub HTTPS whitelist in openExternalUrl and exposes getAppMeta defaults', () => {
    const client = new ConcordRpcClient()
    const meta = client.getAppMeta()
    expect(meta.versionName).toBe('0.2.9')
    expect(meta.versionCode).toBe(10)
    expect(meta.githubRepo).toBe('Prot0Type0/prisme-concord')

    expect(client.openExternalUrl('https://github.com/Prot0Type0/prisme-concord').ok).toBe(true)
    expect(client.openExternalUrl('https://login.tailscale.com/a/example-token').ok).toBe(true)
    expect(client.openExternalUrl('javascript:alert(1)').ok).toBe(false)
    expect(client.openExternalUrl('http://github.com/Prot0Type0/prisme-concord').ok).toBe(false)
    expect(client.openExternalUrl('https://evil.example.com/phish').ok).toBe(false)
    expect(client.openExternalUrl('https://github.com/a@evil.example.com').ok).toBe(false)

    // Custom Headscale origin allowlist: exact scheme + host + effectivePort match only
    const customCtrl = 'https://headscale.example.org:8443'
    expect(validateExternalUrl('https://headscale.example.org:8443/register/abc', customCtrl)).toMatchObject({
      ok: true,
      kind: 'tailscale-custom',
      host: 'headscale.example.org:8443',
    })
    expect(validateExternalUrl('https://headscale.example.org/register/abc', customCtrl).ok).toBe(false)
    expect(validateExternalUrl('http://headscale.example.org:8443/register/abc', customCtrl).ok).toBe(false)
    expect(validateExternalUrl('https://user@headscale.example.org:8443/register/abc', customCtrl).ok).toBe(false)
    expect(validateExternalUrl('https://other.example.org:8443/register/abc', customCtrl).ok).toBe(false)
  })

  it('wires mesh.* RPCs (status/watch/login/logout/ping), write-only auth key, dialer validation, and strips secrets on JSON export', async () => {
    const client = new ConcordRpcClient()
    const w = (globalThis as unknown as { window: Window }).window

    // 1. mesh.watch stream + $/credit + $/cancel
    const updates: string[] = []
    const unsubMesh = client.subscribeMesh((st) => updates.push(st.state))
    const watchFrame = sentFrames.at(-1)!
    expect(watchFrame.method).toBe('mesh.watch')
    expect(watchFrame.params).toEqual({ credit: 4, network: 'tailscale' })
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: watchFrame.id,
        result: {
          sub: 42,
          snapshot: {
            network: 'tailscale',
            state: 'needsLogin',
            login: { state: 'ready', url: 'https://login.tailscale.com/a/test' },
            name: '',
            exitNode: '',
            peers: [],
          },
        },
      })
    )
    expect(updates).toEqual(['needsLogin'])
    unsubMesh()
    expect(sentFrames.at(-1)?.method).toBe('$/cancel')

    // 2. mesh.login / mesh.logout / mesh.ping unary RPCs
    const loginPromise = client.meshLogin()
    const loginFrame = sentFrames.at(-1)!
    expect(loginFrame.method).toBe('mesh.login')
    expect(loginFrame.params).toEqual({ network: 'tailscale' })
    w.__prismeRpcMessage?.(JSON.stringify({ jsonrpc: '2.0', id: loginFrame.id, result: {} }))
    await loginPromise

    const pingPromise = client.meshPing('100.64.0.21', 2500)
    const pingFrame = sentFrames.at(-1)!
    expect(pingFrame.method).toBe('mesh.ping')
    expect(pingFrame.params).toEqual({ network: 'tailscale', addr: '100.64.0.21', timeoutMs: 2500 })
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: pingFrame.id,
        result: { latencyUs: 19200, path: 'direct', via: '198.51.100.21:41641' },
      })
    )
    const pingRes = await pingPromise
    expect(pingRes.path).toBe('direct')
    expect(pingRes.latencyUs).toBe(19200)

    const logoutPromise = client.meshLogout()
    const logoutFrame = sentFrames.at(-1)!
    expect(logoutFrame.method).toBe('mesh.logout')
    w.__prismeRpcMessage?.(JSON.stringify({ jsonrpc: '2.0', id: logoutFrame.id, result: {} }))
    await logoutPromise

    // 2b. core.stats must request view: "detail" so Android real device shows live connections/DNS/TUN metrics
    const statsPromise = client.getCoreStats()
    const statsFrame = sentFrames.at(-1)!
    expect(statsFrame.method).toBe('core.stats')
    expect(statsFrame.params).toEqual({ view: 'detail' })
    w.__prismeRpcMessage?.(JSON.stringify({ jsonrpc: '2.0', id: statsFrame.id, result: { rss: 50000000 } }))
    const statsRes = await statsPromise
    expect(statsRes.rss).toBe(50000000)

    // 3. Write-only setTailscaleAuthKey bridge + dialer-proxy self-loop rejection
    const tsPrefix = 'tskey-' + 'auth-'
    const skPrefix = 'sk-'
    const saveKey = await client.setTailscaleAuthKey(`${tsPrefix}example-secret`)
    expect(saveKey).toEqual({ ok: true, tailscaleHasAuthKey: true })
    const clearKey = await client.setTailscaleAuthKey('')
    expect(clearKey).toEqual({ ok: true, tailscaleHasAuthKey: false })

    expect(client.updateVpnSettings({ tailscaleDialerProxy: 'TAILSCALE' }).ok).toBe(false)
    expect(client.updateVpnSettings({ tailscaleControlUrl: 'http://insecure.example.com' }).ok).toBe(false)

    // 4. Settings JSON export sanitizer MUST strip tailscaleHasAuthKey, aiHasApiKey and any secret keys
    const exported = sanitizeVpnSettingsForExport({
      ...DEFAULT_VPN_SETTINGS,
      tailscaleEnabled: true,
      tailscaleHasAuthKey: true,
      aiEnabled: true,
      aiHasApiKey: true,
      tailscaleAuthKey: `${tsPrefix}must-never-export`,
      aiApiKey: `${skPrefix}must-never-export`,
      'auth-key': `${tsPrefix}must-never-export-2`,
    } as typeof DEFAULT_VPN_SETTINGS & Record<string, unknown>)
    const serialized = JSON.stringify(exported)
    expect(serialized).not.toContain('tskey-' + 'auth')
    expect(serialized).not.toContain(`${skPrefix}must-never`)
    expect(serialized).not.toContain('tailscaleHasAuthKey')
    expect(serialized).not.toContain('aiHasApiKey')
    expect(serialized).not.toContain('tailscaleAuthKey')
    expect(serialized).not.toContain('aiApiKey')
    expect(serialized).not.toContain('auth-key')
    expect(exported.tailscaleEnabled).toBe(true)

    // 5. v0.2.5/v0.2.6 BYOK AI write-only key, native chat, listAiModelsAsync (DeepSeek), and strict Base URL validation
    expect(await client.setAiApiKey(`${skPrefix}test-secret`)).toEqual({ ok: true, aiHasApiKey: true })
    expect(await client.setAiApiKey('')).toEqual({ ok: true, aiHasApiKey: false })
    const modelsRes = await client.listAiModels()
    expect(modelsRes).toEqual({
      provider: 'deepseek',
      models: ['deepseek-chat', 'deepseek-reasoner'],
    })
    const aiRes = await client.aiCompanionChat({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hello' }],
    })
    expect(aiRes.reply).toBe('Native AI reply')
    expect(validateAiBaseUrl('https://api.openai.com/v1').ok).toBe(true)
    expect(validateAiBaseUrl('http://127.0.0.1:11434/v1').ok).toBe(true)
    expect(validateAiBaseUrl('http://localhost:11434/v1').ok).toBe(true)
    expect(validateAiBaseUrl('http://evil.example.com/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://169.254.169.254/latest').ok).toBe(false)
    expect(validateAiBaseUrl('https://user@api.openai.com/v1').ok).toBe(false)
  })

  it('omits empty url in delay.test / delay.run, defaults timeout to 8000ms, and hydrates proxy delay history', async () => {
    expect(DEFAULT_VPN_SETTINGS.testTimeoutMs).toBe(8000)

    const client = new ConcordRpcClient()
    const w = (globalThis as unknown as { window: Window }).window
    const sent: Array<{ id?: number; method: string; params?: Record<string, unknown> }> = []

    w.PrismeConcordBridge = {
      sendRpc: (frameJson: string) => {
        const frame = JSON.parse(frameJson) as {
          id?: number
          method: string
          params?: Record<string, unknown>
        }
        sent.push(frame)
        if (frame.method === 'core.hello' && frame.id !== undefined) {
          queueMicrotask(() => {
            w.__prismeRpcMessage?.(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: { protocol: 1, server: { name: 'concord', version: 'test' }, methods: [] },
              })
            )
          })
        } else if (frame.method === 'delay.test' && frame.id !== undefined) {
          queueMicrotask(() => {
            w.__prismeRpcMessage?.(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: { name: String(frame.params?.proxy || ''), url: '', value: 129 },
              })
            )
          })
        } else if (frame.method === 'delay.run' && frame.id !== undefined) {
          queueMicrotask(() => {
            w.__prismeRpcMessage?.(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: { sub: 77, snapshot: {} },
              })
            )
            queueMicrotask(() => {
              w.__prismeRpcMessage?.(
                JSON.stringify({
                  jsonrpc: '2.0',
                  method: '$/event',
                  params: {
                    sub: 77,
                    data: [
                      { type: 'result', name: 'JP-01', url: '', value: 88 },
                      { type: 'done' },
                    ],
                  },
                })
              )
            })
          })
        } else if (frame.method === 'proxy.states' && frame.id !== undefined) {
          queueMicrotask(() => {
            w.__prismeRpcMessage?.(
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: {
                  proxies: [
                    {
                      name: 'JP-01',
                      udp: true,
                      alive: true,
                      history: [{ time: 1000, delay: 145 }],
                      extra: [
                        {
                          url: 'http://www.gstatic.com/generate_204',
                          alive: true,
                          history: [{ time: 2000, delay: 92 }],
                        },
                      ],
                    },
                  ],
                },
              })
            )
          })
        }
        return ''
      },
    }

    // 1. Empty url must be omitted from delay.test params, with 8000ms default timeout
    const d1 = await client.testDelay('JP-01', '')
    expect(d1.value).toBe(129)
    const testFrame = sent.find((f) => f.method === 'delay.test')
    expect(testFrame?.params).toEqual({ proxy: 'JP-01', timeout: 8000 })
    expect('url' in (testFrame?.params ?? {})).toBe(false)

    // 2. Empty url must also be omitted from delay.run params
    const batchResults: number[] = []
    await new Promise<void>((resolve) => {
      client.runDelayBatch(
        ['JP-01'],
        (r) => batchResults.push(r.value),
        resolve,
        '   '
      )
    })
    expect(batchResults).toEqual([88])
    const runFrame = sent.find((f) => f.method === 'delay.run')
    expect(runFrame?.params).toMatchObject({ proxies: ['JP-01'], timeout: 8000, concurrency: 6 })
    expect('url' in (runFrame?.params ?? {})).toBe(false)

    // 3. proxy.states + extractDelaysFromHistory prioritizes matching extra URL, falls back to history tail, and maps 0 -> -1
    const states = await client.getProxyStates()
    expect(extractDelaysFromHistory(states.proxies, 'http://www.gstatic.com/generate_204')).toEqual({
      'JP-01': 92,
    })
    expect(extractDelaysFromHistory(states.proxies, 'https://other.example.com')).toEqual({
      'JP-01': 145,
    })
    expect(
      extractDelaysFromHistory([
        { name: 'Dead-Node', history: [{ time: 10, delay: 50 }, { time: 20, delay: 0 }] },
      ])
    ).toEqual({ 'Dead-Node': -1 })
  })
})
