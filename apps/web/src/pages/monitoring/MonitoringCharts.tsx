import type { ReactNode } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { MonitoringRange } from '@/api/v6/monitoring'
import cn from '@/utils/cn'
import { COLORS, endLabelShifts, pointLabel } from './monitoringFormat'
import { GLIDE, useChartMotion } from './monitoringMotion'

/** Look of the charts in the Monitoring design: light grid, small grey axis text, card-like tooltip. */
const TOOLTIP_STYLE = {
  background: 'var(--surface)',
  border: '1px solid var(--gray-4)',
  borderRadius: '8px',
  boxShadow: '0 6px 20px rgba(20,18,30,0.18)',
  color: 'var(--gray-12)',
  fontSize: '12px',
}
const AXIS = {
  axisLine: false,
  fontSize: 11,
  stroke: 'var(--gray-10)',
  tick: { fill: 'var(--gray-10)' },
  tickLine: false,
}

export type LineSeries = { color: string; key: string; label: string }

/** A point over time; other keys are read by name (dataKey). */
type Point = { at: string }

/** Colour keys above a chart: short lines for line charts, squares for bars. */
export function ChartLegend({
  items,
  shape = 'square',
}: {
  items: Array<{ color: string; label: string }>
  shape?: 'line' | 'square'
}) {
  return (
    <div className='mt-0.5 mb-1.5 flex flex-wrap gap-3.5 text-12 text-gray-11'>
      {items.map((i) => (
        <span className='inline-flex items-center gap-1.5' key={i.label}>
          <i
            style={{ backgroundColor: i.color }}
            aria-hidden
            className={cn(
              'inline-block',
              shape === 'line'
                ? 'h-[3px] w-3.5 rounded-sm'
                : 'size-2.5 rounded-[3px]',
            )}
          />
          {i.label}
        </span>
      ))}
    </div>
  )
}

/** "▲ 12%" in green when good, red when bad; "▼" when it went down. */
export function Delta({
  bad,
  children,
  up,
}: {
  bad: boolean
  children: ReactNode
  up: boolean
}) {
  return (
    <span
      className={cn('font-semibold', bad ? 'text-red-11' : 'text-green-11')}
    >
      {up ? '▲' : '▼'} {children}
    </span>
  )
}

