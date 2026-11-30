import { Outlet } from '@tanstack/react-router'
import AgentGuide from './AgentGuide'

/**
 * Every Agents page: the guided first agent (when it is open) above the page
 * itself. The app shell clips its content, so this area scrolls on its own.
 */
const AgentsGuideLayout = () => (
  <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto'>
    <AgentGuide />
    <Outlet />
  </div>
)

AgentsGuideLayout.displayName = 'AgentsGuideLayout'
export default AgentsGuideLayout
