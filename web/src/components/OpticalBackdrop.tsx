import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { evictDomSnapshotImage } from '@/components/liquid-glass/dom-snapshot'
import { selectWallpaperForViewport } from '@/lib/pack-loader'
import type { InstalledPack } from '@/lib/types'

interface OpticalBackdropProps {
  isDark: boolean
  intensity: number
  activePack: InstalledPack | null
  accentHex: string
  appHidden?: boolean
}

interface ResolvedWallpaper {
  sourceUrl: string
  displayUrl: string
  ownedObjectUrl: string | null
}

const MAX_WALLPAPER_EDGE_PX = 1600
const MIN_WALLPAPER_TARGET_PX = 960
const WALLPAPER_BUCKET_STEP_PX = 160

function computeWallpaperTargetMaxDim(viewportW: number, viewportH: number): number {
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
  const rawTarget = Math.max(viewportW, viewportH) * dpr
  const quantized = Math.ceil(rawTarget / WALLPAPER_BUCKET_STEP_PX) * WALLPAPER_BUCKET_STEP_PX
  return Math.max(MIN_WALLPAPER_TARGET_PX, Math.min(MAX_WALLPAPER_EDGE_PX, quantized))
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality)
    } catch {
      resolve(null)
    }
  })
}

async function encodeCompactWallpaper(
  sourceUrl: string,
  targetMaxDim: number,
  signal: AbortSignal
): Promise<ResolvedWallpaper> {
  if (
    typeof fetch !== 'function' ||
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
  }

  const response = await fetch(sourceUrl, { signal })
  if (!response.ok) {
    return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
  }
  const sourceBlob = await response.blob()
  if (signal.aborted) {
    return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
  }

  let bitmap: ImageBitmap | null = null
  let canvas: HTMLCanvasElement | null = null
  try {
    bitmap = await createImageBitmap(sourceBlob)
    if (signal.aborted) {
      return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
    }

    const srcW = bitmap.width
    const srcH = bitmap.height
    const longestEdge = Math.max(srcW, srcH)
    if (longestEdge <= 0) {
      return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
    }
    if (longestEdge <= targetMaxDim) {
      // Reuse the already-fetched Blob via object URL so WebSettings.LOAD_NO_CACHE never double-fetches.
      const objectUrl = URL.createObjectURL(sourceBlob)
      return { sourceUrl, displayUrl: objectUrl, ownedObjectUrl: objectUrl }
    }

    const scale = targetMaxDim / longestEdge
    const dstW = Math.max(1, Math.round(srcW * scale))
    const dstH = Math.max(1, Math.round(srcH * scale))

    canvas = document.createElement('canvas')
    canvas.width = dstW
    canvas.height = dstH
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      const objectUrl = URL.createObjectURL(sourceBlob)
      return { sourceUrl, displayUrl: objectUrl, ownedObjectUrl: objectUrl }
    }

    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, dstW, dstH)
    bitmap.close()
    bitmap = null

    let outBlob = await canvasToBlob(canvas, 'image/webp', 0.88)
    if (!outBlob || (outBlob.type && outBlob.type !== 'image/webp')) {
      const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', 0.88)
      if (jpegBlob) {
        outBlob = jpegBlob
      }
    }

    if (signal.aborted) {
      return { sourceUrl, displayUrl: sourceUrl, ownedObjectUrl: null }
    }

    const finalBlob = outBlob ?? sourceBlob
    const objectUrl = URL.createObjectURL(finalBlob)
    return { sourceUrl, displayUrl: objectUrl, ownedObjectUrl: objectUrl }
  } finally {
    if (bitmap) {
      bitmap.close()
    }
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
  }
}

/**
 * Non-fixed optical backdrop anchored strictly to document flow (`absolute`) so `window`
 * scrolling stays in zero-lag `carried` mode for Liquid Glass WebGL2 refraction.
 * Oversized custom pack wallpapers are downscaled to the viewport budget (capped at 1600px)
 * so 4K artwork does not bloat Chromium's decoded image cache.
 */
