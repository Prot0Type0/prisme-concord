import { resolveGlassSpringEasing } from './glass-optics'
import type { OpticalPreferences, ThemeMode } from './types'

export interface AccentPreset {
  id: string
  name: string
  lightHex: string
  darkHex: string
  softLight: string
  softDark: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  {
    id: 'champagne',
    name: 'Champagne Gold',
    lightHex: '#A67C46',
    darkHex: '#D8B47E',
    softLight: 'rgba(166, 124, 70, 0.14)',
    softDark: 'rgba(216, 180, 126, 0.18)',
  },
  {
    id: 'rosewood',
    name: 'Burnished Clay',
    lightHex: '#A45A4E',
    darkHex: '#D6897B',
    softLight: 'rgba(164, 90, 78, 0.14)',
    softDark: 'rgba(214, 137, 123, 0.18)',
  },
  {
    id: 'sapphire',
    name: 'Prism Sapphire',
    lightHex: '#2563EB',
    darkHex: '#60A5FA',
    softLight: 'rgba(37, 99, 235, 0.13)',
    softDark: 'rgba(96, 165, 250, 0.18)',
  },
  {
    id: 'verdigris',
    name: 'Jade Verdigris',
    lightHex: '#1D8468',
    darkHex: '#3FC19B',
    softLight: 'rgba(29, 132, 104, 0.13)',
    softDark: 'rgba(63, 193, 155, 0.18)',
  },
  {
    id: 'iris',
    name: 'Slate Iris',
    lightHex: '#5B50C6',
    darkHex: '#948BF5',
    softLight: 'rgba(91, 80, 198, 0.13)',
    softDark: 'rgba(148, 139, 245, 0.18)',
  },
]

const PREFS_KEY = 'prisme-optical-prefs-v1'
const THEME_KEY = 'prisme-theme-mode'

export const DEFAULT_OPTICAL_PREFS: OpticalPreferences = {
  themeMode: 'light',
  accentId: 'champagne',
  glassTint: 48,
  glassBlur: 5,
  backdropIntensity: 82,
  reducedEffects: false,
  tabTransition: 'slide',
  labEnabled: false,
}

export function sanitizeOpticalPrefs(
  raw: Partial<OpticalPreferences> | null | undefined,
  base: OpticalPreferences = DEFAULT_OPTICAL_PREFS
): OpticalPreferences {
  const themeMode: ThemeMode =
    raw?.themeMode === 'light' || raw?.themeMode === 'dark' || raw?.themeMode === 'system'
      ? raw.themeMode
      : base.themeMode
  const accentId =
    typeof raw?.accentId === 'string' && ACCENT_PRESETS.some((p) => p.id === raw.accentId)
      ? raw.accentId
      : base.accentId
  const glassTint =
    typeof raw?.glassTint === 'number' && Number.isFinite(raw.glassTint)
      ? Math.max(0, Math.min(100, raw.glassTint))
      : base.glassTint
  const glassBlur =
    typeof raw?.glassBlur === 'number' && Number.isFinite(raw.glassBlur)
      ? Math.max(0, Math.min(12, raw.glassBlur))
      : base.glassBlur
  const backdropIntensity =
    typeof raw?.backdropIntensity === 'number' && Number.isFinite(raw.backdropIntensity)
      ? Math.max(0, Math.min(100, raw.backdropIntensity))
      : base.backdropIntensity
  const reducedEffects =
    typeof raw?.reducedEffects === 'boolean' ? raw.reducedEffects : base.reducedEffects
  const tabTransition =
    raw?.tabTransition === 'slide' || raw?.tabTransition === 'fade'
      ? raw.tabTransition
      : base.tabTransition ?? 'slide'
  const labEnabled =
    typeof raw?.labEnabled === 'boolean' ? raw.labEnabled : (base.labEnabled ?? false)
  return {
    themeMode,
    accentId,
    glassTint,
    glassBlur,
    backdropIntensity,
    reducedEffects,
    tabTransition,
    labEnabled,
  }
}

export function loadOpticalPrefs(): OpticalPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    const themeRaw = localStorage.getItem(THEME_KEY) as ThemeMode | null
    const parsed = raw ? (JSON.parse(raw) as Partial<OpticalPreferences>) : {}
    return sanitizeOpticalPrefs({
      ...parsed,
      themeMode: themeRaw ?? parsed.themeMode,
    })
  } catch {
    return { ...DEFAULT_OPTICAL_PREFS }
  }
}

export function saveOpticalPrefs(prefs: OpticalPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    localStorage.setItem(THEME_KEY, prefs.themeMode)
  } catch {
    // ignore storage errors
  }
}

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function isValidHexColor(hex?: string | null): hex is string {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim())
}

/**
 * Writes optical surface CSS custom properties strictly to `document.body.style` (NEVER
 * `document.documentElement.style`) so dragging Appearance sliders never triggers the
 * `MutationObserver(invalidateAll)` on `documentElement.style` in `liquid-glass/engine.ts`.
 */
