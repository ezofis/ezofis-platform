/**
 * Security & Form Access > Visible Fields > Action of one rule: 'SHOW' (show only
 * the selected fields) or 'HIDE' (hide them). Anything else, including a rule
 * saved before the action was kept, is 'HIDE'.
 */
export const normalizeVisibilityMode = (value: unknown): 'HIDE' | 'SHOW' =>
  String(value ?? '').toUpperCase() === 'SHOW' ? 'SHOW' : 'HIDE'
