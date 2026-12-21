import { useEffect } from 'react'
import type { SettingsBreadcrumbConfig } from '../helpers/settingsBreadcrumbs'
import useSettingsTopbarStore from '../stores/useSettingsTopbarStore'

/** `enabled: false` leaves the breadcrumb alone (a parent page already sets it). */
export default function useSettingsTopbar(
  { items, onNavigate }: SettingsBreadcrumbConfig,
  enabled = true,
) {
  const setBreadcrumbs = useSettingsTopbarStore((state) => state.setBreadcrumbs)
  const reset = useSettingsTopbarStore((state) => state.reset)

  useEffect(() => {
    if (!enabled) return
    setBreadcrumbs(items ?? [], onNavigate)
    return () => reset()
  }, [enabled, items, onNavigate, reset, setBreadcrumbs])
}
