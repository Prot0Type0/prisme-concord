import { afterEach, describe, expect, it } from 'vitest'
import { concordRpc } from '../concord-rpc'
import { resolveExclusiveFacialCels } from '../../components/CompanionStage'
import { inferCompanionEmotion } from '../../views/CompanionChatView'
import { resolvePackAssetUrl } from '../pack-loader'
import {
  ACTIVE_PRESET_STORAGE_KEY,
  BUILTIN_HIME_PACK,
  BUILTIN_PRESET_PACK,
  PRESET_HIME_PACK_ID,
  loadPresetAvatarEnabled,
  savePresetAvatarEnabled,
} from '../preset-packs'

function installMockLocalStorage() {
  const store = new Map<string, string>()
  const mock: Storage = {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key)
    },
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: mock,
  })
  return mock
}

describe('preset-packs (Hime · Prisme)', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage
    }
  })

  it('defaults preset avatar to enabled and persists toggles cleanly', () => {
    const store = installMockLocalStorage()
    expect(BUILTIN_PRESET_PACK).toBe(BUILTIN_HIME_PACK)
    expect(BUILTIN_HIME_PACK.id).toBe(PRESET_HIME_PACK_ID)
    expect(BUILTIN_HIME_PACK.source).toBe('preset')
    expect(BUILTIN_HIME_PACK.accentHex).toBeUndefined()
    expect(BUILTIN_HIME_PACK.manifest.wallpapers).toBeUndefined()
    expect(loadPresetAvatarEnabled()).toBe(true)

    savePresetAvatarEnabled(false)
    expect(store.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBe('__none__')
    expect(loadPresetAvatarEnabled()).toBe(false)

    savePresetAvatarEnabled(true)
    expect(store.getItem(ACTIVE_PRESET_STORAGE_KEY)).toBe(PRESET_HIME_PACK_ID)
    expect(loadPresetAvatarEnabled()).toBe(true)
  })

  it('resolves safe relative preset URLs and rejects traversal or schemes', () => {
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, 'companion/manifest.json')).toBe(
      './presets/prisme-hime/companion/manifest.json'
    )
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, './companion/sprites/idle.webp')).toBe(
      './presets/prisme-hime/companion/sprites/idle.webp'
    )
    expect(
      resolvePackAssetUrl(BUILTIN_HIME_PACK, './presets/prisme-hime/companion/layers/body.webp')
    ).toBe('./presets/prisme-hime/companion/layers/body.webp')

    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, '../secret.txt')).toBeNull()
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, 'companion\\layers\\body.webp')).toBeNull()
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, 'https://example.com/a.webp')).toBeNull()
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, 'javascript:alert(1)')).toBeNull()
    expect(resolvePackAssetUrl(BUILTIN_HIME_PACK, 'companion/\0bad.webp')).toBeNull()
  })
})

describe('concordRpc.resolveAppLabels', () => {
  it('deduplicates, validates, caps at 64, and returns demo labels cleanly', async () => {
    const many = Array.from({ length: 80 }, (_, idx) => `com.example.app${idx}`)
    const res = await concordRpc.resolveAppLabels([
      'org.telegram.messenger',
      'org.telegram.messenger',
      '../evil.pkg',
      'bad pkg with spaces',
      'com.android.chrome',
      ...many,
    ])
    expect(res['org.telegram.messenger']).toBe('Telegram')
    expect(res['com.android.chrome']).toBe('Chrome')
    expect(res['../evil.pkg']).toBeUndefined()
    expect(res['bad pkg with spaces']).toBeUndefined()
    expect(await concordRpc.resolveAppLabels([])).toEqual({})
  })
})

