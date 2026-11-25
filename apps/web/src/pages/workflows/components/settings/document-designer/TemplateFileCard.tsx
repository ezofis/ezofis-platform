import { useLingui } from '@lingui/react/macro'
import { useMemo } from 'react'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import DesignerElementView from './DesignerElementView'
import {
  computeLayout,
  getPageSize,
  isDataBound,
  parseTemplate,
  serializeTemplate,
  withLayoutPositions,
} from './designerModel'

interface Props {
  json: string
  onOpen: () => void
}

const THUMB_WIDTH = 64

/** The saved template shown as a file: first-page thumbnail, name and size. */
export default function TemplateFileCard({ json, onOpen }: Props) {
  const { t } = useLingui()
  const template = useMemo(() => parseTemplate(json), [json])
  const page = getPageSize(template)
  const drawn = useMemo(() => {
    const firstPage = template.schemas[0] || []
    return withLayoutPositions(firstPage, computeLayout(firstPage))
  }, [template])
  const scale = THUMB_WIDTH / page.width
  const name = String(template.template || t`Document template`)
  const pageCount = template.schemas.length
  const elementCount = template.schemas.reduce((n, p) => n + p.length, 0)
  const mappedCount = template.schemas
    .flat()
    .filter((el) => isDataBound(el) || el.type === 'smartText').length
  const sizeKb = Math.max(1, Math.round(new Blob([json]).size / 1024))

  const download = () => {
    const blob = new Blob([serializeTemplate(template)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${name}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className='animate-in fade-in flex items-center gap-3 rounded-lg border border-gray-5 bg-gray-1 p-2.5 transition-colors hover:border-primary-7 hover:bg-primary-1'>
      <button
        aria-label={t`Open template design`}
        className='relative shrink-0 overflow-hidden rounded border border-gray-5 bg-white shadow-sm transition-transform hover:shadow-md active:scale-95'
        style={{ height: page.height * scale, width: THUMB_WIDTH }}
        type='button'
        onClick={onOpen}
      >
        {drawn.map((el) => (
          <div
            className='pointer-events-none absolute'
            key={el.name}
            aria-hidden
            style={{
              height: (Number(el.height) || 4) * scale,
              left: el.position.x * scale,
              top: el.position.y * scale,
              width: (Number(el.width) || 0) * scale,
            }}
          >
            <DesignerElementView el={el} scale={scale} preview />
          </div>
        ))}
      </button>
      <button
        className='min-w-0 flex-1 text-left'
        type='button'
        onClick={onOpen}
      >
        <div className='flex items-center gap-1.5'>
          <Icon
            className='size-4 shrink-0 text-red-10'
            name='lucide:file-text'
          />
          <span className='truncate text-13 font-semibold text-gray-12'>
            {name}
          </span>
        </div>
        <div className='mt-0.5 text-12 text-gray-10'>
          {t`${pageCount} page(s) · ${elementCount} elements · ${sizeKb} KB`}
        </div>
        <div className='mt-0.5 flex items-center gap-1 text-12 text-primary-11'>
          <Icon className='size-3' name='lucide:link' />
          {t`${mappedCount} filled from the request`}
        </div>
      </button>
      <div className='flex shrink-0 flex-col gap-1'>
        <IconButton
          ariaLabel={t`Edit design`}
          icon='lucide:pencil-ruler'
          size='sm'
          tooltip={t`Edit design`}
          variant='ghost'
          onClick={onOpen}
        />
        <IconButton
          ariaLabel={t`Download JSON`}
          icon='lucide:download'
          size='sm'
          tooltip={t`Download template JSON`}
          variant='ghost'
          onClick={download}
        />
      </div>
    </div>
  )
}
