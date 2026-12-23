import { useId } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { formatBytes, formatSpeed } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import type { TrafficSample } from '@/lib/types'

interface TrafficSparklineProps {
  history: TrafficSample[]
  current: TrafficSample
  accentHex: string
  compact?: boolean
  embedded?: boolean
}

function buildPath(values: number[], width: number, height: number, maxVal: number): string {
  if (values.length < 2) {
    return `M 0 ${height - 4} L ${width} ${height - 4}`
  }
  const stepX = width / (values.length - 1)
  return values
    .map((v, idx) => {
      const x = idx * stepX
      const ratio = Math.min(1, Math.max(0, v / maxVal))
      const y = height - 5 - ratio * (height - 12)
      return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
}

export function TrafficSparkline({
  history,
  current,
  accentHex,
  compact = false,
  embedded = false,
}: TrafficSparklineProps) {
  const { t } = useI18n()
  const gradId = useId()
  const width = compact ? 180 : 320
  const height = compact ? 52 : 84
  const downValues = history.map((s) => s.down)
  const upValues = history.map((s) => s.up)
  const actualPeak = Math.max(0, ...downValues, ...upValues)
  const scalePeak = Math.max(64_000, actualPeak)

  const downLine = buildPath(downValues, width, height, scalePeak)
  const upLine = buildPath(upValues, width, height, scalePeak)
  const downArea = `${downLine} L ${width} ${height} L 0 ${height} Z`

  if (compact) {
    return (
      <div className={embedded ? 'flex flex-col gap-2' : 'bento-panel flex flex-col gap-2 rounded-[22px] p-3.5'}>
        <div className="flex items-center justify-between gap-1.5">
          <h2 className="truncate text-xs font-semibold tracking-tight">
            {t('overview.widget.throughput')}
          </h2>
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: accentHex }}
          />
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-1.5">
            <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-medium text-[var(--prisme-ink-muted)]">
              <ArrowDown className="size-3 shrink-0" style={{ color: accentHex }} />
              <span className="hidden truncate sm:inline">{t('overview.download')}</span>
            </span>
            <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums sm:text-sm">
              {formatSpeed(current.down)}
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-1.5">
            <span className="inline-flex min-w-0 items-center gap-1 text-[10px] font-medium text-[var(--prisme-ink-muted)]">
              <ArrowUp className="size-3 shrink-0 text-sky-600 dark:text-sky-400" />
              <span className="hidden truncate sm:inline">{t('overview.upload')}</span>
            </span>
            <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-[var(--prisme-ink-muted)]">
              {formatSpeed(current.up)}
            </span>
          </div>
        </div>

        <div className="bento-subpanel overflow-hidden rounded-xl px-1.5 pt-1.5 pb-1">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-11 w-full"
            role="img"
            aria-label={t('overview.throughput')}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={accentHex} stopOpacity="0.34" />
                <stop offset="100%" stopColor={accentHex} stopOpacity="0.01" />
              </linearGradient>
            </defs>
            <path d={downArea} fill={`url(#${gradId})`} />
            <path
              d={downLine}
              fill="none"
              stroke={accentHex}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={upLine}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.45"
              strokeWidth="1.3"
              strokeDasharray="3 3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div className="flex items-center justify-between gap-1 font-mono text-[10px] tabular-nums text-[var(--prisme-ink-subtle)]">
          <span className="truncate">↓ {formatBytes(current.totalDown)}</span>
          <span className="truncate">↑ {formatBytes(current.totalUp)}</span>
        </div>
      </div>
    )
  }

  return (
    <div className={embedded ? 'flex flex-col gap-3' : 'bento-panel flex flex-col gap-3 rounded-[26px] p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-tight">{t('overview.throughput')}</h2>
          <p className="text-xs text-[var(--prisme-ink-muted)]">
            <code className="font-mono text-[11px]">traffic.watch</code>
          </p>
        </div>
        <span className="rounded-full border border-[var(--prisme-border)] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[var(--prisme-ink-muted)]">
          {t('overview.peak')} {formatSpeed(actualPeak)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <div className="bento-subpanel rounded-2xl px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--prisme-ink-muted)]">
            <ArrowDown className="size-3.5" style={{ color: accentHex }} />
            {t('overview.download')}
          </div>
          <p className="mt-1 text-lg font-semibold tracking-tight tabular-nums">
            {formatSpeed(current.down)}
          </p>
          <p className="text-[11px] tabular-nums text-[var(--prisme-ink-subtle)]">
            {t('overview.total')} {formatBytes(current.totalDown)}
          </p>
        </div>

        <div className="bento-subpanel rounded-2xl px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--prisme-ink-muted)]">
            <ArrowUp className="size-3.5 text-sky-600 dark:text-sky-400" />
            {t('overview.upload')}
          </div>
          <p className="mt-1 text-lg font-semibold tracking-tight tabular-nums">
            {formatSpeed(current.up)}
          </p>
          <p className="text-[11px] tabular-nums text-[var(--prisme-ink-subtle)]">
            {t('overview.total')} {formatBytes(current.totalUp)}
          </p>
        </div>
      </div>

      <div className="bento-subpanel overflow-hidden rounded-2xl px-2 pt-2 pb-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-20 w-full"
          role="img"
          aria-label={t('overview.throughput')}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={accentHex} stopOpacity="0.34" />
              <stop offset="100%" stopColor={accentHex} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <path d={downArea} fill={`url(#${gradId})`} />
          <path
            d={downLine}
            fill="none"
            stroke={accentHex}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={upLine}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.45"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  )
}
