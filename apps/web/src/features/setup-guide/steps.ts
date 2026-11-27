import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'

export type SetupStep = {
  action?: {
    label: MessageDescriptor
    /** Settings page (with to: '/settings'). */
    page?: string
    to: '/requests' | '/settings'
  }
  bullets: MessageDescriptor[]
  description: MessageDescriptor
  id: string
  /** Done on arrival (the account exists). */
  initiallyDone?: boolean
  minutes?: number
  title: MessageDescriptor
}

/** Sandbox: build and test. */
export const SANDBOX_STEPS: SetupStep[] = [
  {
    bullets: [],
    description: msg`Your sandbox is ready to try changes without touching your live App.`,
    id: 'account',
    initiallyDone: true,
    title: msg`Create your sandbox account`,
  },
  {
    action: {
      label: msg`Open Workflows`,
      page: 'workflow-configuration',
      to: '/settings',
    },
    bullets: [
      msg`Pick a template or start blank`,
      msg`Add approval steps and conditions`,
      msg`Run a test with a sample document`,
    ],
    description: msg`Start from a template such as invoice approval and adjust the steps, approvers and rules.`,
    id: 'workflow',
    minutes: 5,
    title: msg`Configure a workflow`,
  },
  {
    action: {
      label: msg`Open Folders`,
      page: 'folder-configuration',
      to: '/settings',
    },
    bullets: [
      msg`Create a folder structure`,
      msg`Add metadata fields for search`,
      msg`Upload a few sample documents`,
    ],
    description: msg`Organise documents in folders with the fields you search by and the right access.`,
    id: 'dms',
    minutes: 4,
    title: msg`Set up document management`,
  },
  {
    action: { label: msg`Open Workflows`, to: '/requests' },
    bullets: [
      msg`Upload a sample invoice`,
      msg`Follow it through the approval steps`,
      msg`Check the result in Folders`,
    ],
    description: msg`Run a sample document end to end to test your workflow before going live.`,
    id: 'first-doc',
    minutes: 3,
    title: msg`Process your first document`,
  },
  {
    action: {
      label: msg`Open Users`,
      page: 'user-management',
      to: '/settings',
    },
    bullets: [
      msg`Invite colleagues by email`,
      msg`Give each one a role`,
      msg`Ask them to test the workflow`,
    ],
    description: msg`Invite the people who will help you build and test before going live.`,
    id: 'team',
    minutes: 2,
    title: msg`Add your team`,
  },
]

/** App (live): the same build steps, then a real document, then the team. */
export const LIVE_STEPS: SetupStep[] = [
  {
    bullets: [],
    description: msg`Your workspace is live.`,
    id: 'account',
    initiallyDone: true,
    title: msg`Create your workspace`,
  },
  SANDBOX_STEPS[1],
  SANDBOX_STEPS[2],
  {
    action: { label: msg`Open Workflows`, to: '/requests' },
    bullets: [
      msg`Send or upload a real invoice`,
      msg`Follow it through the approval steps`,
      msg`Check the result in Folders`,
    ],
    description: msg`Run your first real document end to end through your workflow.`,
    id: 'first-doc',
    minutes: 3,
    title: msg`Process your first real document`,
  },
  {
    action: {
      label: msg`Open Users`,
      page: 'user-management',
      to: '/settings',
    },
    bullets: [
      msg`Invite colleagues by email`,
      msg`Give each one a role`,
      msg`Add them to approval steps`,
    ],
    description: msg`Bring in the people who approve, review and file documents.`,
    id: 'team',
    minutes: 2,
    title: msg`Add your team`,
  },
]
