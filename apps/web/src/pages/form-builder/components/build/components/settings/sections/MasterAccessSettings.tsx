import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { Option } from '@/types/option'
import { getUsers } from '@/api/v6/user'
import Icon from '@/components/base/icon/Icon'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import { mapUsersToOptions } from '@/pages/settings/helpers/userGroupMappers'

type AccessList = {
  description: string
  icon: string
  key: 'entryUser' | 'superUser' | 'viewUser'
  label: string
  placeholder: string
  /** Icon colours of the role. */
  tone: string
}

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Master forms only: who can edit the form (Co-ordinators), add entries (Data entry users)
 * or only view entries (View-only users). The creator always has full access.
 * Stored as user ids in settings.general.superUser / entryUser / viewUser.
 */
const MasterAccessSettings = () => {
  const { t } = useLingui()
  const {
    entryUser,
    superUser,
    viewUser,
    setEntryUser,
    setSuperUser,
    setViewUser,
  } = useFormStore()

  const { data: userOptions = [], isLoading } = useQuery({
    queryKey: ['form-builder', 'master-access-users'],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const res = await getUsers()
      if (res.error) throw new Error(res.error)
      return mapUsersToOptions(res.data)
    },
  })

  const lists: AccessList[] = [
    {
      description: t`Can change the form, add entries and see all entries`,
      icon: 'lucide:user-cog',
      key: 'superUser',
      label: t`Co-ordinators`,
      placeholder: t`Choose co-ordinators`,
      tone: 'bg-primary-3 text-primary-11',
    },
    {
      description: t`Can add entries and see them, but can't change the form`,
      icon: 'lucide:file-pen-line',
      key: 'entryUser',
      label: t`Data entry users`,
      placeholder: t`Choose who can add entries`,
      tone: 'bg-blue-3 text-blue-11',
    },
    {
      description: t`Can only see entries, can't add or change anything`,
      icon: 'lucide:eye',
      key: 'viewUser',
      label: t`View-only users`,
      placeholder: t`Choose who can only view`,
      tone: 'bg-green-3 text-green-11',
    },
  ]

  const values: Record<AccessList['key'], string[]> = {
    entryUser: entryUser || [],
    superUser: superUser || [],
    viewUser: viewUser || [],
  }
  const setters: Record<AccessList['key'], (users: string[]) => void> = {
    entryUser: setEntryUser,
    superUser: setSuperUser,
    viewUser: setViewUser,
  }

  const optionById = useMemo(() => {
    const map = new Map<string, Option>()
    userOptions.forEach((option) => map.set(option.id.toLowerCase(), option))
    return map
  }, [userOptions])

  // Keep ids we can't resolve (e.g. a removed user) so saving doesn't drop them silently.
  const toOptions = (ids: string[]): Option[] =>
    ids.map(
      (id) =>
        optionById.get(String(id).toLowerCase()) ?? {
          id: String(id),
          name: isLoading ? t`Loading...` : t`Unknown user`,
        },
    )

  // A user belongs to one list at a time, so hide users already picked in another list.
  const optionsFor = (key: AccessList['key']) => {
    const takenElsewhere = (Object.keys(values) as AccessList['key'][])
      .filter((other) => other !== key)
      .flatMap((other) => values[other])
    return userOptions.filter(
      (option) => !takenElsewhere.some((id) => sameId(String(id), option.id)),
    )
  }

  return (
    <section
      aria-labelledby='master-access-title'
      className='animate-in fade-in duration-300'
    >
      <div className='flex items-center gap-2 text-13 font-medium text-gray-11'>
        <Icon height={15} name='lucide:shield-check' width={15} />
        <span id='master-access-title'>{t`Access`}</span>
      </div>
      <p className='mt-1 text-11 leading-relaxed text-gray-10'>
        {t`You always have full access to forms you create. Each person can be in one list only.`}
      </p>
      <div className='mt-2 flex flex-col divide-y divide-gray-3'>
        {lists.map((list) => {
          const count = values[list.key].length
          return (
            <div
              aria-label={list.label}
              className='flex flex-col gap-2 py-3'
              key={list.key}
              role='group'
            >
              <div className='flex items-start gap-2.5'>
                <span
                  className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${list.tone}`}
                >
                  <Icon height={14} name={list.icon} width={14} />
                </span>
                <div className='min-w-0 flex-1'>
                  <p className='flex items-center gap-1.5 text-12 font-semibold text-gray-12'>
                    {list.label}
                    {count > 0 ? (
                      <span className='rounded-full bg-gray-3 px-1.5 text-[10px] font-semibold text-gray-11'>
                        {count}
                      </span>
                    ) : null}
                  </p>
                  <p className='text-11 leading-snug text-gray-10'>
                    {list.description}
                  </p>
                </div>
              </div>
              <InputSelectMultiple
                loading={isLoading}
                options={optionsFor(list.key)}
                placeholder={list.placeholder}
                value={toOptions(values[list.key])}
                clearable
                searchable
                onChange={(selected) =>
                  setters[list.key](
                    (selected || []).map((option) => String(option.id)),
                  )
                }
              />
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default MasterAccessSettings
