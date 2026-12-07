import Tooltip from '@/components/base/Tooltip'

/** The design's small "?" next to a card title: hover or focus shows the help text. */
export default function HelpHint({
  label,
  text,
}: {
  label: string
  text: string
}) {
  return (
    <Tooltip
      color='primary'
      content={text}
      contentClassName='rounded-lg border border-primary-4 !bg-wf-selected px-3 py-2 text-12 font-medium leading-snug !text-wf-ink shadow-md'
      position='bottom-start'
      width={270}
    >
      <span
        aria-label={label}
        className='inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full border border-wf-input text-[10px] font-semibold text-wf-muted transition-colors outline-none hover:border-wf-brand hover:bg-wf-selected hover:text-wf-brand focus-visible:border-wf-brand focus-visible:text-wf-brand'
        role='img'
        tabIndex={0}
      >
        ?
      </span>
    </Tooltip>
  )
}
