// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import type { ComponentProps, ReactNode } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import type { PanelIssue, PanelTab } from '../panel-shell/types'
import { ROUTING_TABS } from './common/SectionTabsContext'
import SettingsSection from './common/SettingsSection'
import SectionTabsPanel from './SectionTabsPanel'

vi.mock('@xyflow/react', async (original) => ({
  ...(await original<typeof import('@xyflow/react')>()),
  useEdges: () => [],
}))
vi.mock('../panel-shell/NodePanelShell', () => ({
  default: ({
    children,
    issues,
    tabs,
    onTabChange,
  }: {
    children: ReactNode
    issues: PanelIssue<string>[]
    tabs: PanelTab<string>[]
    onTabChange: (id: string) => void
  }) => (
    <div>
      {tabs.map((tab) => (
        <button key={tab.id} onClick={() => onTabChange(tab.id)}>
          {tab.label}
        </button>
      ))}
      <output>{issues.map((issue) => issue.tab).join(',')}</output>
      {children}
    </div>
  ),
}))

const section = (title: string) => (
  <SettingsSection
    icon='lucide:x'
    isOpen={false}
    title={title}
    onToggle={() => {}}
  >
    {title} content
  </SettingsSection>
)
const show = (props: Partial<ComponentProps<typeof SectionTabsPanel>>) =>
  renderWithProviders(
    <SectionTabsPanel
      chrome={{} as ComponentProps<typeof SectionTabsPanel>['chrome']}
      node={{ data: {}, id: 'n', position: { x: 0, y: 0 } } as Node}
      subtitle='Step'
      {...props}
    >
      {section('Prompt')}
      {section('Outcome routes')}
    </SectionTabsPanel>,
  )
const tabNames = () =>
  screen.getAllByRole('button').map((button) => button.textContent)

describe('SectionTabsPanel', () => {
  afterEach(cleanup)

  it("shows the step's own tabs and puts each issue on its tab", () => {
    show({
      extraIssues: [{ message: 'write it', tab: 'Prompt' }],
      tabGroups: [
        { id: 'prompt', label: 'Prompt', show: ['Prompt'] },
        {
          id: 'routes',
          label: 'Routes',
          show: ['Outcome routes', ROUTING_TABS.routes],
        },
      ],
    })
    expect(tabNames()).toEqual(['Prompt', 'Routes'])
    // The second one is the missing connection to a next step.
    expect(screen.getByRole('status').textContent).toBe('prompt,routes')
    expect(screen.getByText('Prompt content')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Routes' }))
    expect(screen.getByText('Outcome routes content')).toBeTruthy()
    expect(screen.queryByText('Prompt content')).toBeNull()
  })

  it('keeps the five agent tabs for the other agent steps', () => {
    show({
      agentTabs: true,
      sections: [
        { group: 'agent', label: 'Prompt', title: 'Prompt' },
        { group: 'guardrails', label: 'Routes', title: 'Outcome routes' },
      ],
    })
    expect(tabNames()).toEqual([
      'Setup',
      'Agent',
      'Tools',
      'Guardrails',
      'User view',
    ])
    expect(screen.getByRole('status').textContent).toBe('guardrails')
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    expect(screen.getByText(/no extra tools/)).toBeTruthy()
  })
})
