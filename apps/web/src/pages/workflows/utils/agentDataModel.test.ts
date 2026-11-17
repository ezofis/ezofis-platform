import { describe, expect, it } from 'vitest'
import type { DataColumn } from '@/api/v6/agentData'
import {
  checkRows,
  duplicateRow,
  issueIndex,
  parsePasted,
  pasteToRows,
  sameRows,
  toTextRows,
} from './agentDataModel'

const cols: DataColumn[] = [
  { name: 'Code', type: 'text' },
  { name: 'Price', type: 'money' },
  { name: 'Active', type: 'yes_no' },
]

describe('agentDataModel', () => {
  it('parses tab text, CSV and quoted cells with line breaks', () => {
    expect(parsePasted('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
    expect(parsePasted('a,b\n"x, y",2')).toEqual([
      ['a', 'b'],
      ['x, y', '2'],
    ])
    expect(parsePasted('a\tb\n"line1\nline2"\t"say ""hi"""')).toEqual([
      ['a', 'b'],
      ['line1\nline2', 'say "hi"'],
    ])
    expect(parsePasted('\n\n')).toEqual([])
  })

  it('matches a pasted header to columns by name, else uses column order', () => {
    const withHeader = pasteToRows('price\tcode\tbogus\n$5\tA1\tz', cols)
    expect(withHeader.header).toBe(true)
    expect(withHeader.ignored).toEqual(['bogus'])
    expect(withHeader.rows[0]).toEqual({ Active: '', Code: 'A1', Price: '$5' })
    const plain = pasteToRows('A1\t5\tyes\nB2\t6\tno', cols)
    expect(plain.header).toBe(false)
    expect(plain.rows).toHaveLength(2)
    expect(plain.rows[1].Code).toBe('B2')
  })

  it('duplicates a row below with a key that is not used', () => {
    const rows = toTextRows([{ Active: true, Code: 'A1', Price: 5 }], cols)
    const once = duplicateRow(rows, 0, ['Code'])
    expect(once.map((r) => r.Code)).toEqual(['A1', 'A1 copy'])
    expect(once[1].Active).toBe('yes')
    expect(duplicateRow(once, 0, ['Code']).map((r) => r.Code)).toEqual([
      'A1',
      'A1 copy 2',
      'A1 copy',
    ])
  })

  it('checks keys and numbers before Save', () => {
    const issues = checkRows(
      cols,
      ['Code'],
      [
        { Active: 'maybe', Code: 'A', Price: 'abc' },
        { Active: '', Code: 'a', Price: '$1,200.50' },
        { Active: '', Code: '', Price: '3' },
        { Active: '', Code: '', Price: '' },
      ],
    )
    const text = issues.map((i) => i.message).join(' | ')
    expect(text).toContain("Row 1, Price: 'abc' is not a number")
    expect(text).toContain('not Yes or No')
    expect(text).toContain('already used by row 1')
    expect(text).toContain('Row 3: the key (Code) is empty')
    expect(issues).toHaveLength(4)
    expect(issueIndex(issues).get('1:Price')).toContain('not a number')
  })

  it('ignores empty rows when comparing', () => {
    expect(sameRows([{ Code: 'A' }, { Code: '' }], [{ Code: 'A' }])).toBe(true)
  })
})
