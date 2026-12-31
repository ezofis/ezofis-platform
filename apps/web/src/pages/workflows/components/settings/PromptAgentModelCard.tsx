import { useLingui } from '@lingui/react/macro'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import PanelCard from '../panel-shell/PanelCard'

/** The agents service's model ids; with no model saved a step runs on the fast one. */
const FAST = 'gpt-5.4-nano'
const STRONGER = 'gpt-5.4-mini'

export default function PromptAgentModelCard({
  model,
  onChange,
}: {
  model: string | undefined
  onChange: (model: string | undefined) => void
}) {
  const { t } = useLingui()
  const options = [
    { id: FAST, name: t`Fast` },
    { id: STRONGER, name: t`Stronger` },
    // An older step can come with another model: shown, so it isn't changed without anyone noticing.
    ...(model && model !== FAST && model !== STRONGER
      ? [{ id: model, name: t`Current` }]
      : []),
  ]

  return (
    <PanelCard
      description={t`Fast is enough for most prompts. Stronger is better for long or difficult documents, but slower and more expensive.`}
      title={t`AI model`}
    >
      <InputSegmentedControl
        options={options}
        shape='rounded'
        value={options.find((o) => o.id === (model || FAST)) ?? options[0]}
        onChange={(o) => onChange(o.id === FAST ? undefined : String(o.id))}
      />
    </PanelCard>
  )
}
