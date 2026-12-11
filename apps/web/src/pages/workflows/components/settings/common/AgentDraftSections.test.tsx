// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTextItem } from '@/api/v6/agentDraft'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentInstructionSection from './AgentInstructionSection'
import {
  AgentKnowledgeSection,
  AgentTablesSection,
} from './AgentReadOnlySections'
import AgentSaveBar from './AgentSaveBar'
import AgentSkillsSection from './AgentSkillsSection'
import AgentVersionsPanel from './AgentVersionsPanel'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(cleanup)

const open = (title: string) => fireEvent.click(screen.getByText(title))
const skill = (id: string, body = 'Do it'): AgentTextItem => ({
  body,
  description: '',
  enabled: true,
  id,
  mode: 'always',
  name: id,
})

function InstructionHarness({
  improve,
}: {
  improve?: (t: string) => Promise<string>
}) {
  const [text, setText] = useState('Line one\nLine two')
  const [note, setNote] = useState('')
  return (
    <>
      <AgentInstructionSection
        improve={improve}
        instructions={text}
        note={note}
        onInstructions={setText}
        onNote={setNote}
      />
      <output data-testid='text'>{text}</output>
    </>
  )
}

describe('AgentInstructionSection', () => {
  it('shows size, the every-workflow explanation and the node note limit', () => {
    renderWithProviders(<InstructionHarness />)
    open('Instruction')
    expect(screen.getByTestId('agent-instruction-size').textContent).toContain(
      'About 5 tokens, 17 characters',
    )
    expect(
      screen.getByText(/applies to the agent in every workflow/i),
    ).toBeTruthy()
    expect(screen.getByText('0/1000')).toBeTruthy()
    expect(screen.getByText('Note for this node')).toBeTruthy()
  })

  it('keeps the text and offers Improve with AI when the service does not offer it', () => {
    renderWithProviders(<InstructionHarness />)
    open('Instruction')
    const btn = screen.getByText('Improve with AI').closest('button')!
    expect(btn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(btn)
    expect(screen.queryByTestId('agent-improve-diff')).toBeNull()
    expect(screen.getByTestId('text').textContent).toBe('Line one\nLine two')
  })

  it('shows a diff for the rewrite and applies it on accept', async () => {
    const improve = vi.fn().mockResolvedValue('Line one\nLine 2 better')
    renderWithProviders(<InstructionHarness improve={improve} />)
    open('Instruction')
    fireEvent.click(screen.getByText('Improve with AI'))
    await screen.findByTestId('agent-improve-diff')
    expect(screen.getByTestId('agent-text-diff').textContent).toContain(
      'Line 2 better',
    )
    fireEvent.click(screen.getByText('Accept'))
    await waitFor(() =>
      expect(screen.getByTestId('text').textContent).toBe(
        'Line one\nLine 2 better',
      ),
    )
    expect(screen.queryByTestId('agent-improve-diff')).toBeNull()
  })

  it('leaves the text alone on reject', async () => {
    const improve = vi.fn().mockResolvedValue('Changed')
    renderWithProviders(<InstructionHarness improve={improve} />)
    open('Instruction')
    fireEvent.click(screen.getByText('Improve with AI'))
    await screen.findByTestId('agent-improve-diff')
    fireEvent.click(screen.getByText('Reject'))
    expect(screen.getByTestId('text').textContent).toBe('Line one\nLine two')
  })

  it('says why editing is off', () => {
    renderWithProviders(
      <AgentInstructionSection
        disabledReason='Choose an agent under Basic Setup first.'
        instructions=''
        note=''
        onInstructions={vi.fn()}
        onNote={vi.fn()}
      />,
    )
    open('Instruction')
    expect(screen.getByText(/Choose an agent under Basic Setup/)).toBeTruthy()
  })
})

function SkillsHarness({ initial = [skill('a'), skill('b')] }) {
  const [skills, setSkills] = useState(initial)
  const [rules, setRules] = useState<AgentTextItem[]>([])
  return (
    <>
      <AgentSkillsSection
        rules={rules}
        skills={skills}
        onRules={setRules}
        onSkills={setSkills}
      />
      <output data-testid='ids'>{skills.map((s) => s.id).join(',')}</output>
      <output data-testid='rules'>{rules.map((s) => s.id).join(',')}</output>
    </>
  )
}

describe('AgentSkillsSection', () => {
  it('adds, duplicates and reorders skills', () => {
    renderWithProviders(<SkillsHarness />)
    open('Skill')
    fireEvent.click(screen.getByText('+ Add skill'))
    expect(screen.getByTestId('ids').textContent).toBe('a,b,new-skill')
    fireEvent.click(
      screen.getByTestId('agent-skill-a').querySelector('button')!,
    )
    fireEvent.click(screen.getAllByLabelText('Duplicate')[0])
    expect(screen.getByTestId('ids').textContent).toBe('a,a-copy,b,new-skill')
    fireEvent.click(screen.getAllByLabelText('Move down')[0])
    expect(screen.getByTestId('ids').textContent).toBe('a-copy,a,b,new-skill')
  })

  it('switches a skill off and sets its mode', () => {
    renderWithProviders(<SkillsHarness initial={[skill('a')]} />)
    open('Skill')
    const row = screen.getByTestId('agent-skill-a')
    fireEvent.click(row.querySelector('button')!)
    expect(screen.getByText('The agent reads it on every run.')).toBeTruthy()
    fireEvent.click(row.querySelector('input[type="checkbox"]')!)
    expect(row.className).toContain('opacity-70')
  })

  it('warns about a long skill and an empty one', () => {
    renderWithProviders(
      <SkillsHarness
        initial={[skill('big', 'x'.repeat(7000)), skill('empty', '')]}
      />,
    )
    open('Skill')
    fireEvent.click(
      screen.getByTestId('agent-skill-big').querySelector('button')!,
    )
    expect(screen.getByText(/is long \(about 1750 tokens/)).toBeTruthy()
    fireEvent.click(
      screen.getByTestId('agent-skill-empty').querySelector('button')!,
    )
    expect(screen.getByText(/has no text yet/)).toBeTruthy()
  })

  it('asks before deleting and deletes on confirm', async () => {
    renderWithProviders(<SkillsHarness />)
    open('Skill')
    fireEvent.click(
      screen.getByTestId('agent-skill-a').querySelector('button')!,
    )
    fireEvent.click(screen.getByText('Delete'))
    expect(screen.getByTestId('ids').textContent).toBe('a,b')
    await screen.findByText('Delete this skill?')
    fireEvent.click(
      within(
        screen
          .getByText('Delete this skill?')
          .closest('[role="dialog"]') as HTMLElement,
      ).getByText('Delete'),
    )
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('b'))
  })

  it('imports markdown files as skills', async () => {
    renderWithProviders(<SkillsHarness initial={[]} />)
    open('Skill')
    const file = new File(
      [
        '---\nname: Rounding\ndescription: Round money\n---\nRound to 2 places.',
      ],
      'SKILL.md',
      { type: 'text/markdown' },
    )
    Object.defineProperty(file, 'text', {
      value: () =>
        Promise.resolve(
          '---\nname: Rounding\ndescription: Round money\n---\nRound to 2 places.',
        ),
    })
    fireEvent.change(screen.getByTestId('agent-skill-import'), {
      target: { files: [file] },
    })
    await waitFor(() =>
      expect(screen.getByTestId('ids').textContent).toBe('rounding'),
    )
    expect(screen.getByText(/Imported 1 from files/)).toBeTruthy()
  })

  it('keeps rules in their own list', () => {
    renderWithProviders(<SkillsHarness initial={[]} />)
    open('Skill')
    fireEvent.click(screen.getByText('+ Add rule'))
    expect(screen.getByTestId('rules').textContent).toBe('new-rule')
    expect(screen.getByTestId('ids').textContent).toBe('')
  })
})

describe('read-only sections', () => {
  it('lists documents and tables with their versions and a note that editing comes next', () => {
    renderWithProviders(
      <>
        <AgentKnowledgeSection
          status='ready'
          docs={[
            { activeRevision: 4, kind: 'rulebook', name: 'Price book' },
            { activeRevision: null, kind: 'document', name: 'Guide' },
          ]}
        />
        <AgentTablesSection
          status='ready'
          tables={[{ activeRevision: 3, kind: 'table', name: 'freight' }]}
        />
      </>,
    )
    open('Knowledge')
    open('Tables')
    expect(screen.getByTestId('agent-doc-Price book').textContent).toContain(
      'Version 4',
    )
    expect(screen.getByTestId('agent-doc-Guide').textContent).toContain(
      'Nothing uploaded yet',
    )
    expect(screen.getByTestId('agent-table-freight').textContent).toContain(
      'Version 3',
    )
    expect(screen.getAllByText(/arrives next/).length).toBe(2)
  })

  it('shows an error, never "no documents", when loading failed', () => {
    const retry = vi.fn()
    renderWithProviders(
      <>
        <AgentKnowledgeSection docs={[]} status='error' onRetry={retry} />
        <AgentTablesSection status='error' tables={[]} />
      </>,
    )
    open('Knowledge')
    open('Tables')
    expect(screen.getAllByTestId('agent-section-error')).toHaveLength(2)
    expect(screen.queryByText(/has no documents yet/)).toBeNull()
    expect(screen.queryByText(/has no tables yet/)).toBeNull()
    fireEvent.click(screen.getAllByText('Try again')[0])
    expect(retry).toHaveBeenCalled()
  })

  it('shows Loading while the agent is read', () => {
    renderWithProviders(<AgentKnowledgeSection docs={[]} status='loading' />)
    open('Knowledge')
    expect(screen.getByText('Loading...')).toBeTruthy()
    expect(screen.queryByText(/has no documents yet/)).toBeNull()
  })
})

const bar = (over: Partial<Parameters<typeof AgentSaveBar>[0]> = {}) => (
  <AgentSaveBar
    gated={false}
    problems={[]}
    save={{ kind: 'idle' }}
    dirty
    usedBy={{
      count: 3,
      items: [{ nodeName: 'n', pinned: false, workflowName: 'Order intake' }],
    }}
    onReload={vi.fn()}
    onSave={vi.fn()}
    {...over}
  />
)

describe('AgentSaveBar', () => {
  it('warns about the agent-wide edit before save and shows unsaved', () => {
    renderWithProviders(bar())
    expect(screen.getByTestId('agent-used-by').textContent).toContain(
      'Used by 3 workflows (Order intake)',
    )
    expect(screen.getByTestId('agent-unsaved')).toBeTruthy()
  })

  it('disables Save when nothing changed or something is invalid', () => {
    const { rerender } = renderWithProviders(bar({ dirty: false }))
    // Nothing changed and nothing to report: no footer at all.
    expect(screen.queryByTestId('agent-save-bar')).toBeNull()
    rerender(bar({ problems: ['Skill "x" has no text.'] }))
    expect(
      screen.getByText('Save').closest('button')!.hasAttribute('disabled'),
    ).toBe(true)
    expect(screen.getByTestId('agent-save-problems').textContent).toContain(
      'no text',
    )
  })

  it('says saved and live', () => {
    renderWithProviders(
      bar({
        dirty: false,
        save: {
          kind: 'saved',
          result: { etag: 'e', state: 'live', version: 12 },
        },
      }),
    )
    expect(screen.getByTestId('agent-save-status').textContent).toBe(
      'Saved, live (v12)',
    )
  })

  it('says saved as draft when the gate holds it, and explains the gate', () => {
    renderWithProviders(
      bar({
        dirty: false,
        gated: true,
        save: {
          kind: 'saved',
          result: { etag: 'e', state: 'draft', version: 12 },
        },
      }),
    )
    expect(screen.getByTestId('agent-save-status').textContent).toBe(
      'Saved as draft (v12), waiting for evaluation',
    )
    expect(screen.getByTestId('agent-used-by').textContent).toContain(
      'evaluation passes',
    )
  })

  it('shows the conflict message with a Reload button', () => {
    const onReload = vi.fn()
    renderWithProviders(bar({ save: { kind: 'conflict' }, onReload }))
    expect(screen.getByTestId('agent-save-conflict').textContent).toContain(
      'Someone else changed this agent',
    )
    fireEvent.click(screen.getByText('Reload'))
    expect(onReload).toHaveBeenCalled()
  })

  it('lists server validation messages', () => {
    renderWithProviders(
      bar({
        save: {
          issues: [{ message: 'Skill name "x y" is not allowed' }],
          kind: 'invalid',
        },
      }),
    )
    expect(screen.getByTestId('agent-save-invalid').textContent).toContain(
      'not allowed',
    )
  })

  it('opens the versions view inline', () => {
    renderWithProviders(bar({ versions: <div data-testid='v'>list</div> }))
    expect(screen.queryByTestId('v')).toBeNull()
    fireEvent.click(screen.getByText('Versions'))
    expect(screen.getByTestId('v')).toBeTruthy()
  })
})

describe('AgentVersionsPanel', () => {
  const versions = [
    {
      id: 'v3',
      live: true,
      number: 3,
      savedBy: 'ann@example.com',
      state: 'published',
    },
    { id: 'v2', live: false, number: 2, state: 'retired' },
  ]
  const diff = {
    changed: true,
    instructions: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n',
    otherSectionsChanged: [],
    rules: { added: [], changed: false, changedItems: [], removed: [] },
    skills: {
      added: ['extra'],
      changed: true,
      changedItems: [{ bodyDiff: '-x\n+y\n', fields: ['body'], name: 'tone' }],
      removed: ['old-one'],
    },
  }

  it('shows what changed since a version and rolls back after confirm', async () => {
    const onRollback = vi.fn()
    renderWithProviders(
      <AgentVersionsPanel
        loadDiff={() => Promise.resolve(diff)}
        pendingDraft={false}
        versions={versions}
        onRollback={onRollback}
      />,
    )
    fireEvent.click(screen.getByTestId('agent-version-2'))
    const changes = await screen.findByTestId('agent-version-changes')
    expect(changes.textContent).toContain('Added: extra')
    expect(changes.textContent).toContain('Removed: old-one')
    expect(changes.textContent).toContain('Changed: tone')
    expect(screen.getAllByTestId('agent-unified-diff').length).toBe(2)
    fireEvent.click(screen.getByText('Go back to v2'))
    await screen.findByText('Go back to an earlier version?')
    fireEvent.click(screen.getAllByText('Go back').pop()!)
    await waitFor(() => expect(onRollback).toHaveBeenCalledWith(2))
  })

  it('offers no rollback for the newest version when nothing is pending', async () => {
    renderWithProviders(
      <AgentVersionsPanel
        loadDiff={() => Promise.resolve({ ...diff, changed: false })}
        pendingDraft={false}
        versions={versions}
        onRollback={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('agent-version-3'))
    await screen.findByText('Same as the newest version.')
    expect(screen.queryByText(/Go back to v/)).toBeNull()
  })

  it('discards a draft from its own row and offers nothing on the live one', async () => {
    const onRollback = vi.fn()
    renderWithProviders(
      <AgentVersionsPanel
        loadDiff={() => Promise.resolve({ ...diff, changed: false })}
        pendingDraft
        versions={[
          { id: 'v4', live: false, number: 4, state: 'draft' },
          ...versions,
        ]}
        onRollback={onRollback}
      />,
    )
    fireEvent.click(screen.getByTestId('agent-version-3'))
    await screen.findByText('Same as the newest version.')
    expect(screen.queryByText(/Go back to v|Discard draft/)).toBeNull()
    fireEvent.click(screen.getByTestId('agent-version-4'))
    fireEvent.click(await screen.findByText('Discard draft'))
    await screen.findByText('Discard draft v4?')
    // The dialog's portal can sit before the panel in the page, so look inside it.
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByText('Discard draft'))
    await waitFor(() => expect(onRollback).toHaveBeenCalledWith(3))
  })

  it('drops the details of a draft once it has left the list', async () => {
    const panel = (list: typeof versions) => (
      <AgentVersionsPanel
        loadDiff={() => Promise.resolve({ ...diff, changed: false })}
        pendingDraft={list.length > versions.length}
        versions={list}
        onRollback={vi.fn()}
      />
    )
    const draft = { id: 'v4', live: false, number: 4, state: 'draft' }
    const { rerender } = renderWithProviders(panel([draft, ...versions]))
    fireEvent.click(screen.getByTestId('agent-version-4'))
    await screen.findByText('Discard draft')
    rerender(panel(versions))
    expect(screen.queryByText('Discard draft')).toBeNull()
  })

  it('says when a version could not be loaded', async () => {
    renderWithProviders(
      <AgentVersionsPanel
        loadDiff={() => Promise.reject(new Error('x'))}
        pendingDraft={false}
        versions={versions}
        onRollback={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('agent-version-2'))
    await screen.findByText('Could not load that version.')
  })
})
