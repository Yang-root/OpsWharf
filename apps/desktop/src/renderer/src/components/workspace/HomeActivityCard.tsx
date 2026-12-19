import { useEffect, useMemo, useRef, useState } from 'react'

interface HeatCell {
  key: string
  dateText: string
  count: number
  level: number
}

interface HeatWeek {
  cells: (HeatCell | null)[]
  /** 该周包含月初时显示月份标签，如「12月」 */
  monthLabel: string | null
}

interface SummaryItem {
  label: string
  value: string
}

const LEVEL_BG = [
  'color-mix(in oklab, var(--app-line) 78%, var(--app-panel-soft))',
  'color-mix(in oklab, var(--app-brand) 22%, var(--app-panel-soft))',
  'color-mix(in oklab, var(--app-brand) 44%, var(--app-panel-soft))',
  'color-mix(in oklab, var(--app-brand) 68%, var(--app-panel-soft))',
  'var(--app-brand)'
]

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function addDays(date: Date, offset: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + offset)
  return next
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function dateText(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function countAt(counts: Record<string, number>, date: Date): number {
  const value = counts[dateKey(date)]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function countLevel(count: number, peak: number): number {
  if (count <= 0 || peak <= 0) return 0
  const ratio = count / peak
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}

function makeCell(date: Date, counts: Record<string, number>, peak: number): HeatCell {
  const count = countAt(counts, date)
  return {
    key: dateKey(date),
    dateText: dateText(date),
    count,
    level: countLevel(count, peak)
  }
}

function mondayOffset(date: Date): number {
  return (date.getDay() + 6) % 7
}

/** 按自然年构建周列：从包含 1 月 1 日的那一周到包含 12 月 31 日的那一周 */
function buildYearWeeks(
  year: number,
  today: Date,
  counts: Record<string, number>,
  peak: number
): HeatWeek[] {
  const jan1 = new Date(year, 0, 1)
  const dec31 = new Date(year, 11, 31)
  const start = addDays(jan1, -mondayOffset(jan1))
  const lastMonday = addDays(dec31, -mondayOffset(dec31))
  const weeks: HeatWeek[] = []
  for (let cursor = start; cursor.getTime() <= lastMonday.getTime(); cursor = addDays(cursor, 7)) {
    const cells: (HeatCell | null)[] = []
    let monthLabel: string | null = null
    for (let d = 0; d < 7; d += 1) {
      const date = addDays(cursor, d)
      if (date.getFullYear() !== year) {
        cells.push(null)
        continue
      }
      if (date.getDate() === 1) monthLabel = `${date.getMonth() + 1}月`
      cells.push(date.getTime() > today.getTime() ? null : makeCell(date, counts, peak))
    }
    weeks.push({ cells, monthLabel })
  }
  return weeks
}

function summarizeYear(
  year: number,
  counts: Record<string, number>
): {
  total: number
  peak: number
  activeDays: number
} {
  let total = 0
  let peak = 0
  let activeDays = 0
  const cursor = new Date(year, 0, 1)
  while (cursor.getFullYear() === year) {
    const count = countAt(counts, cursor)
    total += count
    peak = Math.max(peak, count)
    if (count > 0) activeDays += 1
    cursor.setDate(cursor.getDate() + 1)
  }
  return { total, peak, activeDays }
}

export function HomeActivityCard() {
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [yearOpen, setYearOpen] = useState(false)
  const yearRef = useRef<HTMLDivElement | null>(null)
  const today = useMemo(() => startOfDay(new Date()), [])
  const currentYear = today.getFullYear()
  const [selectedYear, setSelectedYear] = useState(currentYear)

  // 可选年份：从最早有数据的年份到当前年份
  const years = useMemo(() => {
    let earliest = currentYear
    for (const key of Object.keys(counts)) {
      const year = Number(key.slice(0, 4))
      if (Number.isFinite(year) && year < earliest) earliest = year
    }
    const list: number[] = []
    for (let year = currentYear; year >= earliest; year -= 1) list.push(year)
    return list
  }, [counts, currentYear])

  const stats = useMemo(() => summarizeYear(selectedYear, counts), [selectedYear, counts])
  const weeks = useMemo(
    () => buildYearWeeks(selectedYear, today, counts, stats.peak),
    [selectedYear, today, counts, stats.peak]
  )
  const dailyAvg = stats.activeDays > 0 ? Math.round((stats.total / stats.activeDays) * 10) / 10 : 0
  const activeKey = hoverKey ?? selectedKey

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const summary = await window.api.activity.summary()
        if (active) setCounts(summary.counts ?? {})
      } catch {
        // 读取失败时保留当前画面
      }
    }
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void load()
    }, 15000)
    const onFocus = () => {
      if (document.visibilityState !== 'hidden') void load()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [])

  useEffect(() => {
    if (!yearOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (yearRef.current && !yearRef.current.contains(event.target as Node)) setYearOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [yearOpen])

  const summaryItems: SummaryItem[] = [
    { label: '日均操作', value: dailyAvg.toFixed(1) },
    { label: '峰值单日', value: String(stats.peak) },
    { label: '活跃天数', value: `${stats.activeDays} 天` },
    { label: '全年操作次数', value: `${stats.total.toLocaleString()} 次` }
  ]

  return (
    <section
      data-home-activity
      className="mt-[13px] rounded-[20px] border border-line bg-panel p-4 shadow-[var(--app-shadow-card)]"
    >
      <div className="grid grid-cols-4 gap-2">
        {summaryItems.map((item) => (
          <div
            key={item.label}
            className="min-w-0 rounded-2xl bg-panel-soft px-2.5 py-2 text-center"
          >
            <p className="truncate text-[13px] font-semibold leading-4 tabular-nums text-ink">
              {item.value}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-muted">{item.label}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-[0.05em] text-muted/80">活动</span>
        <div className="flex items-center gap-3">
          <div className="relative" ref={yearRef}>
            <button
              type="button"
              onClick={() => setYearOpen((open) => !open)}
              className="flex cursor-pointer items-center gap-1 text-[11px] text-muted transition-colors hover:text-ink focus:outline-none"
              aria-haspopup="listbox"
              aria-expanded={yearOpen}
            >
              {selectedYear} 年
              <svg
                width="9"
                height="9"
                viewBox="0 0 10 10"
                aria-hidden
                className={`transition-transform duration-150 ${yearOpen ? 'rotate-180' : ''}`}
              >
                <path
                  d="M2 3.6 5 6.4 8 3.6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {yearOpen && (
              <div
                role="listbox"
                className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-[80px] overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-[var(--app-shadow-hover)]"
              >
                {years.map((year) => (
                  <button
                    key={year}
                    type="button"
                    role="option"
                    aria-selected={year === selectedYear}
                    onClick={() => {
                      setSelectedYear(year)
                      setYearOpen(false)
                    }}
                    className={`block w-full cursor-pointer px-3 py-1 text-left text-[11px] transition-colors hover:bg-panel-soft ${
                      year === selectedYear ? 'font-medium text-brand' : 'text-ink'
                    }`}
                  >
                    {year} 年
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="text-[11px] text-muted" title="按天统计，悬停方格可查看日期">
            每天
          </span>
        </div>
      </div>

      <div className="mt-2">
        <div className="w-full">
          <div className="flex w-full gap-[2px]">
            {weeks.map((week, colIndex) => (
              <div key={colIndex} className="flex min-w-0 flex-1 flex-col gap-[2px]">
                {week.cells.map((cell, rowIndex) =>
                  cell ? (
                    <span key={cell.key} className="relative flex aspect-square w-full">
                      <button
                        type="button"
                        aria-label={`${cell.dateText} · ${cell.count > 0 ? `${cell.count} 次操作` : '无操作'}`}
                        onMouseEnter={() => setHoverKey(cell.key)}
                        onMouseLeave={() =>
                          setHoverKey((current) => (current === cell.key ? null : current))
                        }
                        onFocus={() => setHoverKey(cell.key)}
                        onBlur={() =>
                          setHoverKey((current) => (current === cell.key ? null : current))
                        }
                        onClick={() =>
                          setSelectedKey((current) => (current === cell.key ? null : cell.key))
                        }
                        className={`block h-full w-full rounded-[2.5px] transition-transform duration-100 focus:outline-none ${
                          activeKey === cell.key
                            ? 'z-10 scale-[1.35] ring-2 ring-brand/45'
                            : 'cursor-pointer hover:scale-[1.25]'
                        }`}
                        style={{ backgroundColor: LEVEL_BG[cell.level] }}
                      />
                      {activeKey === cell.key && (
                        <span
                          role="tooltip"
                          className={`pointer-events-none absolute z-30 whitespace-nowrap rounded-lg border border-line bg-panel px-2 py-1 text-[10px] font-medium leading-none text-ink shadow-[var(--app-shadow-hover)] ${
                            rowIndex === 0 ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]'
                          } ${
                            colIndex < 3
                              ? 'left-0'
                              : colIndex > weeks.length - 4
                                ? 'right-0'
                                : 'left-1/2 -translate-x-1/2'
                          }`}
                        >
                          {cell.dateText} · {cell.count > 0 ? `${cell.count} 次操作` : '无操作'}
                        </span>
                      )}
                    </span>
                  ) : (
                    <span
                      key={`blank-${colIndex}-${rowIndex}`}
                      className="block aspect-square w-full"
                      aria-hidden
                    />
                  )
                )}
              </div>
            ))}
          </div>

          <div className="mt-1.5 flex w-full gap-[2px]" aria-hidden>
            {weeks.map((week, colIndex) => (
              <div key={colIndex} className="relative h-3 min-w-0 flex-1">
                {week.monthLabel && (
                  <span className="absolute left-0 top-0 whitespace-nowrap text-[10px] leading-none text-muted/70">
                    {week.monthLabel}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}