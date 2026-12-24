import type { ButtonHTMLAttributes, CSSProperties, PointerEvent, ReactNode } from 'react'

export interface GlassPillButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'sm' | 'md' | 'lg'
  tone?: 'default' | 'active' | 'accent' | 'warning'
  accentHex?: string
  icon?: ReactNode
}

function updatePressOrigin(el: HTMLButtonElement, clientX: number, clientY: number) {
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  el.style.setProperty('--px', `${Math.round(clientX - rect.left)}px`)
  el.style.setProperty('--py', `${Math.round(clientY - rect.top)}px`)
}

/**
 * Shared 0-WebGL 6-layer Liquid Crystal pill button for secondary actions across views.
 * Uses `.crystal-glass-btn` + `.lg-press` for diagonal specular bevels, pointer-tracked
 * radial press light, 44px touch targets, and spring press feedback at zero VRAM cost.
 */
export function GlassPillButton({
  size = 'md',
  tone = 'default',
  accentHex,
  icon,
  className = '',
  style,
  children,
  onPointerDown,
  onPointerMove,
  ...rest
}: GlassPillButtonProps) {
  const sizeClass =
    size === 'lg'
      ? 'min-h-[44px] px-4.5 text-sm font-medium'
      : size === 'sm'
        ? 'min-h-[44px] px-3.5 text-xs font-medium'
        : 'min-h-[44px] px-4 text-xs font-medium'

  const computedStyle: CSSProperties | undefined =
    tone === 'accent' && accentHex
      ? ({
          '--crystal-btn-accent': accentHex,
          ...style,
        } as CSSProperties)
      : style

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (!rest.disabled) {
      updatePressOrigin(e.currentTarget, e.clientX, e.clientY)
    }
    onPointerDown?.(e)
  }

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!rest.disabled && (e.buttons > 0 || e.pointerType !== 'mouse')) {
      updatePressOrigin(e.currentTarget, e.clientX, e.clientY)
    }
    onPointerMove?.(e)
  }

  const hasLabel =
    children !== undefined && children !== null && children !== false && children !== ''

  return (
    <button
      type="button"
      data-tone={tone}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      className={`crystal-glass-btn lg-press inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full disabled:cursor-not-allowed disabled:opacity-45 ${sizeClass} ${className}`}
      style={computedStyle}
      {...rest}
    >
      {icon && <span className="relative z-10 inline-flex shrink-0 items-center">{icon}</span>}
      {hasLabel && <span className="relative z-10">{children}</span>}
    </button>
  )
}
