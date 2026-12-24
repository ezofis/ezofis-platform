import type { TemplateModule } from '@/api/v6/templates'
import Icon from '@/components/base/icon/Icon'

/** "A → B / C · D" as a list of step names. */
export const splitSteps = (strip?: null | string) =>
  (strip ?? '')
    .split(/\s*(?:→|·|\/(?=\s))\s*/)
    .map((x) => x.trim())
    .filter(Boolean)

const chip =
  'min-w-0 max-w-full truncate rounded-full bg-primary-3 px-3 py-1 text-12 font-medium text-primary-11'

/**
 * The flow, folder structure or columns of a template, shaped by what it means:
 * workflows are a sequence (plain chips, no arrows), folders a path, tables a set of columns.
 */
const TemplateSteps = ({
  module,
  strip,
}: {
  module: TemplateModule
  strip?: null | string
}) => {
  const steps = splitSteps(strip)
  if (steps.length === 0) return null

  if (module === 'workflows') {
    return (
      <ol className='flex flex-wrap items-center gap-x-1 gap-y-1.5'>
        {steps.map((step, i) => (
          <li className='flex min-w-0 items-center gap-1' key={`${step}-${i}`}>
            <span className={chip} title={step}>
              {step}
            </span>
          </li>
        ))}
      </ol>
    )
  }

  if (module === 'folders') {
    return (
      <ol className='flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-lg bg-gray-2 px-3 py-2 text-12 text-gray-11'>
        <Icon
          className='size-4 shrink-0 text-primary-10'
          name='lucide:folder-open'
          aria-hidden
        />
        {steps.map((step, i) => (
          <li
            className='flex min-w-0 items-center gap-1.5'
            key={`${step}-${i}`}
          >
            <span
              title={step}
              className={
                i === steps.length - 1 ? 'font-semibold text-gray-13' : ''
              }
            >
              {step}
            </span>
            {i < steps.length - 1 ? (
              <Icon
                className='size-3.5 shrink-0 text-gray-8'
                name='lucide:chevron-right'
                aria-hidden
              />
            ) : null}
          </li>
        ))}
      </ol>
    )
  }

  return (
    <ul className='flex flex-wrap gap-1.5'>
      {steps.map((step, i) => (
        <li className={chip} key={`${step}-${i}`} title={step}>
          {step}
        </li>
      ))}
    </ul>
  )
}

export default TemplateSteps
