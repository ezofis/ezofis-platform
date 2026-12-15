import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { MonitoringRange } from '@/api/v6/monitoring'
import cn from '@/utils/cn'
import { COLORS, pointLabel } from './monitoringFormat'

const TOOLTIP_STYLE = {
  border: '1px solid var(--gray-4)',
  borderRadius: '8px',
  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
  fontSize: '12px',
}

/** A point over time; other keys are read by name (dataKey). */
type Point = { at: string }

type TileProps = {
  /** Change against the previous period in %, null to hide. */
  change?: number | null
  hint?: ReactNode
  icon: string
  label: string
  /** true when a rise is bad (failures, time, credits), so it shows red. */
  riseIsBad?: boolean
  spark?: number[]
  tone?: 'default' | 'bad' | 'warn'
  value: ReactNode
}

/** One value over time as an area (average run time). */
export function AreaLine({
  data,
  format,
  label,
  range,
  valueKey,
}: {
  data: Point[]
  label: string
  range: MonitoringRange
  valueKey: string
  format: (v: number) => string
}) {
  return (
    <div className='h-[200px] w-full'>
      <ResponsiveContainer height='100%' width='100%'>
        <AreaChart
          data={data}
          margin={{ bottom: 0, left: -8, right: 8, top: 4 }}
        >
          <defs>
            <linearGradient id='monitoringArea' x1='0' x2='0' y1='0' y2='1'>
              <stop
                offset='0%'
                stopColor='var(--primary-9)'
                stopOpacity={0.25}
              />
              <stop
                offset='100%'
                stopColor='var(--primary-9)'
                stopOpacity={0}
              />
            </linearGradient>
          </defs>
          <CartesianGrid stroke='var(--gray-3)' vertical={false} />
          <XAxis
            dataKey='at'
            fontSize={11}
            minTickGap={24}
            stroke='var(--gray-9)'
            tickFormatter={(v: string) => pointLabel(v, range)}
            tickLine={false}
          />
          <YAxis
            fontSize={11}
            stroke='var(--gray-9)'
            tickFormatter={(v: number) => format(v)}
            tickLine={false}
            width={56}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            formatter={(v) => [format(Number(v)), label]}
            labelFormatter={(v) => pointLabel(String(v), range)}
          />
          <Area
            dataKey={valueKey}
            fill='url(#monitoringArea)'
            isAnimationActive={false}
            name={label}
            stroke={COLORS.primary}
            strokeWidth={2}
            type='monotone'
            connectNulls
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** A ranked list with a bar per row (why runs failed, events by category). */
export function BarList({
  color = COLORS.primary,
  items,
}: {
  color?: string
  items: Array<{ label: string; value: number }>
}) {
  const max = Math.max(1, ...items.map((i) => i.value))
  return (
    <ul className='flex flex-col gap-2'>
      {items.map((i) => (
        <li className='flex flex-col gap-1' key={i.label}>
          <div className='flex items-center justify-between gap-3 text-13'>
            <span className='truncate text-gray-12' title={i.label}>
              {i.label}
            </span>
            <span className='shrink-0 font-semibold text-gray-13'>
              {i.value.toLocaleString()}
            </span>
          </div>
          <div className='h-1.5 w-full overflow-hidden rounded-full bg-gray-3'>
            <div
              className='h-full rounded-full'
              style={{
                backgroundColor: color,
                width: `${(i.value / max) * 100}%`,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}

export function Panel({
  actions,
  children,
  subtitle,
  title,
}: {
  actions?: ReactNode
  children: ReactNode
  subtitle?: ReactNode
  title: ReactNode
}) {
  return (
    <section className='flex min-w-0 flex-col gap-3 rounded-[10px] border border-gray-3 bg-surface p-4'>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div className='min-w-0'>
          <h3 className='text-14 font-semibold text-gray-13'>{title}</h3>
          {subtitle ? (
            <p className='mt-0.5 text-12 text-gray-10'>{subtitle}</p>
          ) : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

/** Stacked bars over time (runs by outcome, sign-ins by result). Exact values on hover. */
export function StackedBars({
  data,
  range,
  series,
}: {
  data: Point[]
  range: MonitoringRange
  series: Array<{ color: string; key: string; label: string }>
}) {
  return (
    <div className='h-[220px] w-full'>
      <ResponsiveContainer height='100%' width='100%'>
        <BarChart
          data={data}
          margin={{ bottom: 0, left: -16, right: 8, top: 4 }}
        >
          <CartesianGrid stroke='var(--gray-3)' vertical={false} />
          <XAxis
            dataKey='at'
            fontSize={11}
            minTickGap={24}
            stroke='var(--gray-9)'
            tickFormatter={(v: string) => pointLabel(v, range)}
            tickLine={false}
          />
          <YAxis
            allowDecimals={false}
            fontSize={11}
            stroke='var(--gray-9)'
            tickLine={false}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ fill: 'var(--gray-2)' }}
            labelFormatter={(v) => pointLabel(String(v), range)}
          />
          <Legend
            iconSize={8}
            iconType='circle'
            wrapperStyle={{ fontSize: 12 }}
          />
          {series.map((s, i) => (
            <Bar
              dataKey={s.key}
              fill={s.color}
              isAnimationActive={false}
              key={s.key}
              name={s.label}
              radius={i === series.length - 1 ? [3, 3, 0, 0] : 0}
              stackId='a'
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One overview tile: the number, the change against the previous period and a small trend line. */
export function Tile({
  change,
  hint,
  icon,
  label,
  riseIsBad,
  spark,
  tone = 'default',
  value,
}: TileProps) {
  const { t } = useLingui()
  const up = (change ?? 0) > 0
  const changeBad = change != null && change !== 0 && up === Boolean(riseIsBad)
  return (
    <div className='flex min-w-0 flex-col gap-1 rounded-[10px] border border-gray-3 bg-surface p-3'>
      <div className='flex items-center gap-1.5 text-12 text-gray-10'>
        <Icon icon={icon} width={14} />
        <span className='truncate'>{label}</span>
      </div>
      <div
        className={cn(
          'text-20 leading-7 font-semibold text-gray-13',
          tone === 'bad' && 'text-red-11',
          tone === 'warn' && 'text-orange-11',
        )}
      >
        {value}
      </div>
      <div className='flex min-h-[18px] items-center justify-between gap-2 text-11 text-gray-9'>
        <span className='truncate'>{hint}</span>
        {change != null ? (
          <span
            title={t`Compared with the previous period`}
            className={cn(
              'shrink-0 font-medium',
              changeBad
                ? 'text-red-11'
                : change === 0
                  ? 'text-gray-9'
                  : 'text-green-11',
            )}
          >
            {up ? '+' : ''}
            {change}%
          </span>
        ) : null}
      </div>
      {spark && spark.some((v) => v > 0) ? (
        <div className='h-[28px] w-full' aria-hidden>
          <ResponsiveContainer height='100%' width='100%'>
            <LineChart data={spark.map((v, i) => ({ i, v }))}>
              <Line
                dataKey='v'
                dot={false}
                isAnimationActive={false}
                stroke={tone === 'bad' ? COLORS.failed : COLORS.primary}
                strokeWidth={1.5}
                type='monotone'
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className='h-[28px]' />
      )}
    </div>
  )
}
