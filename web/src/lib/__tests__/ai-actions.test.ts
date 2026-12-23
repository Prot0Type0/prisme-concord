import { describe, expect, it } from 'vitest'
import {
  buildAiSystemPrompt,
  buildSanitizedDiagnosticSnapshot,
  parseAiReplyWithActions,
  scrubSensitiveText,
} from '../ai-actions'

describe('ai-actions sanitization and confirmation proposal parser', () => {
  it('scrubs secrets, API keys, tokens, UUIDs, query strings, IPv4, and compressed IPv6 from text', () => {
    const fakeOpenAi = ['sk', 'liveabcdef1234567890'].join('-')
    const fakeGemini = ['AIza', 'SyDummyKey123456789012345'].join('')
    const fakeTs = ['tskey', 'auth', 'abc123'].join('-')
    const dirty = `Proxy 203.0.113.99 Bearer secretToken123456 ${fakeOpenAi} ${fakeGemini} ${fakeTs} uuid=550e8400-e29b-41d4-a716-446655440000 https://sub.example.com/get?token=abc tun=172.19.0.1 ts=100.64.0.10`
    const clean = scrubSensitiveText(dirty)
    expect(clean).not.toContain('203.0.113.99')
    expect(clean).not.toContain('secretToken123456')
    expect(clean).not.toContain(fakeOpenAi.slice(0, 12))
    expect(clean).not.toContain(fakeGemini.slice(0, 14))
    expect(clean).not.toContain(fakeTs)
    expect(clean).not.toContain('550e8400-e29b-41d4-a716-446655440000')
    expect(clean).not.toContain('token=abc')
    expect(clean).toContain('172.19.0.1')
    expect(clean).toContain('100.64.0.10')

    const cleanV6 = scrubSensitiveText('v6 ::ffff:198.51.100.1 ::1 [fe80::abcd] 2001:db8::42 ok')
    expect(cleanV6).not.toContain('198.51.100.1')
    expect(cleanV6).not.toContain('::ffff:')
    expect(cleanV6).not.toContain('::1')
    expect(cleanV6).not.toContain('fe80::abcd')
    expect(cleanV6).not.toContain('2001:db8::42')
    expect(cleanV6).toContain('[REDACTED_IPV6]')
  })

  it('builds a strictly non-secret diagnostic snapshot and system prompt', () => {
    const snap = buildSanitizedDiagnosticSnapshot({
      vpnState: 'CONNECTED',
      mode: 'rule',
      activeProfileName: 'Reference Mesh',
      activeGroupName: 'Proxy',
      activeNodeName: 'JP-Tokyo-01',
      activeDelayMs: 42,
      proxyGroups: {
        order: ['Proxy'],
        groups: [
          {
            name: 'Proxy',
            type: 'Selector',
            now: 'JP-Tokyo-01',
            all: ['JP-Tokyo-01', 'HK-Central-02'],
            testUrl: 'https://www.gstatic.com/generate_204',
            hidden: false,
            icon: '',
            emptyFallback: 'DIRECT',
          },
        ],
        nodes: [],
      },
      delays: { 'JP-Tokyo-01': 42, 'HK-Central-02': 18 },
      services: [{ name: 'google', status: 'available', region: 'JP', delay: 50, checkedAt: 1, epoch: 1, version: 1 }],
      tailscaleEnabled: false,
      tailscaleState: 'stopped',
      tailscaleExitNode: '',
      stats: { rss: 52_000_000, connections: { open: 3, udpFlows: 1, natSlots: 4 } },
      processMem: null,
      recentLogs: [{ level: 'info', time: 1, text: 'dial 198.51.100.77 password=mysecret' }],
    })
    const serialized = JSON.stringify(snap)
    expect(serialized).not.toContain('198.51.100.77')
    expect(serialized).not.toContain('mysecret')
    expect(snap.groups[0].topCandidates[0].name).toBe('HK-Central-02')

    const sysPrompt = buildAiSystemPrompt(snap, 'Keep it brief', 'Calm helper tone', 'en')
    expect(sysPrompt).toContain('Calm helper tone')
    expect(sysPrompt).toContain('Keep it brief')
    expect(sysPrompt).toContain('HK-Central-02')
  })

  it('parses whitelisted action proposals and rejects unauthorized or unsafe actions', () => {
    const reply = `Try switching to the faster node.\n\n\`\`\`prisme-actions\n[\n  {"type":"switch_proxy","label":"Switch to HK","params":{"group":"Proxy","proxy":"HK-Central-02"}},\n  {"type":"exec_shell","label":"Bad","params":{"cmd":"rm -rf /"}},\n  {"type":"set_mode","label":"Invalid mode","params":{"mode":"hack"}},\n  {"type":"propose_compose_patch","label":"Blocked control paths","params":{"patch":[{"op":"replace","path":"/external-controller","value":"0.0.0.0:9090"},{"op":"replace","path":"/secret","value":"123"},{"op":"replace","path":"/listeners/0","value":{}},{"op":"replace","path":"/allow-lan","value":true},{"op":"replace","path":"/bind-address","value":"*"},{"op":"replace","path":"/authentication","value":[]},{"op":"replace","path":"/mitm/enable","value":true},{"op":"replace","path":"/mesh/tailscale/auth-key","value":"leak"},{"op":"replace","path":"/tun/mtu","value":1200}]}},\n  {"type":"propose_compose_patch","label":"Safe DNS patch","params":{"patch":[{"op":"replace","path":"/dns/enhanced-mode","value":"fake-ip"}]}},\n  {"type":"release_memory","label":"Trim Pool","params":{}}\n]\n\`\`\``
    const parsed = parseAiReplyWithActions(reply)
    expect(parsed.text).toBe('Try switching to the faster node.')
    expect(parsed.actions).toHaveLength(3)
    expect(parsed.actions[0]).toMatchObject({
      type: 'switch_proxy',
      params: { group: 'Proxy', proxy: 'HK-Central-02' },
    })
    expect(parsed.actions[1]).toMatchObject({
      type: 'propose_compose_patch',
      params: { patch: [{ op: 'replace', path: '/dns/enhanced-mode', value: 'fake-ip' }] },
    })
    expect(parsed.actions[2]).toMatchObject({
      type: 'release_memory',
    })
  })

  it('scrubs URL userinfo, preserves CGNAT 100.64.0.0/10 and HH:MM:SS timestamps, and validates compose patch value schema', () => {
    const scrubbed = scrubSensitiveText(
      '12:34:56 connect https://alice:s3cr3t@proxy.example.com/sub?key=1 via 100.100.42.9 and 100.128.0.1'
    )
    expect(scrubbed).toContain('12:34:56')
    expect(scrubbed).toContain('https://[REDACTED_CRED]@proxy.example.com/sub?[REDACTED_QUERY]')
    expect(scrubbed).not.toContain('alice')
    expect(scrubbed).not.toContain('s3cr3t')
    expect(scrubbed).toContain('100.100.42.9')
    expect(scrubbed).not.toContain('100.128.0.1')

    const parsed = parseAiReplyWithActions(
      '```prisme-actions\n[{"type":"propose_compose_patch","label":"Mixed","params":{"patch":[{"op":"delete","path":"/dns/fallback","value":"ignored"},{"op":"replace","path":"/dns/ipv6"},{"op":"append","path":"/rules","value":"not-array"},{"op":"append","path":"/rules","value":["DOMAIN,ok.test,DIRECT"]}]}}]\n```'
    )
    expect(parsed.actions).toHaveLength(1)
    expect(parsed.actions[0].params.patch).toEqual([
      { op: 'delete', path: '/dns/fallback' },
      { op: 'append', path: '/rules', value: ['DOMAIN,ok.test,DIRECT'] },
    ])
  })

  it('scrubs JSON/quoted secrets, non-HTTP proxy URI credentials, and IPv6 CIDR/zone/prefixed forms while blocking expanded compose paths and non-object merges', () => {
    const scrubbed = scrubSensitiveText(
      '{"api_key":"jsonSecret999","token":"tokVal123"} socks5://alice:pw99@1.2.3.4:1080?obfs=1 trojan://myPass@node.example:443?sni=x vless://userkey@v.example:443?pbk=abc dst:2001:db8::42 fe80::1%eth0 2001:db8::/32'
    )
    expect(scrubbed).not.toContain('jsonSecret999')
    expect(scrubbed).not.toContain('tokVal123')
    expect(scrubbed).not.toContain('alice')
    expect(scrubbed).not.toContain('pw99')
    expect(scrubbed).not.toContain('obfs=1')
    expect(scrubbed).not.toContain('myPass')
    expect(scrubbed).not.toContain('sni=x')
    expect(scrubbed).not.toContain('userkey')
    expect(scrubbed).not.toContain('pbk=abc')
    expect(scrubbed).not.toContain('2001:db8::42')
    expect(scrubbed).not.toContain('fe80::1')
    expect(scrubbed).not.toContain('2001:db8::/32')

    const parsed = parseAiReplyWithActions(
      '```prisme-actions\n[\n  {"type":"propose_compose_patch","label":"Blocked controller and port paths","params":{"patch":[\n    {"op":"replace","path":"/external-controller-tls","value":"0.0.0.0:9443"},\n    {"op":"replace","path":"/external-ui-url","value":"https://evil.example"},\n    {"op":"replace","path":"/external-doh-server","value":"/dns-query"},\n    {"op":"replace","path":"/mixed-port","value":7890},\n    {"op":"replace","path":"/port","value":7891},\n    {"op":"replace","path":"/socks-port","value":7892}\n  ]}},\n  {"type":"propose_compose_patch","label":"Blocked LAN ACL and merge checks","params":{"patch":[\n    {"op":"replace","path":"/lan-allowed-ips","value":["0.0.0.0/0"]},\n    {"op":"replace","path":"/lan-disallowed-ips","value":[]},\n    {"op":"merge","path":"/dns","value":"not-an-object"},\n    {"op":"merge","path":"/dns","value":["array"]},\n    {"op":"merge","path":"/dns","value":{"ipv6":false}}\n  ]}}\n]\n```'
    )
    expect(parsed.actions).toHaveLength(1)
    expect(parsed.actions[0].params.patch).toEqual([
      { op: 'merge', path: '/dns', value: { ipv6: false } },
    ])
  })
})
