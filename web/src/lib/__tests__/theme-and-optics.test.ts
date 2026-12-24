import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CRYSTAL_GLASS_OPTICS,
  GLASS_SPRING_SETTLE_EASING,
  HERO_OPTICS,
  MODAL_OPTICS,
  resolveGlassSpringEasing,
} from '../glass-optics'
import { DEFAULT_OPTICAL_PREFS, sanitizeOpticalPrefs } from '../theme'

describe('theme defaults and optical preference sanitization', () => {
  it('exposes calibrated v0.5.0 defaults with Concord Lab opted out', () => {
    expect(DEFAULT_OPTICAL_PREFS.glassTint).toBe(48)
    expect(DEFAULT_OPTICAL_PREFS.glassBlur).toBe(5)
    expect(DEFAULT_OPTICAL_PREFS.labEnabled).toBe(false)
    expect(DEFAULT_OPTICAL_PREFS.reducedEffects).toBe(false)
    expect(DEFAULT_OPTICAL_PREFS.tabTransition).toBe('slide')
  })

  it('preserves explicit labEnabled values and clamps numeric optical bounds', () => {
    const enabled = sanitizeOpticalPrefs({
      labEnabled: true,
      glassTint: 140,
      glassBlur: 99,
      backdropIntensity: -15,
    })
    expect(enabled.labEnabled).toBe(true)
    expect(enabled.glassTint).toBe(100)
    expect(enabled.glassBlur).toBe(12)
    expect(enabled.backdropIntensity).toBe(0)

    const disabled = sanitizeOpticalPrefs(
      {
        labEnabled: false,
        glassTint: -5,
        glassBlur: -2,
        backdropIntensity: 250,
      },
      { ...DEFAULT_OPTICAL_PREFS, labEnabled: true }
    )
    expect(disabled.labEnabled).toBe(false)
    expect(disabled.glassTint).toBe(0)
    expect(disabled.glassBlur).toBe(0)
    expect(disabled.backdropIntensity).toBe(100)
  })

  it('falls back to base values when persisted preferences contain invalid or missing fields', () => {
    const base = { ...DEFAULT_OPTICAL_PREFS, labEnabled: true, glassTint: 64, glassBlur: 7 }
    const sanitized = sanitizeOpticalPrefs(
      {
        themeMode: 'invalid' as unknown as 'light',
        accentId: 'nonexistent',
        glassTint: Number.NaN,
        glassBlur: Number.POSITIVE_INFINITY,
        backdropIntensity: Number.NaN,
        tabTransition: 'zoom' as unknown as 'slide',
      },
      base
    )

    expect(sanitized.themeMode).toBe(base.themeMode)
    expect(sanitized.accentId).toBe(base.accentId)
    expect(sanitized.glassTint).toBe(64)
    expect(sanitized.glassBlur).toBe(7)
    expect(sanitized.backdropIntensity).toBe(base.backdropIntensity)
    expect(sanitized.tabTransition).toBe(base.tabTransition)
    expect(sanitized.labEnabled).toBe(true)
  })
})

describe('Liquid Glass optics dark-mode contract and spring easing', () => {
  const originalCSS = globalThis.CSS

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'CSS', {
      value: originalCSS,
      writable: true,
      configurable: true,
    })
  })

  it('omits top-level tintColor on shared presets so Dark Mode dark.* optics are never shadowed', () => {
    for (const [name, preset] of [
      ['HERO_OPTICS', HERO_OPTICS],
      ['MODAL_OPTICS', MODAL_OPTICS],
      ['CRYSTAL_GLASS_OPTICS', CRYSTAL_GLASS_OPTICS],
    ] as const) {
      expect(preset.tintColor, `${name} must not set top-level tintColor`).toBeUndefined()
      expect(preset.dark?.tintColor, `${name}.dark.tintColor`).toBe('#121721')
      expect(preset.dark?.borderColor, `${name}.dark.borderColor`).toBe('#FFF8EC')
      expect(preset.dark?.borderAlpha, `${name}.dark.borderAlpha`).toBeGreaterThan(0)
      expect(preset.dark?.outlineAlpha, `${name}.dark.outlineAlpha`).toBeGreaterThan(0)
    }
  })

  it('resolves CSS linear() spring easing when supported and falls back smoothly otherwise', () => {
    Object.defineProperty(globalThis, 'CSS', {
      value: { supports: vi.fn(() => true) },
      writable: true,
      configurable: true,
    })
    expect(resolveGlassSpringEasing()).toBe(GLASS_SPRING_SETTLE_EASING)
    expect(GLASS_SPRING_SETTLE_EASING.startsWith('linear(')).toBe(true)

    Object.defineProperty(globalThis, 'CSS', {
      value: { supports: vi.fn(() => false) },
      writable: true,
      configurable: true,
    })
    expect(resolveGlassSpringEasing()).toBe('cubic-bezier(0.22, 1, 0.36, 1)')

    Object.defineProperty(globalThis, 'CSS', {
      value: undefined,
      writable: true,
      configurable: true,
    })
    expect(resolveGlassSpringEasing()).toBe('cubic-bezier(0.22, 1, 0.36, 1)')
  })
})
