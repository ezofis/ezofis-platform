import ModuleTabs from './ModuleTabs'
import useModuleTabsTopbarStore from './useModuleTabsTopbarStore'

/** Top bar slot for the module tabs; empty on pages without them. */
const TopbarModuleTabs = () => {
  const tabs = useModuleTabsTopbarStore((s) => s.tabs)
  if (!tabs) return null
  return <ModuleTabs className='ml-4 w-72 max-md:w-56' {...tabs} />
}

export default TopbarModuleTabs
