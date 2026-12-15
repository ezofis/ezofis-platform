import { cleanup, render, screen } from '@testing-library/react'

import { parseAiSummary } from '../api/summary'
import { SummaryCard } from './SummaryCard'

describe('AI Summary result', () => {
  afterEach(cleanup)

  it('shows the header with the confidence, Document Summary and Key Facts Extracted, with light formatting', () => {
    const data = parseAiSummary({ document_summary: 'Shares the <b>Q2</b> review.', confidence_score: 95, key_facts_extracted: ['Revenue growth <u>18%</u>', 'Retention 88%'] })
    const { container } = render(<SummaryCard title="Sample.eml" data={data} />)
    expect(screen.getByText('AI Summary')).toBeTruthy()
    expect(screen.getByText('Sample.eml')).toBeTruthy()
    expect(screen.getByLabelText('Confidence 95%').textContent).toContain('95%')
    expect(screen.getByText('Document Summary')).toBeTruthy()
    expect(screen.getByText('Key Facts Extracted')).toBeTruthy()
    expect(container.querySelectorAll('.aisum-facts li')).toHaveLength(2)
    expect(container.querySelector('.aisum-text b')?.textContent).toBe('Q2')
    expect(container.querySelector('.aisum-facts u')?.textContent).toBe('18%')
  })

  it('never runs or shows anything but light formatting: scripts, links, images and attributes are dropped', () => {
    const data = parseAiSummary({ document_summary: 'Hi <img src=x onerror="alert(1)"><a href="javascript:alert(1)">link</a><script>alert(2)</script><b onclick="x()">ok</b>' })
    const { container } = render(<SummaryCard title="x" data={data} />)
    const text = container.querySelector('.aisum-text')!
    expect(text.querySelector('script, img, a')).toBeNull()
    expect(text.innerHTML).not.toMatch(/onerror|onclick|javascript:|alert/)
    expect(text.querySelector('b')?.textContent).toBe('ok')
    expect(text.textContent).toContain('link')
  })

  it('says so when EZOFIS returned nothing, as V6 does, and shows no confidence it was not given', () => {
    const { container } = render(<SummaryCard title="Empty.eml" data={parseAiSummary('')} />)
    expect(screen.getByText('No summary content returned')).toBeTruthy()
    expect(screen.getByText('No document summary available.')).toBeTruthy()
    expect(screen.getByText('No key facts extracted.')).toBeTruthy()
    expect(container.querySelector('.aisum-conf')).toBeNull()
  })
})
