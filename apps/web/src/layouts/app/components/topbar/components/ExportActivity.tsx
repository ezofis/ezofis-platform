import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import useBackgroundExportStore, {
  isFinished,
} from '@/stores/useBackgroundExportStore'
import cn from '@/utils/cn'

/**
 * Topbar pill for exports running in the background ("Saving 1 file..."). Opens a list of the
 * files with their state; hidden when nothing is exporting or recently finished.
 */
const ExportActivity = () => {
  const { t } = useLingui()
  const exports = useBackgroundExportStore((state) => state.exports)
  const clearFinished = useBackgroundExportStore((state) => state.clearFinished)
  const [opened, setOpened] = useState(false)

  if (exports.length === 0) return null

  const active = exports.filter((item) => !isFinished(item)).length
  const failed = exports.filter((item) => item.status === 'error').length

  const label =
    active > 0
      ? active === 1
        ? t`Saving 1 file...`
        : t`Saving ${active} files...`
      : failed > 0
        ? failed === 1
          ? t`1 file was not saved`
          : t`${failed} files were not saved`
        : t`Saved to folder`

  const pill = (
    <button
      aria-live='polite'
      type='button'
      className={cn(
        'mr-2 flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors',
        active > 0
          ? 'border-primary-6 bg-primary-2 text-primary-11 hover:bg-primary-3'
          : failed > 0
            ? 'border-red-6 bg-red-2 text-red-11 hover:bg-red-3'
            : 'border-green-6 bg-green-2 text-green-11 hover:bg-green-3',
      )}
    >
      <Icon
        className={cn('size-4', active > 0 && 'animate-spin')}
        name={
          active > 0
            ? 'lucide:loader-circle'
            : failed > 0
              ? 'lucide:circle-alert'
              : 'lucide:circle-check'
        }
      />
      <span className='whitespace-nowrap'>{label}</span>
    </button>
  )

  return (
    <Popover
      opened={opened}
      position='bottom-end'
      target={<div onClick={() => setOpened((value) => !value)}>{pill}</div>}
      width={320}
      onChange={setOpened}
    >
      <div className='flex items-center justify-between border-b border-gray-3 px-3 py-2'>
        <span className='text-sm font-semibold text-gray-12'>{t`Saving to folders`}</span>
        {exports.some(isFinished) ? (
          <button
            className='text-xs text-gray-11 hover:text-gray-12'
            type='button'
            onClick={clearFinished}
          >
            {t`Clear finished`}
          </button>
        ) : null}
      </div>
      <ul className='max-h-72 overflow-y-auto py-1'>
        {exports.map((item) => (
          <li className='flex items-start gap-2 px-3 py-2' key={item.id}>
            <Icon
              className={cn(
                'mt-0.5 size-4 shrink-0',
                item.status === 'exporting' && 'animate-spin text-primary-11',
                item.status === 'queued' && 'text-gray-10',
                item.status === 'done' && 'text-green-11',
                item.status === 'error' && 'text-red-11',
              )}
              name={
                item.status === 'exporting'
                  ? 'lucide:loader-circle'
                  : item.status === 'queued'
                    ? 'lucide:clock'
                    : item.status === 'done'
                      ? 'lucide:circle-check'
                      : 'lucide:circle-alert'
              }
            />
            <div className='min-w-0 flex-1'>
              <p
                className='truncate text-sm text-gray-12'
                title={item.fileName}
              >
                {item.fileName}
              </p>
              <p
                className={cn(
                  'text-xs',
                  item.status === 'error' ? 'text-red-11' : 'text-gray-11',
                )}
              >
                {item.status === 'queued'
                  ? t`Waiting...`
                  : item.status === 'exporting'
                    ? t`Saving to the folder...`
                    : item.status === 'done'
                      ? t`Saved`
                      : item.error || t`Not saved`}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Popover>
  )
}

ExportActivity.displayName = 'ExportActivity'
export default ExportActivity
