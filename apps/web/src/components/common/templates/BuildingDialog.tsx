import { useLingui } from '@lingui/react/macro'
import { motion } from 'framer-motion'
import { useEffect, useState } from 'react'
import type {
  BuildStep,
  SystemTemplate,
  TemplateModule,
} from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

interface Props {
  /** The copy is made: show the result and offer where to go. */
  done: boolean
  name: string
  /** The real steps, reported while the copy is made. */
  steps: BuildStep[]
  template: SystemTemplate
  /** Back to the module's own "My ..." list. */
  onGoMine: () => void
  /** Close the window; the copy goes on being made. */
  onHide: () => void
  /** Open the new copy in its builder. */
  onOpen: () => void
}

/** "Building …": the real steps of making the copy, each ticking off when it finishes. */
const BuildingDialog = ({
  done,
  name,
  steps,
  template,
  onGoMine,
  onHide,
  onOpen,
}: Props) => {
  const { t } = useLingui()
  const typeName: Record<TemplateModule, string> = {
    agents: t`agent`,
    folders: t`folder`,
    forms: t`form`,
    tables: t`table`,
    workflows: t`workflow`,
  }
  const labelOf = (x: BuildStep) => {
    const what = x.name
    const kind = typeName[template.module]
    if (x.kind === 'agent-copy') return t`Copying the agent “${what}”`
    if (x.kind === 'agent-publish') return t`Publishing the agent “${what}”`
    if (template.module === 'workflows')
      return t`Creating the workflow “${what}” with its start form and folder`
    return t`Creating the ${kind} “${what}”`
  }

  // A step that is running counts up, so a long one (publishing an agent can take a while) never looks stuck.
  const [now, setNow] = useState(Date.now())
  const [startedAt, setStartedAt] = useState<Record<string, number>>({})
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    setStartedAt((prev) => {
      const next = { ...prev }
      for (const x of steps)
        if (x.state === 'run' && next[x.id] === undefined)
          next[x.id] = Date.now()
      return next
    })
  }, [steps])
  const total = steps.reduce((sum, x) => sum + (x.seconds ?? 0), 0)
  const totalText = total.toFixed(1)
  const count = steps.length
  const finished = steps.filter(
    (x) => x.state === 'done' || x.state === 'skipped',
  )
  const allDone = done && finished.length === steps.length
  const currentIndex = steps.findIndex((x) => x.state === 'run')
  const position = currentIndex + 1

  const percent = Math.round((finished.length / steps.length) * 100)
  const goLabel: Record<TemplateModule, string> = {
    agents: t`Go to My Agents`,
    folders: t`Go to My Folders`,
    forms: t`Go to My Forms`,
    tables: t`Go to My Tables`,
    workflows: t`Go to My Workflows`,
  }
  const readyLabel: Record<TemplateModule, string> = {
    agents: t`Your agent is ready`,
    folders: t`Your folder is ready`,
    forms: t`Your form is ready`,
    tables: t`Your table is ready`,
    workflows: t`Your workflow is ready`,
  }

  return (
    <Modal closeOnInteractOutside={false} width={520} opened onClose={onHide}>
      <div className='flex flex-col'>
        <div className='flex items-center gap-3 px-6 pt-6'>
          <span
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl',
              allDone
                ? 'bg-green-3 text-green-9'
                : 'bg-primary-3 text-primary-11',
            )}
          >
            {allDone ? (
              <Icon className='size-6' name='lucide:check' />
            ) : (
              <motion.span
                animate={{ rotate: 360, scale: [1, 0.8, 1] }}
                className='flex'
                transition={{ duration: 2.4, ease: 'linear', repeat: Infinity }}
              >
                <Icon className='size-5' name='lucide:sparkles' />
              </motion.span>
            )}
          </span>
          <div className='min-w-0'>
            <h3 className='truncate text-16 font-semibold text-gray-13'>
              {t`Building`} “{name}”
            </h3>
            <p className='text-13 text-gray-10'>
              {allDone
                ? count === 1
                  ? t`1 step done in ${totalText}s`
                  : t`${count} steps done in ${totalText}s`
                : currentIndex < 0
                  ? t`Reading the template…`
                  : t`Step ${position} of ${count}`}
            </p>
          </div>
        </div>

        <div className='mx-6 mt-4 h-1 overflow-hidden rounded-full bg-gray-3'>
          <div
            className='h-full rounded-full bg-primary-9 transition-[width] duration-500 ease-out'
            style={{ width: `${percent}%` }}
          />
        </div>

        <ol className='max-h-[50vh] overflow-y-auto px-6 py-4'>
          {steps.map((step) => {
            const label = labelOf(step)
            const state = step.state === 'skipped' ? 'done' : step.state
            const seconds =
              step.seconds ??
              (step.state === 'run' && startedAt[step.id]
                ? Math.max(0, (now - startedAt[step.id]) / 1000)
                : undefined)
            const note = step.note
            return (
              <li
                key={step.id}
                className={cn(
                  'grid grid-cols-[22px_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2',
                  state === 'todo' ? 'text-gray-9' : 'text-gray-13',
                )}
              >
                <span className='mt-0.5 flex size-5 items-center justify-center'>
                  {state === 'done' ? (
                    <motion.span
                      animate={{ scale: 1 }}
                      className='flex size-5 items-center justify-center rounded-full bg-green-9 text-surface'
                      initial={{ scale: 0.4 }}
                      transition={{
                        damping: 14,
                        stiffness: 420,
                        type: 'spring',
                      }}
                    >
                      <Icon className='size-3 stroke-[3]' name='lucide:check' />
                    </motion.span>
                  ) : state === 'run' ? (
                    <motion.span
                      animate={{ rotate: 360 }}
                      className='size-5 rounded-full border-2 border-primary-3 border-t-primary-9'
                      transition={{
                        duration: 0.8,
                        ease: 'linear',
                        repeat: Infinity,
                      }}
                    />
                  ) : (
                    <span className='size-5 rounded-full border-2 border-gray-4' />
                  )}
                </span>
                {state === 'run' ? (
                  <motion.span
                    animate={{ backgroundPosition: ['100% 0', '-100% 0'] }}
                    className='bg-gradient-to-r from-gray-13 via-primary-9 to-gray-13 bg-[length:200%_100%] bg-clip-text text-14 font-semibold text-transparent'
                    transition={{
                      duration: 1.4,
                      ease: 'linear',
                      repeat: Infinity,
                    }}
                  >
                    {label}
                  </motion.span>
                ) : (
                  <span className='text-14 font-semibold'>{label}</span>
                )}
                <span className='font-mono text-12 text-gray-10'>
                  {seconds === undefined ? '' : `${seconds.toFixed(1)}s`}
                </span>
                {note ? (
                  <p className='text-warning-11 col-span-2 col-start-2 text-12'>
                    {t`Left as a draft: ${note}`}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ol>

        {allDone ? (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            className='px-6 pb-4 text-center'
            initial={{ opacity: 0, y: 8 }}
          >
            <p className='text-16 font-semibold text-gray-13'>
              {readyLabel[template.module]}
            </p>
            <p className='text-13 text-gray-10'>
              {steps.some((x) => x.note)
                ? t`Check the notes above before you use it.`
                : t`It is ready to use. Your copy is yours to change.`}
            </p>
          </motion.div>
        ) : null}

        <div className='flex justify-end gap-3 border-t border-gray-3 px-6 py-4'>
          {allDone ? (
            <>
              <Button
                color='gray'
                label={goLabel[template.module]}
                variant='outline'
                onClick={onGoMine}
              />
              <Button
                color='primary'
                icon='lucide:play'
                iconClass='text-surface'
                label={t`Open it`}
                labelClass='text-surface'
                variant='solid'
                onClick={onOpen}
              />
            </>
          ) : (
            <Button
              color='gray'
              label={t`Continue in background`}
              variant='outline'
              onClick={onHide}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

export default BuildingDialog
