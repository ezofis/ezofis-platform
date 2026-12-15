import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo } from 'react'
import {
  clearOpenedFromSettings,
  isOpenedFromSettings,
} from '../helpers/settingsBreadcrumbs'
import useSettingsTopbarStore from '../stores/useSettingsTopbarStore'

/**
 * Breadcrumbs for a builder shown in place of a module's list page:
 * "Settings > Module > Builder" (without "Settings" when the list was not
 * opened from Settings). Clicking the module returns to the list; when the
 * builder closes, the list page's own breadcrumbs are put back.
 */
export default function useBuilderBreadcrumbs(
  moduleLabel: string,
  builderLabel: string,
  onBackToList: () => void,
  settingsLabel: string,
) {
  const navigate = useNavigate()
  const fromSettings = isOpenedFromSettings()

  const config = useMemo(
    () => ({
      items: [
        ...(fromSettings ? [{ key: 'settings', label: settingsLabel }] : []),
        { key: 'module', label: moduleLabel },
        { label: builderLabel },
      ],
      onNavigate: (key: string) => {
        if (key === 'settings') {
          clearOpenedFromSettings()
          void navigate({ to: '/settings' })
        } else if (key === 'module') {
          onBackToList()
        }
      },
    }),
    [
      builderLabel,
      fromSettings,
      moduleLabel,
      navigate,
      onBackToList,
      settingsLabel,
    ],
  )

  useEffect(() => {
    const store = useSettingsTopbarStore.getState()
    const previous = {
      breadcrumbs: store.breadcrumbs,
      onNavigate: store.onNavigate,
    }
    store.setBreadcrumbs(config.items, config.onNavigate)
    return () => {
      useSettingsTopbarStore
        .getState()
        .setBreadcrumbs(previous.breadcrumbs, previous.onNavigate)
    }
  }, [config])
}
