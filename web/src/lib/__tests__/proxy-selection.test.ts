import { describe, expect, it } from 'vitest'
import {
  parseOutboundIpSummary,
  pickDefaultProxyGroup,
  resolveActiveDelayMs,
  resolvePrimaryProxyView,
} from '../proxy-selection'
import type { GroupInfo, OutboundIpResult, ProxyGroups } from '../types'

function makeGroup(partial: Partial<GroupInfo> & Pick<GroupInfo, 'name' | 'type'>): GroupInfo {
  return {
    testUrl: '',
    hidden: false,
    icon: '',
    emptyFallback: 'DIRECT',
    ...partial,
  }
}

function makeIp(partial: Partial<OutboundIpResult> & Pick<OutboundIpResult, 'url' | 'body' | 'delay'>): OutboundIpResult {
  return {
    chains: [],
    epoch: 1,
    version: 1,
    ...partial,
  }
}

describe('resolvePrimaryProxyView', () => {
  it('respects proxyGroups.order and hidden flags instead of randomized HashMap groups array', () => {
    const proxyGroups: ProxyGroups = {
      order: ['🚀 节点选择', '♻️ 自动选择', '🎥 流媒体', 'GLOBAL'],
      groups: [
        // Intentionally shuffled as Rust HashMap emits them in ProxyDelta
        makeGroup({ name: 'GLOBAL', type: 'Selector', now: '🚀 节点选择', all: ['DIRECT', '🚀 节点选择'], hidden: false }),
        makeGroup({ name: '🎥 流媒体', type: 'Selector', now: 'US-01', all: ['US-01'], hidden: false }),
        makeGroup({ name: 'HiddenRoot', type: 'Selector', now: 'HK-Hidden', all: ['HK-Hidden'], hidden: true }),
        makeGroup({ name: '♻️ 自动选择', type: 'URLTest', now: '🇯🇵 日本 02', all: ['🇭🇰 香港 01', '🇯🇵 日本 02'], hidden: false }),
        makeGroup({ name: '🚀 节点选择', type: 'Selector', now: '♻️ 自动选择', all: ['♻️ 自动选择', '🇭🇰 香港 01', '🇯🇵 日本 02'], hidden: false }),
      ],
      nodes: [
        { name: '🇭🇰 香港 01', type: 'Vless' },
        { name: '🇯🇵 日本 02', type: 'Vless' },
        { name: 'US-01', type: 'Trojan' },
      ],
    }

    const res = resolvePrimaryProxyView(proxyGroups, 'rule', {})
    expect(res.primaryGroup?.name).toBe('🚀 节点选择')
    expect(res.selectableGroupName).toBe('🚀 节点选择')
    expect(res.displayNodeName).toBe('🇯🇵 日本 02')
    expect(res.probeTarget).toBe('🇯🇵 日本 02')
    expect(res.chain).toEqual(['🚀 节点选择', '♻️ 自动选择', '🇯🇵 日本 02'])
  })

  it('tracks deepest Selector in nested Selector -> Selector -> URLTest chain', () => {
    const proxyGroups: ProxyGroups = {
      order: ['Proxy', 'JP-Group', 'JP-Auto'],
      groups: [
        makeGroup({ name: 'Proxy', type: 'Selector', now: 'JP-Group', all: ['JP-Group', 'DIRECT'] }),
        makeGroup({ name: 'JP-Group', type: 'Selector', now: 'JP-Auto', all: ['JP-Auto', 'JP-Tokyo-01'] }),
        makeGroup({ name: 'JP-Auto', type: 'URLTest', now: 'JP-Tokyo-01', all: ['JP-Tokyo-01', 'JP-Osaka-02'] }),
      ],
      nodes: [
        { name: 'JP-Tokyo-01', type: 'Shadowsocks' },
        { name: 'JP-Osaka-02', type: 'Shadowsocks' },
      ],
    }

    const res = resolvePrimaryProxyView(proxyGroups, 'rule', {})
    expect(res.primaryGroup?.name).toBe('Proxy')
    expect(res.selectableGroupName).toBe('JP-Group')
    expect(res.displayNodeName).toBe('JP-Tokyo-01')
    expect(res.probeTarget).toBe('JP-Tokyo-01')
  })

  it('resolves GLOBAL chain in global mode and DIRECT in direct mode', () => {
    const proxyGroups: ProxyGroups = {
      order: ['Proxy', 'GLOBAL'],
      groups: [
        makeGroup({ name: 'Proxy', type: 'Selector', now: 'HK-01', all: ['HK-01', 'SG-01'] }),
        makeGroup({ name: 'GLOBAL', type: 'Selector', now: 'SG-01', all: ['DIRECT', 'Proxy', 'HK-01', 'SG-01'] }),
      ],
      nodes: [
        { name: 'HK-01', type: 'Vmess' },
        { name: 'SG-01', type: 'Vmess' },
      ],
    }

    const globalRes = resolvePrimaryProxyView(proxyGroups, 'global', {})
    expect(globalRes.primaryGroup?.name).toBe('GLOBAL')
    expect(globalRes.selectableGroupName).toBe('GLOBAL')
    expect(globalRes.displayNodeName).toBe('SG-01')
    expect(globalRes.probeTarget).toBe('SG-01')

    const directRes = resolvePrimaryProxyView(proxyGroups, 'direct', {})
    expect(directRes.displayNodeName).toBe('DIRECT')
    expect(directRes.probeTarget).toBe('DIRECT')
    expect(directRes.selectableGroup).toBeNull()
    expect(directRes.selectableGroupName).toBe('')
  })

  it('guards against cyclic group references and returns empty probeTarget when cyclic or no groups exist', () => {
    const cyclic: ProxyGroups = {
      order: ['A', 'B'],
      groups: [
        makeGroup({ name: 'A', type: 'Selector', now: 'B', all: ['B'] }),
        makeGroup({ name: 'B', type: 'Selector', now: 'A', all: ['A'] }),
      ],
      nodes: [],
    }
    const cycRes = resolvePrimaryProxyView(cyclic, 'rule', {})
    expect(cycRes.displayNodeName).toBe('A')
    expect(cycRes.chain).toEqual(['A', 'B', 'A'])
    expect(cycRes.probeTarget).toBe('')

    const emptyRes = resolvePrimaryProxyView({ order: [], groups: [], nodes: [] }, 'rule', {})
    expect(emptyRes.displayNodeName).toBe('DIRECT')
    expect(emptyRes.probeTarget).toBe('')
  })

  it('shares pickDefaultProxyGroup with hasProxyMembers, validates stale cursorGroup.now, handles emptyFallback, and reverse-walks 3+ level delays', () => {
    const withAdBlockFirst: ProxyGroups = {
      order: ['AdBlock', 'Proxy'],
      groups: [
        makeGroup({ name: 'AdBlock', type: 'Selector', now: 'REJECT', all: ['REJECT', 'DIRECT'] }),
        makeGroup({ name: 'Proxy', type: 'Selector', now: 'JP-01', all: ['JP-01', 'SG-01'] }),
      ],
      nodes: [
        { name: 'JP-01', type: 'Vless' },
        { name: 'SG-01', type: 'Vless' },
      ],
    }
    expect(pickDefaultProxyGroup(withAdBlockFirst, 'rule')?.name).toBe('Proxy')

    // Stale `now` not in `all` falls back to valid selection; empty group falls back to emptyFallback
    const edgeGroups: ProxyGroups = {
      order: ['Proxy', 'EmptyPool'],
      groups: [
        makeGroup({ name: 'Proxy', type: 'Selector', now: 'Removed-Node', all: ['EmptyPool', 'JP-01'] }),
        makeGroup({ name: 'EmptyPool', type: 'URLTest', now: '', all: [], emptyFallback: 'DIRECT' }),
      ],
      nodes: [{ name: 'JP-01', type: 'Vless' }],
    }
    const staleRes = resolvePrimaryProxyView(edgeGroups, 'rule', { Proxy: 'EmptyPool' })
    expect(staleRes.chain).toEqual(['Proxy', 'EmptyPool', 'DIRECT'])
    expect(staleRes.displayNodeName).toBe('DIRECT')
    expect(staleRes.probeTarget).toBe('DIRECT')

    // Reverse delay lookup across 3+ level nested chain (GLOBAL -> Proxy -> Auto -> JP-01)
    expect(resolveActiveDelayMs(['GLOBAL', 'Proxy', 'Auto', 'JP-01'], { Auto: 38, Proxy: 90 })).toBe(38)
    expect(
      resolveActiveDelayMs(['GLOBAL', 'Proxy', 'Auto', 'JP-01'], { 'JP-01': 21, Auto: 38 })
    ).toBe(21)
    expect(resolveActiveDelayMs(['GLOBAL', 'Proxy', 'Auto', 'JP-01'], {})).toBeNull()
  })
})

