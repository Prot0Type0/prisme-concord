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
  glassTint: 78,
  glassBlur: 3,
  backdropIntensity: 70,
  reducedEffects: false,
}

export function loadOpticalPrefs(): OpticalPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    const themeRaw = localStorage.getItem(THEME_KEY) as ThemeMode | null
    const parsed = raw ? (JSON.parse(raw) as Partial<OpticalPreferences>) : {}
    return {
      themeMode: themeRaw ?? parsed.themeMode ?? DEFAULT_OPTICAL_PREFS.themeMode,
      accentId: parsed.accentId ?? DEFAULT_OPTICAL_PREFS.accentId,
      glassTint: typeof parsed.glassTint === 'number' ? parsed.glassTint : DEFAULT_OPTICAL_PREFS.glassTint,
      glassBlur: typeof parsed.glassBlur === 'number' ? parsed.glassBlur : DEFAULT_OPTICAL_PREFS.glassBlur,
      backdropIntensity:
        typeof parsed.backdropIntensity === 'number'
          ? parsed.backdropIntensity
          : DEFAULT_OPTICAL_PREFS.backdropIntensity,
      reducedEffects: Boolean(parsed.reducedEffects),
    }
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

export function applyThemeToDocument(
  prefs: OpticalPreferences,
  overrideAccentHex?: string | null
): { isDark: boolean; accentHex: string } {
  const isDark = resolveIsDark(prefs.themeMode)
  const root = document.documentElement

  // Strict explicit color-scheme sync prevents light-mode dark tone inversion in Liquid Glass.
  root.classList.toggle('dark', isDark)
  root.dataset.theme = isDark ? 'dark' : 'light'
  root.style.colorScheme = isDark ? 'dark' : 'light'

  const preset = ACCENT_PRESETS.find((a) => a.id === prefs.accentId) ?? ACCENT_PRESETS[0]
  const accentHex = isValidHexColor(overrideAccentHex)
    ? overrideAccentHex.trim()
    : isDark
      ? preset.darkHex
      : preset.lightHex

  root.style.setProperty('--prisme-accent', accentHex)
  root.style.setProperty('--prisme-accent-soft', isDark ? preset.softDark : preset.softLight)
  root.style.setProperty('--prisme-backdrop-strength', `${(prefs.backdropIntensity / 100).toFixed(2)}`)
  root.style.setProperty('--glass-surface', isDark ? '#0D1017' : '#F4EFE6')

  return { isDark, accentHex }
}
