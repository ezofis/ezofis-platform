import { i18n } from '@lingui/core'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  masterFormsOnly,
  masterSourceOptions,
  pickableSources,
} from './masterSources'

beforeAll(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} })
})

const forms = [{ id: 'f1', name: 'Vendors' }]
const tables = [{ id: 't1', name: 'PO Master' }]

describe('masterSourceOptions', () => {
  it('lists tables first, saved as table:<id>', () => {
    expect(
      masterSourceOptions(forms, tables).map((o) => [o.id, o.name]),
    ).toEqual([
      ['table:t1', 'PO Master'],
      ['f1', 'Vendors'],
    ])
  })

  it('keeps showing a saved table the person cannot open', () => {
    const options = masterSourceOptions(forms, tables, {
      id: 'table:t2',
      name: 'Rates',
    })
    expect(options.at(-1)).toMatchObject({ id: 'table:t2', name: 'Rates' })
  })

  it('does not add a saved source that is listed, or a missing form', () => {
    expect(masterSourceOptions(forms, tables, { id: 'table:t1' })).toHaveLength(
      2,
    )
    expect(masterSourceOptions(forms, tables, { id: 'f9' })).toHaveLength(2)
  })
})

it('pickableSources offers tables, and a master form only where it is used', () => {
  const all = masterSourceOptions(forms, tables)
  expect(pickableSources(all, '').map((o) => o.id)).toEqual(['table:t1'])
  expect(pickableSources(all, undefined).map((o) => o.id)).toEqual(['table:t1'])
  expect(pickableSources(all, 'f1').map((o) => o.id)).toEqual([
    'table:t1',
    'f1',
  ])
})

it('masterFormsOnly leaves the tables out', () => {
  expect(masterFormsOnly(masterSourceOptions(forms, tables))).toEqual(forms)
})
