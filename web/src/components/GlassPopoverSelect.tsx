import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { GlassLayer } from '@/components/liquid-glass/glass-layer'
import { POPOVER_GLASS_OPTICS } from '@/lib/glass-optics'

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
  glassLive?: boolean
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
  glassLive?: boolean
}

interface PopoverCoords {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

const liteModeListeners = new Set<() => void>()
let liteModeObserver: MutationObserver | null = null

function readDocumentLiteMode(): boolean {
  return typeof document !== 'undefined' && document.body?.dataset?.liteMode === 'true'
}

function subscribeDocumentLiteMode(listener: () => void): () => void {
  liteModeListeners.add(listener)
  if (!liteModeObserver && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
    liteModeObserver = new MutationObserver(() => {
      for (const cb of liteModeListeners) cb()
    })
    liteModeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-lite-mode'],
    })
  }
  return () => {
    liteModeListeners.delete(listener)
    if (liteModeListeners.size === 0 && liteModeObserver) {
      liteModeObserver.disconnect()
      liteModeObserver = null
    }
  }
}

function readSafeAreaPx(prop: '--safe-top' | '--safe-bottom'): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(prop).trim()
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Reusable portaled Liquid Glass listbox anchored to any external trigger ref (e.g.,
 * `<GlassButtonGroupItem>` in the sticky header or `<GlassPopoverSelect>`'s internal trigger).
 * Mounts a transient WebGL2 `<GlassLayer>` only while open outside Lite Mode (0 VRAM when closed),
 * falling back to `.crystal-popover` in Lite Mode or when `glassLive={false}`.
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
  glassLive = true,
}: GlassPopoverMenuProps) {
  const [coords, setCoords] = useState<PopoverCoords | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const activeIndexRef = useRef(activeIndex)
  activeIndexRef.current = activeIndex
  const menuRef = useRef<HTMLDivElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const restoreFocusOnCloseRef = useRef(false)
  const wasOpenRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const onValueChangeRef = useRef(onValueChange)
  onValueChangeRef.current = onValueChange
  const optionsRef = useRef(options)
  optionsRef.current = options
  const generatedListId = useId()
  const listId = externalListId ?? generatedListId

  const selectedIndex = options.findIndex((o) => o.value === value)
  const isLiteMode = useSyncExternalStore(
    subscribeDocumentLiteMode,
    readDocumentLiteMode,
    () => false
  )
  const useWebGL = Boolean(glassLive && !isLiteMode)

  const closeMenu = useCallback((restoreFocus = false) => {
    restoreFocusOnCloseRef.current = restoreFocus
    onOpenChangeRef.current(false)
  }, [])

  const updateCoords = useCallback(() => {
    const anchor = anchorRef.current
    if (!anchor || typeof window === 'undefined') return
    if (!anchor.isConnected || anchor.closest('[hidden]') !== null) {
      onOpenChangeRef.current(false)
      return
    }
    const rect = anchor.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      onOpenChangeRef.current(false)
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
      onOpenChangeRef.current(false)
      return
    }

    const gap = 6
    const edgePad = 10
    const safeTop = Math.max(edgePad, readSafeAreaPx('--safe-top') + 8)
    const safeBottom = Math.max(edgePad, readSafeAreaPx('--safe-bottom') + 8)
    const spaceBelow = Math.max(0, visibleBottom - rect.bottom - gap - safeBottom)
    const spaceAbove = Math.max(0, rect.top - visibleTop - gap - safeTop)
    const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow
    const width = Math.round(
      Math.min(Math.max(rect.width, minWidth), Math.max(120, viewportW - edgePad * 2))
    )
    const rawLeft = align === 'end' ? rect.right - width : rect.left
    const left = Math.round(
      Math.max(offsetLeft + edgePad, Math.min(rawLeft, offsetLeft + viewportW - width - edgePad))
    )

    const nextCoords: PopoverCoords = openUpward
      ? {
          left,
          width,
          bottom: Math.round(
            Math.max(safeBottom, (window.innerHeight || viewportH) - rect.top + gap)
          ),
          maxHeight: Math.round(Math.min(240, Math.max(48, spaceAbove))),
        }
      : {
          left,
          width,
          top: Math.round(Math.max(visibleTop + safeTop, rect.bottom + gap)),
          maxHeight: Math.round(Math.min(240, Math.max(48, spaceBelow))),
        }

    setCoords((prev) => {
      if (
        prev &&
        prev.left === nextCoords.left &&
        prev.width === nextCoords.width &&
        prev.top === nextCoords.top &&
        prev.bottom === nextCoords.bottom &&
        prev.maxHeight === nextCoords.maxHeight
      ) {
        return prev
      }
      return nextCoords
    })
  }, [anchorRef, align, minWidth])

  useEffect(() => {
    if (disabled && open) {
      onOpenChangeRef.current(false)
    }
  }, [disabled, open])

  useEffect(() => {
    if (!open && restoreFocusOnCloseRef.current) {
      restoreFocusOnCloseRef.current = false
      anchorRef.current?.focus()
    }
  }, [open, anchorRef])

  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      setCoords(null)
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      const startIdx =
        typeof initialActiveIndex === 'number' &&
        initialActiveIndex >= 0 &&
        initialActiveIndex < options.length
          ? initialActiveIndex
          : selectedIndex >= 0
            ? selectedIndex
            : 0
      setActiveIndex(startIdx)
    } else if (options.length > 0 && activeIndexRef.current >= options.length) {
      setActiveIndex(options.length - 1)
    }
    updateCoords()
  }, [open, selectedIndex, initialActiveIndex, options.length, updateCoords])

  useEffect(() => {
    if (!open || !coords) return
    const targetBtn = optionRefs.current[activeIndex]
    if (targetBtn && document.activeElement !== targetBtn) {
      targetBtn.focus({ preventScroll: true })
      targetBtn.scrollIntoView({ block: 'nearest' })
    }
  }, [open, coords, activeIndex, useWebGL])

  useEffect(() => {
    if (!open || !coords || !useWebGL) return
    menuRef.current?.dispatchEvent(new Event('glass-measure'))
  }, [open, coords, useWebGL])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      const inAnchor = Boolean(anchorRef.current && anchorRef.current.contains(target))
      const inIgnored = Boolean(
        ignoreOutsideRef?.current && ignoreOutsideRef.current.contains(target)
      )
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
        // Return focus to the trigger synchronously before native Tab advances,
        // keeping keyboard flow anchored in place instead of stranding at end of document.body.
        anchorRef.current?.focus({ preventScroll: true })
        closeMenu(false)
        return
      }
      const currentOptions = optionsRef.current
      if (currentOptions.length === 0) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((prev) => (prev + 1) % currentOptions.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((prev) => (prev - 1 + currentOptions.length) % currentOptions.length)
      } else if (e.key === 'Home') {
        e.preventDefault()
        setActiveIndex(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        setActiveIndex(currentOptions.length - 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        const focusedInMenu =
          menuRef.current &&
          document.activeElement &&
          menuRef.current.contains(document.activeElement)
        if (focusedInMenu) {
          e.preventDefault()
          const picked = currentOptions[activeIndexRef.current]
          if (picked) {
            onValueChangeRef.current(picked.value)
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
          onOpenChangeRef.current(false)
          return
        }
        const rect = anchor.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) {
          onOpenChangeRef.current(false)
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
  }, [open, anchorRef, ignoreOutsideRef, closeMenu, updateCoords])

  const openUpward = coords?.top === undefined
  const transformOrigin = `${openUpward ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}`

  optionRefs.current.length = options.length
  const optionButtons = options.map((opt, idx) => {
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
          onValueChangeRef.current(opt.value)
          closeMenu(true)
        }}
        className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-[14px] px-3 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--prisme-accent)] ${
          active
            ? 'bg-white/55 font-semibold text-[var(--prisme-accent-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),inset_0_-1px_0_rgba(45,36,26,0.06),0_1px_4px_-1px_rgba(30,22,14,0.1)] dark:bg-white/14 dark:text-[var(--prisme-accent)] dark:shadow-[inset_0_1px_0_rgba(255,248,236,0.28),inset_0_-1px_0_rgba(0,0,0,0.28),0_2px_6px_-2px_rgba(0,0,0,0.4)]'
            : 'text-[var(--prisme-ink)] hover:bg-black/[0.05] active:bg-black/[0.08] dark:hover:bg-white/[0.09] dark:active:bg-white/[0.14]'
        }`}
      >
        <span className="truncate">{opt.label}</span>
        {active && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
      </button>
    )
  })

  const menuContent =
    open && coords ? (
      <div
        ref={menuRef}
        data-glass-host={useWebGL ? '' : undefined}
        data-glass-popover-menu=""
        data-glass-skip=""
        data-blur-chrome=""
        style={
          useWebGL
            ? {
                position: 'fixed',
                left: `${coords.left}px`,
                width: `${coords.width}px`,
                top: coords.top !== undefined ? `${coords.top}px` : undefined,
                bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
              }
            : ({
                position: 'fixed',
                left: `${coords.left}px`,
                width: `${coords.width}px`,
                top: coords.top !== undefined ? `${coords.top}px` : undefined,
                bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
                transformOrigin,
                '--popover-enter-y': openUpward ? '6px' : '-6px',
                '--popover-enter-scale': '0.95',
              } as CSSProperties)
        }
        className={
          useWebGL
            ? 'crystal-popover prisme-popover-glass-enter isolate z-[90] overflow-visible rounded-[22px]'
            : 'crystal-popover prisme-popover-enter z-[90] overflow-hidden rounded-[22px]'
        }
      >
        {useWebGL && (
          <GlassLayer
            material="clear"
            tint={0.58}
            blur={9}
            swell={false}
            pull={false}
            optics={POPOVER_GLASS_OPTICS}
          />
        )}
        <div
          key="listbox"
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          style={
            useWebGL
              ? ({
                  maxHeight: `${coords.maxHeight}px`,
                  transformOrigin,
                  '--popover-enter-y': openUpward ? '5px' : '-5px',
                  '--popover-enter-scale': '0.985',
                } as CSSProperties)
              : { maxHeight: `${coords.maxHeight}px` }
          }
          className={`${
            useWebGL ? 'prisme-popover-enter rounded-[22px] ' : ''
          }relative z-10 flex flex-col gap-0.5 overflow-y-auto p-1.5`}
        >
          {optionButtons}
        </div>
      </div>
    ) : null

  return menuContent && typeof document !== 'undefined'
    ? createPortal(menuContent, document.body)
    : menuContent
}

/**
 * Custom Liquid Glass dropdown popover (strictly zero native <select>).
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
  glassLive = true,
}: GlassPopoverSelectProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [initialActiveIndex, setInitialActiveIndex] = useState<number | undefined>(undefined)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const internalTriggerRef = useRef<HTMLButtonElement | null>(null)
  const labelId = useId()
  const listId = useId()

  const controlledOnOpenChangeRef = useRef(controlledOnOpenChange)
  controlledOnOpenChangeRef.current = controlledOnOpenChange
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = useCallback((next: boolean) => {
    if (controlledOnOpenChangeRef.current) {
      controlledOnOpenChangeRef.current(next)
    } else {
      setUncontrolledOpen(next)
    }
  }, [])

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
        glassLive={glassLive}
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
        className="crystal-glass-btn lg-press inline-flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2 rounded-full px-3.5 text-left text-sm font-medium text-[var(--prisme-ink)] disabled:cursor-not-allowed disabled:opacity-45"
      >
        <span className="relative z-10 min-w-0 flex-1 truncate">
          {selectedOption?.label ?? value}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`relative z-10 size-4 shrink-0 text-[var(--prisme-ink-muted)] transition-transform duration-150 ${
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
        glassLive={glassLive}
      />
    </div>
  )
}
