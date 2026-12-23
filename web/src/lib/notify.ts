import { toast } from '@/components/liquid-glass/glass-toast'

const SETTINGS_TOAST_ID = 'prisme-settings-saved'
const TRANSIENT_TOAST_ID = 'prisme-transient-status'

let settingsDebounceTimer: number | null = null

/**
 * Coalesces rapid settings slider/switch updates into a single non-stacking,
 * short-lived toast (reusing a stable ID so it updates in place instead of piling up).
 */
export function notifySettingsSaved(message: string): void {
  if (typeof window === 'undefined') return
  if (settingsDebounceTimer !== null) {
    window.clearTimeout(settingsDebounceTimer)
  }
  settingsDebounceTimer = window.setTimeout(() => {
    settingsDebounceTimer = null
    toast.success(message, {
      id: SETTINGS_TOAST_ID,
      duration: 1350,
    })
  }, 180)
}

/** Short-lived non-stacking success toast (~1.8s) for routine interactions. */
export function notifySuccess(
  message: string,
  options?: { id?: string; description?: string; duration?: number }
): void {
  const id = options?.id ?? TRANSIENT_TOAST_ID
  toast.success(message, {
    id,
    description: options?.description,
    duration: options?.duration ?? 1800,
  })
}

/** Short-lived non-stacking info toast (~1.8s). */
export function notifyInfo(
  message: string,
  options?: { id?: string; description?: string; duration?: number }
): void {
  const id = options?.id ?? TRANSIENT_TOAST_ID
  toast.info(message, {
    id,
    description: options?.description,
    duration: options?.duration ?? 1800,
  })
}

/** Readable error toast (~3.6s) kept distinct so actionable errors aren't cut off. */
export function notifyError(
  message: string,
  options?: { id?: string; description?: string; duration?: number }
): void {
  toast.error(message, {
    id: options?.id,
    description: options?.description,
    duration: options?.duration ?? 3600,
  })
}
