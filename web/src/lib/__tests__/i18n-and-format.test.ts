import { describe, expect, it } from 'vitest'
import { formatRelativeTime, splitSpeedParts } from '../format'
import { I18N_DICTIONARIES, type MessageKey } from '../i18n'

describe('i18n 3-locale parity and Japanese localization quality', () => {
  it('maintains identical non-empty key sets across en, zh-CN, and ja', () => {
    const enKeys = Object.keys(I18N_DICTIONARIES.en).sort()
    const zhKeys = Object.keys(I18N_DICTIONARIES['zh-CN']).sort()
    const jaKeys = Object.keys(I18N_DICTIONARIES.ja).sort()

    expect(zhKeys).toEqual(enKeys)
    expect(jaKeys).toEqual(enKeys)

    for (const locale of ['en', 'zh-CN', 'ja'] as const) {
      for (const key of enKeys as MessageKey[]) {
        expect(I18N_DICTIONARIES[locale][key].trim().length, `${locale}:${key}`).toBeGreaterThan(0)
      }
    }
  })

  it('removes Chinese literalisms from Japanese UI copy and aligns dock/rail labels', () => {
    const bannedJaFragments = [
      '策略組',
      '分アプリ',
      '解鎖',
      '軟体 WebGL',
      '直連',
      '覆写',
      '総覧',
      '配置既定',
      'コア遥測',
    ]
    for (const [key, text] of Object.entries(I18N_DICTIONARIES.ja)) {
      for (const bad of bannedJaFragments) {
        expect(text, `ja:${key} should not contain ${bad}`).not.toContain(bad)
      }
    }

    // Unified nav vocabulary across rail & dock
    expect(I18N_DICTIONARIES.ja['nav.companion']).toBe(I18N_DICTIONARIES.ja['nav.companion.short'])
    expect(I18N_DICTIONARIES.ja['nav.proxies']).toBe(I18N_DICTIONARIES.ja['nav.proxies.short'])

    // Required v0.3.0 keys exist across all 3 locales
    const requiredNewKeys: MessageKey[] = [
      'overview.addProfileToStart',
      'profiles.emptyTitle',
      'profiles.emptyDesc',
      'profiles.pasteUrl',
      'profiles.confirmDeepLinkTitle',
      'profiles.confirmDeepLinkDesc',
      'profiles.confirmDeleteConnected',
      'proxies.autoGroupHint',
      'proxies.directModeBanner',
      'proxies.switchToRule',
      'profiles.whitelistZeroWarning',
      'profiles.loadingApps',
      'profiles.clearSelected',
      'profiles.blacklistAction',
      'profiles.whitelistAction',
      'common.unsaved',
      'common.notProbed',
      'common.undo',
      'companion.shortPlaceholder',
      'companion.confirmClear',
      'network.mitmInstallSteps',
      'status.available',
      'status.blocked',
      'status.error',
      'errors.ipcConnecting',
      'errors.urlImportFailed',
      'errors.clipboardEmpty',
      'errors.clipboardUnavailable',
      'errors.invalidTestUrl',
      'errors.systemPromptTooLong',
      'toast.profileUpdated',
      'toast.profileDeleted',
      'companion.pillTitle',
      'lang.autoShort',
      'a11y.clear',
      'a11y.close',
      'a11y.zoomIn',
      'settings.cat.generalShort',
      'settings.cat.vpnShort',
      'settings.cat.coreShort',
      'settings.cat.appearanceShort',
      // v0.5.0 Concord Lab opt-in & back-navigation keys
      'settings.lab.title',
      'settings.lab.desc',
      'settings.lab.enable',
      'settings.lab.enableDesc',
      'settings.lab.open',
      'settings.lab.disabledToast',
      'network.backToSettings',
    ]
    for (const key of requiredNewKeys) {
      expect(I18N_DICTIONARIES.en[key]).toBeTruthy()
      expect(I18N_DICTIONARIES['zh-CN'][key]).toBeTruthy()
      expect(I18N_DICTIONARIES.ja[key]).toBeTruthy()
    }

    // Legacy label drift checks
    expect(I18N_DICTIONARIES['zh-CN']['settings.ai.enableDesc']).not.toContain('看板')
    expect(I18N_DICTIONARIES['zh-CN']['companion.aiNeedKey']).toContain('常规与语言')
    expect(I18N_DICTIONARIES.ja['companion.aiNeedKey']).toContain('一般・言語')
    expect(I18N_DICTIONARIES.ja['nav.profiles.short']).toBe('構成')
  })
})

describe('format helpers', () => {
  it('formats relative time across en, zh-CN, and ja while keeping 1-arg default compatibility', () => {
    const now = Date.now()
    expect(formatRelativeTime(now - 10_000)).toBe('Just now')
    expect(formatRelativeTime(now - 10_000, 'zh-CN')).toBe('刚刚')
    expect(formatRelativeTime(now - 10_000, 'ja')).toBe('たった今')

    expect(formatRelativeTime(now - 5 * 60_000)).toBe('5m ago')
    expect(formatRelativeTime(now - 5 * 60_000, 'zh-CN')).toBe('5 分钟前')
    expect(formatRelativeTime(now - 5 * 60_000, 'ja')).toBe('5分前')

    expect(formatRelativeTime(now - 3 * 3600_000, 'en')).toBe('3h ago')
    expect(formatRelativeTime(now - 3 * 3600_000, 'zh-CN')).toBe('3 小时前')
    expect(formatRelativeTime(now - 3 * 3600_000, 'ja')).toBe('3時間前')

    expect(formatRelativeTime(now - 2 * 86400_000, 'ja')).toBe('2日前')
  })

  it('splits speed parts cleanly and handles non-finite values', () => {
    expect(splitSpeedParts(0)).toEqual({ value: '0', unit: 'B/s' })
    expect(splitSpeedParts(Number.NaN)).toEqual({ value: '0', unit: 'B/s' })
    expect(splitSpeedParts(Number.POSITIVE_INFINITY)).toEqual({ value: '0', unit: 'B/s' })
    expect(splitSpeedParts(512 * 1024)).toEqual({ value: '512', unit: 'KB/s' })
    expect(splitSpeedParts(2.5 * 1024 * 1024)).toEqual({ value: '2.5', unit: 'MB/s' })
  })
})
