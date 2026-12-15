import { useLingui } from '@lingui/react/macro'
import { AnimatePresence, motion } from 'framer-motion'
import { useState } from 'react'
import type { SystemTemplate } from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import { templateIcon } from './moduleTemplates'
import { MODULE_ICON, useTemplatePlan } from './useTemplatePlan'

interface Props {
  template: SystemTemplate
  onCancel: () => void
  onConfirm: (name: string) => void
}

/** "Use <template>?": pick the name of your copy, see what gets created, then create it. */
const UseTemplateDialog = ({ template, onCancel, onConfirm }: Props) => {
  const { t } = useLingui()
  const { items, settings } = useTemplatePlan(template)
  const [name, setName] = useState(template.title)
  const [open, setOpen] = useState(false)
  const clean = name.trim()

  return (
    <Modal width={520} opened onClose={onCancel}>
      <form
        className='flex flex-col'
        onSubmit={(e) => {
          e.preventDefault()
          if (clean) onConfirm(clean)
        }}
      >
        <div className='flex items-start gap-3 px-6 pt-6'>
          <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
            <Icon className='size-5' name={templateIcon(template.icon)} />
          </span>
          <div className='min-w-0'>
            <h3 className='text-16 font-semibold text-gray-13'>
              {t`Use this template?`}
            </h3>
            <p className='text-13 text-gray-10'>{template.description}</p>
          </div>
        </div>

        <div className='space-y-4 px-6 py-5'>
          <InputText
            label={t`Name of your copy`}
            value={name}
            autoFocus
            onChange={setName}
          />

          <div>
            <p className='mb-2 text-14 font-semibold text-gray-13'>
              {t`What gets created`} ({items.length})
            </p>
            <ul className='space-y-1.5'>
              {items.map((x, i) => (
                <motion.li
                  animate={{ opacity: 1, x: 0 }}
                  className='flex items-center gap-2 rounded-lg bg-gray-2 px-3 py-2 text-13'
                  initial={{ opacity: 0, x: -8 }}
                  key={x.name}
                  transition={{ delay: 0.05 * i, duration: 0.2 }}
                >
                  <Icon className='size-4 text-primary-10' name={x.icon} />
                  <span className='min-w-0 flex-1 truncate text-gray-13'>
                    {x.main ? clean || template.title : x.name}
                  </span>
                  <span className='text-12 text-gray-10'>{x.type}</span>
                  <span className='text-12 text-gray-10'>{x.where}</span>
                </motion.li>
              ))}
            </ul>
          </div>

          <div>
            <button
              aria-expanded={open}
              className='flex items-center gap-1.5 text-13 font-medium text-primary-11'
              type='button'
              onClick={() => setOpen((v) => !v)}
            >
              <Icon
                className={`size-4 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
                name='lucide:chevron-right'
              />
              {t`Settings applied for you`} ({settings.length})
            </button>
            <AnimatePresence initial={false}>
              {open ? (
                <motion.dl
                  animate={{ height: 'auto', opacity: 1 }}
                  className='mt-2 grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 overflow-hidden text-12'
                  exit={{ height: 0, opacity: 0 }}
                  initial={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                >
                  {settings.map(([a, b]) => (
                    <div className='contents' key={a}>
                      <dt className='text-gray-10'>{a}</dt>
                      <dd className='text-gray-13'>{b}</dd>
                    </div>
                  ))}
                </motion.dl>
              ) : null}
            </AnimatePresence>
          </div>

          <p className='flex gap-2 text-12 text-gray-10'>
            <Icon className='mt-0.5 size-4 shrink-0' name='lucide:info' />
            {t`This makes an editable copy of your own. The template stays as it is.`}
          </p>
        </div>

        <div className='flex justify-end gap-3 border-t border-gray-3 px-6 py-4'>
          <Button
            color='gray'
            label={t`Cancel`}
            variant='outline'
            onClick={onCancel}
          />
          <Button
            color='primary'
            disabled={!clean}
            icon={MODULE_ICON[template.module]}
            iconClass='text-surface'
            label={t`Create copy`}
            labelClass='text-surface'
            type='submit'
            variant='solid'
          />
        </div>
      </form>
    </Modal>
  )
}

export default UseTemplateDialog
