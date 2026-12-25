import type { InstalledPack } from './types'

export const PRESET_HIME_PACK_ID = '__preset_prisme_hime__'
export const ACTIVE_PRESET_STORAGE_KEY = 'prisme-active-preset-pack-v1'
export const NONE_PACK_STORAGE_VAL = '__none__'

export function loadPresetAvatarEnabled(): boolean {
  try {
    const raw = localStorage.getItem(ACTIVE_PRESET_STORAGE_KEY)
    return raw !== NONE_PACK_STORAGE_VAL
  } catch {
    return true
  }
}

export function savePresetAvatarEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(
      ACTIVE_PRESET_STORAGE_KEY,
      enabled ? PRESET_HIME_PACK_ID : NONE_PACK_STORAGE_VAL
    )
  } catch {
    // ignore storage errors
  }
}

export const BUILTIN_HIME_PACK: InstalledPack = {
  id: PRESET_HIME_PACK_ID,
  name: 'Hime · Prisme',
  author: 'Prisme Concord',
  accentHex: undefined,
  baseUrl: './presets/prisme-hime',
  source: 'preset',
  manifest: {
    schemaVersion: 1,
    id: PRESET_HIME_PACK_ID,
    name: 'Hime · Prisme',
    version: '1.2.0',
    author: 'Prisme Concord',
    license: 'CC-BY-4.0',
    companion: {
      displayName: 'Hime',
      live2dManifest: 'companion/manifest.json',
      fallbackSprite: 'companion/sprites/idle.webp',
      defaultVariant: 'daylight',
      variants: [
        { id: 'daylight', label: 'Champagne Pearl', themeHint: 'light' },
        { id: 'obsidian', label: 'Obsidian Night', themeHint: 'dark' },
      ],
    },
  },
}

export const BUILTIN_PRESET_PACK: InstalledPack = BUILTIN_HIME_PACK
