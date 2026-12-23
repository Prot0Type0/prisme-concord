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

export function splitSpeedParts(bytesPerSec: number): { value: string; unit: string } {
  const formatted = formatBytes(bytesPerSec)
  const spaceIdx = formatted.indexOf(' ')
  if (spaceIdx < 0) return { value: formatted, unit: 'B/s' }
  return {
    value: formatted.slice(0, spaceIdx),
    unit: `${formatted.slice(spaceIdx + 1)}/s`,
  }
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

export function formatRelativeTime(
  timestampMs: number,
  locale: 'en' | 'zh-CN' | 'ja' = 'en'
): string {
  const safeTs = Number.isFinite(timestampMs) ? timestampMs : Date.now()
  const diffSec = Math.max(0, Math.floor((Date.now() - safeTs) / 1000))
  if (diffSec < 60) {
    if (locale === 'zh-CN') return '刚刚'
    if (locale === 'ja') return 'たった今'
    return 'Just now'
  }
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) {
    if (locale === 'zh-CN') return `${mins} 分钟前`
    if (locale === 'ja') return `${mins}分前`
    return `${mins}m ago`
  }
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) {
    if (locale === 'zh-CN') return `${hrs} 小时前`
    if (locale === 'ja') return `${hrs}時間前`
    return `${hrs}h ago`
  }
  const days = Math.floor(hrs / 24)
  if (locale === 'zh-CN') return `${days} 天前`
  if (locale === 'ja') return `${days}日前`
  return `${days}d ago`
}

/**
 * FlClash-calibrated latency color scale:
 * - `< 250ms`: emerald (healthy low/medium latency, including unified-delay 2-RTT cross-region links)
 * - `250..600ms`: amber (moderate)
 * - `> 600ms`: orange (high latency, distinct from dead/error rose-red)
 * - `< 0`: rose-red pill (timeout / unreachable)
 */
export function getDelayTextClass(ms: number | undefined): string {
  if (ms === undefined || ms === 0) return 'text-[var(--prisme-ink-subtle)]'
  if (ms < 0) {
    return 'rounded-full bg-rose-500/14 px-1.5 py-0.5 text-rose-700 dark:text-rose-300'
  }
  if (ms < 250) return 'text-emerald-700 dark:text-emerald-300'
  if (ms <= 600) return 'text-amber-700 dark:text-amber-300'
  return 'text-orange-700 dark:text-orange-300'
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
  if (ms < 250) {
    return {
      label: `${ms} ms`,
      className: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12',
    }
  }
  if (ms <= 600) {
    return {
      label: `${ms} ms`,
      className: 'text-amber-700 dark:text-amber-300 bg-amber-500/14',
    }
  }
  return {
    label: `${ms} ms`,
    className: 'text-orange-700 dark:text-orange-300 bg-orange-500/14',
  }
}

export function formatSubscriptionExpiry(
  expireUnixSec: number | null | undefined,
  locale: 'en' | 'zh-CN' | 'ja' = 'en',
  nowMs = Date.now()
): { label: string; expired: boolean; soon: boolean } | null {
  if (typeof expireUnixSec !== 'number' || !Number.isFinite(expireUnixSec) || expireUnixSec <= 0) {
    return null
  }
  const expireMs = expireUnixSec >= 1e11 ? expireUnixSec : expireUnixSec * 1000
  const d = new Date(expireMs)
  if (Number.isNaN(d.getTime())) {
    return null
  }
  const diffDays = Math.ceil((expireMs - nowMs) / 86_400_000)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const dateStr = `${y}-${m}-${day}`
  if (diffDays <= 0) {
    return { label: dateStr, expired: true, soon: true }
  }
  const suffix =
    locale === 'zh-CN'
      ? `（剩 ${diffDays} 天）`
      : locale === 'ja'
        ? `（残り${diffDays}日）`
        : ` (${diffDays}d left)`
  return { label: `${dateStr}${suffix}`, expired: false, soon: diffDays <= 7 }
}