export function applyOpticalSurfaceVars(
  isDark: boolean,
  prefs: Pick<OpticalPreferences, 'glassTint' | 'glassBlur' | 'backdropIntensity'>
): void {
  if (typeof document === 'undefined' || !document.body) return
  const body = document.body
  const tintAlpha = Math.max(0.18, Math.min(0.92, prefs.glassTint / 100))
  const elevatedAlpha = Math.min(0.84, Math.max(0.34, tintAlpha + 0.06))
  const subpanelAlpha = isDark
    ? Math.max(0.05, tintAlpha * 0.20)
    : Math.max(0.20, tintAlpha * 0.56)
  const blurPx = Math.round(Math.max(0, Math.min(12, prefs.glassBlur)) * 2)
  const wallpaperOpacity = Math.max(0, Math.min(1, prefs.backdropIntensity / 100))
  const scrimTop = 0.06 + (1 - wallpaperOpacity) * 0.14
  const scrimMid = 0.10 + (1 - wallpaperOpacity) * 0.16
  const scrimBottom = 0.18 + (1 - wallpaperOpacity) * 0.22

  // Align base RGB to HERO_OPTICS.tintColor (#FFF8EE / #121721) so CSS crystal and WebGL2 unify.
  body.style.setProperty(
    '--prisme-bg-panel',
    isDark
      ? `rgba(18, 23, 33, ${tintAlpha.toFixed(2)})`
      : `rgba(255, 248, 238, ${tintAlpha.toFixed(2)})`
  )
  body.style.setProperty(
    '--prisme-bg-elevated',
    isDark
      ? `rgba(18, 23, 33, ${elevatedAlpha.toFixed(2)})`
      : `rgba(255, 248, 238, ${elevatedAlpha.toFixed(2)})`
  )
  body.style.setProperty(
    '--prisme-bg-subpanel',
    `rgba(255, 255, 255, ${subpanelAlpha.toFixed(2)})`
  )
  body.style.setProperty('--prisme-panel-blur', `${blurPx}px`)
  body.style.setProperty('--prisme-backdrop-strength', wallpaperOpacity.toFixed(2))
  body.style.setProperty('--prisme-wallpaper-opacity', wallpaperOpacity.toFixed(2))
  body.style.setProperty('--prisme-scrim-top', scrimTop.toFixed(2))
  body.style.setProperty('--prisme-scrim-mid', scrimMid.toFixed(2))
  body.style.setProperty('--prisme-scrim-bottom', scrimBottom.toFixed(2))
  body.dataset.blurZero = blurPx === 0 ? 'true' : 'false'
  body.dataset.glassThin = tintAlpha < 0.42 ? 'true' : 'false'
}

/**
 * Writes the resolved Liquid Glass spring curve strictly onto `document.body.style`
 * (never `documentElement.style`, preventing `liquid-glass/engine.ts` invalidation storms).
 */
export function applyMotionSpringVar(): void {
  if (typeof document === 'undefined' || !document.body) return
  document.body.style.setProperty('--ease-glass-spring', resolveGlassSpringEasing())
}

export function applyLiteMode(reducedEffects: boolean): void {
  if (typeof document === 'undefined' || !document.body) return
  document.body.dataset.liteMode = reducedEffects ? 'true' : 'false'
}

export function applyThemeToDocument(
  prefs: Pick<OpticalPreferences, 'themeMode' | 'accentId'>,
  overrideAccentHex?: string | null
): { isDark: boolean; accentHex: string } {
  const isDark = resolveIsDark(prefs.themeMode)
  const root = document.documentElement

  // Strict explicit color-scheme sync prevents light-mode dark tone inversion in Liquid Glass.
  const nextTheme = isDark ? 'dark' : 'light'
  if (root.classList.contains('dark') !== isDark) root.classList.toggle('dark', isDark)
  if (root.dataset.theme !== nextTheme) root.dataset.theme = nextTheme
  if (root.style.colorScheme !== nextTheme) root.style.colorScheme = nextTheme

  const preset = ACCENT_PRESETS.find((a) => a.id === prefs.accentId) ?? ACCENT_PRESETS[0]
  const hasOverride = isValidHexColor(overrideAccentHex)
  const accentHex = hasOverride
    ? overrideAccentHex!.trim()
    : isDark
      ? preset.darkHex
      : preset.lightHex

  let softAccent = isDark ? preset.softDark : preset.softLight
  if (hasOverride) {
    const clean = accentHex.slice(1)
    const full =
      clean.length === 3
        ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
        : clean
    const r = parseInt(full.slice(0, 2), 16)
    const g = parseInt(full.slice(2, 4), 16)
    const b = parseInt(full.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      softAccent = `rgba(${r}, ${g}, ${b}, ${isDark ? 0.18 : 0.14})`
    }
  }
  const glassSurface = isDark ? '#141821' : '#EFE9DE'
  if (root.style.getPropertyValue('--prisme-accent') !== accentHex) {
    root.style.setProperty('--prisme-accent', accentHex)
  }
  if (root.style.getPropertyValue('--prisme-accent-soft') !== softAccent) {
    root.style.setProperty('--prisme-accent-soft', softAccent)
  }
  if (root.style.getPropertyValue('--glass-surface') !== glassSurface) {
    root.style.setProperty('--glass-surface', glassSurface)
  }

  return { isDark, accentHex }
}
