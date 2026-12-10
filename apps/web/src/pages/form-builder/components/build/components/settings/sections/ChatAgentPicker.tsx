import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import InputSelect from '@/components/base/inputs/InputSelect'
import { useFormStore } from '@/pages/form-builder/store/formStore'

/** Which published chat agent fills a Conversational form. */
export default function ChatAgentPicker() {
  const { t } = useLingui()
  const chatAgent = useFormStore((s) => s.chatAgent)
  const setChatAgent = useFormStore((s) => s.setChatAgent)
  const agents = useQuery({
    queryKey: ['agent-builder', 'published-agents'],
    queryFn: () => agentBuilderApi.listAgents(),
  })
  const options = (agents.data ?? [])
    .filter((a) => a.kind === 'chat')
    .map((a) => ({ id: a.slug, name: a.name }))
  const selected =
    options.find((o) => o.id === chatAgent) ??
    (chatAgent ? { id: chatAgent, name: chatAgent } : null)

  return (
    <div className='space-y-1'>
      <InputSelect
        label={t`Chat agent`}
        loading={agents.isLoading}
        options={options}
        value={selected}
        clearable
        required
        searchable
        onChange={(option) => setChatAgent(option ? String(option.id) : '')}
      />
      {!agents.isLoading && options.length === 0 ? (
        <p className='text-12 text-orange-11'>
          {t`No published chat agent yet. Create one in Agents and publish it.`}
        </p>
      ) : null}
    </div>
  )
}
