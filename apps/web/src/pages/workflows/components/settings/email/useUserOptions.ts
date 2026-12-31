import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import type { Option } from '@/types/option'
import { getUsers } from '@/api/v6/user'

interface UserRecord {
  email?: string
  id?: number | string
  loginName?: string
  name?: string
  value?: string
}

/** The organization's users as picker options, and the names for a saved list of them. */
export default function useUserOptions() {
  const { t } = useLingui()
  const { data: response } = useQuery({
    queryFn: getUsers,
    queryKey: ['v6-users'],
  })
  const users = Array.isArray(response?.data)
    ? (response.data as UserRecord[])
    : []
  const options = users.map((user) => {
    const name = String(
      user.value || user.name || user.loginName || user.email || '',
    )
    // As on a Human task: the email under the name tells two people with one name apart.
    const email = String(user.email || user.loginName || '')
    return {
      id: String(user.id || user.value),
      name,
      ...(email.includes('@') && email !== name ? { detail: email } : {}),
    }
  })
  // A saved list may hold ids only: show each person's name.
  const namesFor = (saved: (Option | string)[] = []): Option[] =>
    saved.map((entry) => {
      const id = String(typeof entry === 'object' ? entry.id : entry)
      return (
        options.find((o) => String(o.id) === id) ?? {
          id,
          name: t`Unknown user`,
        }
      )
    })
  return { namesFor, options }
}
