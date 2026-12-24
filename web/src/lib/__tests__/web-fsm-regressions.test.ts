import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DemoConcordEngine } from '../demo-engine'
import { getLiveTrafficFeedSnapshot, resetLiveTrafficFeed } from '@/views/OverviewView'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_ROOT = path.resolve(__dirname, '../..')

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
}

describe('DemoConcordEngine profile activation after empty state (P1-6)', () => {
  it('auto-activates newly imported YAML and URL profiles when activeProfileId is null', async () => {
    const engine = new DemoConcordEngine()
    // Clear all pre-seeded demo profiles so activeProfileId becomes null.
    for (const prof of engine.listProfiles().profiles) {
      expect(engine.deleteProfile(prof.id).ok).toBe(true)
    }
    expect(engine.listProfiles()).toEqual({ activeId: null, profiles: [] })

    const yamlRes = engine.importProfileYaml(
      'First Local YAML',
      'proxies:\n  - name: Node-A\n    type: ss\n'
    )
    expect(yamlRes.ok).toBe(true)
    expect(yamlRes.profile?.id).toBeTruthy()
    expect(engine.listProfiles().activeId).toBe(yamlRes.profile?.id)

    // Delete again and test URL import auto-activation from empty state.
    expect(engine.deleteProfile(yamlRes.profile!.id).ok).toBe(true)
    expect(engine.listProfiles().activeId).toBeNull()

    const urlRecord = await engine.importProfileUrl(
      'First Remote Sub',
      'https://sub.example.com/profile.yaml'
    )
    expect(engine.listProfiles().activeId).toBe(urlRecord.id)
  })
})

describe('Live traffic feed reset helper (P1-5)', () => {
  it('exposes idempotent resetLiveTrafficFeed that returns zeroed snapshot and empty history', () => {
    resetLiveTrafficFeed()
    const snap = getLiveTrafficFeedSnapshot()
    expect(snap.current).toEqual({ up: 0, down: 0, totalUp: 0, totalDown: 0 })
    expect(snap.history).toEqual([])
  })
})

