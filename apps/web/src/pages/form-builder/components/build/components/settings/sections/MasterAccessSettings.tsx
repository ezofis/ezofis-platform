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
}

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Master forms only: who can edit the form (Coordinators), add entries (Editable Users)
 * or only view entries (View Only). The creator always has full access.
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
      description: t`Edit the form, add and view entries`,
      icon: 'lucide:user-cog',
      key: 'superUser',
      label: t`Co-ordinators`,
      placeholder: t`Add co-ordinators`,
    },
    {
      description: t`Add and view entries, can't edit the form`,
      icon: 'lucide:user-pen',
      key: 'entryUser',
      label: t`Editors`,
      placeholder: t`Add editors`,
    },
    {
      description: t`View entries only`,
      icon: 'lucide:eye',
      key: 'viewUser',
      label: t`Viewers`,
      placeholder: t`Add viewers`,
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
    <div className='animate-in fade-in space-y-2.5 duration-300'>
      <div className='flex items-center gap-2 text-13 font-medium text-gray-11'>
        <Icon height={15} name='lucide:shield-check' width={15} />
        {t`Access`}
      </div>
      <div className='flex flex-col gap-2'>
        {lists.map((list) => {
          const count = values[list.key].length
          return (
            <div
              className='flex flex-col gap-2.5 rounded-xl border border-gray-4 p-2.5 transition-all duration-200 hover:border-gray-6 hover:bg-surface-hover/40'
              key={list.key}
            >
              <div className='flex items-center gap-3'>
                <div className='flex size-8 shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-surface text-gray-9'>
                  <Icon height={16} name={list.icon} width={16} />
                </div>
                <div className='min-w-0 flex-1'>
                  <div className='text-12 font-semibold text-gray-12'>
                    {list.label}
                  </div>
                  <div className='truncate text-[10px] text-gray-10'>
                    {list.description}
                  </div>
                </div>
                {count > 0 && (
                  <span className='shrink-0 rounded-full bg-primary-3 px-2 py-0.5 text-[10px] font-semibold text-primary-11'>
                    {count}
                  </span>
                )}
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
    </div>
  )
}

export default MasterAccessSettings
