import {
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
} from 'react'

export interface GlassSwitchControlProps {
  checked: boolean
  onChange: (checked: boolean) => void
  ariaLabel: string
  color?: string
  disabled?: boolean
  size?: 'sm' | 'md'
  className?: string
}

export interface GlassToggleProps {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
  color?: string
  disabled?: boolean
}

interface SwitchPointerState {
  pointerId: number | null
  startX: number
  startY: number
  startOffset: number
  dragging: boolean
}

const DRAG_THUMB_TRAVEL_PX = 6
const VERTICAL_SCROLL_CANCEL_PX = 8
const SUPPRESS_CLICK_TTL_MS = 400
const TOGGLE_BLOOM_MS = 220
const TOUCH_PRESS_DELAY_MS = 65

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/**
 * Compact 0-WebGL iOS 26 Liquid Glass tactile switch control.
 * Supports real horizontal pointer drag-to-toggle via pointer capture while keeping
 * `touch-action: pan-y` for vertical page scrolling, 44px touch targets, full Space/Enter
 * keyboard accessibility, and zero idle GPU backdrop cost.
 */
export const GlassSwitchControl = memo(function GlassSwitchControl({
  checked,
  onChange,
  ariaLabel,
  color = 'var(--prisme-accent)',
  disabled = false,
  size = 'md',
  className = '',
}: GlassSwitchControlProps) {
  // Track inner content width minus thumb width:
  // md: 54 - 2 (border) - 6 (padding) - 28 (thumb) = 18px
  // sm: 46 - 2 (border) - 6 (padding) - 24 (thumb) = 14px
  const maxTravel = size === 'sm' ? 14 : 18

  const [pressing, setPressing] = useState(false)
  const [dragOffset, setDragOffset] = useState<number | null>(null)
  const pointerRef = useRef<SwitchPointerState>({
    pointerId: null,
    startX: 0,
    startY: 0,
    startOffset: 0,
    dragging: false,
  })
  const suppressClickUntilRef = useRef(0)
  const cancelledPointerIdRef = useRef<number | null>(null)
  const detachWindowListenersRef = useRef<(() => void) | null>(null)
  const bloomTimerRef = useRef<number | null>(null)
  const pressDelayTimerRef = useRef<number | null>(null)

  const clearPressDelay = () => {
    if (pressDelayTimerRef.current !== null) {
      window.clearTimeout(pressDelayTimerRef.current)
      pressDelayTimerRef.current = null
    }
  }

  const detachWindowListeners = () => {
    detachWindowListenersRef.current?.()
    detachWindowListenersRef.current = null
  }

  const armClickSuppression = () => {
    suppressClickUntilRef.current = nowMs() + SUPPRESS_CLICK_TTL_MS
  }

  useEffect(() => {
    return () => {
      clearPressDelay()
      detachWindowListeners()
      if (bloomTimerRef.current !== null) {
        window.clearTimeout(bloomTimerRef.current)
        bloomTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!disabled) return
    clearPressDelay()
    detachWindowListeners()
    cancelledPointerIdRef.current = null
    pointerRef.current.pointerId = null
    pointerRef.current.dragging = false
    setPressing(false)
    setDragOffset(null)
  }, [disabled])

  const triggerToggleBloom = (durationMs = TOGGLE_BLOOM_MS) => {
    clearPressDelay()
    if (bloomTimerRef.current !== null) {
      window.clearTimeout(bloomTimerRef.current)
    }
    setPressing(true)
    bloomTimerRef.current = window.setTimeout(() => {
      bloomTimerRef.current = null
      if (pointerRef.current.pointerId === null) {
        setPressing(false)
      }
    }, durationMs)
  }

  const releaseCaptureSafe = (el: HTMLButtonElement, pointerId: number) => {
    try {
      if (typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId)
      }
    } catch {
      // Ignore synthetic/detached pointer release errors.
    }
  }

  const resetActiveGesture = (el?: HTMLButtonElement | null) => {
    clearPressDelay()
    detachWindowListeners()
    if (el && pointerRef.current.pointerId !== null) {
      releaseCaptureSafe(el, pointerRef.current.pointerId)
    }
    cancelledPointerIdRef.current = null
    pointerRef.current.pointerId = null
    pointerRef.current.dragging = false
    setDragOffset(null)
    setPressing(false)
  }

  const attachWindowListeners = (el: HTMLButtonElement) => {
    detachWindowListeners()
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const onWinBlur = () => resetActiveGesture(el)
    const onVisChange = () => {
      if (document.hidden) resetActiveGesture(el)
    }
    const onWinPointerUp = (ev: globalThis.PointerEvent) => {
      if (cancelledPointerIdRef.current !== null && ev.pointerId === cancelledPointerIdRef.current) {
        cancelledPointerIdRef.current = null
        armClickSuppression()
        detachWindowListeners()
        return
      }
      if (pointerRef.current.pointerId !== null && ev.pointerId === pointerRef.current.pointerId) {
        resetActiveGesture(el)
        armClickSuppression()
      }
    }
    const onWinPointerCancel = (ev: globalThis.PointerEvent) => {
      if (cancelledPointerIdRef.current !== null && ev.pointerId === cancelledPointerIdRef.current) {
        cancelledPointerIdRef.current = null
        detachWindowListeners()
        return
      }
      if (pointerRef.current.pointerId !== null && ev.pointerId === pointerRef.current.pointerId) {
        resetActiveGesture(el)
      }
    }
    window.addEventListener('blur', onWinBlur)
    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('pointerup', onWinPointerUp)
    window.addEventListener('pointercancel', onWinPointerCancel)
    detachWindowListenersRef.current = () => {
      window.removeEventListener('blur', onWinBlur)
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('pointerup', onWinPointerUp)
      window.removeEventListener('pointercancel', onWinPointerCancel)
    }
  }

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // Multi-touch guard: ignore secondary fingers while still allowing a fresh primary pointer to recover
    // if an earlier gesture lost its pointerup/pointercancel (e.g. window blur or OS gesture takeover).
    if (!e.isPrimary) return
    if (pointerRef.current.pointerId !== null && pointerRef.current.pointerId !== e.pointerId) {
      releaseCaptureSafe(e.currentTarget, pointerRef.current.pointerId)
    }
    suppressClickUntilRef.current = 0
    cancelledPointerIdRef.current = null
    clearPressDelay()
    if (bloomTimerRef.current !== null) {
      window.clearTimeout(bloomTimerRef.current)
      bloomTimerRef.current = null
    }
    pointerRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOffset: checked ? maxTravel : 0,
      dragging: false,
    }
    attachWindowListeners(e.currentTarget)
    // Defer capture & pressing state on touch so vertical thumb scrolling never stalls or triggers layer promotion.
    if (e.pointerType === 'touch') {
      const activeId = e.pointerId
      pressDelayTimerRef.current = window.setTimeout(() => {
        pressDelayTimerRef.current = null
        if (pointerRef.current.pointerId === activeId) {
          setPressing(true)
        }
      }, TOUCH_PRESS_DELAY_MS)
      return
    }
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      // Ignore synthetic pointer capture failures.
    }
    setPressing(true)
  }

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const active = pointerRef.current
    if (disabled || active.pointerId !== e.pointerId) return
    const dx = e.clientX - active.startX
    const dy = e.clientY - active.startY
    const clamped = Math.max(0, Math.min(maxTravel, active.startOffset + dx))

    if (!active.dragging) {
      // Require actual clamped thumb travel so slight drift into a track end-stop never swallows a tap.
      if (Math.abs(clamped - active.startOffset) >= DRAG_THUMB_TRAVEL_PX && Math.abs(dx) >= Math.abs(dy)) {
        clearPressDelay()
        active.dragging = true
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId)
        } catch {
          // Ignore synthetic pointer capture failures.
        }
        setPressing(true)
      } else if (e.pointerType !== 'mouse' && Math.abs(dy) > VERTICAL_SCROLL_CANCEL_PX) {
        clearPressDelay()
        active.pointerId = null
        active.dragging = false
        releaseCaptureSafe(e.currentTarget, e.pointerId)
        // Track the cancelled pointer until its lift so a long hold at scrollY=0 refreshes click suppression on pointerup.
        cancelledPointerIdRef.current = e.pointerId
        armClickSuppression()
        setPressing(false)
        setDragOffset(null)
        return
      } else {
        return
      }
    }

    setDragOffset(clamped)
  }

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const active = pointerRef.current
    if (active.pointerId !== e.pointerId) return

    clearPressDelay()
    detachWindowListeners()
    cancelledPointerIdRef.current = null
    const wasDragging = active.dragging
    const startOffset = active.startOffset
    const dx = e.clientX - active.startX

    active.pointerId = null
    active.dragging = false
    releaseCaptureSafe(e.currentTarget, e.pointerId)
    setDragOffset(null)

    if (wasDragging) {
      const finalOffset = Math.max(0, Math.min(maxTravel, startOffset + dx))
      const nextChecked = finalOffset >= maxTravel / 2
      armClickSuppression()
      triggerToggleBloom(110)
      if (!disabled && nextChecked !== checked) {
        onChange(nextChecked)
      }
      return
    }

    const rect = e.currentTarget.getBoundingClientRect()
    const releasedOutside =
      rect.width > 0 &&
      rect.height > 0 &&
      (e.clientX < rect.left - 8 ||
        e.clientX > rect.right + 8 ||
        e.clientY < rect.top - 8 ||
        e.clientY > rect.bottom + 8)

    if (releasedOutside) {
      armClickSuppression()
      setPressing(false)
      return
    }

    // Simple press/tap: native `onClick` commits the toggle cleanly.
    triggerToggleBloom(140)
  }

  const handlePointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    const active = pointerRef.current
    if (active.pointerId !== e.pointerId) return
    resetActiveGesture(e.currentTarget)
  }

  const handleLostPointerCapture = (e: PointerEvent<HTMLButtonElement>) => {
    const active = pointerRef.current
    if (active.pointerId !== e.pointerId) return
    resetActiveGesture(e.currentTarget)
  }

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return
    // Keyboard Space/Enter activation always reports detail === 0 and bypasses pointer suppression.
    if (e.detail !== 0 && nowMs() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0
      return
    }
    suppressClickUntilRef.current = 0
    triggerToggleBloom(TOGGLE_BLOOM_MS)
    onChange(!checked)
  }

  const isDragging = dragOffset !== null
  const thumbX = isDragging ? dragOffset : checked ? maxTravel : 0
  const visualChecked = isDragging ? dragOffset >= maxTravel / 2 : checked

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      data-glass-toggle={checked ? 'on' : 'off'}
      data-pressing={pressing ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onClick={handleClick}
      className={`inline-flex min-h-[44px] ${
        size === 'sm' ? 'min-w-[48px]' : 'min-w-[56px]'
      } shrink-0 cursor-pointer touch-pan-y items-center justify-end select-none disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    >
      <span
        className="liquid-switch-track"
        data-size={size}
        data-checked={visualChecked ? 'true' : 'false'}
        data-pressing={pressing ? 'true' : 'false'}
        style={{ '--switch-accent': color } as CSSProperties}
      >
        <span
          aria-hidden="true"
          className="liquid-switch-thumb"
          data-size={size}
          data-checked={visualChecked ? 'true' : 'false'}
          data-pressing={pressing ? 'true' : 'false'}
          data-dragging={isDragging ? 'true' : 'false'}
          style={{ '--thumb-x': `${thumbX.toFixed(2)}px` } as CSSProperties}
        />
      </span>
    </button>
  )
})

/**
 * Settings list row with label, optional description, and iOS 26 Liquid Glass tactile switch.
 * 100% backward compatible with existing `GlassToggle` props and 0-VRAM at rest.
 */
export const GlassToggle = memo(function GlassToggle({
  label,
  description,
  checked,
  onChange,
  color = 'var(--prisme-accent)',
  disabled = false,
}: GlassToggleProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium leading-snug text-[var(--prisme-ink)] [text-wrap:balance] [word-break:auto-phrase]">
          {label}
        </p>
        {description && (
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
            {description}
          </p>
        )}
      </div>

      <GlassSwitchControl
        checked={checked}
        onChange={onChange}
        ariaLabel={label}
        color={color}
        disabled={disabled}
        size="md"
      />
    </div>
  )
})
