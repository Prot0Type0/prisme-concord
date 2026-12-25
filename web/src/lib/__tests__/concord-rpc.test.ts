import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConcordRpcClient,
  extractDelaysFromHistory,
  extractDelaysWithTimestamps,
  isIpcConnectingError,
  isPublicHttpUrl,
  sanitizeVpnSettingsForExport,
  sanitizeVpnSettingsPatch,
  validateAiBaseUrl,
  validateExternalUrl,
  validateVpnSettingsPatch,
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
    expect(meta.versionName).toBe('0.7.0')
    expect(meta.versionCode).toBe(19)
    expect(meta.githubRepo).toBe('Prot0Type0/prisme-concord')
    expect(DEFAULT_VPN_SETTINGS.aiEnabled).toBe(true)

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

  it('sends multi-source OUTBOUND_IP_PROBE_URLS, handles delay.run errors without autoRestart, updates stream reqId on hello_required, and drains pending RPCs on reconnect', async () => {
    const client = new ConcordRpcClient()
    const w = (globalThis as unknown as { window: Window }).window

    // 1. probeOutboundIp sends expanded multi-source URL list + 6000ms per-URL timeout
    const ipPromise = client.probeOutboundIp('JP-01')
    const ipFrame = sentFrames.at(-1)!
    expect(ipFrame.method).toBe('probe.outboundIp')
    expect(ipFrame.params?.proxy).toBe('JP-01')
    expect(ipFrame.params?.timeout).toBe(6000)
    expect(Array.isArray(ipFrame.params?.urls)).toBe(true)
    expect((ipFrame.params?.urls as string[]).length).toBeGreaterThanOrEqual(5)
    expect(ipFrame.params?.urls).toContain('https://1.1.1.1/cdn-cgi/trace')
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: ipFrame.id,
        result: { url: 'https://1.1.1.1/cdn-cgi/trace', body: 'ip=203.0.113.42\nloc=JP\n', delay: 120 },
      })
    )
    const ipRes = await ipPromise
    expect(ipRes.delay).toBe(120)

    // 2. delay.run invokes onError on RPC error and does NOT re-run on IPC reconnect
    const batchErrors: string[] = []
    client.runDelayBatch(
      ['JP-01'],
      () => {},
      () => {},
      '',
      8000,
      6,
      null,
      (err) => batchErrors.push(err.message)
    )
    const delayFrame = sentFrames.at(-1)!
    expect(delayFrame.method).toBe('delay.run')
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: delayFrame.id,
        error: { code: -32002, message: 'no config loaded' },
      })
    )
    expect(batchErrors).toEqual(['no config loaded'])
    const sentBeforeReconnect = sentFrames.length
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true }))
    expect(sentFrames.slice(sentBeforeReconnect).some((f) => f.method === 'delay.run')).toBe(false)

    // 3. In-flight unary RPC rejects immediately on IPC reconnect instead of hanging 20s
    const inflight = client.getRules()
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true }))
    await expect(inflight).rejects.toThrow('IPC reconnected')

    // 4. Stream hello_required retry updates reqId so $/cancel targets the retried request ID
    const unsubProxy = client.subscribeProxyGroups(() => {})
    const firstWatch = sentFrames.at(-1)!
    expect(firstWatch.method).toBe('proxy.watch')
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: firstWatch.id,
        error: { code: -32000, message: 'hello required', data: { state: 'hello_required' } },
      })
    )
    // Reply to core.hello
    const helloFrame = sentFrames.at(-1)!
    expect(helloFrame.method).toBe('core.hello')
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: helloFrame.id,
        result: { protocol: 1, server: { name: 'concord', version: 'test' }, methods: [] },
      })
    )
    // Wait a microtask tick for ensureHello().then(() => rpcRaw(...))
    await new Promise((r) => setTimeout(r, 0))
    const retriedWatch = sentFrames.at(-1)!
    expect(retriedWatch.method).toBe('proxy.watch')
    expect(retriedWatch.id).not.toBe(firstWatch.id)
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: retriedWatch.id,
        result: { sub: 55, snapshot: { order: [], groups: [], nodes: [] } },
      })
    )
    unsubProxy()
    const cancelFrame = sentFrames.at(-1)!
    expect(cancelFrame.method).toBe('$/cancel')
    expect(cancelFrame.params).toEqual({ id: retriedWatch.id })
  })

  it('routes exportPreferencesJson via native bridge, aligns DEFAULT_VPN_SETTINGS.ipv6 to false, and matches regional demo nodes cleanly', async () => {
    expect(DEFAULT_VPN_SETTINGS.ipv6).toBe(false)

    const w = (globalThis as unknown as { window: Window }).window
    let exportedPayload = ''
    let cancelNextPick = false
    w.PrismeConcordBridge = {
      ...w.PrismeConcordBridge,
      exportPreferencesJson: (jsonText: string) => {
        exportedPayload = jsonText
        return JSON.stringify({ ok: true, path: 'Downloads/prisme-concord-preferences.json' })
      },
      pickPreferencesJson: (reqId: string) => {
        if (cancelNextPick) {
          w.__prismeBridgeCallback?.(reqId, false, JSON.stringify({ error: 'Selection cancelled' }))
        } else {
          w.__prismeBridgeCallback?.(
            reqId,
            true,
            JSON.stringify({ jsonText: '{"schemaVersion":1,"language":"zh-CN"}', displayName: 'prefs.json' })
          )
        }
      },
    }
    const nativeClient = new ConcordRpcClient()
    const exportRes = nativeClient.exportPreferencesJson('{"schemaVersion":1}')
    expect(exportRes).toEqual({ ok: true, path: 'Downloads/prisme-concord-preferences.json' })
    expect(exportedPayload).toBe('{"schemaVersion":1}')

    const pickedJson = await nativeClient.pickNativePreferencesJson()
    expect(pickedJson).toBe('{"schemaVersion":1,"language":"zh-CN"}')
    cancelNextPick = true
    const cancelledJson = await nativeClient.pickNativePreferencesJson()
    expect(cancelledJson).toBeNull()

    // Demo mode checks (no native bridge)
    w.PrismeConcordBridge = undefined
    const demoClient = new ConcordRpcClient()
    const jpIp = await demoClient.probeOutboundIp('JP-Tokyo-01 · VLESS-REALITY')
    expect(JSON.parse(jpIp.body)).toMatchObject({ country_code: 'JP' })
    const sgServices = await demoClient.probeServices('SG-Marina-01 · VLESS-REALITY', ['google', 'bilibili'])
    expect(sgServices[0].region).toBe('SG')
    expect(sgServices[1].status).toBe('available')
  })

  it('hardens SSRF IPv6 checks, sanitizes VPN patches, deduplicates IPC generations, cancels timed-out RPCs, guards hello_required cancel, and supports strictUrl delay history', async () => {
    // 1. WHATWG hex-normalized IPv6 metadata / NAT64 / link-local / Fake-IP blocked in validateAiBaseUrl
    expect(validateAiBaseUrl('https://[::ffff:169.254.169.254]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[64:ff9b::169.254.169.254]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[fe80::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://198.18.0.1/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://api.openai.com/v1').ok).toBe(true)

    // Trailing-dot host check on validateExternalUrl
    expect(validateExternalUrl('https://github.com./Prot0Type0/prisme-concord').ok).toBe(true)
    expect(validateExternalUrl('https://evil.example.com/').ok).toBe(false)

    // 2. sanitizeVpnSettingsPatch drops secrets/unknown/out-of-range ports and clamps numeric bounds
    const patch = sanitizeVpnSettingsPatch({
      mtu: 99999,
      mixedPort: 100,
      logLevel: 'debug',
      bypassMode: 'invalid-mode',
      tailscaleHasAuthKey: true,
      aiHasApiKey: true,
      extraInjected: 'nope',
    })
    expect(patch).toEqual({ mtu: 9000, logLevel: 'debug' })
    expect(sanitizeVpnSettingsPatch({ mixedPort: 7890 })).toEqual({ mixedPort: 7890 })
    expect(sanitizeVpnSettingsPatch({ mixedPort: 0 })).toEqual({ mixedPort: 0 })
    expect('tailscaleHasAuthKey' in patch).toBe(false)
    expect('aiHasApiKey' in patch).toBe(false)
    expect('extraInjected' in patch).toBe(false)

    // 3. strictUrl prevents falling back to mismatched delay URLs
    const strictEntries = [
      {
        name: 'JP-01',
        history: [{ time: 100, delay: 90 }],
        extra: [
          {
            url: 'https://expected.example/204',
            alive: true,
            history: [{ time: 200, delay: 55 }],
          },
        ],
      },
    ]
    const strictMap = extractDelaysWithTimestamps(strictEntries, 'https://other.example/204', true)
    expect(strictMap).toEqual({})
    const matchedStrict = extractDelaysWithTimestamps(
      strictEntries,
      'https://expected.example/204',
      true
    )
    expect(matchedStrict['JP-01']).toEqual({ value: 55, time: 200 })

    // 4. updateVpnSettingsAsync uses async native callback bridge
    const w = (globalThis as unknown as { window: Window }).window
    w.PrismeConcordBridge = {
      ...w.PrismeConcordBridge,
      updateVpnSettingsAsync: (reqId: string, partialJson: string) => {
        const parsed = JSON.parse(partialJson) as Record<string, unknown>
        queueMicrotask(() => {
          w.__prismeBridgeCallback?.(
            reqId,
            true,
            JSON.stringify({
              ok: true,
              settings: { ...DEFAULT_VPN_SETTINGS, ...parsed },
              restartRequired: false,
            })
          )
        })
      },
    }
    const client = new ConcordRpcClient()
    const updated = await client.updateVpnSettingsAsync({ mtu: 1400, allowLan: true })
    expect(updated.ok).toBe(true)
    expect(updated.settings?.mtu).toBe(1400)
    expect(updated.settings?.allowLan).toBe(true)

    // 5. Generation deduplication in __prismeIpcReconnected
    let reconnectCount = 0
    const offReconnect = client.onIpcReconnected(() => {
      reconnectCount += 1
    })
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true, generation: 5 }))
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true, generation: 5 }))
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true, generation: 4 }))
    w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true, generation: 6 }))
    expect(reconnectCount).toBe(2)
    offReconnect()

    // 6. Unsubscribing during hello_required retry prevents stray resubscription after core.hello completes
    const unsubCancelled = client.subscribeTraffic(() => {})
    const firstTraffic = sentFrames.at(-1)!
    expect(firstTraffic.method).toBe('traffic.watch')
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: firstTraffic.id,
        error: { code: -32000, message: 'hello required', data: { state: 'hello_required' } },
      })
    )
    const helloRetry = sentFrames.at(-1)!
    expect(helloRetry.method).toBe('core.hello')
    unsubCancelled()
    const countBeforeHelloDone = sentFrames.length
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: helloRetry.id,
        result: { protocol: 1, server: { name: 'concord', version: 'test' }, methods: [] },
      })
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(sentFrames.slice(countBeforeHelloDone).some((f) => f.method === 'traffic.watch')).toBe(false)

    // 7. Timed-out unary RPC emits $/cancel { id }
    vi.useFakeTimers()
    const prevSetTimeout = w.setTimeout
    const prevClearTimeout = w.clearTimeout
    w.setTimeout = globalThis.setTimeout.bind(globalThis)
    w.clearTimeout = globalThis.clearTimeout.bind(globalThis)
    try {
      const timedClient = new ConcordRpcClient()
      const timedPromise = timedClient.getRules().catch((err: unknown) => err)
      const rulesFrame = sentFrames.at(-1)!
      expect(rulesFrame.method).toBe('rule.list')
      await vi.advanceTimersByTimeAsync(20_050)
      const timedErr = await timedPromise
      expect(timedErr).toBeInstanceOf(Error)
      expect((timedErr as Error).message).toBe('RPC timeout: rule.list')
      const cancelTimeoutFrame = sentFrames.at(-1)!
      expect(cancelTimeoutFrame.method).toBe('$/cancel')
      expect(cancelTimeoutFrame.params).toEqual({ id: rulesFrame.id })
    } finally {
      w.setTimeout = prevSetTimeout
      w.clearTimeout = prevClearTimeout
      vi.useRealTimers()
    }
  })

  it('enforces Android-parity validateAiBaseUrl rules and validates testConcurrency=32 & mixedPort', () => {
    // Allowed endpoints
    expect(validateAiBaseUrl('').ok).toBe(true)
    expect(validateAiBaseUrl('https://api.openai.com/v1').ok).toBe(true)
    expect(validateAiBaseUrl('http://127.0.0.1:11434/v1').ok).toBe(true)
    expect(validateAiBaseUrl('http://localhost:11434/v1').ok).toBe(true)
    expect(validateAiBaseUrl('https://127.0.0.1:8443/v1').ok).toBe(true)
    expect(validateAiBaseUrl('https://[2606:4700:4700::1111]/v1').ok).toBe(true)

    // Blocked: IPv6 Zone ID, query/fragment, RFC1918, CGNAT, ULA, ::1, .local/.ts.net, non-standard IPv4, Teredo/Doc/Bench
    expect(validateAiBaseUrl('https://[::1%250]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[fe80::1%eth0]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://api.openai.com/v1?key=abc').ok).toBe(false)
    expect(validateAiBaseUrl('https://api.openai.com/v1#frag').ok).toBe(false)
    expect(validateAiBaseUrl('https://10.0.0.1/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://172.16.0.5/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://192.168.1.1/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://100.64.0.10/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[fd00::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[fc00::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('http://[::1]:11434/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://printer.local/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://node.tailnet.ts.net/v1').ok).toBe(false)
    expect(validateAiBaseUrl('http://127.1:11434/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://0x7f000001/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[2001:db8::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[2001:2::1]/v1').ok).toBe(false)
    expect(validateAiBaseUrl('https://[2001:0::1]/v1').ok).toBe(false)
    // Port 0 rejection (Android AiCompanionClient port !in 1..65535 parity)
    expect(validateAiBaseUrl('https://api.openai.com:0/v1').ok).toBe(false)
    expect(validateAiBaseUrl('http://127.0.0.1:0/v1').ok).toBe(false)
    expect(validateAiBaseUrl('http://localhost:00/v1').ok).toBe(false)

    // testConcurrency upper bound aligned to 32 (matching Android VpnSettingsStore & slider)
    expect(sanitizeVpnSettingsPatch({ testConcurrency: 32 })).toEqual({ testConcurrency: 32 })
    expect(sanitizeVpnSettingsPatch({ testConcurrency: 99 })).toEqual({ testConcurrency: 32 })

    // validateVpnSettingsPatch rejects privileged / out-of-range mixedPort and empty patches
    expect(validateVpnSettingsPatch({ mixedPort: 0 })).toEqual({ ok: true, patch: { mixedPort: 0 } })
    expect(validateVpnSettingsPatch({ mixedPort: 7890 })).toEqual({
      ok: true,
      patch: { mixedPort: 7890 },
    })
    expect(validateVpnSettingsPatch({ mixedPort: 808 }).ok).toBe(false)
    expect(validateVpnSettingsPatch({ mixedPort: 1023 }).ok).toBe(false)
    expect(validateVpnSettingsPatch({ mixedPort: 70000 }).ok).toBe(false)
    expect(validateVpnSettingsPatch({}).ok).toBe(false)

    // Demo mode updateVpnSettings returns ok: false on invalid mixedPort / empty patch
    const w = (globalThis as unknown as { window: Window }).window
    w.PrismeConcordBridge = undefined
    const demoClient = new ConcordRpcClient()
    expect(demoClient.updateVpnSettings({ mixedPort: 808 }).ok).toBe(false)
    expect(demoClient.updateVpnSettings({}).ok).toBe(false)
    expect(demoClient.updateVpnSettings({ testConcurrency: 32 }).settings?.testConcurrency).toBe(32)
  })

  it('clears pendingReconnectBeforeListener on getBridgeInfo, diffs __prismeInsets, aborts probes with $/cancel, and fires runDelayBatch watchdog', async () => {
    const w = (globalThis as unknown as { window: Window }).window
    const origDocument = (globalThis as Record<string, unknown>).document
    const styleStore = new Map<string, string>()
    const setPropertySpy = vi.fn((k: string, v: string) => {
      styleStore.set(k, v)
    })
    ;(globalThis as Record<string, unknown>).document = {
      documentElement: {
        style: {
          getPropertyValue: (k: string) => styleStore.get(k) ?? '',
          setProperty: setPropertySpy,
        },
      },
    }

    try {
      w.PrismeConcordBridge = {
        ...w.PrismeConcordBridge,
        getBridgeInfo: () =>
          JSON.stringify({
            platform: 'android',
            version: '0.3.0',
            rpcReady: true,
            vpnState: 'OFF',
            ipcGeneration: 3,
            safeTop: 28,
            safeBottom: 16,
          }),
      }
      const client = new ConcordRpcClient()

      // 1. Pre-listener reconnect followed by getBridgeInfo ingesting same generation clears pending flag
      w.__prismeIpcReconnected?.(JSON.stringify({ ready: true, reconnected: true, generation: 3 }))
      client.getBridgeInfo()
      const reconnectSpy = vi.fn()
      const off = client.onIpcReconnected(reconnectSpy)
      await Promise.resolve()
      expect(reconnectSpy).not.toHaveBeenCalled()
      off()

      // 2. __prismeInsets skips redundant writes when values did not change
      setPropertySpy.mockClear()
      w.__prismeInsets?.(28, 16)
      expect(setPropertySpy).not.toHaveBeenCalled()
      w.__prismeInsets?.(32, 16)
      expect(setPropertySpy).toHaveBeenCalledTimes(1)
      expect(setPropertySpy).toHaveBeenCalledWith('--safe-top', '32px')

      // 3. probeOutboundIp and probeServices emit $/cancel when AbortSignal aborts
      const ipAc = new AbortController()
      const ipPromise = client.probeOutboundIp('JP-01', null, { signal: ipAc.signal })
      const ipFrame = sentFrames.at(-1)!
      expect(ipFrame.method).toBe('probe.outboundIp')
      ipAc.abort()
      await expect(ipPromise).rejects.toThrow(/cancelled/i)
      expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: ipFrame.id } })

      const svcAc = new AbortController()
      const svcPromise = client.probeServices('JP-01', [], { signal: svcAc.signal })
      const svcFrame = sentFrames.at(-1)!
      expect(svcFrame.method).toBe('probe.services')
      svcAc.abort()
      await expect(svcPromise).rejects.toThrow(/cancelled/i)
      expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: svcFrame.id } })

      // 4. runDelayBatch inactivity watchdog resets on each event and cancels + calls onError on hang
      vi.useFakeTimers()
      const prevSetTimeout = w.setTimeout
      const prevClearTimeout = w.clearTimeout
      w.setTimeout = globalThis.setTimeout.bind(globalThis)
      w.clearTimeout = globalThis.clearTimeout.bind(globalThis)
      try {
        const results: string[] = []
        const onDone = vi.fn()
        const onError = vi.fn()
        client.runDelayBatch(['JP-01', 'SG-01'], (r) => results.push(r.name), onDone, '', 5000, 6, null, onError)
        const batchFrame = sentFrames.at(-1)!
        expect(batchFrame.method).toBe('delay.run')
        w.__prismeRpcMessage?.(
          JSON.stringify({ jsonrpc: '2.0', id: batchFrame.id, result: { sub: 91, snapshot: {} } })
        )
        // Advance 15s (under 20s watchdog floor), then receive an event which extends watchdog
        await vi.advanceTimersByTimeAsync(15_000)
        w.__prismeRpcMessage?.(
          JSON.stringify({
            jsonrpc: '2.0',
            method: '$/event',
            params: { sub: 91, data: [{ type: 'result', name: 'JP-01', url: '', value: 42 }] },
          })
        )
        expect(results).toEqual(['JP-01'])
        await vi.advanceTimersByTimeAsync(15_000)
        expect(onError).not.toHaveBeenCalled()
        // Exceed 20s of silence after last event -> watchdog cancels stream and invokes onError
        await vi.advanceTimersByTimeAsync(5_500)
        expect(onError).toHaveBeenCalledTimes(1)
        expect(onDone).not.toHaveBeenCalled()
        expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: batchFrame.id } })
      } finally {
        w.setTimeout = prevSetTimeout
        w.clearTimeout = prevClearTimeout
        vi.useRealTimers()
      }
    } finally {
      ;(globalThis as Record<string, unknown>).document = origDocument
    }
  })

  it('supports Deep Link, OpenTab, BackHandler, and preserves cached state on ipc_connecting', async () => {
    const w = (globalThis as unknown as { window: Window }).window
    let bridgeConnecting = false
    w.PrismeConcordBridge = {
      ...w.PrismeConcordBridge,
      consumePendingDeepLink: () =>
        JSON.stringify({ url: 'https://sub.example.com/a.yaml', name: 'Sub A' }),
      consumePendingOpenTab: () => 'profiles',
      getVpnSettings: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify({ ...DEFAULT_VPN_SETTINGS, mtu: 1420 }),
      listProfiles: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify({
              activeId: 'p1',
              profiles: [{ id: 'p1', name: 'Saved Profile', updatedAt: 1, sizeBytes: 100 }],
            }),
      getBypassPackages: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify(['com.example.app']),
      sendRpc: () => JSON.stringify({ code: 'ipc_connecting', message: 'IPC connecting' }),
    }

    const client = new ConcordRpcClient()

    // Pending pull from native bridge
    expect(client.consumePendingDeepLink()).toEqual({
      url: 'https://sub.example.com/a.yaml',
      name: 'Sub A',
    })
    expect(client.consumePendingOpenTab()).toBe('profiles')

    // Live push events via window hooks
    const receivedLinks: Array<{ url: string; name?: string }> = []
    const receivedTabs: string[] = []
    const offLink = client.onDeepLink((p) => receivedLinks.push(p))
    const offTab = client.onOpenTab((tab) => receivedTabs.push(tab))
    w.__prismeDeepLink?.(JSON.stringify({ url: 'https://sub.example.com/b.yaml' }))
    w.__prismeOpenTab?.('proxies')
    w.__prismeOpenTab?.('invalid_tab')
    expect(receivedLinks).toEqual([{ url: 'https://sub.example.com/b.yaml', name: undefined }])
    expect(receivedTabs).toEqual(['proxies'])
    offLink()
    offTab()

    // Back handler registration & cleanup
    expect(w.__prismeHandleBack?.()).toBe(false)
    const offBack = client.setBackHandler(() => true)
    expect(w.__prismeHandleBack?.()).toBe(true)
    offBack()
    expect(w.__prismeHandleBack?.()).toBe(false)

    // Populate caches, then simulate transient ipc_connecting -> caches remain intact
    expect(client.getVpnSettings().mtu).toBe(1420)
    expect(client.listProfiles().profiles).toHaveLength(1)
    expect(client.getBypassPackages()).toEqual(['com.example.app'])
    bridgeConnecting = true
    expect(client.getVpnSettings().mtu).toBe(1420)
    expect(client.listProfiles().profiles).toHaveLength(1)
    expect(client.getBypassPackages()).toEqual(['com.example.app'])

    // Structured ipc_connecting RPC error tagging
    const rpcErr = await client.getRules().catch((e: unknown) => e)
    expect(isIpcConnectingError(rpcErr)).toBe(true)
  })

  it('validates public HTTP(S) URLs strictly, prefers native readClipboardText, and updates/invalidates fallback caches on mutation', async () => {
    // 1. isPublicHttpUrl allow & deny cases (Android VpnSettingsStore parity)
    expect(isPublicHttpUrl('https://www.gstatic.com/generate_204')).toBe(true)
    expect(isPublicHttpUrl('http://cp.cloudflare.com/generate_204')).toBe(true)
    expect(isPublicHttpUrl('https://1.1.1.1/generate_204')).toBe(true)

    expect(isPublicHttpUrl('')).toBe(false)
    expect(isPublicHttpUrl('http://100.64.0.1/generate_204')).toBe(false)
    expect(isPublicHttpUrl('https://100.127.255.254/204')).toBe(false)
    expect(isPublicHttpUrl('http://127.1/generate_204')).toBe(false)
    expect(isPublicHttpUrl('http://127.0.0.1/204')).toBe(false)
    expect(isPublicHttpUrl('http://localhost/204')).toBe(false)
    expect(isPublicHttpUrl('http://printer.local/204')).toBe(false)
    expect(isPublicHttpUrl('https://node.tailnet.ts.net/204')).toBe(false)
    expect(isPublicHttpUrl('http://169.254.169.254/latest')).toBe(false)
    expect(isPublicHttpUrl('http://192.168.1.1/204')).toBe(false)
    expect(isPublicHttpUrl('http://[::1]/204')).toBe(false)
    expect(isPublicHttpUrl('http://[fd00::1]/204')).toBe(false)
    expect(isPublicHttpUrl('http://[::ffff:127.0.0.1]/204')).toBe(false)
    expect(isPublicHttpUrl('https://user:pass@example.com/204')).toBe(false)
    expect(isPublicHttpUrl('https://example.com/204#frag')).toBe(false)
    expect(isPublicHttpUrl('ftp://example.com/204')).toBe(false)
    // Port 0 rejection (Android VpnSettingsStore port !in 1..65535 parity)
    expect(isPublicHttpUrl('http://example.com:0/204')).toBe(false)
    expect(isPublicHttpUrl('https://www.gstatic.com:0/generate_204')).toBe(false)
    expect(isPublicHttpUrl('https://www.gstatic.com:000/generate_204')).toBe(false)

    // 2. Native readClipboardText priority & non-native fallback
    const w = (globalThis as unknown as { window: Window }).window
    let bridgeConnecting = false
    w.PrismeConcordBridge = {
      ...w.PrismeConcordBridge,
      readClipboardText: () => 'https://sub.example.com/from-native.yaml',
      getVpnSettings: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify({ ...DEFAULT_VPN_SETTINGS, mtu: 1500 }),
      updateVpnSettings: (partialJson: string) => {
        const parsed = JSON.parse(partialJson) as Partial<typeof DEFAULT_VPN_SETTINGS>
        return JSON.stringify({
          ok: true,
          settings: { ...DEFAULT_VPN_SETTINGS, ...parsed },
          restartRequired: false,
        })
      },
      getBypassPackages: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify(['com.alpha.app']),
      setBypassPackages: () => JSON.stringify({ ok: true, restartRequired: false }),
      listProfiles: () =>
        bridgeConnecting
          ? JSON.stringify({ error: 'ipc_connecting' })
          : JSON.stringify({
              activeId: 'p1',
              profiles: [{ id: 'p1', name: 'Old Profile', updatedAt: 1, sizeBytes: 100 }],
            }),
      deleteProfile: () => JSON.stringify({ ok: true }),
    }
    const client = new ConcordRpcClient()
    expect(await client.readClipboardText()).toBe('https://sub.example.com/from-native.yaml')

    // 3. Fallback caches update on mutation and invalidate on profile deletion
    expect(client.getVpnSettings().mtu).toBe(1500)
    expect(client.getBypassPackages()).toEqual(['com.alpha.app'])
    expect(client.listProfiles().profiles).toHaveLength(1)

    expect(client.updateVpnSettings({ mtu: 1400 }).ok).toBe(true)
    expect((await client.setAiApiKey('sk-test-secret-123456')).ok).toBe(true)
    expect((await client.setTailscaleAuthKey('tskey-auth-123456')).ok).toBe(true)
    expect(client.setBypassPackages([]).ok).toBe(true)
    expect(client.deleteProfile('p1').ok).toBe(true)

    // Now simulate transient ipc_connecting -> updated caches survive & deleted profile does NOT resurrect
    bridgeConnecting = true
    const cachedSettings = client.getVpnSettings()
    expect(cachedSettings.mtu).toBe(1400)
    expect(cachedSettings.aiHasApiKey).toBe(true)
    expect(cachedSettings.tailscaleHasAuthKey).toBe(true)
    expect(client.getBypassPackages()).toEqual([])
    expect(client.listProfiles().profiles).toEqual([])
  })

  it('re-sends $/cancel when a stream open acknowledgement arrives after unsubscribe (including hello_required retry), and clears cancelled IDs on IPC reconnect', async () => {
    const client = new ConcordRpcClient()
    const w = (globalThis as unknown as { window: Window }).window
    const samples: Array<{ up: number; down: number }> = []

    // Case 1: Unsubscribe while traffic.watch open is still in flight, then late { sub } arrives
    const unsubTraffic = client.subscribeTraffic((sample) => {
      samples.push({ up: sample.up, down: sample.down })
    })
    const openFrame = sentFrames.at(-1)!
    expect(openFrame.method).toBe('traffic.watch')
    const openReqId = openFrame.id!

    unsubTraffic()
    expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: openReqId } })

    const countBeforeLateAck = sentFrames.length
    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: openReqId,
        result: { sub: 77, snapshot: { up: 99, down: 88, totalUp: 99, totalDown: 88 } },
      })
    )
    expect(samples).toHaveLength(0)
    expect(sentFrames.length).toBe(countBeforeLateAck + 1)
    expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: openReqId } })

    // Duplicate late message after consumption should be ignored
    const countAfterCancel = sentFrames.length
    w.__prismeRpcMessage?.(
      JSON.stringify({ jsonrpc: '2.0', id: openReqId, result: { sub: 77 } })
    )
    expect(sentFrames.length).toBe(countAfterCancel)

    // Case 2: hello_required -> ensureHello -> retryReqId -> unsubscribe -> late { sub } arrives
    const receivedLogs: unknown[] = []
    const unsubLogs = client.subscribeLogs('info', (batch) => receivedLogs.push(...batch))
    const firstLogFrame = sentFrames.at(-1)!
    expect(firstLogFrame.method).toBe('log.watch')

    w.__prismeRpcMessage?.(
      JSON.stringify({
        jsonrpc: '2.0',
        id: firstLogFrame.id,
        error: { code: -32000, message: 'hello required', data: { state: 'hello_required' } },
      })
    )
    const helloFrame = sentFrames.at(-1)!
    expect(helloFrame.method).toBe('core.hello')
    w.__prismeRpcMessage?.(JSON.stringify({ jsonrpc: '2.0', id: helloFrame.id, result: { ok: true } }))

    // Flush the ensureHello().then(() => rpcRaw(...)) promise chain
    await new Promise((resolve) => setTimeout(resolve, 0))

    const retriedLogFrame = sentFrames.at(-1)!
    expect(retriedLogFrame.method).toBe('log.watch')
    expect(retriedLogFrame.id).not.toBe(firstLogFrame.id)

    unsubLogs()
    expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: retriedLogFrame.id } })

    const countBeforeLateRetryAck = sentFrames.length
    w.__prismeRpcMessage?.(
      JSON.stringify({ jsonrpc: '2.0', id: retriedLogFrame.id, result: { sub: 88 } })
    )
    expect(receivedLogs).toHaveLength(0)
    expect(sentFrames.length).toBe(countBeforeLateRetryAck + 1)
    expect(sentFrames.at(-1)).toMatchObject({ method: '$/cancel', params: { id: retriedLogFrame.id } })

    // Case 3: IPC reconnect clears pending cancelled open IDs from the previous session
    const unsubProxies = client.subscribeProxyGroups(() => {})
    const staleOpenId = sentFrames.at(-1)!.id!
    unsubProxies()
    w.__prismeIpcReconnected?.(
      JSON.stringify({ ready: true, reconnected: true, generation: 9, reason: 'ipc_reconnected' })
    )
    const countAfterReconnect = sentFrames.length
    w.__prismeRpcMessage?.(
      JSON.stringify({ jsonrpc: '2.0', id: staleOpenId, result: { sub: 99 } })
    )
    expect(sentFrames.length).toBe(countAfterReconnect)
  })
})
