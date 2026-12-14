import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'

type Props = {
  /** Number of filters in use, so a closed list still shows it is filtering. */
  count: number
  open: boolean
  onToggle: () => void
}

/** Phone only: shows or hides the filter chips of a filter bar. */
export default function PhoneFiltersToggle({ count, open, onToggle }: Props) {
  const { t } = useLingui()

  return (
    <Button
      className='shrink-0 md:hidden'
      color={open || count > 0 ? 'primary' : 'gray'}
      icon='tabler:filter'
      label={count > 0 ? `${t`Filters`} (${count})` : t`Filters`}
      size='sm'
      variant='outline'
      onClick={onToggle}
    />
  )
}
