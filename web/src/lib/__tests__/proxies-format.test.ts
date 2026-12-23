import { describe, expect, it } from 'vitest'
import {
  buildCleanNodeDisplayMap,
  detectRegion,
  formatCleanNodeName,
  parseCleanNodeName,
} from '../../views/ProxiesView'

describe('ProxiesView node name cleaning, bracket preservation, variant extraction, and collision avoidance', () => {
  it('strips protocol-prefixed suffixes uniformly and extracts protocol variants for the 2nd row', () => {
    expect(parseCleanNodeName('HK-Central-01 · VLESS-REALITY', 'HK', 'VLESS')).toMatchObject({
      name: 'Central-01',
      variant: 'REALITY',
    })
    expect(parseCleanNodeName('HK-Kowloon-04 · TUIC v5', 'HK', 'TUIC')).toMatchObject({
      name: 'Kowloon-04',
      variant: 'v5',
    })
    expect(parseCleanNodeName('HK-Central-02 · Hysteria2', 'HK', 'Hysteria2')).toMatchObject({
      name: 'Central-02',
      variant: null,
    })
    expect(parseCleanNodeName('SG-Edge-08 · NaiveProxy', 'SG', 'Naive')).toMatchObject({
      name: 'Edge-08',
      variant: null,
    })
    expect(parseCleanNodeName('JP-Tokyo (VLESS-REALITY)', 'JP', 'VLESS')).toMatchObject({
      name: 'Tokyo',
      variant: 'REALITY',
    })
    expect(parseCleanNodeName('🇭🇰 HK-Shatin-07 [TUIC v5]', 'HK', 'TUIC')).toMatchObject({
      name: 'Shatin-07',
      variant: 'v5',
    })
  })

  it('never corrupts balanced parentheses or brackets when inner label does not start with a protocol token', () => {
    expect(formatCleanNodeName('JP-Tokyo (IEPL-SS)', 'JP', 'SS')).toBe('Tokyo (IEPL-SS)')
    expect(formatCleanNodeName('HK [BGP/Trojan]', 'HK', 'Trojan')).toBe('[BGP/Trojan]')
    expect(formatCleanNodeName('US-LA (CN2-VMess)', 'US', 'VMess')).toBe('LA (CN2-VMess)')
  })

  it('preserves distinguishers when stripping protocol suffixes would create duplicate names in the same group', () => {
    const entries = [
      { name: 'HK-01 · Hysteria2', region: detectRegion('HK-01 · Hysteria2'), type: 'Hysteria2' },
      { name: 'HK-01 · VLESS', region: detectRegion('HK-01 · VLESS'), type: 'VLESS' },
      { name: 'HK-02 · VLESS-REALITY', region: detectRegion('HK-02 · VLESS-REALITY'), type: 'VLESS' },
    ]
    const map = buildCleanNodeDisplayMap(entries)

    expect(map.get('HK-01 · Hysteria2')).toEqual({
      displayName: '01 · Hysteria2',
      protocolVariant: null,
    })
    expect(map.get('HK-01 · VLESS')).toEqual({
      displayName: '01 · VLESS',
      protocolVariant: null,
    })
    expect(map.get('HK-02 · VLESS-REALITY')).toEqual({
      displayName: '02',
      protocolVariant: 'REALITY',
    })
  })

  it('handles hyphenated/multi-delimiter suffixes and stays linear on 30,000-char pathological inputs', () => {
    expect(parseCleanNodeName('JP-Tokyo-01-VLESS', 'JP', 'VLESS')).toMatchObject({
      name: 'Tokyo-01',
      variant: null,
    })
    expect(parseCleanNodeName('JP-Tokyo - Trojan', 'JP', 'Trojan')).toMatchObject({
      name: 'Tokyo',
      variant: null,
    })
    expect(parseCleanNodeName('JP-Tokyo · 01 - VLESS-REALITY', 'JP', 'VLESS')).toMatchObject({
      name: 'Tokyo · 01',
      variant: 'REALITY',
    })

    const pathologicalInputs = [
      `JP-${' '.repeat(30_000)}Tokyo`,
      `JP-${' '.repeat(30_000)}(VLESS)`,
      `a${' -'.repeat(15_000)}(`,
      `a ·${' '.repeat(30_000)}(`,
      `a${' '.repeat(30_000)}-VLESS`,
    ]
    const t0 = performance.now()
    for (const raw of pathologicalInputs) {
      parseCleanNodeName(raw, 'JP', 'VLESS')
    }
    expect(performance.now() - t0).toBeLessThan(50)
  })
})