/** Ranked horizontal bars: name on the left, bar and its value on the right (why runs failed, time per step). */
export function HBars({
  color = COLORS.primary,
  format = (v) => v.toLocaleString(),
  items,
}: {
  color?: string
  items: Array<{ label: string; value: number }>
  format?: (v: number) => string
}) {
  const max = Math.max(1e-9, ...items.map((i) => i.value))
  return (
    <ul className='flex flex-col'>
      {items.map((i) => (
        <li
          className='grid h-[30px] grid-cols-[minmax(0,42%)_minmax(0,1fr)] items-center'
          key={i.label}
          title={`${i.label}: ${format(i.value)}`}
        >
          <span className='truncate pr-3 text-12 text-gray-12'>{i.label}</span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <span
              className='h-4 shrink-0 rounded-r transition-[width] duration-700 ease-out motion-reduce:transition-none'
              style={{
                backgroundColor: color,
                width: `max(3px, calc((100% - 56px) * ${i.value / max}))`,
              }}
            />
            <span className='text-11 font-semibold whitespace-nowrap text-gray-12'>
              {format(i.value)}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Lines over time, one per series, with each series' name at the end of its line (runs by agent, sign-ins).
 * Exact values on hover.
 */
export function LinesChart({
  data,
  endLabels = true,
  height = 230,
  range,
  series,
}: {
  data: Point[]
  endLabels?: boolean
  height?: number
  range: MonitoringRange
  series: LineSeries[]
}) {
  const last = data.length - 1
  const motion = useChartMotion()
  const labelShift = endLabels ? endLabelShifts(data, series, height) : {}
  return (
    <div className='w-full' style={{ height }}>
      <ResponsiveContainer height='100%' width='100%'>
        <LineChart
          data={data}
          margin={{ bottom: 0, left: -12, right: endLabels ? 96 : 12, top: 10 }}
        >
          <CartesianGrid stroke='var(--gray-3)' vertical={false} />
          <XAxis
            {...AXIS}
            dataKey='at'
            minTickGap={28}
            tickFormatter={(v: string) => pointLabel(v, range)}
          />
          <YAxis {...AXIS} allowDecimals={false} width={46} />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ stroke: 'var(--gray-6)' }}
            labelFormatter={(v) => pointLabel(String(v), range)}
          />
          {series.map((s) => (
            <Line
              {...GLIDE}
              activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
              dataKey={s.key}
              dot={motion.pulse ? lastPointDot(last, s.color) : false}
              isAnimationActive={motion.animate}
              key={s.key}
              name={s.label}
              stroke={s.color}
              strokeLinejoin='round'
              strokeWidth={2}
              type='linear'
            >
              {endLabels && s.key in labelShift ? (
                <LabelList
                  dataKey={s.key}
                  content={(p) =>
                    p.index === last ? (
                      <text
                        className='fill-gray-12 text-11 font-semibold'
                        x={Number(p.x) + 8}
                        y={Number(p.y) + 4 + (labelShift[s.key] ?? 0)}
                      >
                        <title>{s.label}</title>
                        {s.label.length > 14
                          ? `${s.label.slice(0, 13)}…`
                          : s.label}
                      </text>
                    ) : null
                  }
                />
              ) : null}
            </Line>
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

/** A white card with a title, a grey line under it and optional actions on the right (design: .card). */
export function Panel({
  actions,
  children,
  className,
  subtitle,
  title,
}: {
  actions?: ReactNode
  children: ReactNode
  className?: string
  subtitle?: ReactNode
  title?: ReactNode
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col rounded-xl border border-gray-3 bg-surface px-4 py-3.5 shadow-[var(--shadow-sm)]',
        className,
      )}
    >
      {title || actions ? (
        <div className='mb-2 flex items-start gap-2'>
          <div className='min-w-0'>
            <h3 className='text-14 font-semibold text-gray-13'>{title}</h3>
            {subtitle ? (
              <p className='mt-0.5 text-12 text-gray-9'>{subtitle}</p>
            ) : null}
          </div>
          {actions ? (
            <div className='ml-auto flex items-center gap-1.5'>{actions}</div>
          ) : null}
        </div>
      ) : null}
      {children}
    </div>
  )
}

/** Purple small-caps heading of a page section ("OVERVIEW", "AI AGENTS" …) with an optional grey note. */
export function SectionHeading({
  children,
  note,
}: {
  children: ReactNode
  note?: ReactNode
}) {
  return (
    <h2 className='mb-2.5 flex items-center gap-2 text-11 font-semibold tracking-[0.12em] text-primary-9 uppercase'>
      {children}
      {note ? (
        <small className='text-12 font-normal tracking-normal text-gray-9 normal-case'>
          {note}
        </small>
      ) : null}
    </h2>
  )
}

/** Small trend line at the bottom of a tile. */
export function Sparkline({
  color = COLORS.primary,
  values,
}: {
  color?: string
  values: number[]
}) {
  const motion = useChartMotion()
  if (values.length < 2 || !values.some((v) => v > 0))
    return <div className='mt-1.5 h-7' aria-hidden />
  return (
    <div className='mt-1.5 h-7 w-full' aria-hidden>
      <ResponsiveContainer height='100%' width='100%'>
        <LineChart
          data={values.map((v, i) => ({ i, v }))}
          margin={{ bottom: 3, left: 2, right: 6, top: 3 }}
        >
          <YAxis domain={['dataMin', 'dataMax']} hide />
          <Line
            {...GLIDE}
            dataKey='v'
            isAnimationActive={motion.animate}
            stroke={color}
            strokeLinejoin='round'
            strokeWidth={1.5}
            type='linear'
            dot={
              motion.pulse ? lastPointDot(values.length - 1, color, 2.5) : false
            }
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Stacked bars over time (finished / sent for review / failed). Exact values on hover. */
export function StackedBars({
  data,
  height = 230,
  range,
  series,
}: {
  data: Point[]
  height?: number
  range: MonitoringRange
  series: LineSeries[]
}) {
  const motion = useChartMotion()
  return (
    <div className='w-full' style={{ height }}>
      <ResponsiveContainer height='100%' width='100%'>
        <BarChart
          data={data}
          margin={{ bottom: 0, left: -12, right: 8, top: 10 }}
        >
          <CartesianGrid stroke='var(--gray-3)' vertical={false} />
          <XAxis
            {...AXIS}
            dataKey='at'
            minTickGap={28}
            tickFormatter={(v: string) => pointLabel(v, range)}
          />
          <YAxis {...AXIS} allowDecimals={false} width={46} />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ fill: 'var(--gray-2)' }}
            labelFormatter={(v) => pointLabel(String(v), range)}
          />
          {series.map((s, i) => (
            <Bar
              {...GLIDE}
              dataKey={s.key}
              fill={s.color}
              isAnimationActive={motion.animate}
              key={s.key}
              maxBarSize={34}
              name={s.label}
              radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
              stackId='a'
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One value in seconds over time with a dashed red target line (slowest 5% of runs). */
export function TargetLine({
  data,
  label,
  range,
  target,
  targetLabel,
  valueKey,
}: {
  data: Point[]
  label: string
  range: MonitoringRange
  target: number
  targetLabel: string
  valueKey: string
}) {
  const max = Math.max(
    target * 1.1,
    ...data.map((d) => Number((d as Record<string, unknown>)[valueKey]) || 0),
  )
  const top = Math.ceil(max / 10) * 10
  const motion = useChartMotion()
  return (
    <div className='h-[230px] w-full'>
      <ResponsiveContainer height='100%' width='100%'>
        <LineChart
          data={data}
          margin={{ bottom: 0, left: -6, right: 12, top: 10 }}
        >
          <CartesianGrid stroke='var(--gray-3)' vertical={false} />
          <XAxis
            {...AXIS}
            dataKey='at'
            minTickGap={28}
            tickFormatter={(v: string) => pointLabel(v, range)}
          />
          <YAxis
            {...AXIS}
            domain={[0, top]}
            tickFormatter={(v: number) => `${v} s`}
            width={46}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ stroke: 'var(--gray-6)' }}
            formatter={(v) => [`${Number(v).toFixed(1)} s`, label]}
            labelFormatter={(v) => pointLabel(String(v), range)}
          />
          <ReferenceLine
            stroke={COLORS.failed}
            strokeDasharray='5 4'
            strokeWidth={1.5}
            y={target}
            label={{
              fill: 'var(--gray-10)',
              fontSize: 11,
              position: 'insideTopRight',
              value: targetLabel,
            }}
          />
          <Line
            {...GLIDE}
            activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
            dataKey={valueKey}
            isAnimationActive={motion.animate}
            name={label}
            stroke={COLORS.primary}
            strokeLinejoin='round'
            strokeWidth={2}
            type='linear'
            connectNulls
            dot={
              motion.pulse
                ? lastPointDot(data.length - 1, COLORS.primary)
                : false
            }
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One overview tile: label, big number, a coloured line against the previous period, and a small trend line. */
export function Tile({
  detail,
  label,
  spark,
  sparkColor,
  value,
}: {
  detail?: ReactNode
  label: ReactNode
  spark?: number[]
  sparkColor?: string
  value: ReactNode
}) {
  return (
    <div className='flex h-full min-w-0 flex-col rounded-xl border border-gray-3 bg-surface px-3.5 py-3 text-left shadow-[var(--shadow-sm)]'>
      <div className='flex items-center gap-1.5 text-12 text-gray-10'>
        {label}
      </div>
      <div className='mt-0.5 text-[24px] leading-[1.2] font-bold text-gray-13 tabular-nums'>
        {/* A new number slides in when it changes on refresh. */}
        <span
          className='mon-value-in'
          key={
            typeof value === 'string' || typeof value === 'number'
              ? String(value)
              : undefined
          }
        >
          {value}
        </span>
      </div>
      <div className='mt-0.5 text-12 text-gray-9'>{detail}</div>
      {spark ? <Sparkline color={sparkColor} values={spark} /> : null}
    </div>
  )
}

/** Recharts dot renderer: the live dot on the last point only. */
function lastPointDot(last: number, color: string, size?: number) {
  return (p: { cx?: number; cy?: number; index?: number }) =>
    p.index === last ? (
      <LiveDot
        color={color}
        cx={p.cx}
        cy={p.cy}
        key={`live-${last}`}
        size={size}
      />
    ) : (
      <g key={`dot-${p.index}`} />
    )
}

/** The newest point on the live view: a dot with a ring that keeps spreading out, like a live tracker. */
function LiveDot({
  color,
  cx,
  cy,
  size = 4,
}: {
  color: string
  cx?: number
  cy?: number
  size?: number
}) {
  if (cx == null || cy == null || Number.isNaN(cx) || Number.isNaN(cy))
    return <g />
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        fill='none'
        r={size}
        stroke={color}
        strokeWidth={2}
      >
        <animate
          attributeName='r'
          dur='1.6s'
          from={size}
          repeatCount='indefinite'
          to={size * 3}
        />
        <animate
          attributeName='opacity'
          dur='1.6s'
          from='0.7'
          repeatCount='indefinite'
          to='0'
        />
      </circle>
      <circle
        cx={cx}
        cy={cy}
        fill={color}
        r={size}
        stroke='var(--surface)'
        strokeWidth={1.5}
      />
    </g>
  )
}
