import type { InputHTMLAttributes, ReactNode } from 'react'
import { X } from 'lucide-react'

interface GlassFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'onChange' | 'value'> {
  size?: 'md' | 'lg'
  value: string
  onValueChange: (value: string) => void
  start?: ReactNode
  clearable?: boolean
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
  className = '',
  containerClassName = '',
  disabled = false,
  type = 'text',
  ...rest
}: GlassFieldProps) {
  const heightClass = size === 'lg' ? 'min-h-[46px] px-3.5' : 'min-h-[44px] px-3'

  return (
    <div
      data-glass-field=""
      className={`inline-flex items-center gap-2 rounded-full border border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] text-[var(--prisme-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.48),0_4px_12px_-8px_rgba(0,0,0,0.14)] transition-colors focus-within:border-[var(--prisme-accent)] focus-within:ring-2 focus-within:ring-[var(--prisme-accent-soft)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_14px_-8px_rgba(0,0,0,0.45)] ${heightClass} ${
        disabled ? 'opacity-50' : ''
      } ${className} ${containerClassName}`}
    >
      {start && <span className="inline-flex shrink-0 items-center text-[var(--prisme-ink-muted)]">{start}</span>}
      <input
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onValueChange(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[16px] leading-snug text-[var(--prisme-ink)] outline-none placeholder:text-[var(--prisme-ink-subtle)] sm:text-sm"
        {...rest}
      />
      {clearable && value.length > 0 && !disabled && (
        <button
          type="button"
          aria-label="Clear"
          onClick={() => onValueChange('')}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--prisme-ink-muted)] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