export const OpticalBackdrop = memo(function OpticalBackdrop({
  isDark,
  intensity,
  activePack,
  accentHex,
  appHidden = false,
}: OpticalBackdropProps) {
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 900,
    h: typeof window !== 'undefined' ? window.innerHeight : 840,
  }))
  const [resolvedWallpaper, setResolvedWallpaper] = useState<ResolvedWallpaper | null>(null)
  const lastNotifiedWallpaperRef = useRef<string | null>(null)
  const glassRefreshTimerRef = useRef<number | null>(null)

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

  useEffect(() => {
    return () => {
      if (glassRefreshTimerRef.current !== null) {
        window.clearTimeout(glassRefreshTimerRef.current)
        glassRefreshTimerRef.current = null
      }
    }
  }, [])

  const wallpaperUrl = selectWallpaperForViewport(activePack, viewport.w, viewport.h, isDark)
  const targetMaxDim = computeWallpaperTargetMaxDim(viewport.w, viewport.h)
  const hasWallpaper = Boolean(wallpaperUrl)
  const fallbackOpacity = Math.max(0, Math.min(1, intensity / 100))

  useEffect(() => {
    if (appHidden || !wallpaperUrl) {
      if (appHidden) {
        lastNotifiedWallpaperRef.current = null
      }
      setResolvedWallpaper(null)
      return
    }
    // Clear stale pack/theme wallpaper immediately when switching URLs so previous artwork is never held.
    setResolvedWallpaper((prev) => (prev && prev.sourceUrl === wallpaperUrl ? prev : null))

    const controller = new AbortController()
    let active = true

    void encodeCompactWallpaper(wallpaperUrl, targetMaxDim, controller.signal)
      .then((next) => {
        if (!active || controller.signal.aborted) {
          if (next.ownedObjectUrl) {
            evictDomSnapshotImage(next.ownedObjectUrl)
            URL.revokeObjectURL(next.ownedObjectUrl)
          }
          return
        }
        setResolvedWallpaper(next)
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return
        setResolvedWallpaper({
          sourceUrl: wallpaperUrl,
          displayUrl: wallpaperUrl,
          ownedObjectUrl: null,
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [wallpaperUrl, targetMaxDim, appHidden])

  // Clear resolvedWallpaper synchronously when entering background so `flushSync(() => setAppHidden(true))`
  // unmounts <img> and triggers the layout-effect Blob URL revocation before `__prismeMemoryTrim(20)` returns.
  useLayoutEffect(() => {
    if (appHidden) {
      lastNotifiedWallpaperRef.current = null
      setResolvedWallpaper(null)
    }
  }, [appHidden])

  // Evict cached DOM-snapshot copies and revoke object URLs strictly after React swaps/unmounts <img>.
  useLayoutEffect(() => {
    const ownedUrl = resolvedWallpaper?.ownedObjectUrl
    return () => {
      if (ownedUrl) {
        evictDomSnapshotImage(ownedUrl)
        URL.revokeObjectURL(ownedUrl)
      }
    }
  }, [resolvedWallpaper?.ownedObjectUrl])

  const displayWallpaperUrl =
    !appHidden && wallpaperUrl && resolvedWallpaper?.sourceUrl === wallpaperUrl
      ? resolvedWallpaper.displayUrl
      : null
  const prevDisplayWallpaperRef = useRef<string | null>(null)

  const scheduleGlassHostMeasure = useCallback(() => {
    if (
      appHidden ||
      typeof document === 'undefined' ||
      document.body?.dataset?.liteMode === 'true'
    ) {
      return
    }
    if (glassRefreshTimerRef.current !== null) {
      window.clearTimeout(glassRefreshTimerRef.current)
    }
    // Notify mounted Liquid Glass hosts directly without spamming global window resize listeners.
    glassRefreshTimerRef.current = window.setTimeout(() => {
      glassRefreshTimerRef.current = null
      if (document.body?.dataset?.liteMode === 'true') return
      const hosts = document.querySelectorAll('[data-glass-host]')
      for (const host of hosts) {
        host.dispatchEvent(new Event('glass-measure'))
      }
    }, 140)
  }, [appHidden])

  useEffect(() => {
    const prev = prevDisplayWallpaperRef.current
    prevDisplayWallpaperRef.current = displayWallpaperUrl
    if (appHidden) {
      if (glassRefreshTimerRef.current !== null) {
        window.clearTimeout(glassRefreshTimerRef.current)
        glassRefreshTimerRef.current = null
      }
      return
    }
    // When a custom pack wallpaper is removed (`non-null -> null`), no <img> onLoad fires,
    // so notify mounted Liquid Glass hosts to flush the cleared wallpaper from refraction caches.
    if (prev !== null && displayWallpaperUrl === null) {
      scheduleGlassHostMeasure()
    }
  }, [displayWallpaperUrl, appHidden, scheduleGlassHostMeasure])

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
    if (!displayWallpaperUrl || lastNotifiedWallpaperRef.current === displayWallpaperUrl) return
    lastNotifiedWallpaperRef.current = displayWallpaperUrl
    scheduleGlassHostMeasure()
  }

  return (
    <div
      aria-hidden="true"
      data-optical-backdrop=""
      className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-full min-h-dvh bg-[var(--prisme-bg)]"
    >
      {wallpaperUrl ? (
        <div className="absolute inset-x-0 top-0 h-dvh w-full overflow-hidden">
          {displayWallpaperUrl && (
            <img
              src={displayWallpaperUrl}
              alt=""
              decoding="async"
              onLoad={handleWallpaperLoad}
              data-optical-wallpaper-img=""
              className="h-full w-full object-cover object-center"
              style={{ opacity: `var(--prisme-wallpaper-opacity, ${fallbackOpacity})` }}
            />
          )}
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
            data-glass-skip=""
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
