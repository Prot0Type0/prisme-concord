import type { CSSProperties } from 'react'

interface GlassToggleProps {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
  color?: string
  disabled?: boolean
}

/**
 * Lightweight 0-WebGL specular CSS toggle switch tailored for Settings lists.
 * Preserves 44px touch targets, GPU `translate3d` thumb glide, liquid-glass rim sheen,
 * and `prefers-reduced-motion` compliance without spawning per-row WebGL2 layers.
 */
export function GlassToggle({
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
        <p className="text-sm font-medium leading-snug text-[var(--prisme-ink)]">{label}</p>
        {description && (
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--prisme-ink-muted)]">
            {description}
          </p>
        )}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        data-glass-toggle={checked ? 'on' : 'off'}
        onClick={() => onChange(!checked)}
        className="inline-flex min-h-[44px] min-w-[56px] shrink-0 cursor-pointer items-center justify-end disabled:cursor-not-allowed disabled:opacity-45"
      >
        <span
          className="relative inline-flex h-[30px] w-[52px] items-center rounded-full border p-[3px] transition-[background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]"
          style={
            (checked
              ? {
                  backgroundColor: color,
                  borderColor: `color-mix(in srgb, ${color} 72%, rgba(255,255,255,0.45))`,
                  boxShadow: `inset 0 1px 1px rgba(255,255,255,0.42), 0 4px 12px -4px color-mix(in srgb, ${color} 65%, transparent)`,
                }
              : {
                  backgroundColor: 'color-mix(in srgb, var(--prisme-ink) 12%, transparent)',
                  borderColor: 'var(--prisme-border-strong)',
                  boxShadow: 'inset 0 1px 2px rgba(0,0,0,0.14)',
                }) as CSSProperties
          }
        >
          <span
            aria-hidden="true"
            className="block size-[22px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.9)] transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform"
            style={{
              transform: checked ? 'translate3d(22px, 0, 0)' : 'translate3d(0, 0, 0)',
            }}
          />
        </span>
      </button>
    </div>
  )
}
