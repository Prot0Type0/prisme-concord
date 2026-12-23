import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import {
  extractPackZipBytes,
  parsePackZipBytes,
  pickCompanionDialogue,
  pickVariantForTheme,
  resolveEffectiveLayers,
  resolvePackAssetUrl,
  sanitizeZipRelativePath,
} from '../pack-loader'

describe('pack-loader streaming unzip & security', () => {
  it('sanitizes relative paths and rejects traversal / absolute / Windows backslash paths', () => {
    expect(sanitizeZipRelativePath('companion/layers/body.webp')).toBe('companion/layers/body.webp')
    expect(sanitizeZipRelativePath('./pack.json')).toBe('pack.json')
    expect(sanitizeZipRelativePath('../escape.png')).toBeNull()
    expect(sanitizeZipRelativePath('a/../../b.png')).toBeNull()
    expect(sanitizeZipRelativePath('/etc/passwd')).toBeNull()
    expect(sanitizeZipRelativePath('C:\\Windows\\win.ini')).toBeNull()
    expect(sanitizeZipRelativePath('companion\\bad.png')).toBeNull()
    expect(sanitizeZipRelativePath('http://example.com/a.png')).toBeNull()
  })

  it('parses a valid schemaVersion 1 pack and filters out disallowed file extensions', () => {
    const manifest = {
      schemaVersion: 1,
      id: 'unit-test-pack',
      name: 'Unit Test Pack',
      author: 'QA',
      accentHex: '#C8A97E',
      companion: {
        displayName: 'Rig',
        live2dManifest: 'companion/manifest.json',
      },
    }
    const rig = {
      schemaVersion: 1,
      renderer: 'soft-mesh-v1',
      canvasWidth: 832,
      canvasHeight: 1248,
      layers: [{ id: 'body', file: 'layers/body.png', z: 10 }],
    }
    const zipped = zipSync({
      'pack.json': strToU8(JSON.stringify(manifest)),
      'companion/manifest.json': strToU8(JSON.stringify(rig)),
      'companion/layers/body.png': new Uint8Array([137, 80, 78, 71]),
      'malicious.js': strToU8('alert(1)'),
      'payload.html': strToU8('<script>evil()</script>'),
    })

    const files = extractPackZipBytes(zipped)
    expect(files.has('pack.json')).toBe(true)
    expect(files.has('companion/layers/body.png')).toBe(true)
    expect(files.has('malicious.js')).toBe(false)
    expect(files.has('payload.html')).toBe(false)

    const pack = parsePackZipBytes(zipped)
    expect(pack.id).toBe('unit-test-pack')
    expect(pack.live2dRig?.layers).toHaveLength(1)
    expect(pack.resolvedAssets?.['companion/layers/body.png']).toMatch(/^blob:/)
  })

  it('rejects Zip-Slip traversal entries during streaming extraction', () => {
    const zipped = zipSync({
      'pack.json': strToU8(JSON.stringify({ schemaVersion: 1, id: 'bad', name: 'Bad' })),
      '../evil.png': new Uint8Array([1, 2, 3]),
    })
    expect(() => extractPackZipBytes(zipped)).toThrow(/Zip-Slip/i)
  })

  it('enforces actual decompressed byte limit even on highly compressible zip-bomb payloads', () => {
    // 64 KiB of zeros compresses to ~100 bytes, proving streaming checks ACTUAL inflated bytes
    const bigZeroPayload = new Uint8Array(64 * 1024)
    const zipped = zipSync({
      'pack.json': strToU8(JSON.stringify({ schemaVersion: 1, id: 'bomb', name: 'Bomb' })),
      'wallpapers/huge.png': bigZeroPayload,
    })
    expect(zipped.byteLength).toBeLessThan(2048)
    expect(() =>
      extractPackZipBytes(zipped, { maxSingleFileBytes: 16 * 1024, maxTotalBytes: 32 * 1024 })
    ).toThrow(/exceeds/i)
  })

  it('rejects archives exceeding the maximum file count limit', () => {
    const entries: Record<string, Uint8Array> = {
      'pack.json': strToU8(JSON.stringify({ schemaVersion: 1, id: 'many', name: 'Many' })),
    }
    for (let i = 0; i < 6; i++) {
      entries[`layers/f${i}.png`] = new Uint8Array([1, 2, 3])
    }
    const zipped = zipSync(entries)
    expect(() => extractPackZipBytes(zipped, { maxFiles: 5 })).toThrow(/too many files/i)
  })

  it('parses Companion Pack v1.1 dialogues, themeHint variants, and interaction safely', () => {
    const manifest = {
      schemaVersion: 1,
      id: 'v11-pack',
      name: 'V1.1 Pack',
      companion: {
        displayName: 'Prism Rig',
        live2dManifest: 'companion/manifest.json',
      },
    }
    const rig = {
      schemaVersion: 1,
      renderer: 'soft-mesh-v1',
      canvasWidth: 832,
      canvasHeight: 1248,
      layers: [{ id: 'body', file: 'layers/body.png', z: 10 }],
      variants: {
        day: { label: 'Daylight', themeHint: 'light', overrides: {} },
        night: { label: 'Moonlight', themeHint: 'dark', overrides: {} },
      },
      dialogues: {
        connected: {
          en: ['Steady <b>link</b>\u202e'],
          'zh-CN': ['连接稳定'],
        },
        headPat: ['Warm breeze!'],
      },
      interaction: { headZoneV: [0, 0.36], gyroScale: 1.2 },
    }
    const zipped = zipSync({
      'pack.json': strToU8(JSON.stringify(manifest)),
      'companion/manifest.json': strToU8(JSON.stringify(rig)),
      'companion/layers/body.png': new Uint8Array([137, 80, 78, 71]),
    })
    const pack = parsePackZipBytes(zipped)
    expect(pack.live2dRig?.interaction).toEqual({ headZoneV: [0, 0.36], gyroScale: 1.2 })
    expect(pickVariantForTheme(pack.live2dRig, false)).toBe('day')
    expect(pickVariantForTheme(pack.live2dRig, true)).toBe('night')
    const enLine = pickCompanionDialogue(pack.live2dRig?.dialogues, 'connected', 'en', 'fallback')
    expect(enLine).not.toMatch(/[<>]/)
    expect(enLine).not.toContain('\u202e')
    expect(enLine).toContain('Steady')
    expect(pickCompanionDialogue(pack.live2dRig?.dialogues, 'connected', 'zh-CN', 'fallback')).toBe(
      '连接稳定'
    )
    expect(pickCompanionDialogue(pack.live2dRig?.dialogues, 'headPat', 'ja', 'fallback')).toBe(
      'Warm breeze!'
    )
  })

  it('resolves dialogue locale prefixes (en-US/zh/ja-JP) and sanitizes sprite-only pack.json dialogues', () => {
    const longUnsafe = `Hello <script>bad</script>\u202e ${'a'.repeat(160)}`
    const manifest = {
      schemaVersion: 1,
      id: 'sprite-only-pack',
      name: 'Sprite Only Pack',
      companion: {
        displayName: 'Sprite',
        fallbackSprite: 'companion/idle.png',
        dialogues: {
          connected: {
            'en-US': [longUnsafe],
            zh: ['中文前缀命中\u0007'],
            'ja-JP': ['日本語プレフィックス<b>OK</b>'],
          },
        },
      },
    }
    const zipped = zipSync({
      'pack.json': strToU8(JSON.stringify(manifest)),
      'companion/idle.png': new Uint8Array([137, 80, 78, 71]),
    })
    const pack = parsePackZipBytes(zipped)

    // Stored manifest.companion.dialogues must already be normalized & sanitized
    const enResolved = pickCompanionDialogue(
      pack.manifest.companion?.dialogues,
      'connected',
      'en',
      'fallback'
    )
    expect(enResolved.length).toBeLessThanOrEqual(120)
    expect(enResolved).not.toMatch(/[<>]/)
    expect(enResolved).not.toContain('\u202e')
    expect(enResolved).toContain('Hello')

    expect(
      pickCompanionDialogue(pack.manifest.companion?.dialogues, 'connected', 'zh-CN', 'fallback')
    ).toBe('中文前缀命中')
    expect(
      pickCompanionDialogue(pack.manifest.companion?.dialogues, 'connected', 'ja', 'fallback')
    ).toBe('日本語プレフィックスbOK/b')

    // Even unparsed native-pack raw dialogues passed directly to pickCompanionDialogue resolve & sanitize
    expect(
      pickCompanionDialogue(
        { connected: { 'en-GB': ['Safe <tag> British'] } as unknown as Record<string, string[]> },
        'connected',
        'en',
        'fallback'
      )
    ).toBe('Safe tag British')

    // v0.2.5 personaHint sanitization (<= 400 chars, strips HTML/control/bidi)
    const personaManifest = {
      schemaVersion: 1,
      id: 'persona-pack',
      name: 'Persona Pack',
      companion: {
        displayName: 'Guide',
        personaHint: `Calm <i>neutral</i> helper\u202e ${'x'.repeat(420)}`,
      },
    }
    const personaZip = zipSync({ 'pack.json': strToU8(JSON.stringify(personaManifest)) })
    const parsedPersona = parsePackZipBytes(personaZip)
    const hint = parsedPersona.manifest.companion?.personaHint ?? ''
    expect(hint.length).toBeLessThanOrEqual(400)
    expect(hint).not.toMatch(/[<>]/)
    expect(hint).not.toContain('\u202e')
    expect(hint).toContain('Calm')
  })

  it('rejects external/cross-pack URLs in resolvePackAssetUrl, drops unresolved object overrides, and revokes blobs on parse failure', () => {
    const nativePack = {
      id: 'alpha-pack',
      name: 'Alpha',
      baseUrl: '/packs/alpha-pack/',
      manifest: { schemaVersion: 1, id: 'alpha-pack', name: 'Alpha' },
      source: 'native' as const,
    }
    expect(resolvePackAssetUrl(nativePack, 'https://evil.example.com/track.png')).toBeNull()
    expect(resolvePackAssetUrl(nativePack, 'http://127.0.0.1/leak.png')).toBeNull()
    expect(resolvePackAssetUrl(nativePack, 'blob:https://evil.example.com/123')).toBeNull()
    expect(resolvePackAssetUrl(nativePack, '/packs/other-pack/secret.png')).toBeNull()
    expect(resolvePackAssetUrl(nativePack, '/packs/alpha-pack/../other/secret.png')).toBeNull()
    expect(resolvePackAssetUrl(nativePack, '/packs/alpha-pack/companion/idle.png')).toBe(
      '/packs/alpha-pack/companion/idle.png'
    )

    const rig = {
      schemaVersion: 1,
      layers: [{ id: 'body', file: 'layers/body.png', z: 10 }],
      variants: {
        alt: {
          label: 'Alt',
          overrides: {
            body: { file: 'https://evil.example.com/injected.png', opacity: 0.8 },
          },
        },
      },
    }
    const zippedOverride = zipSync({
      'pack.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          id: 'ov-pack',
          name: 'Override Test',
          companion: { live2dManifest: 'companion/manifest.json' },
        })
      ),
      'companion/manifest.json': strToU8(JSON.stringify(rig)),
      'companion/layers/body.png': new Uint8Array([137, 80, 78, 71]),
    })
    const parsedOv = parsePackZipBytes(zippedOverride)
    expect(parsedOv.live2dRig?.variants?.alt.overrides?.body).toBeUndefined()

    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL')
    const brokenZip = zipSync({
      'pack.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          id: 'broken-pack',
          name: 'Broken',
          wallpapers: { mobileDay: 'wallpapers/day.png' },
          companion: { live2dManifest: 'companion/manifest.json' },
        })
      ),
      'wallpapers/day.png': new Uint8Array([137, 80, 78, 71]),
      'companion/manifest.json': strToU8('{not valid json'),
    })
    expect(() => parsePackZipBytes(brokenZip)).toThrow()
    expect(revokeSpy).toHaveBeenCalled()
    revokeSpy.mockRestore()
  })

  it('preserves base layer texture when variant object override has empty file/src and strips LRM/RLM/ALM bidi controls', () => {
    const rig = {
      schemaVersion: 1,
      layers: [{ id: 'body', file: 'layers/body.png', z: 10, opacity: 1 }],
      variants: {
        soft: {
          label: 'Soft',
          overrides: {
            body: { file: '', opacity: 0.75 },
          },
        },
      },
      dialogues: {
        connected: { en: ['Hi\u061c\u200e\u200f there'] },
      },
    }
    const zipped = zipSync({
      'pack.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          id: 'empty-ov-pack',
          name: 'Empty Override Pack',
          companion: { live2dManifest: 'companion/manifest.json' },
        })
      ),
      'companion/manifest.json': strToU8(JSON.stringify(rig)),
      'companion/layers/body.png': new Uint8Array([137, 80, 78, 71]),
    })
    const pack = parsePackZipBytes(zipped)
    const layers = resolveEffectiveLayers(pack.live2dRig!, 'soft')
    expect(layers).toHaveLength(1)
    expect(layers[0].file).toMatch(/^blob:/)
    expect(layers[0].opacity).toBe(0.75)

    const line = pickCompanionDialogue(pack.live2dRig?.dialogues, 'connected', 'en', 'fallback')
    expect(line).toBe('Hi there')
  })

  it('ignores __MACOSX/ and ._* metadata without counting toward file limits and unwraps single top-level folder zips', () => {
    const manifest = {
      schemaVersion: 1,
      id: 'wrapped-pack',
      name: 'Wrapped Pack',
      companion: {
        displayName: 'Wrapped',
        live2dManifest: 'companion/manifest.json',
      },
    }
    const rig = {
      schemaVersion: 1,
      renderer: 'soft-mesh-v1',
      layers: [{ id: 'body', file: 'layers/body.png', z: 10 }],
    }
    const zipped = zipSync({
      '__MACOSX/._pack.json': new Uint8Array([0, 5, 22, 7]),
      '__MACOSX/my-pack/._body.png': new Uint8Array([0, 5, 22, 7]),
      'my-pack/.DS_Store': new Uint8Array([1, 2, 3]),
      'my-pack/._hidden.png': new Uint8Array([1, 2, 3]),
      'my-pack/pack.json': strToU8(JSON.stringify(manifest)),
      'my-pack/companion/manifest.json': strToU8(JSON.stringify(rig)),
      'my-pack/companion/layers/body.png': new Uint8Array([137, 80, 78, 71]),
    })

    // Only 3 real files exist; macOS metadata entries must not trip maxFiles=3
    const extracted = extractPackZipBytes(zipped, { maxFiles: 3 })
    expect(extracted.size).toBe(3)
    expect(extracted.has('pack.json')).toBe(true)
    expect(extracted.has('companion/layers/body.png')).toBe(true)

    const pack = parsePackZipBytes(zipped, { maxFiles: 3 })
    expect(pack.id).toBe('wrapped-pack')
    expect(pack.live2dRig?.layers).toHaveLength(1)
  })
})
