import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { DataTableNestedRows } from '@/api/v6/dataTables'
import type { Option } from '@/types/option'
import { getGroups, getUsers } from '@/api/v6/user'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'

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

export const newStep = (): Step => ({
  after: '',
  sendBy: 'Email',
  unit: 'Hours',
})

/**
 * The SLA Steps of one rule in an SLA table: after this long, notify these
 * people and / or escalate. The saved words (Hours, Yes, Email, User…) are read
 * by the API, so they are not translated.
 */
export default function SlaStepsField({
  dropdownZIndex,
  rows,
  showErrors,
  onChange,
}: {
  /** The lists' layer, when shown in a popup. */
  dropdownZIndex?: number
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

  const headings = [
    t`After`,
    t`Time unit`,
    t`Send by`,
    t`Notify initiator`,
    t`Notify users`,
    t`Notify group`,
    t`Escalate to`,
    t`Escalate who`,
  ]
  const head =
    'sticky top-0 z-20 h-11 border-b border-gray-4 bg-gray-2 px-4 text-left text-13 font-semibold whitespace-nowrap text-gray-12'
  // A global style takes the line under the last row away.
  const cell = 'border-r border-b! border-gray-3 p-2 align-top'
  const addStep = (index: number) =>
    onChange([...rows.slice(0, index), newStep(), ...rows.slice(index)])

  return (
    <div className='flex h-full min-h-0 flex-col gap-3'>
      <div className='isolate min-h-0 flex-1 overflow-auto rounded-xl border border-gray-4 bg-surface shadow-sm'>
        <table className='min-w-full border-separate border-spacing-0'>
          <thead>
            <tr>
              <th className={cn(head, 'left-0 z-30 w-px border-r')} />
              {headings.map((heading) => (
                <th className={cn(head, 'border-r')} key={heading} scope='col'>
                  {heading}
                </th>
              ))}
              <th className={cn(head, 'right-0 z-30 w-px border-l')} />
            </tr>
          </thead>
          <tbody>
            {rows.map((step, index) => {
              const stepNumber = index + 1
              const target = text(step.escalateTo)
              const unreached = showErrors && !reachesSomeone(step)
              const targetError =
                showErrors && targetMissing(step) ? t`Required` : undefined
              return (
                <tr
                  key={index}
                  className={cn(
                    'group/row hover:bg-gray-2',
                    unreached && 'bg-red-2',
                  )}
                  title={
                    unreached
                      ? t`Choose someone to notify, or where to escalate.`
                      : undefined
                  }
                >
                  <td
                    className={cn(
                      cell,
                      'sticky left-0 z-10 bg-surface p-0 align-middle group-hover/row:z-20 group-hover/row:bg-gray-2',
                    )}
                  >
                    <div className='relative flex h-14 w-11 items-center justify-center text-13 text-gray-11'>
                      {stepNumber}
                      <button
                        aria-label={t`Add a step here`}
                        className='absolute -bottom-2.5 left-3 flex size-5 items-center justify-center rounded-full border border-primary-7 bg-surface text-primary-11 opacity-0 shadow-sm transition-opacity group-hover/row:opacity-100 hover:bg-primary-3 focus-visible:opacity-100'
                        title={t`Add a step here`}
                        type='button'
                        onClick={() => addStep(index + 1)}
                      >
                        <Icon className='size-3' name='lucide:plus' />
                      </button>
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-24'>
                      <InputText
                        aria-label={t`After`}
                        placeholder={t`e.g. 4`}
                        type='number'
                        value={text(step.after)}
                        error={
                          showErrors && !isPositive(step.after)
                            ? t`Required`
                            : ''
                        }
                        onChange={(value) => update(index, { after: value })}
                      />
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-32'>
                      <InputSelect
                        aria-label={t`Time unit`}
                        dropdownZIndex={dropdownZIndex}
                        options={unitOptions}
                        value={one(unitOptions, step.unit)}
                        error={
                          showErrors && !text(step.unit)
                            ? t`Required`
                            : undefined
                        }
                        onChange={(option) =>
                          update(index, {
                            unit: option ? String(option.id) : '',
                          })
                        }
                      />
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-44'>
                      <InputSelectMultiple
                        aria-label={t`Send by`}
                        dropdownZIndex={dropdownZIndex}
                        options={sendOptions}
                        value={many(sendOptions, step.sendBy)}
                        onChange={(options) =>
                          update(index, {
                            sendBy: options
                              .map((option) => option.id)
                              .join(','),
                          })
                        }
                      />
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-28'>
                      <InputSelect
                        aria-label={t`Notify initiator`}
                        dropdownZIndex={dropdownZIndex}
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
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-56'>
                      <InputSelectMultiple
                        aria-label={t`Notify users`}
                        dropdownZIndex={dropdownZIndex}
                        loading={usersQuery.isLoading}
                        options={userOptions}
                        placeholder={t`Choose people…`}
                        value={many(userOptions, step.notifyUsers)}
                        searchable
                        onChange={(options) =>
                          update(index, {
                            notifyUsers: options
                              .map((option) => option.id)
                              .join(','),
                          })
                        }
                      />
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-44'>
                      <InputSelect
                        aria-label={t`Notify group`}
                        dropdownZIndex={dropdownZIndex}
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
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-44'>
                      <InputSelect
                        aria-label={t`Escalate to`}
                        dropdownZIndex={dropdownZIndex}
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
                    </div>
                  </td>
                  <td className={cell}>
                    <div className='min-w-44'>
                      {target === 'User' ? (
                        <InputSelect
                          aria-label={t`Escalate user`}
                          dropdownZIndex={dropdownZIndex}
                          error={targetError}
                          loading={usersQuery.isLoading}
                          options={userOptions}
                          placeholder={t`Choose a person…`}
                          value={one(userOptions, step.escalateUser)}
                          searchable
                          onChange={(option) =>
                            update(index, {
                              escalateUser: option ? String(option.id) : '',
                            })
                          }
                        />
                      ) : target === 'Group' ? (
                        <InputSelect
                          aria-label={t`Escalate group`}
                          dropdownZIndex={dropdownZIndex}
                          error={targetError}
                          loading={groupsQuery.isLoading}
                          options={groupOptions}
                          placeholder={t`Choose a group…`}
                          value={one(groupOptions, step.escalateGroup)}
                          searchable
                          onChange={(option) =>
                            update(index, {
                              escalateGroup: option ? String(option.id) : '',
                            })
                          }
                        />
                      ) : target === 'Stage' ? (
                        <InputText
                          aria-label={t`Escalate stage`}
                          error={targetError}
                          placeholder={t`The stage's name in the workflow`}
                          value={text(step.escalateStage)}
                          onChange={(value) =>
                            update(index, { escalateStage: value })
                          }
                        />
                      ) : null}
                    </div>
                  </td>
                  <td
                    className={cn(
                      cell,
                      'sticky right-0 z-10 border-r-0 border-l bg-surface text-center align-middle group-hover/row:bg-gray-2',
                    )}
                  >
                    <IconButton
                      ariaLabel={t`Remove step`}
                      color='red'
                      icon='lucide:trash-2'
                      size='sm'
                      variant='ghost'
                      onClick={() =>
                        onChange(rows.filter((_, i) => i !== index))
                      }
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {showErrors && !rows.length ? (
        <p className='text-12 text-red-11'>{t`Add at least one SLA step.`}</p>
      ) : null}
    </div>
  )
}
