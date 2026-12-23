import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface GlassPopoverOption {
  value: string
  label: string
}

interface GlassPopoverSelectProps {
  label?: string
  ariaLabel?: string
  value: string
  onValueChange: (value: string) => void
  options: GlassPopoverOption[]
  className?: string
  disabled?: boolean
}

interface PopoverCoords {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

function readSafeAreaPx(prop: '--safe-top' | '--safe-bottom'): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(prop).trim()
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Lightweight 0-WebGL custom dropdown popover (strictly zero native <select>).
 * Portals its listbox to `document.body` so `.bento-panel` stacking contexts never clip or
 * occlude options below sibling cards, preserving 44px touch targets, safe-area awareness,
 * visualViewport repositioning, and full Arrow/Home/End/Escape keyboard navigation.
 */
export function GlassPopoverSelect({
  label,
  ariaLabel,
  value,
  onValueChange,
  options,
  className = '',
  disabled = false,
}: GlassPopoverSelectProps) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<PopoverCoords | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const restoreFocusOnCloseRef = useRef(false)
  const labelId = useId()
  const listId = useId()

  const selectedIndex = options.findIndex((o) => o.value === value)
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined

  const closeMenu = useCallback((restoreFocus = false) => {
    restoreFocusOnCloseRef.current = restoreFocus
    setOpen(false)
  }, [])