describe('parseOutboundIpSummary', () => {
  it('parses ip.sb, ipwho.is, ipinfo.io, myip.la, and Cloudflare cdn-cgi/trace payloads', () => {
    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://api.ip.sb/geoip',
          body: JSON.stringify({ ip: '198.51.100.10', country_code: 'JP', organization: 'Example ISP' }),
          delay: 142,
        })
      )
    ).toMatchObject({ ip: '198.51.100.10', cc: 'JP', org: 'Example ISP', delayMs: 142, error: null })

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://ipwho.is/',
          body: JSON.stringify({
            success: true,
            ip: '203.0.113.55',
            country_code: 'SG',
            connection: { org: 'DigitalOcean LLC' },
          }),
          delay: 210,
        })
      )
    ).toMatchObject({ ip: '203.0.113.55', cc: 'SG', org: 'DigitalOcean LLC', delayMs: 210, error: null })

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://api.myip.la/en?json',
          body: JSON.stringify({ ip: '192.0.2.7', location: { country_code: 'HK', city: 'Hong Kong' } }),
          delay: 95,
        })
      )
    ).toMatchObject({ ip: '192.0.2.7', cc: 'HK', delayMs: 95, error: null })

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://1.1.1.1/cdn-cgi/trace',
          body: 'fl=123f45\nh=1.1.1.1\nip=203.0.113.99\nts=1700000000\nloc=US\nwarp=off\n',
          delay: 118,
        })
      )
    ).toMatchObject({ ip: '203.0.113.99', cc: 'US', delayMs: 118, error: null })

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: '',
          body: '',
          delay: 0,
          error: 'all probe URLs failed',
        })
      )
    ).toMatchObject({ ip: 'all probe URLs failed', error: 'all probe URLs failed' })
  })

  it('detects JSON error responses and extracts compressed IPv6 addresses', () => {
    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://ipwho.is/',
          body: JSON.stringify({ success: false, message: 'You have hit the monthly limit' }),
          delay: 80,
        })
      )?.error
    ).toContain('monthly limit')

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://ipapi.co/json/',
          body: JSON.stringify({ error: true, reason: 'RateLimited' }),
          delay: 90,
        })
      )?.error
    ).toContain('RateLimited')

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://ipinfo.io/json',
          body: JSON.stringify({ error: { title: 'Rate limit exceeded', message: 'Quota hit' } }),
          delay: 95,
        })
      )?.error
    ).toContain('Quota hit')

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://ipinfo.io/json',
          body: JSON.stringify({ error: { title: 'Rate limit exceeded' } }),
          delay: 95,
        })
      )?.error
    ).toContain('Rate limit exceeded')

    expect(
      parseOutboundIpSummary(
        makeIp({
          url: 'https://1.1.1.1/cdn-cgi/trace',
          body: 'fl=1\nip=2001:db8::42\nloc=JP\n',
          delay: 64,
        })
      )
    ).toMatchObject({ ip: '2001:db8::42', cc: 'JP', delayMs: 64, error: null })
  })
})

