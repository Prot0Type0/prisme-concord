import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface GlassPillButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'sm' | 'md' | 'lg'
  tone?: 'default' | 'active' | 'accent' | 'warning'
  accentHex?: string
  icon?: ReactNode
}

/**
 * Shared 0-WebGL specular frosted pill button for secondary actions across views.
 * Keeps 44px touch targets and crisp rim sheen without spawning extra WebGL2 surfaces.
 */
export function GlassPillButton({
  size = 'md',
  tone = 'default',
  accentHex,
  icon,
  className = '',
  style,
  children,
  ...rest
}: GlassPillButtonProps) {
  const sizeClass =
    size === 'lg'
      ? 'min-h-[44px] px-4.5 text-sm font-medium'
      : size === 'sm'
        ? 'min-h-[44px] px-3.5 text-xs font-medium'
        : 'min-h-[44px] px-4 text-xs font-medium'

  const toneClass =
    tone === 'active'
      ? 'border-emerald-500/40 bg-emerald-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_6px_16px_-6px_rgba(5,150,105,0.55)] dark:bg-emerald-500 dark:text-neutral-950'
      : tone === 'warning'
        ? 'border-amber-500/40 bg-amber-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_6px_16px_-6px_rgba(217,119,6,0.5)]'
        : tone === 'accent'
          ? 'font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.42)]'
          : 'border-[var(--prisme-border-strong)] bg-[var(--prisme-bg-elevated)] text-[var(--prisme-ink)] shadow-[inset_0_1px_0_rgba(255,255,255,0.52),0_4px_12px_-6px_rgba(0,0,0,0.16)] hover:bg-black/[0.04] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_6px_14px_-6px_rgba(0,0,0,0.45)] dark:hover:bg-white/[0.09]'

  const computedStyle =
    tone === 'accent' && accentHex
      ? {
          borderColor: accentHex,
          backgroundColor: 'var(--prisme-accent-soft)',
          color: accentHex,
          ...style,
        }
      : style

  return (
    <button
      type="button"
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full border transition-[transform,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-45 ${sizeClass} ${toneClass} ${className}`}
      style={computedStyle}
      {...rest}
    >
      {icon && <span className="inline-flex shrink-0 items-center">{icon}</span>}
      <span>{children}</span>
    </button>
  )
}
