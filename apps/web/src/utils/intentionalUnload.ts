/**
 * Some pages ask "Leave site?" before the page unloads (open requests). An app-driven full reload, such as switching
 * between the App and the Sandbox, is not the user leaving: mark it first so those pages let it through.
 */
let intentional = false

export const markIntentionalUnload = () => {
  intentional = true
}

export const isIntentionalUnload = () => intentional
