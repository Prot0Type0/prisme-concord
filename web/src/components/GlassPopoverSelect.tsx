import { useEffect, useId, useRef, useState } from 'react'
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

/**
 * Lightweight 0-WebGL custom dropdown popover (strictly zero native <select>).
 * Preserves 44px touch targets, outside-pointerdown & Escape dismissal, and high-contrast glass menu.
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
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const labelId = useId()
  const listId = useId()

  const selectedOption = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={wrapRef} data-glass-popover-select="" className={`relative flex flex-col gap-1.5 ${className}`}>
      {label && (
        <span id={labelId} className="text-xs font-medium text-[var(--prisme-ink-muted)]">
          {label}
        </span>
      )}
      <button
        type="button"
        role="combobox"
        aria-labelledby={label ? labelId : undefined}
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] px-3.5 text-left text-sm font-medium text-[var(--prisme-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.48),0_4px_12px_-8px_rgba(0,0,0,0.16)] transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-45 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_14px_-8px_rgba(0,0,0,0.45)] dark:hover:bg-white/[0.08]"
      >
        <span className="min-w-0 flex-1 truncate">{selectedOption?.label ?? value}</span>
        <ChevronDown
          className={`size-4 shrink-0 text-[var(--prisme-ink-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          className="absolute top-full right-0 left-0 z-50 mt-1.5 flex max-h-60 flex-col gap-0.5 overflow-y-auto rounded-2xl border border-[var(--prisme-border-strong)] bg-[rgba(252,248,241,0.97)] p-1.5 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.34)] backdrop-blur-md dark:bg-[rgba(14,19,29,0.97)] dark:shadow-[0_18px_44px_-12px_rgba(0,0,0,0.7)]"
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
      )}
    </div>
  )
}
