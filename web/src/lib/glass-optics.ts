import type { GlassOptics } from '@/components/liquid-glass/glass-layer'
import { SPRINGS, stepSpring } from '@/components/liquid-glass/engine'

/**
 * Calibrated Liquid Glass optical presets for Champagne Pearl (Light) and Obsidian Prism (Dark).
 * Passed via the public `optics` prop on verbatim `liquid-glass` components.
 */
export const HERO_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.22,
  refraction: 1.6,
  dispersion: 0.34,
  rimShine: 0.55,
  zoom: 1,
  saturation: 1.55,
  frostEdge: 1.2,
  mirror: 0,
  dark: {
    tintColor: '#121721',
    borderColor: '#FFF8EC',
    borderAlpha: 0.28,
    outlineAlpha: 0.2,
  },
}

export const MODAL_OPTICS: GlassOptics = {
  ...HERO_OPTICS,
  dispersion: 0.25,
  rimShine: 0.5,
  mirror: 0,
  dark: {
    ...HERO_OPTICS.dark,
  },
}

export const CRYSTAL_GLASS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.2,
  refraction: 1.55,
  dispersion: 0.3,
  rimShine: 0.62,
  zoom: 1,
  saturation: 1.6,
  frostEdge: 1.15,
  mirror: 0,
  dark: {
    tintColor: '#121721',
    borderColor: '#FFF8EC',
    borderAlpha: 0.3,
    outlineAlpha: 0.22,
  },
}

export const POPOVER_GLASS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.24,
  refraction: 1.7,
  dispersion: 0.34,
  rimShine: 0.66,
  zoom: 1,
  saturation: 1.65,
  frostEdge: 1.22,
  frostMix: 1,
  mirror: 0,
  borderColor: '#FFFFFF',
  borderAlpha: 0.42,
  dark: {
    tintColor: '#131924',
    borderColor: '#FFF8EC',
    borderAlpha: 0.32,
    outlineAlpha: 0.22,
  },
}

export const BUTTON_GLASS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.2,
  refraction: 1.45,
  dispersion: 0.24,
  rimShine: 0.6,
  zoom: 1,
  saturation: 1.5,
  frostEdge: 1.1,
  mirror: 0,
  dark: {
    tintColor: '#121721',
    borderColor: '#FFF8EC',
    borderAlpha: 0.28,
    outlineAlpha: 0.2,
  },
}

/** Pearl / Obsidian resting pill background for `<GlassTabs highlightClassName>`. */
export const GLASS_TAB_HIGHLIGHT =
  'bg-[#FFFBF4] shadow-[0_1px_2px_rgba(45,36,26,0.08)] dark:bg-[#2A3140] dark:shadow-[0_1px_2px_rgba(0,0,0,0.45)]'

/**
 * Generates a smooth CSS `linear()` timing function sampled from the Liquid Glass kit's
 * exported `stepSpring` + `SPRINGS.slide` physics so tile settle animations match glass feel.
 */
export function buildSpringLinearEasing(samples = 24, durationSec = 0.42): string {
  const spring = { x: 0, v: 0 }
  const dt = durationSec / samples
  const points: string[] = ['0']
  for (let i = 1; i < samples; i++) {
    stepSpring(spring, 1, SPRINGS.slide, dt)
    points.push(spring.x.toFixed(4))
  }
  points.push('1')
  return `linear(${points.join(', ')})`
}

export const GLASS_SPRING_SETTLE_EASING = buildSpringLinearEasing(24, 0.42)
export const GLASS_SPRING_SETTLE_FALLBACK = 'cubic-bezier(0.34, 1.22, 0.64, 1)'

/**
 * Resolves the Liquid Glass spring easing curve when the browser supports CSS `linear()`,
 * falling back to a smooth zero-overshoot cubic-bezier for page and indicator transitions.
 */
export function resolveGlassSpringEasing(): string {
  if (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('transition-timing-function', GLASS_SPRING_SETTLE_EASING)
  ) {
    return GLASS_SPRING_SETTLE_EASING
  }
  return 'cubic-bezier(0.22, 1, 0.36, 1)'
}
