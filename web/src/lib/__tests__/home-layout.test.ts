import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeHomeGridSlots,
  DEFAULT_HOME_LAYOUT,
  findBestDropTargetByOverlap,
  HOME_LAYOUT_MIGRATION_KEY,
  HOME_LAYOUT_STORAGE_KEY,
  loadHomeLayout,
  moveVisibleWidget,
  normalizeHomeLayout,
  reorderWidget,
  saveHomeLayout,
  setWidgetSize,
  setWidgetVisible,
  toggleWidgetSize,
  type HomeWidgetConfig,
  type HomeWidgetId,
} from '../home-layout'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

describe('home-layout', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults companion widget to hidden in DEFAULT_HOME_LAYOUT and fresh loadHomeLayout', () => {
    expect(DEFAULT_HOME_LAYOUT.find((w) => w.id === 'companion')?.visible).toBe(false)
    const fresh = loadHomeLayout()
    expect(fresh).toEqual(DEFAULT_HOME_LAYOUT)
    expect(fresh.find((w) => w.id === 'companion')?.visible).toBe(false)
    expect(localStorage.getItem(HOME_LAYOUT_MIGRATION_KEY)).toBe('1')
  })

  it('migrates v1 persisted layouts once to hide companion while preserving custom order/sizes and allowing explicit re-enable', () => {
    const v1Custom: HomeWidgetConfig[] = [
      { id: 'probe', size: 'full', visible: true },
      { id: 'companion', size: 'half', visible: true },
      { id: 'vpn', size: 'full', visible: true },
      { id: 'throughput', size: 'half', visible: false },
      { id: 'telemetry', size: 'full', visible: true },
    ]
    localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(v1Custom))
    expect(localStorage.getItem(HOME_LAYOUT_MIGRATION_KEY)).toBeNull()

    const migrated = loadHomeLayout()
    expect(localStorage.getItem(HOME_LAYOUT_MIGRATION_KEY)).toBe('1')
    expect(migrated.map((w) => w.id)).toEqual([
      'probe',
      'companion',
      'vpn',
      'throughput',
      'telemetry',
    ])
    expect(migrated.find((w) => w.id === 'companion')).toEqual({
      id: 'companion',
      size: 'half',
      visible: false,
    })
    expect(migrated.find((w) => w.id === 'probe')).toEqual({
      id: 'probe',
      size: 'full',
      visible: true,
    })

    // Explicitly re-enabling companion after migration persists across reloads
    const reEnabled = setWidgetVisible(migrated, 'companion', true)
    saveHomeLayout(reEnabled)
    const reloaded = loadHomeLayout()
    expect(reloaded.find((w) => w.id === 'companion')?.visible).toBe(true)

    // Edge case: v1 layout where ONLY companion was visible falls back to vpn visible during migration
    localStorage.clear()
    const v1OnlyCompanion: HomeWidgetConfig[] = [
      { id: 'vpn', size: 'full', visible: false },
      { id: 'throughput', size: 'half', visible: false },
      { id: 'probe', size: 'half', visible: false },
      { id: 'companion', size: 'full', visible: true },
      { id: 'telemetry', size: 'full', visible: false },
    ]
    localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(v1OnlyCompanion))
    const fallbackMigrated = loadHomeLayout()
    expect(fallbackMigrated.find((w) => w.id === 'companion')?.visible).toBe(false)
    expect(fallbackMigrated.find((w) => w.id === 'vpn')?.visible).toBe(true)
  })

  it('recovers canonical 5-widget layout from corrupted/non-array inputs', () => {
    expect(normalizeHomeLayout(null)).toEqual(DEFAULT_HOME_LAYOUT)
    expect(normalizeHomeLayout('broken')).toEqual(DEFAULT_HOME_LAYOUT)
    expect(normalizeHomeLayout({ id: 'vpn' })).toEqual(DEFAULT_HOME_LAYOUT)
    expect(normalizeHomeLayout([])).toEqual(DEFAULT_HOME_LAYOUT)
  })

  it('deduplicates, drops unknown IDs, repairs invalid sizes, and appends missing widgets', () => {
    const dirty = [
      { id: 'probe', size: 'full', visible: true },
      { id: 'probe', size: 'half', visible: false },
      { id: 'unknown-widget', size: 'half', visible: true },
      { id: 'throughput', size: 'giant', visible: 'yes' },
    ]
    const result = normalizeHomeLayout(dirty)
    expect(result.map((w) => w.id)).toEqual([
      'probe',
      'throughput',
      'vpn',
      'telemetry',
      'companion',
    ])
    expect(result[0]).toEqual({ id: 'probe', size: 'full', visible: true })
    // Fallback to canonical size ('half') and visible (true) for throughput
    expect(result[1]).toEqual({ id: 'throughput', size: 'half', visible: true })
    expect(result[4]).toEqual({ id: 'companion', size: 'full', visible: false })
  })

  it('prevents an all-hidden home screen by restoring vpn visibility', () => {
    const allHidden = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w, visible: false }))
    const repaired = normalizeHomeLayout(allHidden)
    expect(repaired.some((w) => w.visible)).toBe(true)
    expect(repaired.find((w) => w.id === 'vpn')?.visible).toBe(true)
  })

  it('reorders visible widgets cleanly while skipping hidden widgets', () => {
    let layout: HomeWidgetConfig[] = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    layout = setWidgetVisible(layout, 'throughput', false)
    // Visible order is now: vpn, probe, telemetry (throughput and companion are hidden)
    layout = moveVisibleWidget(layout, 'probe', -1)
    expect(layout.filter((w) => w.visible).map((w) => w.id)).toEqual([
      'probe',
      'vpn',
      'telemetry',
    ])
    // Boundary no-op at index 0
    const unchanged = moveVisibleWidget(layout, 'probe', -1)
    expect(unchanged).toEqual(layout)
  })

  it('toggles half/full size and blocks hiding the final visible widget', () => {
    let layout: HomeWidgetConfig[] = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    layout = toggleWidgetSize(layout, 'probe')
    expect(layout.find((w) => w.id === 'probe')?.size).toBe('full')
    layout = toggleWidgetSize(layout, 'probe')
    expect(layout.find((w) => w.id === 'probe')?.size).toBe('half')

    for (const id of ['throughput', 'probe', 'companion', 'telemetry'] as const) {
      layout = setWidgetVisible(layout, id, false)
    }
    expect(layout.filter((w) => w.visible)).toHaveLength(1)
    // Attempting to hide the sole remaining widget must be a no-op
    layout = setWidgetVisible(layout, 'vpn', false)
    expect(layout.filter((w) => w.visible)).toHaveLength(1)
    expect(layout.find((w) => w.id === 'vpn')?.visible).toBe(true)
  })

  it('supports direct drag reorderWidget and explicit setWidgetSize', () => {
    let layout: HomeWidgetConfig[] = DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    layout = reorderWidget(layout, 'telemetry', 'vpn')
    expect(layout.map((w) => w.id)).toEqual([
      'telemetry',
      'vpn',
      'throughput',
      'probe',
      'companion',
    ])
    layout = setWidgetSize(layout, 'companion', 'half')
    expect(layout.find((w) => w.id === 'companion')?.size).toBe('half')
    layout = setWidgetSize(layout, 'companion', 'full')
    expect(layout.find((w) => w.id === 'companion')?.size).toBe('full')
  })

  it('computes 2-column row-flow grid slots accurately across half, full, and hidden widgets', () => {
    const defaultSlots = computeHomeGridSlots(DEFAULT_HOME_LAYOUT)
    expect(defaultSlots).toEqual([
      { id: 'vpn', col: 0, span: 2, row: 0 },
      { id: 'throughput', col: 0, span: 1, row: 1 },
      { id: 'probe', col: 1, span: 1, row: 1 },
      { id: 'telemetry', col: 0, span: 2, row: 2 },
    ])

    const orphanMixed: HomeWidgetConfig[] = [
      { id: 'throughput', size: 'half', visible: true },
      { id: 'probe', size: 'half', visible: false },
      { id: 'companion', size: 'full', visible: true },
      { id: 'telemetry', size: 'half', visible: true },
      { id: 'vpn', size: 'half', visible: true },
    ]
    expect(computeHomeGridSlots(orphanMixed)).toEqual([
      { id: 'throughput', col: 0, span: 1, row: 0 },
      { id: 'companion', col: 0, span: 2, row: 1 },
      { id: 'telemetry', col: 0, span: 1, row: 2 },
      { id: 'vpn', col: 1, span: 1, row: 2 },
    ])
  })

  it('resolves drop targets by area IoU/overlap without grid-gap dead-zones or self-matches', () => {
    const candidates = new Map<
      HomeWidgetId,
      { left: number; top: number; width: number; height: number }
    >([
      ['vpn', { left: 0, top: 0, width: 340, height: 180 }],
      ['throughput', { left: 0, top: 196, width: 162, height: 120 }],
      ['probe', { left: 178, top: 196, width: 162, height: 120 }],
      ['companion', { left: 0, top: 332, width: 340, height: 240 }],
    ])

    // Dragging throughput right across the 16px center gap onto probe resolves probe cleanly
    const overProbe = findBestDropTargetByOverlap(
      'throughput',
      { left: 140, top: 196, width: 162, height: 120 },
      candidates
    )
    expect(overProbe).toBe('probe')

    // Dragging a small half-width card fully inside a large full-width card still matches cleanly
    const insideCompanion = findBestDropTargetByOverlap(
      'throughput',
      { left: 90, top: 380, width: 162, height: 120 },
      candidates
    )
    expect(insideCompanion).toBe('companion')

    // Dragging a full-width card across throughput (100% cover, smaller IoU) and companion (80% cover, higher IoU) prefers companion
    const mostlyCompanion = findBestDropTargetByOverlap(
      'vpn',
      { left: 0, top: 310, width: 340, height: 240 },
      candidates
    )
    expect(mostlyCompanion).toBe('companion')

    // Barely grazing a card below threshold returns null (no accidental swap)
    const slightGraze = findBestDropTargetByOverlap(
      'vpn',
      { left: 0, top: 10, width: 340, height: 196 },
      candidates
    )
    expect(slightGraze).toBeNull()

    // Never matches draggedId itself even when 100% overlapping its own rect
    const selfOnly = findBestDropTargetByOverlap(
      'vpn',
      { left: 0, top: 0, width: 340, height: 180 },
      candidates
    )
    expect(selfOnly).toBeNull()

    // Zero-area or invalid floating rect returns null safely
    expect(
      findBestDropTargetByOverlap('vpn', { left: 0, top: 0, width: 0, height: 100 }, candidates)
    ).toBeNull()
  })
})
