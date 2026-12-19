// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import GlLineAccounts from './GlLineAccounts'
import { glLinesOf } from './glLines'

i18n.loadAndActivate({ locale: 'en', messages: {} })

describe('glLinesOf', () => {
  it('reads the lines of the new agent and nothing from an old ticket', () => {
    expect(
      glLinesOf({ gl_matching: { lines: [{ line_no: 1 }, null] } }),
    ).toEqual([{ line_no: 1 }])
    expect(glLinesOf({ gl_matching: { account: '6100' } })).toEqual([])
    expect(glLinesOf({ gl_matching: null })).toEqual([])
    expect(glLinesOf(undefined)).toEqual([])
  })
})

describe('GlLineAccounts', () => {
  it('shows the account of each line and says when a line has none', () => {
    render(
      <I18nProvider i18n={i18n}>
        <GlLineAccounts
          lines={[
            {
              description: 'Copy paper',
              gl_account: '6100',
              gl_name: 'Office Supplies',
              line_no: 1,
              reason: 'Stationery',
            },
            { description: 'Mystery item', gl_account: '', line_no: 2 },
          ]}
        />
      </I18nProvider>,
    )
    expect(screen.getByText('6100')).toBeTruthy()
    expect(screen.getByText('Office Supplies')).toBeTruthy()
    expect(screen.getByText('Stationery')).toBeTruthy()
    expect(screen.getAllByText(/No account found/)).toHaveLength(1)
  })
})