  const updateCoords = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger || typeof window === 'undefined') return
    if (!trigger.isConnected || trigger.closest('[hidden]') !== null) {
      setOpen(false)
      return
    }
    const rect = trigger.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      setOpen(false)
      return
    }
    const vv = window.visualViewport
    const viewportW = vv?.width || window.innerWidth || 360
    const viewportH = vv?.height || window.innerHeight || 640
    const offsetTop = vv?.offsetTop ?? 0
    const offsetLeft = vv?.offsetLeft ?? 0
    const visibleTop = offsetTop
    const visibleBottom = offsetTop + viewportH

    if (rect.bottom <= visibleTop || rect.top >= visibleBottom) {
      setOpen(false)
      return
    }

    const gap = 6
    const edgePad = 10
    const safeTop = Math.max(edgePad, readSafeAreaPx('--safe-top') + 8)
    const safeBottom = Math.max(edgePad, readSafeAreaPx('--safe-bottom') + 8)
    const spaceBelow = Math.max(0, visibleBottom - rect.bottom - gap - safeBottom)
    const spaceAbove = Math.max(0, rect.top - visibleTop - gap - safeTop)
    const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow
    const width = Math.min(Math.max(rect.width, 108), Math.max(120, viewportW - edgePad * 2))
    const left = Math.max(
      offsetLeft + edgePad,
      Math.min(rect.left, offsetLeft + viewportW - width - edgePad)
    )

    if (openUpward) {
      const bottomOffset = Math.max(safeBottom, (window.innerHeight || viewportH) - rect.top + gap)
      setCoords({
        left,
        width,
        bottom: bottomOffset,
        maxHeight: Math.min(240, Math.max(48, spaceAbove)),
      })
    } else {
      setCoords({
        left,
        width,
        top: Math.max(visibleTop + safeTop, rect.bottom + gap),
        maxHeight: Math.min(240, Math.max(48, spaceBelow)),
      })
    }
  }, [])

  useEffect(() => {
    if (disabled && open) {
      setOpen(false)
    }
  }, [disabled, open])

  useEffect(() => {
    if (!open && restoreFocusOnCloseRef.current) {
      restoreFocusOnCloseRef.current = false
      triggerRef.current?.focus()
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null)
      return
    }
    const startIdx = selectedIndex >= 0 ? selectedIndex : 0
    setActiveIndex(startIdx)
    updateCoords()
  }, [open, selectedIndex, updateCoords])

  useEffect(() => {
    if (!open || !coords) return
    const targetBtn = optionRefs.current[activeIndex]
    if (targetBtn && document.activeElement !== targetBtn) {
      targetBtn.focus({ preventScroll: true })
      targetBtn.scrollIntoView({ block: 'nearest' })
    }
  }, [open, coords, activeIndex])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (
        (!wrapRef.current || !wrapRef.current.contains(target)) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        closeMenu(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
        return
      }
      if (e.key === 'Tab') {
        closeMenu(false)
        return
      }
      if (options.length === 0) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((prev) => (prev + 1) % options.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length)
      } else if (e.key === 'Home') {
        e.preventDefault()
        setActiveIndex(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        setActiveIndex(options.length - 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        const focusedInMenu =
          menuRef.current && document.activeElement && menuRef.current.contains(document.activeElement)
        if (focusedInMenu) {
          e.preventDefault()
          const picked = options[activeIndex]
          if (picked) {
            onValueChange(picked.value)
          }
          closeMenu(true)
        }
      }
    }
    const onReposition = () => {
      updateCoords()
    }
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return
      }
      const isTriggerAncestor =
        e.target === window ||
        e.target === document ||
        (e.target instanceof Node && wrapRef.current !== null && e.target.contains(wrapRef.current))
      if (!isTriggerAncestor) return
      updateCoords()
    }
    const vv = window.visualViewport
    const trigger = triggerRef.current
    let ro: ResizeObserver | null = null
    if (trigger && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (!trigger.isConnected || trigger.closest('[hidden]') !== null) {
          setOpen(false)
          return
        }
        const rect = trigger.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          setOpen(false)
        } else {
          updateCoords()
        }
      })
      ro.observe(trigger)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onReposition, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    vv?.addEventListener('resize', onReposition, { passive: true })
    vv?.addEventListener('scroll', onReposition, { passive: true })
    return () => {
      ro?.disconnect()
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onScroll, true)
      vv?.removeEventListener('resize', onReposition)
      vv?.removeEventListener('scroll', onReposition)
    }
  }, [open, options, activeIndex, onValueChange, closeMenu, updateCoords])

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      if (!open) {
        const nextIdx =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? Math.max(0, options.length - 1)
              : selectedIndex >= 0
                ? selectedIndex
                : 0
        setActiveIndex(nextIdx)
        setOpen(true)
      }
    }
  }

  const menuContent =
    open && coords ? (
      <div
        ref={menuRef}
        id={listId}
        role="listbox"
        data-glass-skip=""
        data-glass-popover-menu=""
        style={{
          position: 'fixed',
          left: `${coords.left}px`,
          width: `${coords.width}px`,
          top: coords.top !== undefined ? `${coords.top}px` : undefined,
          bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
          maxHeight: `${coords.maxHeight}px`,
        }}
        className="z-[90] flex flex-col gap-0.5 overflow-y-auto rounded-2xl border border-[var(--prisme-border-strong)] bg-[rgba(252,248,241,0.97)] p-1.5 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.34)] backdrop-blur-md dark:bg-[rgba(14,19,29,0.97)] dark:shadow-[0_18px_44px_-12px_rgba(0,0,0,0.7)]"
      >
        {options.map((opt, idx) => {
          const active = opt.value === value
          const focused = idx === activeIndex
          return (
            <button
              key={opt.value}
              ref={(el) => {
                optionRefs.current[idx] = el
              }}
              type="button"
              role="option"
              aria-selected={active}
              tabIndex={focused ? 0 : -1}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => {
                onValueChange(opt.value)
                closeMenu(true)
              }}
              className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 text-left text-xs font-medium transition-colors ${
                active
                  ? 'bg-[var(--prisme-accent-soft)] text-[var(--prisme-accent)]'
                  : 'text-[var(--prisme-ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.08]'
              }`}
            >
              <span className="truncate">{opt.label}</span>
              {active && <Check className="size-3.5 shrink-0" />}
            </button>
          )
        })}
      </div>
    ) : null

  return (
    <div ref={wrapRef} data-glass-popover-select="" className={`relative flex flex-col gap-1.5 ${className}`}>
      {label && (
        <span id={labelId} className="text-xs font-medium text-[var(--prisme-ink-muted)]">
          {label}
        </span>
      )}
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-labelledby={label ? labelId : undefined}
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        disabled={disabled}
        onKeyDown={handleTriggerKeyDown}
        onClick={() => {
          if (disabled) return
          setOpen((v) => !v)
        }}
        className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-left text-sm font-medium text-[var(--prisme-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.48),0_4px_12px_-8px_rgba(0,0,0,0.16)] transition-[transform,background-color,border-color] duration-150 hover:bg-black/[0.04] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_14px_-8px_rgba(0,0,0,0.45)] dark:hover:bg-white/[0.08]"
      >
        <span className="min-w-0 flex-1 truncate">{selectedOption?.label ?? value}</span>
        <ChevronDown
          className={`size-4 shrink-0 text-[var(--prisme-ink-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {menuContent && typeof document !== 'undefined' ? createPortal(menuContent, document.body) : menuContent}
    </div>
  )
}
