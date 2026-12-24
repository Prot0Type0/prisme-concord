import type { InputHTMLAttributes, ReactNode } from 'react'
import { X } from 'lucide-react'
import { useOptionalI18n } from '@/lib/i18n'

interface GlassFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'onChange' | 'value'> {
  size?: 'md' | 'lg'
  value: string
  onValueChange: (value: string) => void
  start?: ReactNode
  clearable?: boolean
  clearLabel?: string
  containerClassName?: string
}

/**
 * Lightweight 0-WebGL frosted pill text input:
 * - Mobile-safe 16px font on small viewports to avoid zoom jumps.
 * - 44px+ touch target, specular rim highlight, and optional clear button.
 */
export function GlassField({
  size = 'lg',
  value,
  onValueChange,
  start,
  clearable = false,
  clearLabel,
  className = '',
  containerClassName = '',
  disabled = false,
  type = 'text',
  ...rest
}: GlassFieldProps) {
  const i18n = useOptionalI18n()
  const heightClass = size === 'lg' ? 'min-h-[46px] px-3.5' : 'min-h-[44px] px-3'
  const resolvedClearLabel = clearLabel ?? i18n?.t('a11y.clear') ?? 'Clear'

  return (
    <div
      data-glass-field=""
      className={`inline-flex items-center gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[color-mix(in_srgb,var(--prisme-bg-elevated)_76%,var(--crystal-chip-rest))] text-[var(--prisme-ink)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_66%,transparent),inset_0_-1px_0_color-mix(in_srgb,var(--crystal-lo)_42%,transparent),0_4px_12px_-8px_rgba(30,22,14,0.16)] transition-[background-color,border-color,box-shadow] focus-within:border-[var(--prisme-accent)] focus-within:ring-2 focus-within:ring-[var(--prisme-accent-soft)] dark:shadow-[inset_0_1px_0_color-mix(in_srgb,var(--crystal-hi)_56%,transparent),inset_0_-1px_0_var(--crystal-lo),0_6px_14px_-8px_rgba(0,0,0,0.48)] ${heightClass} ${
        disabled ? 'opacity-50' : ''
      } ${className} ${containerClassName}`}
    >
      {start && <span className="inline-flex shrink-0 items-center text-[var(--prisme-ink-muted)]">{start}</span>}
      <input
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onValueChange(e.target.value)}
        className="min-w-0 flex-1 text-ellipsis bg-transparent text-[16px] leading-snug text-[var(--prisme-ink)] outline-none placeholder:truncate placeholder:text-[var(--prisme-ink-subtle)] sm:text-sm"
        {...rest}
      />
      {clearable && value.length > 0 && !disabled && (
        <button
          type="button"
          aria-label={resolvedClearLabel}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onValueChange('')}
          className="-mr-1 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-[transform,background-color] duration-150 hover:bg-black/[0.06] active:scale-[0.97] dark:hover:bg-white/[0.1]"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
