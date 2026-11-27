import { describe, expect, it } from 'vitest'
import {
  versionDisplayCodeToLabel,
  versionDisplayLabelToCode,
  versionStrategyCodeToLabel,
  versionStrategyLabelToCode,
} from './versionDisplayMode'

describe('versionDisplayMode', () => {
  it('maps wizard labels to API codes', () => {
    expect(versionDisplayLabelToCode('Show Latest Version Only')).toBe('LATEST')
    expect(versionDisplayLabelToCode('Show All Versions')).toBe('ALL')
    expect(versionDisplayLabelToCode('Version History Panel')).toBe(
      'HISTORY_PANEL',
    )
    expect(versionDisplayLabelToCode('something else')).toBeUndefined()
  })

  it('maps API codes back to labels; an unset folder lists all versions', () => {
    expect(versionDisplayCodeToLabel('LATEST')).toBe('Show Latest Version Only')
    expect(versionDisplayCodeToLabel('latest')).toBe('Show Latest Version Only')
    expect(versionDisplayCodeToLabel('HISTORY_PANEL')).toBe(
      'Version History Panel',
    )
    expect(versionDisplayCodeToLabel('ALL')).toBe('Show All Versions')
    expect(versionDisplayCodeToLabel(null)).toBe('Show All Versions')
    expect(versionDisplayCodeToLabel(undefined)).toBe('Show All Versions')
  })

  it('maps version strategy labels and codes; an unset folder is incremental', () => {
    expect(versionStrategyLabelToCode('Replace Existing')).toBe('REPLACE')
    expect(versionStrategyLabelToCode('Timestamp Version')).toBe('TIMESTAMP')
    expect(versionStrategyLabelToCode('Incremental Version')).toBe(
      'INCREMENTAL',
    )
    expect(versionStrategyLabelToCode('keep every copy')).toBeUndefined()
    expect(versionStrategyCodeToLabel('REPLACE')).toBe('Replace Existing')
    expect(versionStrategyCodeToLabel('timestamp')).toBe('Timestamp Version')
    expect(versionStrategyCodeToLabel(null)).toBe('Incremental Version')
  })
})
