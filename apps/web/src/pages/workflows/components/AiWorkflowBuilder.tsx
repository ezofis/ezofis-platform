import { useLingui } from '@lingui/react/macro'
import { Textarea } from '@mantine/core'
import { motion } from 'motion/react'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import InfoCard from '@/components/base/InfoCard'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import AiDisclaimer from '@/components/common/AiDisclaimer'
import { WORKFLOW_AI_BUILDER_GUIDE } from '@/constants/pageGuides'
import {
  generateWorkflowConfigViaQwen,
  shortenDescription,
  shortenWorkflowName,
} from '@/services/ai/workflowConfig'

interface AiWorkflowBuilderProps {
  onApply: (payload: any, promptName: string) => void
  /** Opens the guided Accounts Payable setup (email, ERP, storage), the same one onboarding starts. */
  onApSetup?: () => void
  onBack: () => void
  onManualCreate?: () => void
}

const SAMPLE_PROMPTS = [
  {
    label: 'Accounts Receivable',
    prompt:
      'An accounts receivable workflow to track customer invoicing, payment collection, credit checks, and revenue posting.',
  },
  {
    label: 'Order to Pay',
    prompt:
      'An order to pay workflow for sales order intake, fulfillment, billing, and payment processing.',
  },
  {
    label: 'Purchase Requisition',
    prompt:
      'A purchase requisition workflow to request items, obtain manager approval, generate POs, and verify delivery.',
  },
  {
    label: 'Employee Onboarding',
    prompt:
      'An employee onboarding workflow for HR document verification, IT account setup, equipment allocation, and manager welcome.',
  },
  {
    label: 'Leave Request',
    prompt:
      'A leave request workflow for employees to submit time-off, manager approval, HR balance updates, and coverage sign-off.',
  },
]

