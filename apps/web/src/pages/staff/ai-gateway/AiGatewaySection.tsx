import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import cn from '@/utils/cn'
import DecisionsTab from './DecisionsTab'
import DefaultsTab from './DefaultsTab'
import ModelsTab from './ModelsTab'
import OverviewTab from './OverviewTab'
import OwnModelsTab from './OwnModelsTab'
import RoutingTab from './RoutingTab'

const AiGatewaySection = () => {
  const { t } = useLingui()
  const [tab, setTab] = useState('overview')

  const items: { id: string; label: string }[] = [
    { id: 'overview', label: t`Overview` },
    { id: 'models', label: t`Models` },
    { id: 'defaults', label: t`System defaults` },
    { id: 'own', label: t`Our own models` },
    { id: 'routing', label: t`Routing` },
    { id: 'decisions', label: t`Decisions` },
  ]

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex min-h-0 flex-1'>
        <ul
          aria-label={t`AI gateway`}
          className='w-56 shrink-0 space-y-1 overflow-auto border-r border-gray-4 bg-surface p-3'
        >
          {items.map((item) => (
            <li key={item.id}>
              <button
                type='button'
                className={cn(
                  'w-full rounded-md px-3 py-2 text-left text-14 transition-colors',
                  tab === item.id
                    ? 'bg-primary-2 font-semibold text-primary-11'
                    : 'text-gray-11 hover:bg-gray-2 hover:text-gray-13',
                )}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
        <div className='min-h-0 min-w-0 flex-1 overflow-y-auto bg-surface-muted/50 p-4'>
          {tab === 'overview' && (
            <OverviewTab onOpenDecisions={() => setTab('decisions')} />
          )}
          {tab === 'models' && <ModelsTab />}
          {tab === 'defaults' && <DefaultsTab />}
          {tab === 'own' && <OwnModelsTab />}
          {tab === 'routing' && <RoutingTab />}
          {tab === 'decisions' && <DecisionsTab />}
        </div>
      </div>
    </div>
  )
}

AiGatewaySection.displayName = 'AiGatewaySection'
export default AiGatewaySection