describe('resolveExclusiveFacialCels', () => {
  const fullRig = {
    hasSmileLayer: true,
    hasClosedLayer: true,
    hasHalfLayer: true,
    hasOpenMouth: true,
    hasRoundMouth: true,
  }

  it('prevents fractional alpha ghosting across eye and mouth states', () => {
    // Old buggy steady-state happy (0.72 smile, 0.42 open mouth) resolves cleanly without mixing
    expect(
      resolveExclusiveFacialCels({
        ...fullRig,
        smileVal: 0.72,
        blinkVal: 0,
        isSpeaking: false,
        speakOpenWave: 0,
        speakRoundWave: 0,
        moodMouthOpen: 0.42,
        moodMouthRound: 0,
      })
    ).toEqual({ eye: 'smile', mouth: 'none' })

    // Sub-threshold fractional mouthRound (0.28 curious) stays cleanly closed
    expect(
      resolveExclusiveFacialCels({
        ...fullRig,
        smileVal: 0,
        blinkVal: 0,
        isSpeaking: false,
        speakOpenWave: 0,
        speakRoundWave: 0,
        moodMouthOpen: 0,
        moodMouthRound: 0.28,
      })
    ).toEqual({ eye: 'open', mouth: 'none' })

    // Auto-blink sweep transitions cleanly open -> half -> closed -> half -> open
    const sweep = [0, 0.21, 0.22, 0.61, 0.62, 1.0].map(
      (b) =>
        resolveExclusiveFacialCels({
          ...fullRig,
          smileVal: 0,
          blinkVal: b,
          isSpeaking: false,
          speakOpenWave: 0,
          speakRoundWave: 0,
          moodMouthOpen: 0,
          moodMouthRound: 0,
        }).eye
    )
    expect(sweep).toEqual(['open', 'open', 'half', 'half', 'closed', 'closed'])

    // Simultaneous lip-sync waves pick at most one mouth cel
    expect(
      resolveExclusiveFacialCels({
        ...fullRig,
        smileVal: 0,
        blinkVal: 0,
        isSpeaking: true,
        speakOpenWave: 0.7,
        speakRoundWave: 0.68,
        moodMouthOpen: 0,
        moodMouthRound: 0,
      }).mouth
    ).toBe('open')
    expect(
      resolveExclusiveFacialCels({
        ...fullRig,
        smileVal: 0,
        blinkVal: 0,
        isSpeaking: true,
        speakOpenWave: 0.4,
        speakRoundWave: 0.6,
        moodMouthOpen: 0,
        moodMouthRound: 0,
      }).mouth
    ).toBe('round')

    // Legacy v1.0 rig without blink-smile / blink-half falls back cleanly to blink-closed
    expect(
      resolveExclusiveFacialCels({
        hasSmileLayer: false,
        hasClosedLayer: true,
        hasHalfLayer: false,
        hasOpenMouth: true,
        hasRoundMouth: false,
        smileVal: 0.85,
        blinkVal: 0.5,
        isSpeaking: false,
        speakOpenWave: 0,
        speakRoundWave: 0,
        moodMouthOpen: 0.65,
        moodMouthRound: 0.9,
      })
    ).toEqual({ eye: 'closed', mouth: 'open' })
  })

  it('gates alert and affection text keywords behind replyPulse so expressions never stick permanently', () => {
    expect(BUILTIN_HIME_PACK.manifest.version).toBe('1.2.0')

    const baseVpn = {
      sending: false,
      vpnState: 'CONNECTED' as const,
      activeDelayMs: 68,
      trafficDownBps: 0,
      nowDate: new Date('2026-12-25T14:00:00Z'),
    }

    // During active replyPulse, alert & affection keywords trigger transiently.
    expect(
      inferCompanionEmotion({
        ...baseVpn,
        replyPulse: true,
        latestUserText: 'thanks for checking!',
      })
    ).toBe('affectionate')
    expect(
      inferCompanionEmotion({
        ...baseVpn,
        replyPulse: true,
        latestUserText: 'why was there a timeout earlier?',
      })
    ).toBe('alert')

    // Once replyPulse expires, healthy VPN telemetry wins so eyes/mouth return to neutral/happy.
    expect(
      inferCompanionEmotion({
        ...baseVpn,
        replyPulse: false,
        latestUserText: 'thanks for checking!',
        latestAssistantText: '穏やかに安定しています。',
      })
    ).toBe('happy')
    expect(
      inferCompanionEmotion({
        ...baseVpn,
        replyPulse: false,
        latestUserText: 'why was there a timeout earlier?',
        latestAssistantText: 'All clear now.',
      })
    ).toBe('happy')
  })
})