describe('resolvePrimaryProxyView Round 2 edge cases', () => {
  it('avoids returning non-Selector groups as selectableGroupName in direct mode and ignores stale selections', () => {
    const onlyUrlTest: ProxyGroups = {
      order: ['Auto'],
      groups: [makeGroup({ name: 'Auto', type: 'URLTest', now: 'JP-01', all: ['JP-01', 'SG-01'] })],
      nodes: [
        { name: 'JP-01', type: 'Vless' },
        { name: 'SG-01', type: 'Vless' },
      ],
    }
    const directNoSelector = resolvePrimaryProxyView(onlyUrlTest, 'direct', {})
    expect(directNoSelector.displayNodeName).toBe('DIRECT')
    expect(directNoSelector.selectableGroupName).toBe('')

    const withSelector: ProxyGroups = {
      order: ['Proxy'],
      groups: [makeGroup({ name: 'Proxy', type: 'Selector', now: 'JP-01', all: ['JP-01', 'SG-01'] })],
      nodes: [
        { name: 'JP-01', type: 'Vless' },
        { name: 'SG-01', type: 'Vless' },
      ],
    }
    const staleSelectionRes = resolvePrimaryProxyView(withSelector, 'rule', { Proxy: 'Deleted-Node-99' })
    expect(staleSelectionRes.displayNodeName).toBe('JP-01')
    expect(staleSelectionRes.probeTarget).toBe('JP-01')
  })
})
