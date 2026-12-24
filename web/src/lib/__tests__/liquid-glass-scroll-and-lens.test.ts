import { describe, expect, it } from 'vitest'
import { hasLooseAnimation } from '@/components/liquid-glass/dom-snapshot'
import {
  GLOW_BRIEF,
  SPRINGS,
  resolveGlassDpr,
  stepSpring,
  type Spring,
} from '@/components/liquid-glass/engine'
import {
  LAND_HYSTERESIS_MIN_PX,
  LAND_HYSTERESIS_RATIO,
  LAND_SLIDE_SPRING,
  PRESS_CLOSE_SPRING,
  isLensVisuallySettled,
  resolveSvgRasterSize,
} from '@/components/liquid-glass/glass-lens'
import { doesPopupBoxRide } from '@/components/liquid-glass/glass-popup'

describe('Liquid Glass DPR, SVG sharpness & lens landing convergence', () => {
  it('keeps native sharpness up to 3x DPR for fronted GlassLens while capping background glass', () => {
    expect(resolveGlassDpr(3, true, true)).toBe(3)
    expect(resolveGlassDpr(3.5, true, true)).toBe(3)
    expect(resolveGlassDpr(2.625, true, true)).toBe(2.625)
    expect(resolveGlassDpr(3, true, false)).toBe(1.5)
    expect(resolveGlassDpr(3, false, false)).toBe(2)
    expect(resolveGlassDpr(1, true, true)).toBe(1)
    expect(resolveGlassDpr(0, true, true)).toBe(1)
  })

  it('rasterizes inline SVGs at physical pixel size capped at 3x DPR', () => {
    expect(resolveSvgRasterSize(18, 18, 3)).toEqual({ scale: 3, rw: 54, rh: 54 })
    expect(resolveSvgRasterSize(18, 18, 4)).toEqual({ scale: 3, rw: 54, rh: 54 })
    expect(resolveSvgRasterSize(16, 16, 2.5)).toEqual({ scale: 2.5, rw: 40, rh: 40 })
    expect(resolveSvgRasterSize(18, 18, 1)).toEqual({ scale: 1, rw: 18, rh: 18 })
  })

  it('settles all Dock jumps within ~400ms with landing hysteresis and zero press undershoot', () => {
    const dt = 1 / 60
    const simulateSlide = (distancePx: number, optionWidth: number) => {
      const mx: Spring = { x: 0, v: 0 }
      const press: Spring = { x: 0, v: 0 }
      const landThreshold = Math.max(optionWidth * LAND_HYSTERESIS_RATIO, LAND_HYSTERESIS_MIN_PX)
      let hasLanded = false
      let wasTraveling = true
      let landFlips = 0
      let landMs = 0
      let minPressAfterLand = 1
      let elapsedMs = 0

      for (let i = 0; i < 120; i++) {
        elapsedMs = (i + 1) * dt * 1000
        stepSpring(mx, distancePx, hasLanded ? LAND_SLIDE_SPRING : SPRINGS.slide, dt)
        const dist = Math.abs(mx.x - distancePx)
        if (dist <= landThreshold) {
          if (!hasLanded) landMs = elapsedMs
          hasLanded = true
        }
        const traveling = !hasLanded && dist > landThreshold
        if (wasTraveling && !traveling) landFlips += 1
        wasTraveling = traveling
        stepSpring(press, traveling ? 1 : 0, traveling ? SPRINGS.press : PRESS_CLOSE_SPRING, dt)
        if (hasLanded) minPressAfterLand = Math.min(minPressAfterLand, press.x)
        if (
          !traveling &&
          isLensVisuallySettled({
            posErr: dist,
            posVel: Math.abs(mx.v),
            sizeErr: 0,
            sizeVel: 0,
            radErr: 0,
            radVel: 0,
            pressX: press.x,
            pressV: press.v,
            budX: 1,
          })
        ) {
          return {
            settled: true,
            elapsedMs,
            postLandMs: elapsedMs - landMs,
            landFlips,
            minPressAfterLand,
          }
        }
      }
      return {
        settled: false,
        elapsedMs,
        postLandMs: elapsedMs - landMs,
        landFlips,
        minPressAfterLand,
      }
    }

    for (const [dist, maxTotalMs] of [
      [72, 360],
      [144, 390],
      [216, 390],
      [288, 410],
    ] as const) {
      const res = simulateSlide(dist, 72)
      expect(res.settled).toBe(true)
      expect(res.landFlips).toBe(1)
      expect(res.elapsedMs).toBeLessThan(maxTotalMs)
      expect(res.postLandMs).toBeLessThanOrEqual(155)
      expect(res.minPressAfterLand).toBeGreaterThanOrEqual(-0.001)
    }
  })

  it('fades brief landing shimmer below visible threshold promptly', () => {
    const dt = 1 / 60
    const glow: Spring = { x: 0.45, v: 0 }
    let hold = GLOW_BRIEF.hold
    let elapsedMs = 0
    for (let i = 0; i < 60; i++) {
      elapsedMs = (i + 1) * dt * 1000
      const holding = hold > 0
      hold = Math.max(0, hold - dt)
      stepSpring(
        glow,
        holding ? 0.45 : 0,
        { omega: holding ? GLOW_BRIEF.riseSpeed : GLOW_BRIEF.fadeSpeed, zeta: 1 },
        dt,
      )
      if (!holding && glow.x <= 0.04) break
    }
    expect(glow.x).toBeLessThanOrEqual(0.04)
    expect(elapsedMs).toBeLessThan(300)
  })
})

