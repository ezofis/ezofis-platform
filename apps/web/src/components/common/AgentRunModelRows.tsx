import { useLingui } from '@lingui/react/macro'
import { readModelUse } from '@/api/v6/agentRunModels'

type Props = {
  /** The run's `model_params`: says which models answered. */
  params: unknown
  /** The model selected when the run started (`model_ref`). */
  selected?: null | string
}

/** The model lines of a run's technical details: the selected model and, when a fallback answered, which one and why. */
const AgentRunModelRows = ({ params, selected }: Props) => {
  const { t } = useLingui()
  const { fellBack, skipped, used } = readModelUse(params)
  if (!selected && !fellBack) return null
  if (!fellBack)
    return (
      <>
        <dt>{t`Model`}</dt>
        <dd className='break-all'>{selected}</dd>
      </>
    )
  return (
    <>
      <dt>{t`Model selected`}</dt>
      <dd className='break-all'>{selected}</dd>
      <dt>{t`Model used`}</dt>
      <dd className='break-all text-orange-10' data-testid='run-models-used'>
        {used.map(({ calls, fallback, model }) => (
          <div key={`${model}-${fallback}`}>
            {fallback
              ? t`${model} (fallback, calls: ${calls})`
              : t`${model} (calls: ${calls})`}
          </div>
        ))}
      </dd>
      {skipped.length > 0 ? (
        <>
          <dt>{t`Why`}</dt>
          <dd className='break-all'>
            {skipped.map(({ error, model }) => (
              <div
                key={`${model}-${error}`}
              >{t`${model} failed: ${error}`}</div>
            ))}
          </dd>
        </>
      ) : null}
    </>
  )
}

AgentRunModelRows.displayName = 'AgentRunModelRows'
export default AgentRunModelRows
