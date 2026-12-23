export type HomeWidgetId = 'vpn' | 'throughput' | 'probe' | 'companion' | 'telemetry'

export type HomeWidgetSize = 'half' | 'full'

export interface HomeWidgetConfig {
  id: HomeWidgetId
  size: HomeWidgetSize
  visible: boolean
}

export const HOME_LAYOUT_STORAGE_KEY = 'prisme-home-layout-v1'

export const DEFAULT_HOME_LAYOUT: readonly HomeWidgetConfig[] = [
  { id: 'vpn', size: 'full', visible: true },
  { id: 'throughput', size: 'half', visible: true },
  { id: 'probe', size: 'half', visible: true },
  { id: 'companion', size: 'full', visible: true },
  { id: 'telemetry', size: 'full', visible: true },
]

const CANONICAL_MAP = new Map<HomeWidgetId, HomeWidgetConfig>(
  DEFAULT_HOME_LAYOUT.map((item) => [item.id, item])
)

function isWidgetId(val: unknown): val is HomeWidgetId {
  return (
    val === 'vpn' ||
    val === 'throughput' ||
    val === 'probe' ||
    val === 'companion' ||
    val === 'telemetry'
  )
}

function isWidgetSize(val: unknown): val is HomeWidgetSize {
  return val === 'half' || val === 'full'
}

/**
 * Validates and repairs any persisted or imported home layout array.
 * Resilient against corrupted JSON, unknown IDs, duplicate entries, missing widgets,
 * or all-hidden states.
 */
export function normalizeHomeLayout(raw: unknown): HomeWidgetConfig[] {
  const out: HomeWidgetConfig[] = []
  const seen = new Set<HomeWidgetId>()

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const candidate = entry as Record<string, unknown>
      if (!isWidgetId(candidate.id) || seen.has(candidate.id)) continue
      seen.add(candidate.id)
      const fallback = CANONICAL_MAP.get(candidate.id)!
      out.push({
        id: candidate.id,
        size: isWidgetSize(candidate.size) ? candidate.size : fallback.size,
        visible: typeof candidate.visible === 'boolean' ? candidate.visible : fallback.visible,
      })
    }
  }

  // Append any canonical widgets missing from persisted state
  for (const def of DEFAULT_HOME_LAYOUT) {
    if (!seen.has(def.id)) {
      out.push({ ...def })
    }
  }

  // Never allow an empty home screen: guarantee at least one visible widget
  if (!out.some((w) => w.visible)) {
    const vpnIdx = out.findIndex((w) => w.id === 'vpn')
    if (vpnIdx >= 0) out[vpnIdx] = { ...out[vpnIdx], visible: true }
    else if (out.length > 0) out[0] = { ...out[0], visible: true }
  }

  return out
}

export function loadHomeLayout(): HomeWidgetConfig[] {
  try {
    const raw = localStorage.getItem(HOME_LAYOUT_STORAGE_KEY)
    if (!raw) return DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    return normalizeHomeLayout(JSON.parse(raw))
  } catch {
    return DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
  }
}

export function saveHomeLayout(layout: HomeWidgetConfig[]): void {
  try {
    localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(normalizeHomeLayout(layout)))
  } catch {
    // ignore storage errors
  }
}

export function moveVisibleWidget(
  layout: HomeWidgetConfig[],
  id: HomeWidgetId,
  direction: -1 | 1
): HomeWidgetConfig[] {
  const visibleIndices = layout
    .map((item, idx) => (item.visible ? idx : -1))
    .filter((idx) => idx >= 0)
  const posInVisible = visibleIndices.findIndex((idx) => layout[idx].id === id)
  if (posInVisible < 0) return layout
  const swapPos = posInVisible + direction
  if (swapPos < 0 || swapPos >= visibleIndices.length) return layout

  const fromIdx = visibleIndices[posInVisible]
  const toIdx = visibleIndices[swapPos]
  const next = layout.map((w) => ({ ...w }))
  const tmp = next[fromIdx]
  next[fromIdx] = next[toIdx]
  next[toIdx] = tmp
  return next
}

export function toggleWidgetSize(
  layout: HomeWidgetConfig[],
  id: HomeWidgetId
): HomeWidgetConfig[] {
  return layout.map((w) =>
    w.id === id ? { ...w, size: w.size === 'half' ? 'full' : 'half' } : w
  )
}

export function setWidgetSize(
  layout: HomeWidgetConfig[],
  id: HomeWidgetId,
  size: HomeWidgetSize
): HomeWidgetConfig[] {
  return layout.map((w) => (w.id === id ? { ...w, size } : w))
}

/**
 * Reorders `fromId` to the position of `toId` within the layout array
 * (used for live pointer drag-and-drop reordering in Overview edit mode).
 */
export function reorderWidget(
  layout: HomeWidgetConfig[],
  fromId: HomeWidgetId,
  toId: HomeWidgetId
): HomeWidgetConfig[] {
  if (fromId === toId) return layout
  const fromIdx = layout.findIndex((w) => w.id === fromId)
  const toIdx = layout.findIndex((w) => w.id === toId)
  if (fromIdx < 0 || toIdx < 0) return layout
  const next = layout.map((w) => ({ ...w }))
  const [moved] = next.splice(fromIdx, 1)
  next.splice(toIdx, 0, moved)
  return next
}

export function setWidgetVisible(
  layout: HomeWidgetConfig[],
  id: HomeWidgetId,
  visible: boolean
): HomeWidgetConfig[] {
  if (!visible) {
    const visibleCount = layout.filter((w) => w.visible).length
    if (visibleCount <= 1) return layout
  }
  return layout.map((w) => (w.id === id ? { ...w, visible } : w))
}