describe('Liquid Glass carried scroll & rigid snapshot guards', () => {
  it('keeps popup carried-scroll rides=true across fractional high-DPR scrollY offsets', () => {
    const startTop = 300.3333
    const startLeft = 16.6667
    // Fractional 3x DPR scroll offsets that previously broke Math.floor() < 0.05 comparisons.
    for (const dy of [0.3333, 10.6667, 137.3333, 412.6667, 901.714]) {
      const currentTop = startTop - dy
      expect(
        doesPopupBoxRide(startLeft, currentTop, startLeft, startTop, 0, dy, 0, 0),
      ).toBe(true)
    }
    // A sticky/fixed trigger whose viewport top stays stationary while document scrolls must NOT ride.
    expect(doesPopupBoxRide(startLeft, startTop, startLeft, startTop, 0, 12.333, 0, 0)).toBe(false)
  })

  it('does not poison page.rigid for transient page-enter or finished fill-mode animations', () => {
    const makeEl = (
      anims: Array<{ playState: string; iterations?: number; activeDuration?: number }> = [],
    ) =>
      ({
        getAnimations: () =>
          anims.map((a) => ({
            playState: a.playState,
            effect: {
              getComputedTiming: () => ({
                iterations: a.iterations ?? 1,
                activeDuration: a.activeDuration ?? 280,
              }),
            },
          })),
      }) as unknown as Element

    const styleOf = (animationName: string, extra?: Partial<CSSStyleDeclaration>) =>
      ({
        animationName,
        animationIterationCount: '1',
        animationDuration: '0.28s',
        ...extra,
      }) as CSSStyleDeclaration

    // Page-enter CSS animations never poison page.rigid.
    expect(
      hasLooseAnimation(
        makeEl([{ playState: 'running', iterations: 1, activeDuration: 280 }]),
        styleOf('prisme-tab-shift, prisme-tab-in'),
      ),
    ).toBe(false)
    expect(
      hasLooseAnimation(
        makeEl([{ playState: 'running', iterations: 1, activeDuration: 220 }]),
        styleOf('prisme-tab-fade-in'),
      ),
    ).toBe(false)
    // Finished one-shot fill-mode: both animations never poison page.rigid.
    expect(
      hasLooseAnimation(
        makeEl([{ playState: 'finished', iterations: 1, activeDuration: 1500 }]),
        styleOf('custom-one-shot'),
      ),
    ).toBe(false)
    // Actively running infinite animations (e.g. marquee / spinner / pulse) ARE loose.
    expect(
      hasLooseAnimation(
        makeEl([{ playState: 'running', iterations: Infinity, activeDuration: Infinity }]),
        styleOf('glass-marquee', { animationIterationCount: 'infinite', animationDuration: '5s' }),
      ),
    ).toBe(true)
  })
})
