import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { DataTableNestedRows } from '@/api/v6/dataTables'
import type { Option } from '@/types/option'
import { getGroups, getUsers } from '@/api/v6/user'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'

type Step = DataTableNestedRows[number]

const text = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).trim()

/** Several values are kept in one cell as "a, b": the SLA reads it that way. */
const list = (value: unknown) =>
  text(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

const TARGET_KEYS: Record<string, string> = {
  Group: 'escalateGroup',
  Stage: 'escalateStage',
  User: 'escalateUser',
}

const isPositive = (value: unknown) => Number(text(value)) > 0

/** Who a step reaches: nobody means the step would do nothing. */
const reachesSomeone = (step: Step) =>
  Boolean(
    text(step.notifyUsers) ||
    text(step.notifyGroup) ||
    text(step.notifyInitiator) === 'Yes' ||
    text(step.escalateTo),
  )

const targetMissing = (step: Step) => {
  const key = TARGET_KEYS[text(step.escalateTo)]
  return Boolean(key) && !text(step[key])
}

/** The first thing that would stop a step from running, or null. */
export const slaStepsProblem = (
  steps: DataTableNestedRows,
): MessageDescriptor | null => {
  if (!steps.length) return msg`Add at least one SLA step.`
  for (const step of steps) {
    if (!isPositive(step.after))
      return msg`Enter a time above zero in every SLA step.`
    if (!text(step.unit)) return msg`Choose a time unit in every SLA step.`
    if (targetMissing(step)) return msg`Choose who each SLA step escalates to.`
    if (!reachesSomeone(step))
      return msg`Each SLA step needs someone to notify or to escalate to.`
  }
  return null
}

const newStep = (): Step => ({ after: '', sendBy: 'Email', unit: 'Hours' })

/**
 * The SLA Steps of one rule in an SLA table: after this long, notify these
 * people and / or escalate. The saved words (Hours, Yes, Email, User…) are read
 * by the API, so they are not translated.
 */
export default function SlaStepsField({
  rows,
  showErrors,
  onChange,
}: {
  rows: DataTableNestedRows
  showErrors: boolean
  onChange: (rows: DataTableNestedRows) => void
}) {
  const { t } = useLingui()
  const usersQuery = useQuery({ queryFn: getUsers, queryKey: ['v6-users'] })
  const groupsQuery = useQuery({ queryFn: getGroups, queryKey: ['v6-groups'] })

  // Saved by email and group name, as SLA forms save them.
  const userOptions: Option[] = useMemo(() => {
    const users = usersQuery.data?.data as
      Array<Record<string, unknown>> | undefined
    return (Array.isArray(users) ? users : []).map((user) => ({
      id: text(user.email) || text(user.id),
      name:
        text(user.displayName) ||
        [text(user.firstName), text(user.lastName)].filter(Boolean).join(' ') ||
        text(user.name) ||
        text(user.email),
      ...(text(user.email) ? { description: text(user.email) } : {}),
    }))
  }, [usersQuery.data])
  const groupOptions: Option[] = useMemo(() => {
    const groups = groupsQuery.data?.data as
      Array<{ name?: string }> | undefined
    return (Array.isArray(groups) ? groups : [])
      .map((group) => text(group.name))
      .filter(Boolean)
      .map((name) => ({ id: name, name }))
  }, [groupsQuery.data])

  const unitOptions: Option[] = [
    { id: 'Minutes', name: t`Minutes` },
    { id: 'Hours', name: t`Hours` },
    { id: 'Days', name: t`Days` },
  ]
  const yesNoOptions: Option[] = [
    { id: 'Yes', name: t`Yes` },
    { id: 'No', name: t`No` },
  ]
  const sendOptions: Option[] = [
    { id: 'Email', name: t`Email` },
    { id: 'SMS', name: t`SMS` },
  ]
  const targetOptions: Option[] = [
    { id: 'User', name: t`User` },
    { id: 'Group', name: t`Group` },
    { id: 'Stage', name: t`Stage` },
  ]

  const one = (options: Option[], value: unknown): Option | null => {
    const id = text(value)
    if (!id) return null
    return options.find((option) => option.id === id) ?? { id, name: id }
  }
  const many = (options: Option[], value: unknown): Option[] =>
    list(value).map(
      (id) => options.find((option) => option.id === id) ?? { id, name: id },
    )

  const update = (index: number, patch: Step) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))

  return (
    <div className='col-span-full flex flex-col gap-3'>
      <div className='flex flex-col gap-0.5'>
        <p className='text-13 font-medium text-gray-12'>
          {t`SLA Steps`}
          <span className='text-red-11'> *</span>
        </p>
        <p className='text-12 text-gray-11'>
          {t`What happens as time passes: after this long, notify people, escalate, or both.`}
        </p>
      </div>

      {rows.map((step, index) => {
        const stepNumber = index + 1
        const target = text(step.escalateTo)
        const unreached = showErrors && !reachesSomeone(step)
        const targetError =
          showErrors && targetMissing(step) ? t`Required` : undefined
        return (
          <div
            className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-4 rounded-xl border border-gray-4 bg-surface p-4 duration-200'
            key={index}
          >
            <div className='flex items-center justify-between'>
              <p className='text-13 font-semibold text-gray-12'>
                {t`Step ${stepNumber}`}
              </p>
              <IconButton
                ariaLabel={t`Remove step`}
                color='red'
                icon='lucide:trash-2'
                size='sm'
                variant='ghost'
                onClick={() => onChange(rows.filter((_, i) => i !== index))}
              />
            </div>
            <div className='grid gap-4 md:grid-cols-2 xl:grid-cols-4'>
              <InputText
                error={showErrors && !isPositive(step.after) ? t`Required` : ''}
                label={t`After`}
                placeholder={t`e.g. 4`}
                type='number'
                value={text(step.after)}
                required
                onChange={(value) => update(index, { after: value })}
              />
              <InputSelect
                error={showErrors && !text(step.unit) ? t`Required` : undefined}
                label={t`Time unit`}
                options={unitOptions}
                value={one(unitOptions, step.unit)}
                required
                onChange={(option) =>
                  update(index, { unit: option ? String(option.id) : '' })
                }
              />
              <InputSelectMultiple
                label={t`Send by`}
                options={sendOptions}
                value={many(sendOptions, step.sendBy)}
                onChange={(options) =>
                  update(index, {
                    sendBy: options.map((option) => option.id).join(','),
                  })
                }
              />
              <InputSelect
                label={t`Notify initiator`}
                options={yesNoOptions}
                placeholder={t`No`}
                value={one(yesNoOptions, step.notifyInitiator)}
                clearable
                onChange={(option) =>
                  update(index, {
                    notifyInitiator: option ? String(option.id) : '',
                  })
                }
              />
              <InputSelectMultiple
                label={t`Notify users`}
                loading={usersQuery.isLoading}
                options={userOptions}
                placeholder={t`Choose people…`}
                value={many(userOptions, step.notifyUsers)}
                searchable
                onChange={(options) =>
                  update(index, {
                    notifyUsers: options.map((option) => option.id).join(','),
                  })
                }
              />
              <InputSelect
                label={t`Notify group`}
                loading={groupsQuery.isLoading}
                options={groupOptions}
                placeholder={t`Choose a group…`}
                value={one(groupOptions, step.notifyGroup)}
                clearable
                searchable
                onChange={(option) =>
                  update(index, {
                    notifyGroup: option ? String(option.id) : '',
                  })
                }
              />
              <InputSelect
                label={t`Escalate to`}
                options={targetOptions}
                placeholder={t`Don't escalate`}
                value={one(targetOptions, target)}
                clearable
                onChange={(option) =>
                  update(index, {
                    escalateGroup: '',
                    escalateStage: '',
                    escalateTo: option ? String(option.id) : '',
                    escalateUser: '',
                  })
                }
              />
              {target === 'User' ? (
                <InputSelect
                  error={targetError}
                  label={t`Escalate user`}
                  loading={usersQuery.isLoading}
                  options={userOptions}
                  placeholder={t`Choose a person…`}
                  value={one(userOptions, step.escalateUser)}
                  required
                  searchable
                  onChange={(option) =>
                    update(index, {
                      escalateUser: option ? String(option.id) : '',
                    })
                  }
                />
              ) : target === 'Group' ? (
                <InputSelect
                  error={targetError}
                  label={t`Escalate group`}
                  loading={groupsQuery.isLoading}
                  options={groupOptions}
                  placeholder={t`Choose a group…`}
                  value={one(groupOptions, step.escalateGroup)}
                  required
                  searchable
                  onChange={(option) =>
                    update(index, {
                      escalateGroup: option ? String(option.id) : '',
                    })
                  }
                />
              ) : target === 'Stage' ? (
                <InputText
                  error={targetError}
                  label={t`Escalate stage`}
                  placeholder={t`The stage's name in the workflow`}
                  value={text(step.escalateStage)}
                  required
                  onChange={(value) => update(index, { escalateStage: value })}
                />
              ) : null}
            </div>
            {unreached ? (
              <p className='text-12 text-red-11'>
                {t`Choose someone to notify, or where to escalate.`}
              </p>
            ) : null}
          </div>
        )
      })}

      {showErrors && !rows.length ? (
        <p className='text-12 text-red-11'>{t`Add at least one SLA step.`}</p>
      ) : null}
      <div>
        <Button
          color='gray'
          icon='lucide:plus'
          label={t`Add step`}
          size='sm'
          variant='outline'
          onClick={() => onChange([...rows, newStep()])}
        />
      </div>
    </div>
  )
}
