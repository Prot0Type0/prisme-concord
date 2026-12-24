import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface GlassPopoverOption {
  value: string
  label: string
}

export interface GlassPopoverMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: RefObject<HTMLElement | null>
  options: GlassPopoverOption[]
  value: string
  onValueChange: (value: string) => void
  listId?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  minWidth?: number
  align?: 'start' | 'end'
  initialActiveIndex?: number
  ignoreOutsideRef?: RefObject<HTMLElement | null>
  disabled?: boolean
}

export interface GlassPopoverSelectProps {
  label?: string
  ariaLabel?: string
  value: string
  onValueChange: (value: string) => void
  options: GlassPopoverOption[]
  className?: string
  disabled?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  anchorRef?: RefObject<HTMLElement | null>
  renderTrigger?: null
  align?: 'start' | 'end'
  minWidth?: number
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
 * Reusable 0-WebGL portaled crystal listbox anchored to any external trigger ref (e.g.,
 * `<GlassButtonGroupItem>` in the sticky header or `<GlassPopoverSelect>`'s internal trigger).
 * Handles safe-area bounds, visualViewport flip/clamping, ResizeObserver tracking, and full
 * Arrow/Home/End/Escape keyboard navigation with focus restoration.
 */
export function GlassPopoverMenu({
  open,
  onOpenChange,
  anchorRef,
  options,
  value,
  onValueChange,
  listId: externalListId,
  ariaLabel,
  ariaLabelledBy,
  minWidth = 128,
  align = 'start',
  initialActiveIndex,
  ignoreOutsideRef,
  disabled = false,
}: GlassPopoverMenuProps) {
  const [coords, setCoords] = useState<PopoverCoords | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const restoreFocusOnCloseRef = useRef(false)
  const generatedListId = useId()
  const listId = externalListId ?? generatedListId

  const selectedIndex = options.findIndex((o) => o.value === value)

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      restoreFocusOnCloseRef.current = restoreFocus
      onOpenChange(false)
    },
    [onOpenChange]
  )

  const updateCoords = useCallback(() => {
    const anchor = anchorRef.current
    if (!anchor || typeof window === 'undefined') return
    if (!anchor.isConnected || anchor.closest('[hidden]') !== null) {
      onOpenChange(false)
      return
    }
    const rect = anchor.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      onOpenChange(false)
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
      onOpenChange(false)
      return
    }

    const gap = 6
    const edgePad = 10
    const safeTop = Math.max(edgePad, readSafeAreaPx('--safe-top') + 8)
    const safeBottom = Math.max(edgePad, readSafeAreaPx('--safe-bottom') + 8)
    const spaceBelow = Math.max(0, visibleBottom - rect.bottom - gap - safeBottom)
    const spaceAbove = Math.max(0, rect.top - visibleTop - gap - safeTop)
    const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow
    const width = Math.min(Math.max(rect.width, minWidth), Math.max(120, viewportW - edgePad * 2))
    const rawLeft = align === 'end' ? rect.right - width : rect.left
    const left = Math.max(
      offsetLeft + edgePad,
      Math.min(rawLeft, offsetLeft + viewportW - width - edgePad)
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
  }, [anchorRef, align, minWidth, onOpenChange])

  useEffect(() => {
    if (disabled && open) {
      onOpenChange(false)
    }
  }, [disabled, open, onOpenChange])

