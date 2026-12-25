import { useEffect, useRef, useSyncExternalStore } from 'react'

import { drawAround } from './dom-snapshot'
import { GlassStyles } from './glass-layer'
import { SPRINGS, clamp, getGlassEngine, isLiteMode, lerp, stepSpring, subscribeLiteMode, surfaceColorOf, type GlassView, type Rgb, type Spring } from './engine'

/** Keys that navigate or activate options in a segmented control / tablist. */
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '])

/** One option is designed 80 units tall; the optics are scaled to the slider's 120-unit lens. */
const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.35) / 120
/** The lens swells while it travels: width +12 %, height +35 %. */
const TRAVEL_W = 0.12
const TRAVEL_H = 0.35
/** A press on another option is held this long (ms) before glass appears under it; a quicker click sends the lens travelling. */
const HOLD = 100
/** The click that chooses comes right after the press is let go: this long (ms) without one, and the glass that appeared goes out. */
const GRACE = 80
/** Axis distance fraction (plus minimum px floor) at which the lens commits to landing without bouncing back to `traveling`. */
export const LAND_HYSTERESIS_RATIO = 0.12
export const LAND_HYSTERESIS_MIN_PX = 8
/** Smooth critically-damped landing detent for position/size synced with page settle. */
export const LAND_SLIDE_SPRING = { omega: 22, zeta: 1 } as const
/** Crisp critically-damped return for landing `press` / `bud` so `frost: 0 -> 1` completes in ~100–130ms with zero undershoot. */
export const PRESS_CLOSE_SPRING = { omega: 38, zeta: 1 } as const

/** Computes physical raster dimensions for crisp SVG rendering inside `uFront` / `uBack`. */
export function resolveSvgRasterSize(w: number, h: number, devicePixelRatio: number) {
  const raw = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const scale = Math.min(Math.max(raw, 1), 3)
  return {
    scale,
    rw: Math.max(1, Math.round(w * scale)),
    rh: Math.max(1, Math.round(h * scale)),
  }
}

/** Returns true once the landing lens is visually indistinguishable from the resting DOM highlight. */
export function isLensVisuallySettled(state: {
  posErr: number
  posVel: number
  sizeErr: number
  sizeVel: number
  radErr: number
  radVel: number
  pressX: number
  pressV: number
  budX: number
}): boolean {
  return (
    state.posErr < 0.5 &&
    state.posVel < 20 &&
    state.sizeErr < 0.5 &&
    state.sizeVel < 20 &&
    state.radErr < 0.5 &&
    state.radVel < 20 &&
    Math.abs(state.pressX) < 0.03 &&
    Math.abs(state.pressV) < 1.2 &&
    Math.abs(state.budX - 1) < 0.015
  )
}

/** An option's centre and size; `r` = its corner radius in px, null for a pill. */
type Box = { x: number; y: number; w: number; h: number; r: number | null }

/** The corner radius of `el` in px (`rounded-lg`, `50%`) on a w × h box. */
function cornerOf(el: Element, w: number, h: number) {
  const v = getComputedStyle(el).borderTopLeftRadius
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0
}

const svgCache = new WeakMap<Element, Map<string, HTMLImageElement>>()

