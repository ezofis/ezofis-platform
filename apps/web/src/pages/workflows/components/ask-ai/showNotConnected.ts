import { t } from '@lingui/core/macro'
import showToast from '@/components/base/toast/showToast'

/** Ask AI is UI only for now: every action that would change something lands here. */
export default function showNotConnected() {
  showToast({
    message: t`EZOFIS AI isn't connected yet. Nothing was changed.`,
    toastTitle: t`Not connected yet`,
    variant: 'info',
  })
}
