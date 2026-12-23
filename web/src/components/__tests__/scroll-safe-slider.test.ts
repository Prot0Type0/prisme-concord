import { describe, expect, it } from 'vitest'
import {
  clampAndSnapSlider,
  evaluateScrollSafeGesture,
} from '../ScrollSafeSlider'

describe('ScrollSafeSlider gesture lock & snapping', () => {
  it('locks vertical swipes out of slider dragging so scrolling never edits values', () => {
    expect(evaluateScrollSafeGesture(0, 12, false)).toBe('vertical')
    expect(evaluateScrollSafeGesture(5, -14, false)).toBe('vertical')
    expect(evaluateScrollSafeGesture(9, 10, false)).toBe('vertical')
    // Tiny jitter below threshold remains pending (single tap never jumps!)
    expect(evaluateScrollSafeGesture(2, 3, false)).toBe('pending')
  })

  it('locks horizontal drags on clear horizontal intent or direct thumb grabs', () => {
    expect(evaluateScrollSafeGesture(12, 2, false)).toBe('horizontal')
    expect(evaluateScrollSafeGesture(-18, 6, false)).toBe('horizontal')
    expect(evaluateScrollSafeGesture(0, 0, true)).toBe('horizontal')
  })

  it('clamps and snaps numeric values accurately to step boundaries', () => {
    expect(clampAndSnapSlider(1200, 1500, 10000, 500)).toBe(1500)
    expect(clampAndSnapSlider(10500, 1500, 10000, 500)).toBe(10000)
    expect(clampAndSnapSlider(2740, 1500, 10000, 500)).toBe(2500)
    expect(clampAndSnapSlider(2760, 1500, 10000, 500)).toBe(3000)
    expect(clampAndSnapSlider(63, 40, 92, 2)).toBe(64)
  })
})
