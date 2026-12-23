import { describe, expect, it } from 'vitest'
import {
  DEFAULT_HOME_LAYOUT,
  moveVisibleWidget,
  normalizeHomeLayout,
  reorderWidget,
  setWidgetSize,
  setWidgetVisible,
  toggleWidgetSize,
  type HomeWidgetConfig,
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
})
