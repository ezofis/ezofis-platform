import { useLingui } from '@lingui/react/macro'

/** A setting read back as one sentence, under the controls it describes. */
export default function PlainWords({ children }: { children: string }) {
  const { t } = useLingui()
  return (
    <p className='animate-in fade-in flex gap-2 rounded-lg bg-surface-muted px-3 py-2.5 text-12 leading-normal text-gray-11 duration-200'>
      <span className='shrink-0 font-semibold'>{t`In plain words:`}</span>
      <span>{children}</span>
    </p>
  )
}