function getOrCreateSvgImage(el: SVGSVGElement, color: string, w: number, h: number, redraw?: () => void): HTMLImageElement {
  const { scale, rw, rh } = resolveSvgRasterSize(w, h, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
  const cacheKey = `${color}|${rw}x${rh}|${scale.toFixed(2)}`
  let byKey = svgCache.get(el)
  if (!byKey) svgCache.set(el, (byKey = new Map()))
  let img = byKey.get(cacheKey)
  if (!img) {
    if (byKey.size >= 16) byKey.clear()
    const clone = el.cloneNode(true) as SVGSVGElement
    if (!clone.hasAttribute('viewBox')) {
      const vb = el.viewBox?.baseVal
      if (vb && vb.width > 0 && vb.height > 0) {
        clone.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${vb.height}`)
      } else {
        const origW = parseFloat(el.getAttribute('width') || '') || w
        const origH = parseFloat(el.getAttribute('height') || '') || h
        if (origW > 0 && origH > 0) clone.setAttribute('viewBox', `0 0 ${origW} ${origH}`)
      }
    }
    clone.removeAttribute('class')
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(rw))
    clone.setAttribute('height', String(rh))
    clone.style.color = color
    img = new Image()
    if (redraw) img.onload = redraw
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    byKey.set(cacheKey, img)
  } else if (!img.complete && redraw) {
    img.onload = redraw
  }
  return img
}

function drawSvg(ctx: CanvasRenderingContext2D, el: SVGSVGElement, color: string, x: number, y: number, w: number, h: number, redraw: () => void) {
  const img = getOrCreateSvgImage(el, color, w, h, redraw)
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h)
}

const visible = (c: string) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

function paintCompanionJewel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  accent: Rgb,
  isActive: boolean,
  isDark: boolean,
) {
  const cx = x + w / 2
  const cy = y + h / 2
  const r = Math.min(w, h) / 2
  if (r < 1) return
  const ar = Math.round(accent[0] * 255)
  const ag = Math.round(accent[1] * 255)
  const ab = Math.round(accent[2] * 255)

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.clip()

  const baseGrad = ctx.createLinearGradient(x, y, x + w, y + h)
  if (isActive) {
    baseGrad.addColorStop(0, `rgb(${Math.min(255, ar + 18)}, ${Math.min(255, ag + 14)}, ${Math.min(255, ab + 10)})`)
    baseGrad.addColorStop(1, `rgb(${ar}, ${ag}, ${ab})`)
  } else if (isDark) {
    baseGrad.addColorStop(0, `rgb(${Math.round(lerp(26, ar, 0.34))}, ${Math.round(lerp(32, ag, 0.34))}, ${Math.round(lerp(48, ab, 0.34))})`)
    baseGrad.addColorStop(1, `rgb(${Math.round(lerp(11, ar, 0.18))}, ${Math.round(lerp(14, ag, 0.18))}, ${Math.round(lerp(20, ab, 0.18))})`)
  } else {
    baseGrad.addColorStop(0, `rgb(${Math.round(lerp(255, ar, 0.22))}, ${Math.round(lerp(251, ag, 0.22))}, ${Math.round(lerp(244, ab, 0.22))})`)
    baseGrad.addColorStop(1, `rgb(${Math.round(lerp(255, ar, 0.38))}, ${Math.round(lerp(248, ag, 0.38))}, ${Math.round(lerp(238, ab, 0.38))})`)
  }
  ctx.fillStyle = baseGrad
  ctx.fillRect(x, y, w, h)

  const spec = ctx.createRadialGradient(x + w * 0.3, y + h * 0.18, 0, x + w * 0.3, y + h * 0.18, r * 1.15)
  if (isActive) {
    spec.addColorStop(0, 'rgba(255, 255, 255, 0.46)')
    spec.addColorStop(0.52, 'rgba(255, 255, 255, 0)')
  } else if (isDark) {
    spec.addColorStop(0, 'rgba(255, 248, 236, 0.26)')
    spec.addColorStop(0.5, 'rgba(255, 248, 236, 0)')
  } else {
    spec.addColorStop(0, 'rgba(255, 255, 255, 0.82)')
    spec.addColorStop(0.5, 'rgba(255, 255, 255, 0)')
  }
  ctx.fillStyle = spec
  ctx.fillRect(x, y, w, h)
  ctx.restore()

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, Math.max(0.5, r - 0.5), 0, Math.PI * 2)
  ctx.lineWidth = 1
  ctx.strokeStyle = isActive
    ? 'rgba(255, 255, 255, 0.65)'
    : isDark
      ? `rgba(${Math.min(255, ar + 40)}, ${Math.min(255, ag + 35)}, ${Math.min(255, ab + 28)}, 0.58)`
      : `rgba(${ar}, ${ag}, ${ab}, 0.52)`
  ctx.stroke()
  ctx.restore()
}

/**
 * Paints the container into `back` (everything beneath the lens) and the labels into `front` in
 * the selected colour. `through` is the colour a label has beneath the clear lens.
 */
function paintOptions(
  back: CanvasRenderingContext2D,
  front: CanvasRenderingContext2D,
  root: HTMLElement,
  selectedColor: string,
  through: (own: string) => string,
  redraw: () => void,
  accentRgb: Rgb,
  isDark: boolean,
) {
  // Temporarily apply `data-glass-moving` during frame-1 painting so `[[data-glass-moving]_&]:transition-none`
  // flushes old-tab color transitions and icon scale transforms before `walk(root)` caches them.
  const hadMoving = 'glassMoving' in root.dataset
  if (!hadMoving) root.dataset.glassMoving = ''
  try {
    const o = root.getBoundingClientRect()
    let lang: string | undefined
    try {
      lang = Intl.getCanonicalLocales(document.documentElement.lang)[0]
    } catch {
      // Not a language tag: the default locale's rules apply.
    }
    const walk = (el: Element, inJewel = false) => {
      if (el instanceof HTMLCanvasElement || el.hasAttribute('data-glass-highlight')) return
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden') return
      const isJewel = el.hasAttribute('data-companion-jewel')
      const insideJewel = inJewel || isJewel
      if (isJewel && el instanceof HTMLElement) {
        // Flush CSS color/transform transitions on the Companion jewel before measuring & walking its icon
        // so frame 1 paints the settled active icon color and scale with no handoff snap.
        const prevTransition = el.style.transition
        el.style.transition = 'none'
        void getComputedStyle(el).color
        el.style.transition = prevTransition
      }
      const r = el.getBoundingClientRect()
      const x = r.left - o.left
      const y = r.top - o.top
      if (el instanceof SVGSVGElement) {
        if (r.width < 1 || r.height < 1) return
        if (insideJewel) {
          drawSvg(back, el, st.color, x, y, r.width, r.height, redraw)
          drawSvg(front, el, st.color, x, y, r.width, r.height, redraw)
        } else {
          drawSvg(back, el, through(st.color), x, y, r.width, r.height, redraw)
          drawSvg(front, el, selectedColor, x, y, r.width, r.height, redraw)
        }
        return
      }
      if (isJewel && r.width > 1 && r.height > 1) {
        const jewelActive = el.getAttribute('data-companion-active') === 'true'
        paintCompanionJewel(back, x, y, r.width, r.height, accentRgb, jewelActive, isDark)
        paintCompanionJewel(front, x, y, r.width, r.height, accentRgb, jewelActive, isDark)
      } else if (st.display !== 'contents' && r.width > 1 && r.height > 1) {
        const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, r.width / 2, r.height / 2)
        if (visible(st.backgroundColor)) {
          back.beginPath()
          back.roundRect(x, y, r.width, r.height, radius)
          back.fillStyle = st.backgroundColor
          back.fill()
        }
        const bw = parseFloat(st.borderTopWidth) || 0
        if (bw > 0 && st.borderTopStyle !== 'none' && visible(st.borderTopColor)) {
          back.beginPath()
          back.roundRect(x + bw / 2, y + bw / 2, r.width - bw, r.height - bw, Math.max(0, radius - bw / 2))
          back.lineWidth = bw
          back.strokeStyle = st.borderTopColor
          back.stroke()
        }
      }
      for (const n of el.childNodes) {
        if (n instanceof Element) walk(n, insideJewel)
        else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
          const range = document.createRange()
          range.selectNodeContents(n)
          const m = range.getBoundingClientRect()
          if (m.width < 1) continue
          // Labels are drawn as the page shows them (`uppercase` tabs).
          const raw = n.textContent.trim()
          const text = st.textTransform === 'uppercase' ? raw.toLocaleUpperCase(lang) : st.textTransform === 'lowercase' ? raw.toLocaleLowerCase(lang) : raw
          for (const [ctx, color] of [
            [back, through(st.color)],
            [front, selectedColor],
          ] as const) {
            ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
            ctx.letterSpacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing
            ctx.textAlign = 'left'
            ctx.textBaseline = 'alphabetic'
            const mt = ctx.measureText(text)
            ctx.fillStyle = color
            ctx.fillText(text, m.left - o.left, m.top - o.top + (m.height - mt.fontBoundingBoxAscent - mt.fontBoundingBoxDescent) / 2 + mt.fontBoundingBoxAscent)
          }
        }
      }
    }
    walk(root)
  } finally {
    if (!hadMoving) delete root.dataset.glassMoving
  }
}

export type GlassLensProps = {
  /** The selected value (any change slides the lens). `null` = nothing selected. */
  value: string | number | null
  /** Drag axis. Omit to follow `aria-orientation` / `data-orientation` on the container, or the options' layout. */
  orientation?: 'horizontal' | 'vertical'
  disabled?: boolean
  /** Mirror the page surroundings on the lens rim while travelling (default false). */
  reflection?: boolean
}

export function GlassLens({ value, orientation, disabled = false, reflection = false }: GlassLensProps) {
  const lite = useSyncExternalStore(subscribeLiteMode, isLiteMode, () => false)
  const off = disabled || lite
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const syncRef = useRef<((slide: boolean) => void) | null>(null)
  const reflectionRef = useRef(reflection)
  reflectionRef.current = reflection

  useEffect(() => {
    const canvas = canvasRef.current
    const root = canvas?.parentElement
    const ctx = canvas?.getContext('2d')
    const engine = off ? null : getGlassEngine()
    if (!canvas || !root || !ctx || !engine) {
      if (canvas) {
        canvas.width = 0
        canvas.height = 0
      }
      if (root) {
        delete root.dataset.glassMoving
        delete root.dataset.glassTraveling
      }
      return
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

    let target: Box | null = null
    let active = false
    let vertical = false
    let pressed = false
    /** The one pointer a press follows: a second finger on the options changes nothing. */
    let finger = -1
    /** The option element on which the current pointer gesture started. */
    let downOption: Element | null = null
    /** Whether the selection last changed by a navigation/activation key. */
    let byKey = false
    /** Drag coordinates along the container; after `appear()`, the cross-axis coordinate stays where the press landed. */
    let dragX: number | null = null
    let dragY: number | null = null
    /** Glass that appeared under a press on another option, apart from the selection: nothing is chosen yet. */
    let apart = false
    /** That glass going out again: the press ended and chose nothing. */
    let leaving = false
    let holdTimer = 0
    let graceTimer = 0
    /** The selected highlight, faded out while the glass is apart from it. */
    let fade: Animation | null = null
    let color: Rgb = [0, 0, 0]
    let surface: Rgb = [1, 1, 1]
    let selectedColor = 'white'
    /** The track the options sit on, as the clear lens shows it. */
    let track: Rgb = [1, 1, 1]
    const luminance = (c: readonly number[]) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    /** How well a colour reads on the track: its contrast with it, 1 to 21. */
    const reads = (css: string) => {
      const c = engine.resolveColor(css)
      const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])))
      const b = luminance(track)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    // Beneath the clear lens a label takes the selected colour too, so the colour changes at the
    // lens's edge. Not where the label would be lost on the track: there it keeps its own.
    const through = (own: string) => (reads(selectedColor) >= reads(own) ? selectedColor : own)
    const mx: Spring = { x: 0, v: 0 }
    const my: Spring = { x: 0, v: 0 }
    const mw: Spring = { x: 0, v: 0 }
    const mh: Spring = { x: 0, v: 0 }
    /** Corner radius (px) of a rounded-rectangle lens; it travels with the size. */
    const mr: Spring = { x: 0, v: 0 }
    const press: Spring = { x: 0, v: 0 }
    /** The size of glass that appears apart from the selection: it grows out of the press, 0 to 1. */
    const bud: Spring = { x: 1, v: 0 }
    /** Highlight inset relative to its option element, kept consistent during drag clamping. */
    let hlInset = { l: 0, r: 0, t: 0, b: 0 }
    /** Stable option height bound for the current slide so spring overshoot never reallocates canvases. */
    let slideMaxH = 0
    /** Cached paintOptions() signature for the active slide; cleared on stop/resize/refresh/trim/SVG load. */
    let paintCacheKey = ''
    let svgGen = 0
    let selectedColorTimer = 0
    const place = (b: Box) => {
      mx.x = b.x
      my.x = b.y
      mw.x = b.w
      mh.x = b.h
      mr.x = b.r ?? Math.min(b.w, b.h) / 2
      mx.v = my.v = mw.v = mh.v = mr.v = 0
    }
    const options = (rootRect?: DOMRect) => {
      const a = rootRect ?? root.getBoundingClientRect()
      return [...root.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')].map((el) => {
        const hl = el.querySelector<HTMLElement>('[data-glass-highlight]')
        if (hl) {
          const b = hl.getBoundingClientRect()
          if (b.width >= 2 && b.height >= 2) {
            return { el, x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height / 2, w: b.width, h: b.height }
          }
        }
        const b = el.getBoundingClientRect()
        const w = Math.max(2, b.width - hlInset.l - hlInset.r)
        const h = Math.max(2, b.height - hlInset.t - hlInset.b)
        return { el, x: b.left + hlInset.l - a.left + w / 2, y: b.top + hlInset.t - a.top + h / 2, w, h }
      })
    }
    const isColumn = (list: ReturnType<typeof options>) =>
      list.length >= 2 &&
      Math.min(...list.map((o) => o.x + o.w / 2)) > Math.max(...list.map((o) => o.x - o.w / 2)) &&
      Math.max(...list.map((o) => o.y)) - Math.min(...list.map((o) => o.y)) > 0.5
    const syncOrientation = (rootRect?: DOMRect) => {
      if (orientation === 'vertical' || orientation === 'horizontal') vertical = orientation === 'vertical'
      else {
        const attr = root.getAttribute('aria-orientation') ?? root.getAttribute('data-orientation')
        vertical = attr === 'vertical' || attr === 'horizontal' ? attr === 'vertical' : isColumn(options(rootRect))
      }
      const desiredTouchAction = vertical ? 'pan-x' : 'pan-y'
      if (root.style.touchAction !== desiredTouchAction) root.style.touchAction = desiredTouchAction
    }
    const clampGoal = (x: number, y: number, all: ReturnType<typeof options>, near: ReturnType<typeof options>[number], r: number | null): Box => {
      if (vertical) {
        const ys = all.map((o) => o.y)
        return { x: near.x, y: clamp(y, Math.min(...ys), Math.max(...ys)), w: near.w, h: near.h, r }
      }
      const xs = all.map((o) => o.x)
      return { x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r }
    }
    const nearest = (x: number, y: number, list = options()) => {
      const col = vertical && isColumn(list)
      let best: ReturnType<typeof options>[number] | null = null
      let d = Infinity
      for (const o of list) {
        const dd = vertical
          ? Math.abs(o.y - y) + (col ? 0 : Math.max(0, Math.abs(o.x - x) - o.w / 2) * 4)
          : Math.abs(o.x - x) + Math.abs(o.y - y) * 4
        if (dd < d) {
          d = dd
          best = o
        }
      }
      return best
    }
    let wasTraveling = false
    /** Hysteresis latch: once the sliding lens reaches its target zone, never flip back to `traveling` on overshoot. */
    let hasLanded = false
    /** Wall-clock timestamp of the last `step()` so lazy tab-mount stalls do not slow-motion the analytical slide springs. */
    let lastStepAt = 0
    const stop = () => {
      active = false
      wasTraveling = false
      hasLanded = false
      lastStepAt = 0
      press.x = press.v = 0
      apart = leaving = false
      bud.x = 1
      bud.v = 0
      slideMaxH = 0
      paintCacheKey = ''
      fade?.cancel()
      fade = null
      if (target) place(target)
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      canvas.width = 0
      canvas.height = 0
      canvas.style.width = '0px'
      canvas.style.height = '0px'
      engine.release?.(view)
      view.dirty = false
      clearTimeout(selectedColorTimer)
      selectedColorTimer = window.setTimeout(() => {
        selectedColorTimer = 0
        const el = root.querySelector('[data-glass-highlight]')?.parentElement
        if (!active && el && !('glassTraveling' in root.dataset)) selectedColor = getComputedStyle(el).color
      }, 400)
    }
    const start = () => {
      if (active || !target) return
      place(target)
      slideMaxH = Math.max(slideMaxH, target.h)
      paintCacheKey = ''
      hasLanded = false
      lastStepAt = performance.now()
      active = true
    }

    const view: GlassView = {
      canvas,
      ctx,
      dirty: false,
      visible: false,
      step: (dt, still) => {
        if (!active || !target) return false
        if (still) {
          stop()
          return false
        }
        let goal: Box = target
        const dragging = dragX !== null || dragY !== null
        if (dragging) {
          const all = options()
          const px = dragX ?? mx.x
          const py = dragY ?? my.x
          const near = nearest(px, py, all)
          if (near && all.length) goal = clampGoal(px, py, all, near, target.r)
        } else if (apart) goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r } // Let go, it stays where it appeared.
        const now = performance.now()
        const rawElapsed = lastStepAt > 0 ? (now - lastStepAt) / 1000 : dt
        lastStepAt = now
        // Analytical springs are unconditionally stable: allow up to 80ms catchup on free slides
        // so first-mount lazy tab chunks never stretch a 350ms Dock glide into 900ms slow-motion.
        const stepDt = !dragging && !pressed && !apart ? clamp(Math.max(dt, rawElapsed), dt, 0.08) : dt
        const axisSize = vertical ? target.h : target.w
        const landThreshold = Math.max(axisSize * LAND_HYSTERESIS_RATIO, LAND_HYSTERESIS_MIN_PX)
        const landing = hasLanded && !dragging && !pressed && !apart && !leaving
        const spring = dragging ? SPRINGS.drag : landing ? LAND_SLIDE_SPRING : SPRINGS.slide
        const a = stepSpring(mx, goal.x, spring, stepDt)
        const b = stepSpring(my, goal.y, spring, stepDt)
        const c = stepSpring(mw, goal.w, spring, stepDt)
        const d = stepSpring(mh, goal.h, spring, stepDt)
        const f = goal.r !== null && stepSpring(mr, goal.r, spring, stepDt)
        const distToGoal = Math.hypot(mx.x - goal.x, my.x - goal.y)
        if (!dragging && !pressed && !apart && !leaving && distToGoal <= landThreshold) {
          hasLanded = true
        }
        // Once latched into landing (`hasLanded`), never bounce back into `traveling` on overshoot.
        const traveling = !dragging && !hasLanded && distToGoal > landThreshold
        // Subtle landing glint on light lenses; strictly bounded by landing convergence (never delays stop()).
        const lightLens = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] > 0.35
        if (wasTraveling && !traveling && !pressed && !apart && !leaving && lightLens) engine.light(view, { brief: true })
        wasTraveling = traveling
        // Glass apart from the selection stays clear, on its way out too.
        const open = pressed || traveling || apart
        if (!open || leaving) delete root.dataset.glassTraveling
        else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = ''
        const e = stepSpring(press, open ? 1 : 0, open ? SPRINGS.press : PRESS_CLOSE_SPRING, stepDt)
        const g = stepSpring(bud, leaving ? 0 : 1, leaving ? PRESS_CLOSE_SPRING : SPRINGS.press, stepDt)
        if (leaving && bud.x < 0.02) {
          stop()
          return false
        }
        const visuallySettled =
          !dragging &&
          !pressed &&
          !apart &&
          !leaving &&
          !traveling &&
          isLensVisuallySettled({
            posErr: distToGoal,
            posVel: Math.hypot(mx.v, my.v),
            sizeErr: Math.max(Math.abs(mw.x - goal.w), Math.abs(mh.x - goal.h)),
            sizeVel: Math.max(Math.abs(mw.v), Math.abs(mh.v)),
            radErr: goal.r !== null ? Math.abs(mr.x - goal.r) : 0,
            radVel: goal.r !== null ? Math.abs(mr.v) : 0,
            pressX: press.x,
            pressV: press.v,
            budX: bud.x,
          })
        if (visuallySettled) {
          stop()
          return false
        }
        const moving = a || b || c || d || e || f || g
        // Hand off directly to native DOM as soon as motion ends; never hold the canvas for a glow tail.
        if (!moving && !pressed && !apart) {
          stop()
          return false
        }
        return moving
      },
      lens: (refresh) => {
        if (!active || !target) return null
        if (refresh) paintCacheKey = ''
        // Glass that appears apart from the selection grows out of the press, whole and already
        // clear: the open lens, scaled about its centre.
        const s = clamp(bud.x, 0, 1.15)
        if (s < 0.02) return null
        const p = clamp(press.x, -0.12, 1.15)
        const pc = clamp(press.x)
        const frost = 1 - pc
        const padX = 16
        const rootW = root.offsetWidth
        const rootH = root.offsetHeight
        // Stable vertical padding bound so spring overshoot never reallocates 2D canvases or texStorage2D mid-flight.
        const tall = vertical ? Math.max(target.h, slideMaxH) : Math.max(target.h, rootH)
        const padTop = Math.round(tall * 0.3 + 6)
        const padBottom = Math.round(tall * 1.1 + 8)
        const box = root.getBoundingClientRect()
        // The optics follow the lens's own height, so they scale as it changes size.
        const unit = (mh.x / OPTION_UNITS) * s
        const swell = 1 + TRAVEL_H * p
        const hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s
        const hy = (mh.x / 2) * swell * s
        const bevel = lerp(OPTION_UNITS * 0.42, 62 * OPTICS, pc)
        const pill = target.r === null
        // The highlight's corners, growing with the glass; a pill stays a pill.
        const radius = pill ? 999 : Math.min(mr.x * swell * s, hx, hy)
        const useReflection = reflectionRef.current
        return {
          left: -padX,
          top: -padTop,
          width: rootW + 2 * padX,
          height: rootH + padTop + padBottom,
          unit,
          cx: padX + mx.x,
          cy: padTop + my.x,
          hx,
          hy,
          radius,
          bodyX: 0,
          // Shading deeper than a square corner would meet in diagonal seams: the bevel stays
          // within the corner, and the bend keeps the depth it has on a pill.
          bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
          band: pill ? undefined : bevel * 0.35,
          shadow: 0.12 * lerp(0.55, 1, pc),
          shadowSoftness: 34 * OPTICS * lerp(0.6, 1, pc),
          shadowOffset: 22 * OPTICS * lerp(0.5, 1, pc),
          strength: pc,
          tune: useReflection ? undefined : { mirror: 0 },
          color,
          surface,
          edgeClear: 0,
          refraction: {
            paint: (back, front) => {
              const docEl = document.documentElement
              const accentCss = getComputedStyle(docEl).getPropertyValue('--prisme-accent').trim()
              const isDark = docEl.classList.contains('dark') || docEl.dataset.theme === 'dark'
              const dprKey = back.getTransform().a.toFixed(3)
              const optionEls = root.querySelectorAll('[role="radio"], [role="tab"]')
              let optSig = String(optionEls.length)
              for (const el of optionEls) {
                optSig += `|${el.textContent?.trim() ?? ''}`
                const jewel = el.querySelector('[data-companion-jewel]')
                if (jewel) optSig += `:${jewel.getAttribute('data-companion-active') ?? ''}`
              }
              const key = `${rootW}x${rootH}|${back.canvas.width}x${back.canvas.height}|${dprKey}|${selectedColor}|${track[0].toFixed(3)},${track[1].toFixed(3)},${track[2].toFixed(3)}|${surface[0].toFixed(3)},${surface[1].toFixed(3)},${surface[2].toFixed(3)}|${isDark ? 1 : 0}|${docEl.className}|${docEl.dataset.theme ?? ''}|${accentCss}|${optSig}|${svgGen}`
              if (key === paintCacheKey) return false
              const acc = engine.resolveColor(accentCss || '#C89B54')
              const accentRgb: Rgb = [acc[0], acc[1], acc[2]]
              back.translate(padX, padTop)
              front.translate(padX, padTop)
              paintOptions(
                back,
                front,
                root,
                selectedColor,
                through,
                () => {
                  svgGen++
                  paintCacheKey = ''
                  view.dirty = true
                  engine.wake()
                },
                accentRgb,
                isDark,
              )
              paintCacheKey = key
              return true
            },
            refract: lerp(6, 37, pc) * OPTICS * lerp(0.06, 1, pc),
            magnify: 0.12 * pc,
            dispersion: 0.12 * pc,
            blurCenter: lerp(0.25, 0.55, frost),
            blurEdge: lerp(1.6, 1.8, frost),
            frost,
          },
          cursorLight: true,
          pointerLight: true,
          // What the lens's rim mirrors while it travels (clear): opt-in via `reflection`.
          reflection: useReflection
            ? {
                height: tall,
                paint: (around, reach) => {
                  drawAround(around, document.body, { left: box.left - padX, top: box.top - padTop, width: rootW + 2 * padX, height: rootH + padTop + padBottom }, reach, {
                    skip: (el) => el === canvas || el.hasAttribute('data-glass-skip'),
                    onStale: () => {
                      view.dirty = true
                      engine.wake()
                    },
                  })
                },
              }
            : undefined,
          screenX: box.left + mx.x,
          screenY: box.top + my.x,
        }
      },
      // The flat highlight hides only once the lens has drawn its first frame.
      drawn: () => {
        if (!active || 'glassMoving' in root.dataset) return
        root.dataset.glassMoving = ''
        root.dataset.glassTraveling = ''
      },
      lost: () => {
        cancelInteraction()
      },
    }

    const measure = (): Box | null => {
      const hl = root.querySelector<HTMLElement>('[data-glass-highlight]')
      const el = hl?.parentElement
      if (!hl || !el) return null
      const a = root.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()
      const b = hl.getBoundingClientRect()
      if (b.width < 2 || b.height < 2) return null
      hlInset = {
        l: Math.max(0, b.left - elRect.left),
        r: Math.max(0, elRect.right - b.right),
        t: Math.max(0, b.top - elRect.top),
        b: Math.max(0, elRect.bottom - b.bottom),
      }
      const c = engine.resolveColor(getComputedStyle(hl).backgroundColor)
      color = [c[0], c[1], c[2]]
      const s = engine.resolveColor(surfaceColorOf(root.parentElement))
      surface = [s[0], s[1], s[2]]
      const t = engine.resolveColor(getComputedStyle(root).backgroundColor)
      track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
      // Briefly suppress CSS transitions (and traveling color override if mid-flight) so we capture
      // the true post-transition selected color instead of the 0ms stale grey value.
      const hadTraveling = 'glassTraveling' in root.dataset
      const prevTransition = el.style.transition
      el.style.transition = 'none'
      if (hadTraveling) delete root.dataset.glassTraveling
      const st = getComputedStyle(el)
      selectedColor = st.color
      // The corners the highlight shows: its own, or its option's when the option clips it.
      let r = cornerOf(hl, b.width, b.height)
      if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, b.width, b.height))
      if (hadTraveling) {
        root.dataset.glassTraveling = ''
        void getComputedStyle(el).color
      }
      el.style.transition = prevTransition
      const w = b.width
      const h = b.height
      return { x: b.left - a.left + w / 2, y: b.top - a.top + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r }
    }
    const sync = (slide: boolean) => {
      const wasByKey = byKey
      if (slide) byKey = false
      const old = target
      const next = measure()
      const same =
        !!next &&
        !!old &&
        Math.abs(next.x - old.x) < 0.5 &&
        Math.abs(next.y - old.y) < 0.5 &&
        Math.abs(next.w - old.w) < 0.5 &&
        Math.abs(next.h - old.h) < 0.5 &&
        next.r === old.r
      if (same) return
      // Glass that appeared under the press is the selection's lens from here on: it settles.
      if (apart) {
        apart = leaving = false
        clearTimeout(graceTimer)
        graceTimer = 0
        fade?.cancel()
        fade = null
      }
      if (!slide || wasByKey || !next || !old || !view.visible || reduced.matches) {
        target = next
        if (active && !pressed) stop()
        return
      }
      slideMaxH = Math.max(old.h, next.h)
      paintCacheKey = ''
      hasLanded = false
      start()
      lastStepAt = performance.now()
      target = next
      engine.wake()
    }
    syncRef.current = sync
    sync(false)

    // Press, drag, release. The pointer is not captured: a tap still clicks the option.
    let downX = 0
    let downY = 0
    let moved = false
    // Glass appears under a press held on another option: it grows out of the press, already
    // clear, while the selected highlight fades. Nothing is chosen until the press is let go.
    const appear = () => {
      holdTimer = 0
      if (!pressed || active || !target || !view.visible) return
      const all = options()
      if (!all.length) return
      const x = dragX ?? downX
      const y = dragY ?? downY
      const near = nearest(x, y, all)
      if (!near) return
      slideMaxH = Math.max(target.h, near.h)
      paintCacheKey = ''
      place(clampGoal(x, y, all, near, target.r))
      bud.x = bud.v = 0
      press.x = 1
      press.v = 0
      hasLanded = false
      lastStepAt = performance.now()
      apart = active = true
      dragX = x
      dragY = y
      // 140 ms: the highlight is gone, and on the way out back, before the glass has grown or gone.
      const hl = root.querySelector('[data-glass-highlight]')
      fade = hl?.animate([{ opacity: getComputedStyle(hl).opacity }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'both' }) ?? null
      engine.wake()
    }
    // The press chose nothing: the glass goes back into the point it grew from, and the highlight returns.
    const leave = () => {
      graceTimer = 0
      if (!apart || pressed) return
      leaving = true
      fade?.reverse()
      engine.wake()
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== finger) return
      const rect = root.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (!moved && Math.abs(vertical ? y - downY : x - downX) < 4) return
      moved = true
      hasLanded = false
      if (vertical) dragY = y
      else dragX = x
      // Dragged before it was held long enough: the glass appears now.
      if (holdTimer) {
        clearTimeout(holdTimer)
        appear()
      } else if (!active && root.hasAttribute('data-instant-dock')) {
        // Instant-dock fallback if the parent did not already activate the lens on pointerdown.
        start()
      }
      engine.wake()
    }
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== finger) return
      const startedOn = downOption
      downOption = null
      finger = -1
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      holdTimer = 0
      pressed = false
      if (moved && (dragX !== null || dragY !== null) && e.type === 'pointerup') {
        const near = nearest(dragX ?? mx.x, dragY ?? my.x)
        if (near && !near.el.querySelector('[data-glass-highlight]')) {
          const nativeWillClick = startedOn === near.el && e.target instanceof Node && near.el.contains(e.target)
          if (!nativeWillClick) {
            near.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
            near.el.click()
          }
        } else {
          apart = false // Dragged back over the selected option, the glass settles on it like any dragged lens.
          if (root.hasAttribute('data-instant-dock') && startedOn && near?.el === startedOn) {
            const suppressDragBackClick = (ev: Event) => {
              ev.stopPropagation()
            }
            startedOn.addEventListener('click', suppressDragBackClick, { capture: true, once: true })
            window.setTimeout(() => {
              startedOn.removeEventListener('click', suppressDragBackClick, { capture: true })
            }, 0)
          }
        }
      }
      // Let go where it appeared: the click that follows chooses the option. A press that is
      // cancelled, or one no click follows, chooses nothing.
      if (apart) {
        if (e.type === 'pointercancel') leave()
        else graceTimer = window.setTimeout(leave, GRACE)
      }
      dragX = dragY = null
      engine.wake()
    }
    const cancelInteraction = () => {
      clearTimeout(holdTimer)
      holdTimer = 0
      clearTimeout(graceTimer)
      graceTimer = 0
      if (finger !== -1) {
        finger = -1
        removeEventListener('pointermove', onMove)
        removeEventListener('pointerup', onUp)
        removeEventListener('pointercancel', onUp)
      }
      pressed = false
      moved = false
      downOption = null
      dragX = dragY = null
      if (active || apart || leaving || 'glassMoving' in root.dataset) stop()
    }
    const onDown = (e: PointerEvent) => {
      byKey = false
      if (e.button !== 0 || finger !== -1 || reduced.matches || !target || !view.visible) return
      const option = e.target instanceof Element ? e.target.closest('[role="radio"], [role="tab"]') : null
      if (!option) return
      clearTimeout(holdTimer)
      holdTimer = 0
      clearTimeout(graceTimer)
      graceTimer = 0
      // A new press ends glass that was apart or on its way out so WAAPI `fade` never sticks.
      if (leaving || apart) stop()
      hasLanded = false
      const rect = root.getBoundingClientRect()
      syncOrientation(rect)
      pressed = true
      finger = e.pointerId
      downOption = option
      moved = false
      downX = e.clientX - rect.left
      downY = e.clientY - rect.top
      // The glass opens where the press lands. On the selected option the lens opens in place,
      // at once. On another, a quick click sends the lens travelling as ever; held (HOLD) or
      // dragged, the press has glass appear under it. Instant-dock containers skip HOLD/apart
      // so the parent's pointerdown value switch slides cleanly at 0ms while keeping drag armed.
      const instantDock = root.hasAttribute('data-instant-dock')
      const other = !active && !option.querySelector('[data-glass-highlight]') && !option.matches(':disabled, [aria-disabled="true"], [data-disabled]')
      if (other) {
        if (!instantDock) holdTimer = window.setTimeout(appear, HOLD)
      } else {
        start()
      }
      addEventListener('pointermove', onMove)
      addEventListener('pointerup', onUp)
      addEventListener('pointercancel', onUp)
      engine.wake()
    }
    const onKey = (e: KeyboardEvent) => {
      if (NAV_KEYS.has(e.key)) byKey = true
    }
    const onDragStart = (e: DragEvent) => {
      if (finger !== -1) e.preventDefault()
    }
    const onWindowBlur = () => cancelInteraction()
    const onVisibilityChange = () => {
      if (document.hidden) cancelInteraction()
    }
    const onMemoryTrim = () => {
      paintCacheKey = ''
      if (!active) {
        canvas.width = 0
        canvas.height = 0
        engine.release?.(view)
      }
    }
    let svgWarmTimer = 0
    const scheduleWarmSvgs = () => {
      clearTimeout(svgWarmTimer)
      svgWarmTimer = window.setTimeout(() => {
        svgWarmTimer = 0
        if (!root.isConnected || document.hidden) return
        if (!target) {
          const m = measure()
          if (m) target = m
        }
        const svgs = root.querySelectorAll('svg')
        for (const svg of svgs) {
          if (!(svg instanceof SVGSVGElement)) continue
          const r = svg.getBoundingClientRect()
          if (r.width < 1 || r.height < 1) continue
          const st = getComputedStyle(svg)
          if (st.display === 'none' || st.visibility === 'hidden') continue
          const inJewel = svg.closest('[data-companion-jewel]') !== null
          if (inJewel) {
            getOrCreateSvgImage(svg, st.color, r.width, r.height)
          } else {
            getOrCreateSvgImage(svg, through(st.color), r.width, r.height)
            getOrCreateSvgImage(svg, selectedColor, r.width, r.height)
          }
        }
      }, 150)
    }
    const refreshTheme = () => {
      paintCacheKey = ''
      const next = measure()
      if (next) target = next
      scheduleWarmSvgs()
      if (active) {
        if (next) slideMaxH = Math.max(slideMaxH, next.h)
        view.dirty = true
        engine.wake()
      }
    }
    root.addEventListener('pointerdown', onDown)
    root.addEventListener('keydown', onKey, { capture: true })
    root.addEventListener('dragstart', onDragStart)
    window.addEventListener('blur', onWindowBlur)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('prisme-memory-trim', onMemoryTrim)
    const touchAction = root.style.touchAction
    syncOrientation()
    const mo = new MutationObserver(() => syncOrientation())
    mo.observe(root, { attributes: true, attributeFilter: ['aria-orientation', 'data-orientation'] })
    const themeMo = new MutationObserver(refreshTheme)
    themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    const accentMo = new MutationObserver(refreshTheme)
    if (document.body) accentMo.observe(document.body, { attributes: true, attributeFilter: ['data-accent'] })
    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting
      if (!view.visible && !active) {
        canvas.width = 0
        canvas.height = 0
        engine.release?.(view)
      }
    })
    io.observe(root)
    const ro = new ResizeObserver(() => {
      paintCacheKey = ''
      syncOrientation()
      if (!active) {
        sync(false)
      } else {
        const next = measure()
        if (next) {
          target = next
          slideMaxH = Math.max(slideMaxH, next.h)
          engine.wake()
        }
      }
    })
    ro.observe(root)
    engine.add(view)
    scheduleWarmSvgs()

    return () => {
      engine.remove(view)
      clearTimeout(selectedColorTimer)
      clearTimeout(svgWarmTimer)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      canvas.width = 0
      canvas.height = 0
      io.disconnect()
      ro.disconnect()
      mo.disconnect()
      themeMo.disconnect()
      accentMo.disconnect()
      root.removeEventListener('pointerdown', onDown)
      root.removeEventListener('keydown', onKey, { capture: true })
      root.removeEventListener('dragstart', onDragStart)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('prisme-memory-trim', onMemoryTrim)
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      fade?.cancel()
      if (root.style.touchAction !== touchAction) root.style.touchAction = touchAction
      syncRef.current = null
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
    }
  }, [off, orientation])

  useEffect(() => {
    syncRef.current?.(true)
  }, [value])

  if (off) return null

  return (
    <>
      <GlassStyles />
      <canvas
        ref={canvasRef}
        aria-hidden
        style={{ position: 'absolute', zIndex: 30, maxWidth: 'none', pointerEvents: 'none', width: 0, height: 0 }}
      />
    </>
  )
}

export default GlassLens
