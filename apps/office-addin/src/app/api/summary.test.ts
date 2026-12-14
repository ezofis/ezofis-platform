import { parseAiSummary, stripHtml, summaryText } from './summary'

describe('parseAiSummary (read as V6 reads it)', () => {
  const output = {
    document_summary: 'This email shares the Q2 review.',
    confidence_score: 95,
    key_facts_extracted: ['Sent by <b>Priya</b>', { label: 'Revenue', value: 'Growth <u>18%</u>' }],
    compliance_and_risk_assessment: { gdpr: 'Reviewed' },
    ai_recommendations: '- Check the target\n› Follow up',
    supplier_trend_insight: 'Stable.',
  }

  it('reads the JSON output: summary, confidence, facts, recommendations, insight', () => {
    const s = parseAiSummary(JSON.stringify(output), true)
    expect(s).toMatchObject({ summary: 'This email shares the Q2 review.', confidence: 95, insight: 'Stable.', generatedNow: true, complianceText: '' })
    expect(s.facts).toEqual([
      { label: 'Fact 1', value: 'Sent by <b>Priya</b>' },
      { label: 'Revenue', value: 'Growth <u>18%</u>' },
    ])
    expect(s.recommendations).toEqual(['Check the target', 'Follow up'])
  })

  it('reads JSON inside a JSON string, an object, and plain text (which is the summary itself)', () => {
    expect(parseAiSummary(JSON.stringify(JSON.stringify(output))).summary).toBe('This email shares the Q2 review.')
    expect(parseAiSummary(output).confidence).toBe(95)
    const plain = parseAiSummary('Just a sentence of summary.')
    expect(plain).toMatchObject({ summary: 'Just a sentence of summary.', confidence: null, facts: [] })
  })

  it('reads facts as a list, an object of labels, or lines of text', () => {
    expect(parseAiSummary({ key_facts_extracted: { total_amount: '408.60', due_date: '' } }).facts).toEqual([{ label: 'Total Amount', value: '408.60' }])
    expect(parseAiSummary({ key_facts_extracted: 'Amount: 408.60\nA plain line' }).facts).toEqual([
      { label: 'Amount', value: '408.60' },
      { label: 'Fact', value: 'A plain line' },
    ])
  })

  it('keeps the confidence between 0 and 100, and none when EZOFIS sent none', () => {
    expect(parseAiSummary({ confidence_score: 140 }).confidence).toBe(100)
    expect(parseAiSummary({ confidence_score: '87.6' }).confidence).toBe(88)
    expect(parseAiSummary({ confidence_score: 'high' }).confidence).toBeNull()
    expect(parseAiSummary({ document_summary: 'x' }).confidence).toBeNull()
    expect(parseAiSummary('').summary).toBe('')
  })

  it('makes plain text for Copy: summary, facts, insight', () => {
    expect(summaryText(parseAiSummary(output))).toBe('This email shares the Q2 review.\n\nSent by Priya\nGrowth 18%\n\nStable.')
    expect(stripHtml('A<br>B <b>bold</b> &amp; <i>it</i><script>x()</script>')).toBe('A\nB bold & itx()')
  })
})
