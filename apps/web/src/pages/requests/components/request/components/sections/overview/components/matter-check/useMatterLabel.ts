import { useLingui } from '@lingui/react/macro'

/** The words for a matter result; another status is returned as it is. */
export default function useMatterLabel() {
  const { t } = useLingui()
  const labels: Record<string, string> = {
    INACTIVE: t`Closed or inactive`,
    MATCHED: t`Matter found`,
    MISSING: t`No matter on invoice`,
    NOT_CHECKED: t`Check by hand`,
    NOT_IN_MASTER: t`Not in matter list`,
    NOT_PRESENT: t`No matter on invoice`,
  }
  return (status?: null | string) => labels[status ?? ''] ?? status ?? ''
}
