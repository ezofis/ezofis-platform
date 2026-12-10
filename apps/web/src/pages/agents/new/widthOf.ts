export type NewAgentMode = 'blank' | 'import' | 'template'

/** Each step's column width on the New agent page; the page guide lines up with it. */
export const widthOf = (mode?: NewAgentMode) =>
  mode === 'template'
    ? 'max-w-6xl'
    : mode === 'blank' || mode === 'import'
      ? 'max-w-3xl'
      : 'max-w-5xl'
