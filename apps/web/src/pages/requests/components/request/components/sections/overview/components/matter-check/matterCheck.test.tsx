// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { matterTone } from './matterTone'
import useMatterLabel from './useMatterLabel'

i18n.loadAndActivate({ locale: 'en', messages: {} })

describe('matterTone', () => {
  it.each([
    ['MATCHED', 'success'],
    ['VALID', 'success'],
    ['INACTIVE', 'warning'],
    ['NOT_IN_MASTER', 'warning'],
    ['NOT_CHECKED', 'warning'],
    ['MISSING', 'default'],
    [undefined, 'default'],
  ])('%s is %s', (status, tone) => {
    expect(matterTone(status)).toBe(tone)
  })
})

describe('useMatterLabel', () => {
  it('says each result in words and keeps an unknown one', () => {
    const { result } = renderHook(() => useMatterLabel(), {
      wrapper: ({ children }) => (
        <I18nProvider i18n={i18n}>{children}</I18nProvider>
      ),
    })
    expect(result.current('NOT_IN_MASTER')).toBe('Not in matter list')
    expect(result.current('MISSING')).toBe('No matter on invoice')
    expect(result.current('VALID')).toBe('VALID')
    expect(result.current(null)).toBe('')
  })
})
