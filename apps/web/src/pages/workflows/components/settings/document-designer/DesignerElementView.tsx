/* eslint-disable @typescript-eslint/no-explicit-any -- the template JSON is open-ended; unknown keys are kept as is */
import type { CSSProperties } from 'react'
import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import {
  cssFontFamily,
  displayHeight,
  isDataBound,
  isValueSpot,
  PT_TO_MM,
  smartTextPreview,
  splitFontName,
  spotLabel,
  type TemplateElement,
} from './designerModel'
import DesignerTable from './DesignerTable'

interface Props {
  el: TemplateElement
  /** Pixels per millimetre at the current zoom. */
  scale: number
  boundColumns?: { id: string; label: string }[]
  boundLabel?: string
  preview?: boolean
}

const padding = (value: unknown, scale: number) => {
  if (Array.isArray(value)) {
    const [t = 0, r = 0, b = 0, l = 0] = value.map((n) => Number(n) || 0)
    return `${t * scale}px ${r * scale}px ${b * scale}px ${l * scale}px`
  }
  const n = Number(value) || 0
  return `${n * scale}px`
}

const fontCss = (
  fontName: unknown,
  fontSize: unknown,
  scale: number,
  fallbackSize = 9,
): CSSProperties => {
  const { bold, italic } = splitFontName(fontName)
  return {
    fontFamily: cssFontFamily(fontName),
    fontSize: (Number(fontSize) || fallbackSize) * PT_TO_MM * scale,
    fontStyle: italic ? 'italic' : 'normal',
    fontWeight: bold ? 700 : 400,
  }
}

export default function DesignerElementView(props: Props) {
  const { el, scale } = props
  switch (el.type) {
    case 'text':
    case 'multiVariableText':
    case 'smartText':
      return <TextView {...props} />
    case 'table':
      return <DesignerTable {...props} />
    case 'image':
      return <ImageView {...props} />
    case 'container':
      return <ContainerView {...props} />
    case 'rectangle':
      return (
        <div
          className='h-full w-full'
          style={{
            backgroundColor: el.backgroundColor || 'transparent',
            border:
              el.borderColor || el.borderWidth
                ? `${Math.max(1, (Number(el.borderWidth) || 0.5) * scale * 0.35)}px solid ${el.borderColor || '#000000'}`
                : undefined,
          }}
        />
      )
    case 'line':
      return (
        <div className='flex h-full w-full items-center'>
          <div
            className='w-full'
            style={{
              backgroundColor: el.color || el.fontColor || '#000000',
              height: Math.max(1, (Number(el.lineWidth) || 1) * 0.35 * scale),
            }}
          />
        </div>
      )
    default:
      return (
        <div
          className='flex h-full w-full items-center justify-center border border-dashed border-gray-7 text-[10px] text-gray-10'
          style={{ minHeight: displayHeight(el) * scale }}
        >
          {el.type}
        </div>
      )
  }
}

function ContainerView({ el, scale }: Props) {
  const children: any[] = Array.isArray(el.children) ? el.children : []
  return (
    <div className='flex h-full w-full flex-col justify-start overflow-hidden border border-dashed border-gray-7 bg-gray-1/60 px-1 py-0.5'>
      {children.map((child, i) => (
        <div
          className='flex justify-between gap-2'
          key={`${child?.name}-${i}`}
          style={{
            color: child?.textColor || '#26384A',
            ...fontCss(child?.fontName, child?.fontSize, scale, 9),
          }}
        >
          <span className='truncate'>{child?.label || child?.name}</span>
          <span className='shrink-0'>{`{${child?.dataKey || child?.name}}`}</span>
        </div>
      ))}
    </div>
  )
}

function ImageView({ boundLabel, el, preview }: Props) {
  const src =
    typeof el.content === 'string' && el.content.trim() ? el.content : ''
  if (src) {
    return (
      <div className='relative h-full w-full'>
        <img
          alt={el.name}
          className='h-full w-full object-contain'
          draggable={false}
          src={src}
        />
        {isDataBound(el) && !preview && (
          <span className='absolute top-0.5 left-0.5 rounded-sm bg-primary-3/90 px-1 text-[10px] text-primary-11'>
            {`{${boundLabel || el.dataKey}}`}
          </span>
        )}
      </div>
    )
  }
  return (
    <div
      className={cn(
        'flex h-full w-full flex-col items-center justify-center gap-0.5 overflow-hidden text-center text-[10px]',
        preview ? 'text-transparent' : 'bg-gray-2 text-gray-10',
      )}
    >
      <Icon className='size-4 shrink-0' name='lucide:image' />
      {isDataBound(el) ? `{${boundLabel || el.dataKey}}` : el.name}
    </div>
  )
}

function TextView({ boundLabel, el, preview, scale }: Props) {
  const { t } = useLingui()
  const smart = el.type === 'smartText'
  // A value area named after its label, with no workflow field behind it
  // (an upload in Settings › Document Designer): a plain box to fill in.
  if (isValueSpot(el) && !boundLabel) {
    const label = spotLabel(el.dataKey)
    return (
      <div
        className={cn(
          'flex h-full w-full items-center overflow-hidden rounded-[2px]',
          !preview && 'border border-gray-7 bg-white',
        )}
        style={{
          justifyContent:
            el.alignment === 'right'
              ? 'flex-end'
              : el.alignment === 'center'
                ? 'center'
                : 'flex-start',
          padding: `0 ${1 * scale}px`,
          ...fontCss(el.fontName, el.fontSize, scale),
          fontStyle: 'normal',
          fontWeight: 400,
        }}
      >
        {!preview && (
          <span className='truncate text-gray-9'>{t`Enter ${label}`}</span>
        )}
      </div>
    )
  }
  const bound = isDataBound(el) || smart
  const text = smart
    ? smartTextPreview(el)
    : bound
      ? `{${boundLabel || el.dataKey || el.sourceFieldId}}`
      : String(el.content ?? '')
  const vertical =
    el.verticalAlignment === 'middle'
      ? 'center'
      : el.verticalAlignment === 'bottom'
        ? 'flex-end'
        : 'flex-start'
  const boxed = !!el.boxed
  return (
    <div
      style={{
        alignItems: vertical,
        backgroundColor: boxed
          ? el.boxBackgroundColor
          : el.backgroundColor || undefined,
        border: boxed
          ? `${Math.max(1, 0.3 * scale)}px solid ${el.boxBorderColor || '#DDE3EC'}`
          : undefined,
        color: el.fontColor || '#000000',
        display: 'flex',
        height: '100%',
        letterSpacing: (Number(el.characterSpacing) || 0) * PT_TO_MM * scale,
        lineHeight: Number(el.lineHeight) || 1,
        overflow: 'hidden',
        padding: boxed
          ? padding(el.boxPadding ?? 4, scale)
          : padding(el.padding, scale),
        width: '100%',
        ...fontCss(el.fontName, el.fontSize, scale),
      }}
    >
      <span
        style={{ textAlign: el.alignment || 'left' }}
        className={cn(
          'block w-full break-words whitespace-pre-wrap',
          bound && !preview && 'rounded-sm bg-primary-3/70 text-primary-11',
          !text && !preview && 'text-gray-9 italic',
        )}
      >
        {text || (preview ? '' : el.name)}
      </span>
    </div>
  )
}
