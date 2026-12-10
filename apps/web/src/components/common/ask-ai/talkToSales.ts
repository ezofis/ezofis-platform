import useAskAIStore from './stores/useAskAIStore'

// The page the sales chat belongs to. Kept in sessionStorage, not a variable: on the dev server this file can load
// twice, and both copies must see it.
const SALES_PAGE_KEY = 'ezofis-sales-chat-page'

const readSalesPage = () => {
  try {
    return sessionStorage.getItem(SALES_PAGE_KEY)
  } catch {
    return null
  }
}

const writeSalesPage = (page: null | string) => {
  try {
    if (page) sessionStorage.setItem(SALES_PAGE_KEY, page)
    else sessionStorage.removeItem(SALES_PAGE_KEY)
  } catch {
    // Private mode: the assistant then stays open when the page changes.
  }
}

/**
 * Talk to sales: opens the AI Assistant with the question already in its box, so the person can send it as it is
 * or change it first. Nothing is sent by itself. `page` is where the chat belongs (default: this page); leaving it
 * closes the assistant again (see closeSalesChatOffPage).
 */
const talkToSales = (message: string, page?: string) => {
  writeSalesPage(page ?? globalThis.location.pathname)
  const store = useAskAIStore.getState()
  store.setSuggestion(message)
  store.open()
}

/**
 * Called when the page changes. An assistant Talk to sales opened closes once the person leaves that page (e.g. from
 * the Upgrade page to the Dashboard). One the person opened themselves is left alone.
 */
export const closeSalesChatOffPage = (pathname: string) => {
  const page = readSalesPage()
  if (!page || pathname === page) return
  writeSalesPage(null)
  const store = useAskAIStore.getState()
  if (store.isOpen) store.close()
}

export default talkToSales
