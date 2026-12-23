export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`
  return `${rem}s`
}

export function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000))
  if (diffSec < 60) return 'Just now'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

export function latencyTone(ms: number | undefined): {
  label: string
  className: string
} {
  if (ms === undefined) {
    return {
      label: '—',
      className: 'text-[var(--prisme-ink-subtle)] bg-black/[0.04] dark:bg-white/[0.06]',
    }
  }
  if (ms === -1) {
    return {
      label: 'Timeout',
      className: 'text-rose-700 dark:text-rose-300 bg-rose-500/12',
    }
  }
  if (ms < 0) {
    return {
      label: 'Error',
      className: 'text-rose-700 dark:text-rose-300 bg-rose-500/12',
    }
  }
  if (ms < 85) {
    return {
      label: `${ms} ms`,
      className: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
    }
  }
  if (ms < 180) {
    return {
      label: `${ms} ms`,
      className: 'text-amber-700 dark:text-amber-300 bg-amber-500/14',
    }
  }
  return {
    label: `${ms} ms`,
    className: 'text-rose-700 dark:text-rose-300 bg-rose-500/12',
  }
}
