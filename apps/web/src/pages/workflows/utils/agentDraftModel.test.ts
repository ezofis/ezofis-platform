import { describe, expect, it } from 'vitest'
import type { AgentTextItem } from '@/api/v6/agentDraft'
import {
  changedParts,
  diffLines,
  draftProblems,
  duplicateItem,
  estimateTokens,
  isDirty,
  moveItem,
  parseMarkdownItem,
  uniqueId,
} from './agentDraftModel'

const item = (id: string, body = 'text'): AgentTextItem => ({
  body,
  description: '',
  enabled: true,
  id,
  mode: 'always',
  name: id,
})

describe('agent draft model', () => {
  it('estimates tokens at about four characters each', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcdefgh')).toBe(2)
  })

  it('makes unique ids and duplicates next to the original', () => {
    expect(uniqueId('My Skill', ['my-skill'])).toBe('my-skill-2')
    const list = duplicateItem([item('a'), item('b')], 0)
    expect(list.map((i) => i.id)).toEqual(['a', 'a-copy', 'b'])
    expect(list[1].name).toBe('a-copy')
  })

  it('moves items and ignores moves off the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
  })

  it('reports missing names, duplicates and empty text in plain words', () => {
    const problems = draftProblems({
      instructions: '',
      rules: [],
      skills: [
        item('a'),
        { ...item('a2'), name: 'A' },
        { ...item('c'), body: ' ' },
      ],
    })
    expect(problems.join('|')).toContain('Two skills are called "A"')
    expect(problems.join('|')).toContain('Skill "c" has no text.')
  })

  it('detects unsaved changes', () => {
    const a = { instructions: 'x', rules: [], skills: [item('a')] }
    expect(isDirty(a, { ...a })).toBe(false)
    expect(isDirty(a, { ...a, instructions: 'y' })).toBe(true)
  })

  it('lists what changed between versions', () => {
    const from = {
      instructions: 'a',
      rules: [],
      skills: [item('a'), item('b')],
    }
    const to = {
      instructions: 'b',
      rules: [item('r')],
      skills: [item('a', 'new text'), item('c')],
    }
    expect(changedParts(from, to)).toEqual([
      'Instruction',
      'Skill changed: a',
      'Skill added: c',
      'Skill removed: b',
      'Rule added: r',
    ])
  })

  it('diffs lines', () => {
    const d = diffLines('a\nb\nc', 'a\nx\nc')
    expect(d.map((l) => `${l.kind}:${l.text}`)).toEqual([
      'same:a',
      'remove:b',
      'add:x',
      'same:c',
    ])
  })

  it('imports SKILL.md style files', () => {
    const md =
      '---\nname: Price Check\ndescription: "How to check prices"\n---\n# Steps\nLook it up.\n'
    const got = parseMarkdownItem('SKILL.md', md, [])
    expect(got.name).toBe('price-check')
    expect(got.description).toBe('How to check prices')
    expect(got.body).toBe('# Steps\nLook it up.')
    expect(got.mode).toBe('always')
  })

  it('imports .mdc rules: alwaysApply false means on demand; names stay unique', () => {
    const mdc =
      '---\ndescription: Use for pricing\nalwaysApply: false\n---\nBody'
    const got = parseMarkdownItem('pricing.mdc', mdc, ['pricing'])
    expect(got.id).toBe('pricing-2')
    expect(got.mode).toBe('on_demand')
  })

  it('imports a file with no front matter', () => {
    const got = parseMarkdownItem('notes.md', 'Just text', [])
    expect(got.body).toBe('Just text')
    expect(got.name).toBe('notes')
  })
})
