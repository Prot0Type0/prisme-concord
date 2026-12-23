import { describe, expect, it } from 'vitest'
import {
  computeHomeGridSlots,
  DEFAULT_HOME_LAYOUT,
  findBestDropTargetByOverlap,
  moveVisibleWidget,
  normalizeHomeLayout,
  reorderWidget,
  setWidgetSize,
  setWidgetVisible,
  toggleWidgetSize,
  type HomeWidgetConfig,
  type HomeWidgetId,
} from '../home-layout'

describe('home-layout', () => {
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
      'companion',
      'telemetry',
    ])
    expect(result[0]).toEqual({ id: 'probe', size: 'full', visible: true })
    // Fallback to canonical size ('half') and visible (true) for throughput
    expect(result[1]).toEqual({ id: 'throughput', size: 'half', visible: true })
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
    // Visible order is now: vpn, probe, companion, telemetry
    layout = moveVisibleWidget(layout, 'probe', -1)
    expect(layout.filter((w) => w.visible).map((w) => w.id)).toEqual([
      'probe',
      'vpn',
      'companion',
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
      { id: 'companion', col: 0, span: 2, row: 2 },
      { id: 'telemetry', col: 0, span: 2, row: 3 },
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
