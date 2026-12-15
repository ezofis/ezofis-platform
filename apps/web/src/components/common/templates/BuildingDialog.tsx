import { useLingui } from '@lingui/react/macro'
import { motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import type { SystemTemplate, TemplateModule } from '@/api/v6/templates'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'
import { useTemplatePlan } from './useTemplatePlan'

interface Props {
  /** The copy is made: finish the steps, then offer where to go. */
  done: boolean
  name: string
  template: SystemTemplate
  onCancel: () => void
  /** Back to the module's own "My ..." list. */
  onGoMine: () => void
  /** Open the new copy in its builder. */
  onOpen: () => void
}

/** "Building …": the steps tick off while the copy is made, then everything completes. */
const BuildingDialog = ({
  done,
  name,
  template,
  onCancel,
  onGoMine,
  onOpen,
}: Props) => {
  const { t } = useLingui()
  const { steps: flow, settings } = useTemplatePlan(template)
  const labels: Record<TemplateModule, string[]> = {
    agents: [
      t`Creating the agent`,
      t`Adding extraction fields`,
      t`Setting guardrails`,
      t`Adding test cases`,
      t`Saving as draft`,
    ],
    folders: [
      t`Creating the folder hierarchy`,
      t`Configuring auto-indexing`,
      t`Applying retention rules`,
      t`Setting permissions`,
      t`Publishing`,
    ],
    forms: [
      t`Creating the form`,
      t`Adding the fields`,
      t`Applying validation rules`,
      t`Linking the submissions table`,
      t`Saving as draft`,
    ],
    tables: [
      t`Creating the table`,
      t`Adding the columns`,
      t`Setting the key column`,
      t`Adding starter rows`,
      t`Publishing`,
    ],
    workflows: [
      t`Creating the workflow`,
      t`Adding the steps`,
      t`Linking agents and tables`,
      t`Setting up approvals`,
      t`Saving as draft`,
    ],
  }
  const steps = labels[template.module]

  // What each step did: the folder's paths first, then the template's settings spread over the steps.
  const details = (i: number): string[] => {
    const own =
      template.module === 'folders' && i === 0
        ? [name, ...flow].map(
            (_, k, arr) => '/' + [name, ...arr.slice(1, k + 1)].join('/'),
          )
        : []
    const lines = [
      ...own,
      ...settings
        .filter((_, k) => k % steps.length === i)
        .map(([x, y]) => `${x}: ${y}`),
    ]
    return lines.length > 0 ? lines : [t`Saved`]
  }

  // Same rhythm as the templates hub: a step runs, its lines appear one by one, then it ticks green.
  const [current, setCurrent] = useState(-1)
  const [shown, setShown] = useState<number[]>(() => steps.map(() => 0))
  const [times, setTimes] = useState<number[]>([])
  const [open, setOpen] = useState<number[]>([])
  const [total, setTotal] = useState<null | number>(null)
  const doneRef = useRef(done)
  doneRef.current = done
  const started = useRef(Date.now())
  const allDone = total !== null

  useEffect(() => {
    let alive = true
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    const run = async () => {
      await sleep(700)
      for (let i = 0; i < steps.length && alive; i++) {
        const t0 = Date.now()
        setCurrent(i)
        const lines = details(i)
        for (let k = 1; k <= lines.length && alive; k++) {
          await sleep(380 + Math.random() * 320)
          if (alive) setShown((p) => p.map((v, j) => (j === i ? k : v)))
        }
        await sleep(450)
        // The last step waits for the real result.
        while (i === steps.length - 1 && !doneRef.current && alive) {
          await new Promise((r) => setTimeout(r, 150))
        }
        if (!alive) return
        setTimes((p) => [...p, (Date.now() - t0) / 1000])
        setCurrent(i + 1)
      }
      if (alive) setTotal((Date.now() - started.current) / 1000)
    }
    void run()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const percent = Math.round((times.length / steps.length) * 100)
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
    <Modal closeOnInteractOutside={false} width={520} opened onClose={onCancel}>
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
                ? `${steps.length} ${t`steps done in`} ${total.toFixed(1)}s · ${t`tap a step to see its details`}`
                : current < 0
                  ? t`Reading the template…`
                  : `${t`Step`} ${Math.min(current + 1, steps.length)} / ${steps.length} · ${steps[Math.min(current, steps.length - 1)]}…`}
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
          {steps.map((label, i) => {
            const state =
              i < times.length ? 'done' : i === current ? 'run' : 'todo'
            const lines = details(i).slice(0, shown[i])
            const showLines =
              (state === 'run' && lines.length > 0) ||
              (state === 'done' && open.includes(i))
            return (
              <li
                key={label}
                className={cn(
                  'grid grid-cols-[22px_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2',
                  state === 'todo' ? 'text-gray-9' : 'text-gray-13',
                  state === 'done' && 'cursor-pointer',
                )}
                onClick={() =>
                  state === 'done' &&
                  setOpen((o) =>
                    o.includes(i) ? o.filter((x) => x !== i) : [...o, i],
                  )
                }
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
                  {state === 'done' ? `${times[i].toFixed(1)}s` : ''}
                </span>
                {showLines ? (
                  <ul className='col-span-2 col-start-2 mt-1 space-y-0.5 border-l-2 border-gray-3 pl-2.5 font-mono text-12 text-gray-10'>
                    {lines.map((d) => (
                      <motion.li
                        animate={{ opacity: 1 }}
                        className='truncate'
                        initial={{ opacity: 0 }}
                        key={d}
                        title={d}
                      >
                        › {d}
                      </motion.li>
                    ))}
                  </ul>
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
              {t`It is ready to use. Your copy is saved as a draft you can change.`}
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
              label={t`Cancel`}
              variant='outline'
              onClick={onCancel}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

export default BuildingDialog