export default function AiWorkflowBuilder({
  onApply,
  onApSetup,
  onBack,
  onManualCreate,
}: AiWorkflowBuilderProps) {
  const { i18n, t } = useLingui()

  const [prompt, setPrompt] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)

  const handleManual = () => {
    if (onManualCreate) {
      onManualCreate()
    } else {
      onApply(null, '')
    }
  }

  const handleGenerate = async () => {
    const text = prompt.trim()
    if (!text) {
      showToast({
        message: t`Please describe the workflow you want to create.`,
        variant: 'info',
      })
      return
    }

    setIsGenerating(true)

    try {
      const shortName = shortenWorkflowName(text)
      const shortDesc = shortenDescription(text)
      const workflowPayload = await generateWorkflowConfigViaQwen({
        description: shortDesc,
        name: shortName,
        prompt: text,
      })

      const finalName = shortenWorkflowName(workflowPayload.name || shortName)
      onApply(workflowPayload, finalName)
    } catch (error) {
      console.error('Workflow generation error:', error)
      showToast({
        message: t`Something went wrong. Please try again.`,
        variant: 'error',
      })
    } finally {
      setIsGenerating(false)
    }
  }

  const infoCard = (
    <InfoCard
      description={i18n._(WORKFLOW_AI_BUILDER_GUIDE.description)}
      showVideo
      title={i18n._(WORKFLOW_AI_BUILDER_GUIDE.title)}
    />
  )

  const apSetupCard = (
    <div className='flex w-full flex-col items-start gap-3 rounded-2xl border border-gray-4 bg-surface-primary p-4 shadow-xs transition-colors hover:border-primary-9/50 sm:flex-row sm:items-center'>
      <div className='flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-2 text-primary-10'>
        <Icon className='size-5' name='lucide:receipt-text' />
      </div>
      <div className='min-w-0 flex-1 text-left'>
        <p className='text-sm font-semibold text-gray-12'>
          {t`Accounts Payable automation`}
        </p>
        <p className='mt-0.5 text-xs text-gray-10'>
          {t`Guided setup: connect email, ERP and storage, and the AP agent processes your invoices.`}
        </p>
      </div>
      <Button
        label={t`Get started`}
        size='sm'
        suffixIcon='lucide:arrow-right'
        onClick={onApSetup}
      />
    </div>
  )

  return (
    <motion.div
      animate={{ opacity: 1, scale: 1, y: 0 }}
      className='flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-primary text-gray-12'
      initial={{ opacity: 0, scale: 0.98, y: 12 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className='flex shrink-0 items-center justify-between border-b border-gray-4 bg-surface-primary px-6 py-3.5 shadow-xs'>
        <div className='flex items-center gap-3'>
          <IconButton
            ariaLabel={t`Back`}
            color='gray'
            icon='lucide:arrow-left'
            size='sm'
            variant='ghost'
            onClick={onBack}
          />
          <h2 className='text-sm font-semibold text-gray-12'>{t`New Workflow`}</h2>
        </div>
        <Button
          color='gray'
          icon='lucide:pencil'
          label={t`Build Manually`}
          size='sm'
          variant='subtle'
          onClick={handleManual}
        />
      </div>

      <div className='flex flex-1 flex-col items-center justify-start gap-6 overflow-y-auto p-6 pt-6 sm:pt-8 md:pt-10'>
        {/* Until AP is set up, its guided setup comes first; the general tips move below. */}
        <div className='w-full max-w-3xl'>
          {onApSetup ? apSetupCard : infoCard}
        </div>
        <div className='flex flex-col items-center gap-3 text-center'>
          <div className='flex h-12 w-12 items-center justify-center rounded-2xl bg-purple-2 text-purple-11'>
            <AiBrandIcon className='size-6' variant='outline-purple' />
          </div>
          <h1 className='text-xl font-semibold text-gray-12 md:text-2xl'>
            {t`What workflow shall we create?`}
          </h1>
        </div>

        <div className='flex w-full max-w-2xl flex-col gap-3'>
          <div className='w-full rounded-3xl border border-gray-4 bg-surface-primary p-4 shadow-xs transition-colors focus-within:border-primary-9'>
            <Textarea
              disabled={isGenerating}
              maxRows={6}
              minRows={2}
              placeholder={t`Describe the workflow you want to create...`}
              value={prompt}
              autosize
              classNames={{
                input:
                  'border-none bg-transparent p-0 text-sm text-gray-12 placeholder:text-gray-8 focus:outline-none md:text-base',
              }}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleGenerate()
                }
              }}
            />

            <div className='mt-3 flex items-center justify-end gap-3'>
              <IconButton
                ariaLabel={t`Send`}
                color='primary'
                disabled={!prompt.trim() || isGenerating}
                icon='lucide:arrow-up'
                loading={isGenerating}
                size='md'
                variant='solid'
                onClick={handleGenerate}
              />
            </div>
          </div>

          <AiDisclaimer className='px-1' />

          <div className='flex w-full flex-wrap items-center justify-center gap-2'>
            {SAMPLE_PROMPTS.map((sample) => {
              const isSelected = prompt === sample.prompt
              return (
                <button
                  key={sample.label}
                  type='button'
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium transition-all ${
                    isSelected
                      ? 'border-primary-9 bg-primary-2 text-primary-11 shadow-xs ring-2 ring-primary-5/20'
                      : 'border-gray-4 bg-surface-primary text-gray-11 hover:border-primary-9/50 hover:text-primary-10'
                  }`}
                  onClick={() => setPrompt(sample.prompt)}
                >
                  {sample.label}
                </button>
              )
            })}
          </div>

          <div className='mt-2 flex items-center justify-center gap-2 text-xs text-gray-9'>
            <span>{t`Or prefer to build from scratch?`}</span>
            <button
              className='inline-flex items-center gap-1 font-semibold text-primary-9 hover:underline'
              type='button'
              onClick={handleManual}
            >
              <Icon className='size-3.5' name='lucide:pencil' />
              <span>{t`Build Manually`}</span>
            </button>
          </div>
        </div>

        {onApSetup && <div className='w-full max-w-3xl'>{infoCard}</div>}
      </div>
    </motion.div>
  )
}
