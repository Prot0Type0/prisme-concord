import { memo, useEffect, useRef, useState } from 'react'
import { selectWallpaperForViewport } from '@/lib/pack-loader'
import type { InstalledPack } from '@/lib/types'

interface OpticalBackdropProps {
  isDark: boolean
  intensity: number
  activePack: InstalledPack | null
  accentHex: string
}

/**
 * Non-fixed optical backdrop anchored strictly to document flow (`absolute`) so `window`
 * scrolling stays in zero-lag `carried` mode for Liquid Glass WebGL2 refraction.
 * Wallpaper visibility and subtle readability veil respond smoothly 0%–100% via CSS custom
 * properties without crushing custom pack artwork behind opaque lower-half fills.
 */
export const OpticalBackdrop = memo(function OpticalBackdrop({ isDark, intensity, activePack, accentHex }: OpticalBackdropProps) {
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 900,
    h: typeof window !== 'undefined' ? window.innerHeight : 840,
  }))
  const lastNotifiedWallpaperRef = useRef<string | null>(null)

  useEffect(() => {
    const onResize = () => {
      const nextW = window.innerWidth
      const nextH = window.innerHeight
      setViewport((prev) => {
        // Ignore pure vertical shrink while width stays constant (soft keyboard opening on mobile/fold)
        // so wallpaper aspect selection never flickers between mobile and fold artwork.
        if (Math.abs(nextW - prev.w) < 2) {
          if (nextH > prev.h) {
            return { w: prev.w, h: nextH }
          }
          return prev
        }
        return { w: nextW, h: nextH }
      })
    }
    const onOrientationChange = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
    }
    window.addEventListener('resize', onResize, { passive: true })
    window.addEventListener('orientationchange', onOrientationChange, { passive: true })
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onOrientationChange)
    }
  }, [])

  const wallpaperUrl = selectWallpaperForViewport(activePack, viewport.w, viewport.h, isDark)
  const hasWallpaper = Boolean(wallpaperUrl)
  const fallbackOpacity = Math.max(0, Math.min(1, intensity / 100))

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return
    document.body.dataset.wallpaper = hasWallpaper ? 'on' : 'off'
    if (!hasWallpaper) {
      lastNotifiedWallpaperRef.current = null
    }
    return () => {
      if (document.body) {
        document.body.dataset.wallpaper = 'off'
      }
    }
  }, [hasWallpaper])

  const handleWallpaperLoad = () => {
    if (!wallpaperUrl || lastNotifiedWallpaperRef.current === wallpaperUrl) return
    lastNotifiedWallpaperRef.current = wallpaperUrl
    // Trigger a single background snapshot refresh for Clear Liquid Glass hosts once artwork decodes.
    window.dispatchEvent(new Event('resize'))
  }

  return (
    <div
      aria-hidden="true"
      data-optical-backdrop=""
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-full min-h-dvh bg-[var(--prisme-bg)]"
    >
      {wallpaperUrl ? (
        <div className="absolute inset-x-0 top-0 h-dvh w-full overflow-hidden">
          <img
            src={wallpaperUrl}
            alt=""
            decoding="async"
            onLoad={handleWallpaperLoad}
            data-optical-wallpaper-img=""
            className="h-full w-full object-cover object-center"
            style={{ opacity: `var(--prisme-wallpaper-opacity, ${fallbackOpacity})` }}
          />
          <div
            data-optical-wallpaper-scrim=""
            className="absolute inset-0"
            style={{
              background: isDark
                ? 'linear-gradient(180deg, rgba(11,14,20,var(--prisme-scrim-top,0.18)) 0%, rgba(11,14,20,var(--prisme-scrim-mid,0.12)) 55%, rgba(11,14,20,var(--prisme-scrim-bottom,0.20)) 82%, var(--prisme-bg) 100%)'
                : 'linear-gradient(180deg, rgba(239,232,220,var(--prisme-scrim-top,0.18)) 0%, rgba(239,232,220,var(--prisme-scrim-mid,0.12)) 55%, rgba(239,232,220,var(--prisme-scrim-bottom,0.20)) 82%, var(--prisme-bg) 100%)',
            }}
          />
        </div>
      ) : (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            opacity: `var(--prisme-wallpaper-opacity, ${fallbackOpacity})`,
            background: isDark
              ? `radial-gradient(62% 48% at 16% 8%, color-mix(in srgb, ${accentHex} 34%, transparent) 0%, transparent 72%),
                 radial-gradient(58% 46% at 86% 12%, rgba(74, 128, 224, 0.24) 0%, transparent 70%),
                 radial-gradient(46% 36% at 54% 42%, rgba(164, 96, 118, 0.16) 0%, transparent 72%),
                 linear-gradient(180deg, #101522 0%, #0d111a 48%, #0b0e14 100%)`
              : `radial-gradient(60% 46% at 15% 6%, color-mix(in srgb, ${accentHex} 28%, transparent) 0%, transparent 72%),
                 radial-gradient(54% 44% at 85% 10%, rgba(186, 152, 118, 0.28) 0%, transparent 70%),
                 radial-gradient(44% 34% at 52% 38%, rgba(132, 162, 208, 0.18) 0%, transparent 72%),
                 linear-gradient(180deg, #faf5ec 0%, #f2ebe0 52%, #efe8dc 100%)`,
          }}
        >
          {/* Optical prism discs & hairline grid that clear Liquid Glass lenses refract smoothly */}
          <div
            className="absolute -top-20 -left-16 h-80 w-80 rounded-full"
            style={{
              background: isDark
                ? `radial-gradient(circle, color-mix(in srgb, ${accentHex} 32%, transparent) 0%, transparent 70%)`
                : `radial-gradient(circle, color-mix(in srgb, ${accentHex} 26%, transparent) 0%, transparent 70%)`,
            }}
          />
          <div
            className="absolute top-28 right-[-4rem] h-96 w-96 rounded-full"
            style={{
              background: isDark
                ? 'radial-gradient(circle, rgba(96, 165, 250, 0.2) 0%, transparent 72%)'
                : 'radial-gradient(circle, rgba(214, 174, 128, 0.28) 0%, transparent 72%)',
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              backgroundImage: isDark
                ? 'linear-gradient(to right, rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.035) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(45,36,26,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(45,36,26,0.045) 1px, transparent 1px)',
              backgroundSize: '44px 44px',
              maskImage: 'linear-gradient(180deg, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.28) 58%, transparent 94%)',
              WebkitMaskImage:
                'linear-gradient(180deg, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.28) 58%, transparent 94%)',
            }}
          />
        </div>
      )}
    </div>
  )
})
