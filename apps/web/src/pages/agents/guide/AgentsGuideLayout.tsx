import { Outlet } from '@tanstack/react-router'
import AgentGuide from './AgentGuide'

/** Every Agents page: the guided first agent (when it is open) above the page itself. */
const AgentsGuideLayout = () => (
  <>
    <AgentGuide />
    <Outlet />
  </>
)

AgentsGuideLayout.displayName = 'AgentsGuideLayout'
export default AgentsGuideLayout
