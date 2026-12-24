import { useCallback, useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { useOptionalI18n } from '@/lib/i18n'

export type ScrollSafeGestureLock = 'pending' | 'horizontal' | 'vertical'

/**
 * Pure intent-classifier preventing accidental slider edits during vertical touch scrolling.
 * - Direct thumb grabs lock horizontal immediately.
 * - Track gestures require clear horizontal travel (|dx| >= 10 && |dx| > |dy| * 1.5).
 * - Vertical travel (|dy| >= 8 && |dy| >= |dx|) locks out slider motion completely.
 */
export function evaluateScrollSafeGesture(
  dx: number,
  dy: number,
  startedOnThumb: boolean
): ScrollSafeGestureLock {
  if (startedOnThumb) return 'horizontal'
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  if (adx >= 10 && adx > ady * 1.5) return 'horizontal'
  if (ady >= 8 && ady >= adx) return 'vertical'
  return 'pending'
}

export function clampAndSnapSlider(
  raw: number,
  min: number,
  max: number,
  step: number
): number {
  const safeStep = step > 0 ? step : 1
  const clamped = Math.max(min, Math.min(max, raw))
  const steps = Math.round((clamped - min) / safeStep)
  const snapped = min + steps * safeStep
  return Number(Math.max(min, Math.min(max, snapped)).toFixed(6))
}

interface ScrollSafeSliderProps {
  label: string
  min: number
  max: number
  step?: number
  value: number
  color: string
  formatValue?: (value: number) => string
  onChange: (value: number) => void
  disabled?: boolean
}

/**
 * Mobile & Foldable scroll-safe slider:
 * - Track single-tap NEVER jumps the value (eliminates stray thumb edits while scrolling).
 * - Uses `touch-pan-y` on the track + horizontal intent lock (`|dx| >= 10 && |dx| > |dy| * 1.5`).
 * - Direct thumb grab and 44px `−` / `+` fine-step buttons make adjustments effortless.
 */
export function ScrollSafeSlider({
  label,
  min,
  max,
  step = 1,
  value,
  color,
  formatValue,
  onChange,
  disabled = false,
}: ScrollSafeSliderProps) {
  const i18n = useOptionalI18n()
  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startValue: number
    startedOnThumb: boolean
    lock: ScrollSafeGestureLock
  } | null>(null)
  const [dragging, setDragging] = useState(false)

  const globalEndRef = useRef<((e: PointerEvent) => void) | null>(null)

  const clearDrag = useCallback(() => {
    const onGlobalEnd = globalEndRef.current
    if (onGlobalEnd && typeof window !== 'undefined') {
      window.removeEventListener('pointerup', onGlobalEnd, true)
      window.removeEventListener('pointercancel', onGlobalEnd, true)
      globalEndRef.current = null
    }
    if (dragRef.current !== null) {
      dragRef.current = null
    }
    setDragging(false)
  }, [])

  useEffect(() => {
    if (disabled && dragRef.current) {
      clearDrag()
    }
  }, [disabled, clearDrag])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const onBlur = () => {
      if (dragRef.current !== null) clearDrag()
    }
    const onVisibilityChange = () => {
      if (document.hidden && dragRef.current !== null) clearDrag()
    }
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      clearDrag()
    }
  }, [clearDrag])

  const span = Math.max(1e-6, max - min)
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100))

  const valueFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return value
    const ratio = (clientX - rect.left) / rect.width
    return clampAndSnapSlider(min + ratio * span, min, max, step)
  }

  const handlePointerDown = (
    e: React.PointerEvent<HTMLElement>,
    startedOnThumb: boolean
  ) => {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return
    // Multi-touch guard: ignore secondary pointers while a drag gesture is already active.
    if (dragRef.current !== null) return
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startValue: value,
      startedOnThumb,
      lock: startedOnThumb ? 'horizontal' : 'pending',
    }
    if (typeof window !== 'undefined') {
      const pointerId = e.pointerId
      const onGlobalEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        clearDrag()
      }
      globalEndRef.current = onGlobalEnd
      window.addEventListener('pointerup', onGlobalEnd, { capture: true, passive: true })
      window.addEventListener('pointercancel', onGlobalEnd, { capture: true, passive: true })
    }
    if (startedOnThumb) {
      setDragging(true)
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // ignore synthetic events without capture
      }
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const st = dragRef.current
    if (!st || st.pointerId !== e.pointerId) return
    if (disabled) {
      endDrag(e)
      return
    }
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      endDrag(e)
      return
    }
    if (st.lock === 'vertical') {
      clearDrag()
      return
    }

    const dx = e.clientX - st.startX
    const dy = e.clientY - st.startY

    if (st.lock === 'pending') {
      const nextLock = evaluateScrollSafeGesture(dx, dy, false)
      st.lock = nextLock
      if (nextLock === 'vertical') {
        clearDrag()
        return
      }
      if (nextLock === 'pending') return
      // Newly locked to horizontal drag
      setDragging(true)
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // ignore
      }
    }

    const nextVal = st.startedOnThumb
      ? valueFromClientX(e.clientX)
      : (() => {
          const rect = trackRef.current?.getBoundingClientRect()
          if (!rect || rect.width <= 0) return st.startValue
          const deltaVal = (dx / rect.width) * span
          return clampAndSnapSlider(st.startValue + deltaVal, min, max, step)
        })()

    if (nextVal !== value) {
      onChange(nextVal)
    }
  }

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    const st = dragRef.current
    if (!st || st.pointerId !== e.pointerId) return
    clearDrag()
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
  }

  const stepBy = (dir: -1 | 1) => {
    if (disabled) return
    const next = clampAndSnapSlider(value + dir * step, min, max, step)
    if (next !== value) onChange(next)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      stepBy(-1)
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      stepBy(1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      onChange(min)
    } else if (e.key === 'End') {
      e.preventDefault()
      onChange(max)
    }
  }

  const displayValue = formatValue ? formatValue(value) : String(value)

  return (
    <div data-scroll-safe-slider="" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-[var(--prisme-ink-muted)]">{label}</span>
        <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[var(--prisme-ink)]">
          {displayValue}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled || value <= min}
          aria-label={`${label} ${i18n?.t('a11y.decrease') ?? '−'}`}
          onClick={() => stepBy(-1)}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-panel)] text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/[0.08]"
        >
          <Minus className="size-4" />
        </button>

        {/* Track area: touch-pan-y lets vertical scrolls pass smoothly; locks to touch-none while dragging */}
        <div
          ref={trackRef}
          data-slider-track=""
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={displayValue}
          onKeyDown={handleKeyDown}
          onPointerDown={(e) => handlePointerDown(e, false)}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          className={`relative flex h-11 min-w-0 flex-1 items-center select-none ${
            dragging ? 'touch-none' : 'touch-pan-y'
          }`}
        >
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12]">
            <div
              className="h-full rounded-full transition-[width] duration-75"
              style={{ width: `${pct}%`, backgroundColor: color }}
            />
          </div>

          {/* Direct-grab thumb (touch-none only on the thumb itself) */}
          <div
            data-slider-thumb=""
            onPointerDown={(e) => {
              e.stopPropagation()
              handlePointerDown(e, true)
            }}
            onPointerMove={(e) => {
              e.stopPropagation()
              handlePointerMove(e)
            }}
            onPointerUp={(e) => {
              e.stopPropagation()
              endDrag(e)
            }}
            onPointerCancel={(e) => {
              e.stopPropagation()
              endDrag(e)
            }}
            onLostPointerCapture={(e) => {
              e.stopPropagation()
              endDrag(e)
            }}
            style={{
              left: `calc(${pct}% - 15px)`,
              borderColor: color,
            }}
            className={`absolute top-1/2 grid size-[30px] -translate-y-1/2 touch-none cursor-grab place-items-center rounded-full border-2 bg-white shadow-md transition-transform active:cursor-grabbing dark:bg-[#191E29] ${
              dragging ? 'scale-110' : 'scale-100'
            }`}
          >
            <span className="size-2 rounded-full" style={{ backgroundColor: color }} />
          </div>
        </div>

        <button
          type="button"
          disabled={disabled || value >= max}
          aria-label={`${label} ${i18n?.t('a11y.increase') ?? '+'}`}
          onClick={() => stepBy(1)}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-panel)] text-[var(--prisme-ink)] transition-[transform,background-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-white/[0.08]"
        >
          <Plus className="size-4" />
        </button>
      </div>
    </div>
  )
}
