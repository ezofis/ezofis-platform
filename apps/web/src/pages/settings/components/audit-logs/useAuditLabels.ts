import { useLingui } from '@lingui/react/macro'

/** The categories in plain words, for the list, its filter and the popup. */
export function useCategoryLabels(): Record<string, string> {
  const { t } = useLingui()
  return {
    access: t`Roles & access`,
    agent: t`AI agents`,
    billing: t`Credits & billing`,
    connector: t`Integrations`,
    data: t`Data changes`,
    sign_in: t`Sign-in`,
    system: t`System`,
    users: t`Users`,
    workflow: t`Workflows & requests`,
    settings: t`Settings`,
  }
}

/** Severity in plain words. */
export function useSeverityLabels(): Record<string, string> {
  const { t } = useLingui()
  return {
    critical: t`Critical`,
    error: t`Error`,
    info: t`Info`,
    warning: t`Warning`,
  }
}
