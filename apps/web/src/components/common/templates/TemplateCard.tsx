import { Trans, useLingui } from '@lingui/react/macro'
import { motion } from 'framer-motion'
import { useState } from 'react'
import type { SystemTemplate } from '@/api/v6/templates'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import { templateIcon } from './moduleTemplates'
import TemplatePreview from './TemplatePreview'
import TemplateSteps from './TemplateSteps'

interface Props {
  template: SystemTemplate
  useLabel: string
  disabled?: boolean
  /** Position in the grid: cards come in one after another. */
  index?: number
  loading?: boolean
  onUse: (template: SystemTemplate) => void
}

/** One template: icon, category, title, description, flow/structure strip, tags and the use button. */
const TemplateCard = ({
  disabled,
  index = 0,
  loading,
  template,
  useLabel,
  onUse,
}: Props) => {
  const { t } = useLingui()
  const [preview, setPreview] = useState(false)
  return (
    <motion.article
      animate={{ opacity: 1, y: 0 }}
      aria-label={template.title}
      className='group/card flex h-full flex-col justify-between gap-5 rounded-xl border border-gray-3 bg-surface p-5 shadow-lg shadow-gray-8/25 transition-[box-shadow,border-color] duration-300 ease-out hover:border-gray-5 hover:shadow-2xl hover:shadow-gray-8/40'
      initial={{ opacity: 0, y: 24 }}
      whileHover={{ scale: 1.025, y: -8 }}
      transition={{
        damping: 22,
        delay: index * 0.07,
        stiffness: 260,
        type: 'spring',
      }}
    >
      <div className='flex-1 space-y-4'>
        <div className='flex items-start gap-3'>
          <span className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11 transition-transform duration-300 ease-out group-hover/card:scale-110 group-hover/card:-rotate-6'>
            <Icon className='size-5' name={templateIcon(template.icon)} />
          </span>
          <h3
            className='line-clamp-1 min-w-0 flex-1 self-start pt-2.5 text-15 font-semibold text-gray-13 group-hover/card:line-clamp-none'
            title={template.title}
          >
            {template.title}
          </h3>
          <span className='shrink-0 rounded-full bg-secondary-3 px-3 py-1 text-12 font-medium text-secondary-11'>
            {template.category}
          </span>
        </div>
        <div className='space-y-1.5'>
          <p className='text-13 leading-5 text-gray-11'>
            {template.description}
          </p>
        </div>
        <TemplateSteps module={template.module} strip={template.strip} />
      </div>
      <div className='mt-auto space-y-3'>
        {template.tags.length > 0 || template.badge ? (
          <div className='flex flex-wrap items-center gap-1.5'>
            {template.module === 'workflows' ? (
              <span className='text-12 font-medium text-gray-10'>
                <Trans>Includes</Trans>
              </span>
            ) : null}
            {template.tags.map((tag) => (
              <Badge color='gray' key={tag} label={tag} />
            ))}
            {template.badge ? (
              <Badge color='violet' label={template.badge} />
            ) : null}
          </div>
        ) : null}
        {preview ? (
          <TemplatePreview
            loading={loading}
            template={template}
            useLabel={useLabel}
            onClose={() => setPreview(false)}
            onUse={(tpl) => {
              setPreview(false)
              onUse(tpl)
            }}
          />
        ) : null}
        <div className='flex items-center gap-2'>
          <IconButton
            ariaLabel={t`See what this sets up`}
            color='gray'
            icon='lucide:info'
            size='md'
            tooltip={t`See what this sets up`}
            variant='outline'
            onClick={() => setPreview((v) => !v)}
          />
          <Button
            className='group/use flex-1 justify-center'
            color='primary'
            disabled={disabled}
            icon='lucide:zap'
            iconClass='text-surface'
            label={useLabel}
            labelClass='text-surface'
            loading={loading}
            suffixIcon='lucide:arrow-right'
            suffixIconClass='text-surface transition-transform duration-200 ease-out group-hover/use:translate-x-1.5'
            variant='solid'
            onClick={() => onUse(template)}
          />
        </div>
      </div>
    </motion.article>
  )
}

export default TemplateCard
