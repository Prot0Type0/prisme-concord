import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface GlassPopoverOption {
  value: string
  label: string
}

interface GlassPopoverSelectProps {
  label?: string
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

/**
 * Lightweight 0-WebGL custom dropdown popover (strictly zero native <select>).
 * Portals its listbox to `document.body` so `.bento-panel` stacking contexts never clip or
 * occlude options below sibling cards, preserving 44px touch targets and Escape/outside dismissal.
 */
export function GlassPopoverSelect({
  label,
  value,
  onValueChange,
  options,
  className = '',
  disabled = false,
}: GlassPopoverSelectProps) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<PopoverCoords | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const labelId = useId()
  const listId = useId()

  const selectedOption = options.find((o) => o.value === value)

  const updateCoords = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger || typeof window === 'undefined') return
    const rect = trigger.getBoundingClientRect()
    const viewportH = window.innerHeight || 640
    const viewportW = window.innerWidth || 360
    const gap = 6
    const edgePad = 10
    const spaceBelow = Math.max(0, viewportH - rect.bottom - gap - edgePad)
    const spaceAbove = Math.max(0, rect.top - gap - edgePad)
    const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow
    const width = Math.min(rect.width, Math.max(120, viewportW - edgePad * 2))
    const left = Math.max(edgePad, Math.min(rect.left, viewportW - width - edgePad))

    if (openUpward) {
      setCoords({
        left,
        width,
        bottom: Math.max(edgePad, viewportH - rect.top + gap),
        maxHeight: Math.min(240, Math.max(120, spaceAbove)),
      })
    } else {
      setCoords({
        left,
        width,
        top: rect.bottom + gap,
        maxHeight: Math.min(240, Math.max(120, spaceBelow)),
      })
    }
  }, [])

  useEffect(() => {
    if (disabled && open) {
      setOpen(false)
    }
  }, [disabled, open])

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null)
      return
    }
    updateCoords()
  }, [open, updateCoords])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (
        (!wrapRef.current || !wrapRef.current.contains(target)) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return
      }
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onScrollOrResize, { passive: true })
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [open])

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
        {options.map((opt) => {
          const active = opt.value === value
          return (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => {
                onValueChange(opt.value)
                setOpen(false)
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
        aria-labelledby={label ? labelId : undefined}
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          setOpen((v) => !v)
        }}
        className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-left text-sm font-medium text-[var(--prisme-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.48),0_4px_12px_-8px_rgba(0,0,0,0.16)] transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-45 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_14px_-8px_rgba(0,0,0,0.45)] dark:hover:bg-white/[0.08]"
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