  useEffect(() => {
    if (!open && restoreFocusOnCloseRef.current) {
      restoreFocusOnCloseRef.current = false
      anchorRef.current?.focus()
    }
  }, [open, anchorRef])

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null)
      return
    }
    const startIdx =
      typeof initialActiveIndex === 'number' &&
      initialActiveIndex >= 0 &&
      initialActiveIndex < options.length
        ? initialActiveIndex
        : selectedIndex >= 0
          ? selectedIndex
          : 0
    setActiveIndex(startIdx)
    updateCoords()
  }, [open, selectedIndex, initialActiveIndex, options.length, updateCoords])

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
      const inAnchor = Boolean(anchorRef.current && anchorRef.current.contains(target))
      const inIgnored = Boolean(ignoreOutsideRef?.current && ignoreOutsideRef.current.contains(target))
      const inMenu = Boolean(menuRef.current && menuRef.current.contains(target))
      if (!inAnchor && !inIgnored && !inMenu) {
        closeMenu(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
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
      const anchor = anchorRef.current
      const ignored = ignoreOutsideRef?.current ?? null
      const isTriggerAncestor =
        e.target === window ||
        e.target === document ||
        (e.target instanceof Node &&
          ((anchor !== null && e.target.contains(anchor)) ||
            (ignored !== null && e.target.contains(ignored))))
      if (!isTriggerAncestor) return
      updateCoords()
    }
    const vv = window.visualViewport
    const anchor = anchorRef.current
    let ro: ResizeObserver | null = null
    if (anchor && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (!anchor.isConnected || anchor.closest('[hidden]') !== null) {
          onOpenChange(false)
          return
        }
        const rect = anchor.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          onOpenChange(false)
        } else {
          updateCoords()
        }
      })
      ro.observe(anchor)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, { capture: true })
    window.addEventListener('resize', onReposition, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    vv?.addEventListener('resize', onReposition, { passive: true })
    vv?.addEventListener('scroll', onReposition, { passive: true })
    return () => {
      ro?.disconnect()
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onScroll, true)
      vv?.removeEventListener('resize', onReposition)
      vv?.removeEventListener('scroll', onReposition)
    }
  }, [
    open,
    options,
    activeIndex,
    anchorRef,
    ignoreOutsideRef,
    onValueChange,
    onOpenChange,
    closeMenu,
    updateCoords,
  ])

  const menuContent =
    open && coords ? (
      <div
        ref={menuRef}
        id={listId}
        role="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        data-glass-skip=""
        data-glass-popover-menu=""
        data-blur-chrome=""
        style={{
          position: 'fixed',
          left: `${coords.left}px`,
          width: `${coords.width}px`,
          top: coords.top !== undefined ? `${coords.top}px` : undefined,
          bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
          maxHeight: `${coords.maxHeight}px`,
        }}
        className="z-[90] flex flex-col gap-0.5 overflow-y-auto rounded-2xl border border-[var(--prisme-border-strong)] bg-[rgba(255,250,242,0.86)] p-1.5 shadow-[inset_0_1px_0_var(--crystal-hi),inset_0_-1px_0_var(--crystal-lo),0_20px_48px_-14px_rgba(30,22,14,0.28)] backdrop-blur-xl dark:bg-[rgba(16,21,31,0.88)] dark:shadow-[inset_0_1px_0_var(--crystal-hi),inset_0_-1px_0_var(--crystal-lo),0_22px_52px_-12px_rgba(0,0,0,0.72)]"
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
                  ? 'bg-[var(--prisme-accent-soft)] font-semibold text-[var(--prisme-accent-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_55%,transparent)]'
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

  return menuContent && typeof document !== 'undefined'
    ? createPortal(menuContent, document.body)
    : menuContent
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
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  anchorRef: externalAnchorRef,
  renderTrigger,
  align = 'start',
  minWidth = 108,
}: GlassPopoverSelectProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [initialActiveIndex, setInitialActiveIndex] = useState<number | undefined>(undefined)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const internalTriggerRef = useRef<HTMLButtonElement | null>(null)
  const labelId = useId()
  const listId = useId()

  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOnOpenChange) {
        controlledOnOpenChange(next)
      } else {
        setUncontrolledOpen(next)
      }
    },
    [controlledOnOpenChange]
  )

  const selectedIndex = options.findIndex((o) => o.value === value)
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined
  const resolvedAnchorRef = externalAnchorRef ?? internalTriggerRef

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
        setInitialActiveIndex(nextIdx)
        setOpen(true)
      }
    }
  }

  if (renderTrigger === null) {
    return (
      <GlassPopoverMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={resolvedAnchorRef}
        options={options}
        value={value}
        onValueChange={onValueChange}
        listId={listId}
        ariaLabel={ariaLabel}
        minWidth={minWidth}
        align={align}
        disabled={disabled}
      />
    )
  }

  return (
    <div
      ref={wrapRef}
      data-glass-popover-select=""
      className={`relative flex flex-col gap-1.5 ${className}`}
    >
      {label && (
        <span id={labelId} className="text-xs font-medium text-[var(--prisme-ink-muted)]">
          {label}
        </span>
      )}
      <button
        ref={internalTriggerRef}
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
          setInitialActiveIndex(undefined)
          setOpen(!open)
        }}
        className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_76%,var(--crystal-chip-rest))] px-3.5 text-left text-sm font-medium text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_66%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_42%,transparent),0_4px_12px_-8px_rgba(30,22,14,0.18)] transition-[transform,background-color,border-color,box-shadow] duration-150 hover:bg-[var(--prisme-bg-elevated)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_56%,transparent),inset_0_-1px_0_var(--crystal-lo),0_6px_14px_-8px_rgba(0,0,0,0.48)] dark:hover:bg-white/[0.1]"
      >
        <span className="min-w-0 flex-1 truncate">{selectedOption?.label ?? value}</span>
        <ChevronDown
          className={`size-4 shrink-0 text-[var(--prisme-ink-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <GlassPopoverMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={resolvedAnchorRef}
        ignoreOutsideRef={wrapRef}
        options={options}
        value={value}
        onValueChange={onValueChange}
        listId={listId}
        ariaLabel={ariaLabel}
        ariaLabelledBy={label ? labelId : undefined}
        minWidth={minWidth}
        align={align}
        initialActiveIndex={initialActiveIndex}
        disabled={disabled}
      />
    </div>
  )
}