describe('Web FSM regression guards across App, OverviewView, SettingsView, ProxiesView, GlassToggle', () => {
  it('verifies App.tsx FSM contracts (P1-1, P1-5, P1-6, P1-7, P2-2, P2-3, P2-4)', () => {
    const appSrc = readSource('App.tsx')

    // P1-1: superseded ok write must return true (not false) so SettingsView never rolls back drafts
    expect(appSrc).toMatch(/if \(seq === settingsSeqRef\.current\) \{[\s\S]*?\} else \{\s*\/\/ Superseded[\s\S]*?return true\s*\}/)

    // P1-5: resetLiveTrafficFeed invoked on inactive VPN transition and empty profile cleanup
    expect(appSrc).toContain('resetLiveTrafficFeed()')

    // P1-6: profile imports trigger refreshCoreSnapshot when activeId is non-null
    expect(appSrc).toMatch(/handleImportUrl[\s\S]*?const listed = reloadProfiles\(\)[\s\S]*?listed\.activeId !== null[\s\S]*?refreshCoreSnapshot\(\)/)
    expect(appSrc).toMatch(/handleImportYaml[\s\S]*?const listed = reloadProfiles\(\)[\s\S]*?listed\.activeId !== null[\s\S]*?refreshCoreSnapshot\(\)/)
    expect(appSrc).toMatch(/handlePickNativeProfile[\s\S]*?const listed = reloadProfiles\(\)[\s\S]*?listed\.activeId !== null[\s\S]*?refreshCoreSnapshot\(\)/)

    // P1-7: favoriteNodes and fastestAltNode return empty/null when !selectableGroup
    expect(appSrc).toMatch(/favoriteNodes = useMemo\(\(\) => \{\s*if \(!selectableGroup\) return \[\]/)
    expect(appSrc).toMatch(/fastestAltNode = useMemo\(\(\) => \{\s*if \(!selectableGroup\) return null/)

    // P2-2: Companion log watch pauses when appHidden === true
    expect(appSrc).toContain("if (activeTab !== 'companion' || !vpnSettings.aiEnabled || appHidden) return")

    // P2-3: handleFlushFakeIp rethrows on error so SettingsView maintenance state never fakes 'done'
    expect(appSrc).toMatch(/handleFlushFakeIp = useCallback\(async \(\) => \{[\s\S]*?catch \(err\) \{[\s\S]*?throw err\s*\}/)

    // P2-4: testUrl change clears delays synchronously; monotonic labCardFocusCounterRef; Proxies backPopRef
    expect(appSrc).toMatch(/prevTestUrlEffectRef\.current = vpnSettings\.testUrl[\s\S]*?delayTimesRef\.current = \{\}\s*setDelays\(\{\}\)/)
    expect(appSrc).toContain('labCardFocusCounterRef.current += 1')
    expect(appSrc).toContain("if (activeTabRef.current === 'proxies' && proxiesBackPopRef.current?.())")
  })

  it('verifies OverviewView.tsx clears WAAPI handlers before cancel and flushes pending hides (P1-2)', () => {
    const overviewSrc = readSource('views/OverviewView.tsx')
    expect(overviewSrc).toMatch(/anim\.onfinish = null\s*anim\.oncancel = null\s*anim\.cancel\(\)/)
    expect(overviewSrc).toContain('const flushPendingHides = () =>')
    expect(overviewSrc).toMatch(/beginCardDrag[\s\S]*?flushPendingHides\(\)/)
    expect(overviewSrc).toMatch(/toggleEditMode[\s\S]*?flushPendingHides\(\)/)
    expect(overviewSrc).toContain('if (drag && drag.id === wid && before)')
  })

  it('verifies SettingsView.tsx fixes draft sync guards, fetchingModels lock, and unmount cleanup deps (P1-1, P1-4, P2-1, P2-4)', () => {
    const settingsSrc = readSource('views/SettingsView.tsx')
    // P1-1: focused / pending draft guards
    expect(settingsSrc).toContain("if (!('testUrl' in pendingVpnPatchRef.current) && !isInputFocused('delay-url-input'))")
    expect(settingsSrc).toContain("if (!('mixedPort' in pendingVpnPatchRef.current) && !isInputFocused('mixed-port-input'))")
    // P1-4: fetchingModels reset synchronously on API key save and provider change
    expect(settingsSrc).toMatch(/saveAiKeyCore[\s\S]*?modelsFetchSeqRef\.current \+= 1\s*fetchingModelsRef\.current = false/)
    // P2-1: unmount effect fixed to [] via ref, plus appHidden draft flush/resync
    expect(settingsSrc).toMatch(/void commitValidAiTextDraftsRef\.current\(\)\s*\}\s*\}, \[\]\)/)
    expect(settingsSrc).toContain('if (!prevAppHiddenRef.current && appHidden)')
    // P2-4: consumes labCardFocusSeq once handled without cancelling the 1600ms highlight timer
    expect(settingsSrc).toContain('onConsumeLabCardFocusRef.current?.()')
    expect(settingsSrc).toContain('labHighlightTimerRef.current = window.setTimeout')
  })

  it('verifies ProxiesView.tsx sticky bar carries data-glass-skip and GlassToggle.tsx guards multi-touch & click suppression (#16 P1-8 & P2-3)', () => {
    const proxiesSrc = readSource('views/ProxiesView.tsx')
    expect(proxiesSrc).toMatch(/<section\s+data-glass-skip=""\s+data-blur-chrome=""\s+className="prisme-chrome/)
    expect(proxiesSrc).toContain('backPopRef?: { current: (() => boolean) | null }')

    const toggleSrc = readSource('components/GlassToggle.tsx')
    expect(toggleSrc).toContain('if (!e.isPrimary) return')
    expect(toggleSrc).toContain('SUPPRESS_CLICK_TTL_MS = 400')
    expect(toggleSrc).toContain('cancelledPointerIdRef.current = e.pointerId')
    expect(toggleSrc).toContain("window.addEventListener('blur', onWinBlur)")
    expect(toggleSrc).toContain("document.addEventListener('visibilitychange', onVisChange)")
  })
})
