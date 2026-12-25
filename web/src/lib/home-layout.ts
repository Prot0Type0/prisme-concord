export type HomeWidgetId = 'vpn' | 'throughput' | 'probe' | 'companion' | 'telemetry'

export type HomeWidgetSize = 'half' | 'full'

export interface HomeWidgetConfig {
  id: HomeWidgetId
  size: HomeWidgetSize
  visible: boolean
}

export const HOME_LAYOUT_STORAGE_KEY = 'prisme-home-layout-v1'
export const HOME_LAYOUT_MIGRATION_KEY = 'prisme-home-layout-v2-migrated'

export const DEFAULT_HOME_LAYOUT: readonly HomeWidgetConfig[] = [
  { id: 'vpn', size: 'full', visible: true },
  { id: 'throughput', size: 'half', visible: true },
  { id: 'probe', size: 'half', visible: true },
  { id: 'telemetry', size: 'full', visible: true },
  { id: 'companion', size: 'full', visible: false },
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
    const migratedFlag = localStorage.getItem(HOME_LAYOUT_MIGRATION_KEY) === '1'

    if (raw === null) {
      try {
        localStorage.setItem(HOME_LAYOUT_MIGRATION_KEY, '1')
      } catch {
        // ignore storage errors
      }
      return DEFAULT_HOME_LAYOUT.map((w) => ({ ...w }))
    }

    let parsed: unknown = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    const normalized = normalizeHomeLayout(parsed)

    if (!migratedFlag) {
      const migrated = normalizeHomeLayout(
        normalized.map((w) => (w.id === 'companion' ? { ...w, visible: false } : w))
      )
      try {
        localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(migrated))
        localStorage.setItem(HOME_LAYOUT_MIGRATION_KEY, '1')
      } catch {
        // ignore storage errors
      }
      return migrated
    }

    return normalized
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

export interface GridSlotRect {
  id: HomeWidgetId
  col: 0 | 1
  span: 1 | 2
  row: number
}

/**
 * Pure 2-column row-flow grid slot solver mirroring CSS `grid-cols-2` (`grid-auto-flow: row`),
 * inspired by FlClash's `dashboardFlowLayout`.
 */
export function computeHomeGridSlots(visible: readonly HomeWidgetConfig[]): GridSlotRect[] {
  const slots: GridSlotRect[] = []
  let row = 0
  let col: 0 | 1 = 0

  for (const widget of visible) {
    if (!widget.visible) continue
    const span: 1 | 2 = widget.size === 'full' ? 2 : 1
    if (span === 2) {
      if (col !== 0) {
        row += 1
        col = 0
      }
      slots.push({ id: widget.id, col: 0, span: 2, row })
      row += 1
      col = 0
    } else {
      slots.push({ id: widget.id, col, span: 1, row })
      if (col === 0) {
        col = 1
      } else {
        col = 0
        row += 1
      }
    }
  }

  return slots
}

/**
 * Resolves the best drop target card using true area Intersection-over-Union (IoU) and
 * smaller-rect overlap fraction so dragging across grid gaps has zero dead-zones and
 * mismatched half/full card sizes resolve cleanly without jitter.
 */
export function findBestDropTargetByOverlap(
  draggedId: HomeWidgetId,
  floatingRect: { left: number; top: number; width: number; height: number },
  candidateRects: ReadonlyMap<
    HomeWidgetId,
    { left: number; top: number; width: number; height: number }
  >,
  minOverlapRatio = 0.22
): HomeWidgetId | null {
  if (
    !Number.isFinite(floatingRect.left) ||
    !Number.isFinite(floatingRect.top) ||
    floatingRect.width <= 0 ||
    floatingRect.height <= 0
  ) {
    return null
  }

  const fLeft = floatingRect.left
  const fTop = floatingRect.top
  const fRight = fLeft + floatingRect.width
  const fBottom = fTop + floatingRect.height
  const fArea = floatingRect.width * floatingRect.height
  const fCx = fLeft + floatingRect.width * 0.5
  const fCy = fTop + floatingRect.height * 0.5

  let bestId: HomeWidgetId | null = null
  let bestScore = -1
  let bestInterArea = -1
  let bestDistSq = Infinity

  for (const [id, rect] of candidateRects.entries()) {
    if (id === draggedId) continue
    if (
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      continue
    }

    const cLeft = rect.left
    const cTop = rect.top
    const cRight = cLeft + rect.width
    const cBottom = cTop + rect.height

    const ix = Math.max(0, Math.min(fRight, cRight) - Math.max(fLeft, cLeft))
    if (ix <= 0) continue
    const iy = Math.max(0, Math.min(fBottom, cBottom) - Math.max(fTop, cTop))
    if (iy <= 0) continue

    const interArea = ix * iy
    const cArea = rect.width * rect.height
    const minArea = Math.min(fArea, cArea)
    const coverRatio = minArea > 0 ? interArea / minArea : 0
    if (coverRatio < minOverlapRatio) continue

    const unionArea = fArea + cArea - interArea
    const iou = unionArea > 0 ? interArea / unionArea : 0
    const score = iou * 0.6 + coverRatio * 0.4

    const cCx = cLeft + rect.width * 0.5
    const cCy = cTop + rect.height * 0.5
    const distSq = (fCx - cCx) * (fCx - cCx) + (fCy - cCy) * (fCy - cCy)

    if (
      score > bestScore + 1e-6 ||
      (Math.abs(score - bestScore) <= 1e-6 &&
        (interArea > bestInterArea + 1e-6 ||
          (Math.abs(interArea - bestInterArea) <= 1e-6 && distSq < bestDistSq)))
    ) {
      bestId = id
      bestScore = score
      bestInterArea = interArea
      bestDistSq = distSq
    }
  }

  return bestId
}
