import { createFileRoute } from '@tanstack/react-router'
import * as z from 'zod'
import SettingsPage from '@/pages/settings/SettingsPage'

const settingsSearchSchema = z.object({
  /** Audit & Logs opened with this agent filter (with page=audit-monitoring): links from Monitoring. */
  agent: z.string().optional(),
  /** Apply license key box open on arrival (with page=license): the link in the license email. */
  apply: z.string().optional(),
  /** With page=folder-configuration: open the manual or AI folder builder straight away. */
  builder: z.string().optional(),
  /** Settings page to open, e.g. "license". */
  page: z.string().optional(),
  step: z.string().optional(),
})

export const Route = createFileRoute('/_app/settings')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Settings',
  },
  validateSearch: settingsSearchSchema,
})

function RouteComponent() {
  return <SettingsPage />
}
