import showToast from '@/components/base/toast/showToast'

/** Copies text and says whether it worked. */
const copyText = async (text: string, done: string, failed: string) => {
  try {
    await navigator.clipboard.writeText(text)
    showToast({ message: done, variant: 'success' })
  } catch {
    showToast({ message: failed, variant: 'error' })
  }
}

export default copyText
