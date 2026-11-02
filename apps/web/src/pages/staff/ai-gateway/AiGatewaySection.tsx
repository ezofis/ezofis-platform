import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import Title from '@/components/base/Title'
import DecisionsTab from './DecisionsTab'
import OverviewTab from './OverviewTab'
import SettingsTab from './SettingsTab'

const AiGatewaySection = () => {
  const { t } = useLingui()
  const [tab, setTab] = useState<null | string>('overview')

  return (
    <div className='space-y-4'>
      <Title
        description={t`How AI requests are routed: which model answers, what happens when one fails, and what each customer allows.`}
        level={3}
        title={t`AI gateway`}
      />
      <Tabs value={tab} onChange={setTab}>
        <Tab label={t`Overview`} value='overview' />
        <Tab label={t`Settings`} value='settings' />
        <Tab label={t`Decisions`} value='decisions' />
      </Tabs>
      {tab === 'overview' && <OverviewTab />}
      {tab === 'settings' && <SettingsTab />}
      {tab === 'decisions' && <DecisionsTab />}
    </div>
  )
}

AiGatewaySection.displayName = 'AiGatewaySection'
export default AiGatewaySection
