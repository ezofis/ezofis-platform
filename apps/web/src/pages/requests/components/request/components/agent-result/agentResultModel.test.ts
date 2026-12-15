import { describe, expect, it } from 'vitest'
import {
  apResultAgentData,
  buildCompareRows,
  buildSections,
  canRetryAgentStep,
  chipForRun,
  countAttention,
  formatScalar,
  genericHeaderFacts,
  humanize,
  latestRunByActivity,
  normaliseWarnings,
  outcomeLabel,
  rerunToast,
  rowDiffers,
  scorePercent,
  toneForStatus,
} from './agentResultModel'
import { envelope, instanceRuns, versionSummary } from './fixtures'

const qSchema = versionSummary('ftl-qualify').output_schema as never
const qMap = (versionSummary('ftl-qualify').display as { status_map: never })
  .status_map

describe('buildSections (ftl-qualify fixtures)', () => {
  it('qualify: groups by section in hint order, hides hidden and empty warning fields', () => {
    const run = envelope('ftl-qualify.qualify')
    const sections = buildSections(qSchema, run.output)
    const titles = sections.map((s) => s.title)
    expect(titles).toEqual([
      'Decision',
      'Matched items',
      'Elevator groups',
      'Excluded items',
      'Reasoning',
      'Request',
    ])
    const decision = sections[0].fields.map((f) => f.key)
    expect(decision).toEqual([
      'decision',
      'project_type',
      'confidence',
      'missing_content',
      // Added to the FTL Qualify contract by #1033 (proof for the project type).
      'project_type_evidence',
    ])
    // ai_insight is hidden; missing_content=false is a warning flag but is a
    // value, not empty, so it stays (false is shown as "No").
    expect(decision).not.toContain('ai_insight')
  })

  it('matched items is an editable table with the hinted columns', () => {
    const run = envelope('ftl-qualify.qualify')
    const items = buildSections(qSchema, run.output)
      .flatMap((s) => s.fields)
      .find((f) => f.key === 'matched_items')!
    expect(items.kind).toBe('table')
    expect(items.editable).toBe(true)
    expect(items.columns.map((c) => c.path)).toEqual([
      'item',
      'category',
      'match',
      'catalog_ref',
      'needs_engineering_review',
      'note',
    ])
  })

  it('rule ids and flags render as chips; flags are warnings', () => {
    const run = envelope('ftl-qualify.qualify')
    const fields = buildSections(qSchema, run.output).flatMap((s) => s.fields)
    const rules = fields.find((f) => f.key === 'rule_ids')!
    const flags = fields.find((f) => f.key === 'flags')!
    expect(rules.kind).toBe('chips')
    expect(rules.ruleIds).toBe(true)
    expect(flags.warning).toBe(true)
  })

  it('without a schema the layout is inferred from the output', () => {
    const run = envelope('ftl-qualify.qualify')
    const sections = buildSections(null, run.output)
    expect(sections).toHaveLength(1)
    const kinds = Object.fromEntries(
      sections[0].fields.map((f) => [f.key, f.kind]),
    )
    expect(kinds.matched_items).toBe('table')
    expect(kinds.flags).toBe('chips')
    expect(kinds.confidence).toBe('scalar')
  })

  it('no output (running, failed, review) gives no sections', () => {
    expect(
      buildSections(qSchema, envelope('ftl-qualify.failed').output),
    ).toEqual([])
    expect(
      buildSections(qSchema, envelope('ftl-qualify.running').output),
    ).toEqual([])
    expect(
      buildSections(
        qSchema,
        envelope('ftl-qualify.review-after-repairs').output,
      ),
    ).toEqual([])
  })
})

describe('buildSections (document-preparation: needs_ocr)', () => {
  const schema = versionSummary('document-preparation').output_schema as never
  it('shows the Attention section with the scan as a warning chip', () => {
    const run = envelope('document-preparation.needs_ocr')
    const sections = buildSections(schema, run.output)
    const attention = sections.find((s) => s.title === 'Attention')!
    const needsOcr = attention.fields.find((f) => f.key === 'needs_ocr')!
    expect(needsOcr.warning).toBe(true)
    expect(needsOcr.value).toEqual(['scan.pdf'])
    // unreadable is empty and a warning field: not drawn.
    expect(attention.fields.map((f) => f.key)).not.toContain('unreadable')
  })

  it('fields without a hint are internal when the schema is curated', () => {
    const run = envelope('document-preparation.needs_ocr')
    const keys = buildSections(schema, run.output).flatMap((s) =>
      s.fields.map((f) => f.key),
    )
    expect(keys).not.toContain('spec_doc_id')
    expect(keys).not.toContain('headings')
    expect(keys).toContain('documents')
  })

  it('prepared (all readable) has no Attention section', () => {
    const run = envelope('document-preparation.prepared')
    const titles = buildSections(schema, run.output).map((s) => s.title)
    expect(titles).not.toContain('Attention')
  })
})

describe('run level', () => {
  it('chip: from display, from status for failed/running, from status_map otherwise', () => {
    expect(chipForRun(envelope('ftl-qualify.qualify'), qMap)).toEqual({
      label: 'Qualify',
      tone: 'success',
    })
    expect(chipForRun(envelope('ftl-qualify.needs_review'), qMap).tone).toBe(
      'warning',
    )
    expect(chipForRun(envelope('ftl-qualify.disqualify'), qMap).tone).toBe(
      'danger',
    )
    expect(chipForRun(envelope('ftl-qualify.failed'), qMap).label).toBe(
      'Failed',
    )
    expect(chipForRun(envelope('ftl-qualify.running'), qMap).label).toBe(
      'Running',
    )
    expect(
      chipForRun(envelope('ftl-qualify.review-after-repairs'), qMap).tone,
    ).toBe('warning')
  })

  it('warnings carry rule ids, review errors are errors', () => {
    const ok = normaliseWarnings(envelope('ftl-qualify.qualify'))
    expect(ok).toEqual([
      {
        level: 'warn',
        message: 'Roller guide size is not stated; engineering review flagged.',
        path: 'matched_items[1]',
        ruleId: 'FTL-SIZE',
      },
    ])
    const review = normaliseWarnings(
      envelope('ftl-qualify.review-after-repairs'),
    )
    expect(review[0]).toMatchObject({
      level: 'error',
      ruleId: 'FTL-RULE-EXISTS',
    })
  })

  it('attention counts run warnings plus non-empty flagged fields', () => {
    const run = envelope('ftl-qualify.qualify')
    // 1 run warning + 1 flag ("Roller guide size to be confirmed"); missing_content=false does not count as a flag? it is a flagged scalar with a value.
    const n = countAttention(run, buildSections(qSchema, run.output))
    expect(n).toBeGreaterThanOrEqual(2)
  })

  it('latest attempt per node', () => {
    const base = instanceRuns()[0]
    const later = { ...base, attempt: 2, createdAt: '2026-11-15T00:00:00Z' }
    expect(latestRunByActivity([base, later])[base.activityId].attempt).toBe(2)
    expect(Object.keys(latestRunByActivity(instanceRuns()))).toEqual([
      'act_prep',
      'act_qualify',
    ])
  })

  it('header facts: insight and score from the newest finished runs, amount null', () => {
    const facts = genericHeaderFacts(instanceRuns())
    expect(facts.insight).toBe(
      'Pursue: modernization of 4 cars, governors and roller guides requested.',
    )
    expect(facts.score).toBe(92)
    expect(facts.amount).toBeNull()
  })

  it('header amount survives a later run without one', () => {
    const [prep, qualify] = instanceRuns()
    const priced = {
      ...prep,
      createdAt: '2026-11-14T08:00:00Z',
      run: {
        ...prep.run,
        display: {
          ...prep.run.display!,
          currency: 'USD',
          headline_amount: 1250.5,
        },
      },
    }
    const facts = genericHeaderFacts([priced, qualify])
    expect(facts).toMatchObject({ amount: 1250.5, currency: 'USD' })
  })
})

describe('formatting', () => {
  it('formats percent, currency, date, status', () => {
    expect(formatScalar(0.92, 'percent')).toBe('92%')
    expect(formatScalar(87, 'percent')).toBe('87%')
    expect(
      formatScalar(1250.5, 'currency', { currency: 'USD', locale: 'en-US' }),
    ).toBe('$1,250.50')
    expect(formatScalar('2026-12-12', 'date', { locale: 'en-US' })).toBe(
      '12/12/2026',
    )
    expect(formatScalar('needs_ocr', 'status')).toBe('Needs OCR')
    expect(formatScalar(null, 'text')).toBe('—')
  })
  it('humanize and tones', () => {
    expect(humanize('catalog_ref')).toBe('Catalog ref')
    expect(humanize('projectName')).toBe('Project name')
    expect(toneForStatus('ok')).toBe('success')
    expect(toneForStatus('needs_ocr')).toBe('warning')
    expect(toneForStatus('unreadable')).toBe('danger')
    expect(toneForStatus('whatever')).toBe('neutral')
    expect(scorePercent(0.555)).toBe(56)
    expect(scorePercent(null)).toBeUndefined()
  })
})

describe('variants compare (sample data)', () => {
  const variants = [
    { lead_time: '4 weeks', name: 'Quote 1', total: 1200 },
    { lead_time: '4 weeks', name: 'Quote 2', total: 1500 },
    { lead_time: '6 weeks', name: 'Quote 3', total: 1100 },
  ]
  const cols = [
    { label: 'Total', path: 'total' },
    { label: 'Lead time', path: 'lead_time' },
  ]
  it('one row per column, differences flagged', () => {
    const rows = buildCompareRows(variants, cols)
    expect(rows.map((r) => r.values)).toEqual([
      [1200, 1500, 1100],
      ['4 weeks', '4 weeks', '6 weeks'],
    ])
    expect(rows.map(rowDiffers)).toEqual([true, true])
    expect(rowDiffers({ key: 'x', label: 'x', values: ['a', 'a'] })).toBe(false)
  })
})

describe('rerunToast', () => {
  const base = { attempt: 2, moved: false, runId: 'r1' }
  it('says success only for a run that did not fail or need review', () => {
    expect(rerunToast({ ...base, status: 'succeeded' })).toEqual({
      kind: 'started',
      variant: 'success',
    })
  })
  it('shows the failure text of a failed run as an error (the call still answered 200)', () => {
    expect(
      rerunToast({
        ...base,
        run: { error: 'model_error: model call failed' },
        status: 'failed',
      }),
    ).toEqual({
      detail: 'model_error: model call failed',
      kind: 'failed',
      variant: 'error',
    })
  })
  it('warns for a run sent to review and copes with a missing error', () => {
    expect(rerunToast({ ...base, status: 'review' })).toEqual({
      detail: undefined,
      kind: 'review',
      variant: 'warning',
    })
    expect(
      rerunToast({ ...base, run: { error: null }, status: 'FAILED' }).kind,
    ).toBe('failed')
  })
})

describe('ticket header result chip', () => {
  it('turns an outcome into the chip text', () => {
    expect(outcomeLabel('NOT_MATCHED')).toBe('Not Matched')
    expect(outcomeLabel('DUPLICATE')).toBe('Duplicate')
    expect(outcomeLabel('NON_INVOICE')).toBe('Non Invoice')
  })

  it("takes the newest finished run's chip, else its outcome", () => {
    const [run] = instanceRuns()
    const ap = {
      ...run,
      run: {
        ...run.run,
        display: { ...run.run.display!, chip: null },
        outcome: 'PARTIALLY_MATCHED',
        status: 'succeeded' as const,
      },
    }
    expect(genericHeaderFacts([ap]).decision).toBe('Partially Matched')
    const chipped = {
      ...ap,
      run: {
        ...ap.run,
        display: {
          ...ap.run.display!,
          chip: { label: 'Qualified', tone: 'success' as const },
        },
      },
    }
    expect(genericHeaderFacts([chipped]).decision).toBe('Qualified')
    expect(genericHeaderFacts([]).decision).toBe('')
  })
})

describe('apResultAgentData (generic step with apResult on)', () => {
  const header = {
    amount: 911.25,
    currency: 'USD',
    decision: 'Matched',
    insight: 'Run insight',
    score: 100,
  }

  it('keeps the whole AP result row so the AP cards can read it', () => {
    const row = {
      back_order: [],
      debug: { 'Side-by-side Line Item matching': [{ line: 1 }] },
      decision: 'MATCHED',
      invoice_errors: [],
      po_row: { source: 'EZOFIS DB' },
      reason: 'The overall matching score is 100%.',
      score: 98,
    }
    expect(apResultAgentData(row, header)).toEqual(row)
  })

  it('fills only missing decision, reason and score from the run', () => {
    const data = apResultAgentData({ invoice_errors: [], reason: '' }, header)
    expect(data).toMatchObject({
      decision: 'Matched',
      invoice_errors: [],
      reason: 'Run insight',
      score: 100,
    })
  })

  it('is null without an AP result row (header-only data stays)', () => {
    expect(apResultAgentData(undefined, header)).toBeNull()
    expect(apResultAgentData({}, header)).toBeNull()
  })
})

describe('canRetryAgentStep', () => {
  const failed = envelope('ftl-qualify.failed')
  const ok = { canEdit: true, nodeIsCurrent: true, rerunning: false }

  it('is true only for a failed run on the step the request waits at', () => {
    expect(canRetryAgentStep({ ...ok, run: failed })).toBe(true)
  })

  it('is false for a run that did not fail', () => {
    expect(
      canRetryAgentStep({ ...ok, run: envelope('ftl-qualify.qualify') }),
    ).toBe(false)
    expect(
      canRetryAgentStep({ ...ok, run: envelope('ftl-qualify.running') }),
    ).toBe(false)
    expect(canRetryAgentStep({ ...ok, run: undefined })).toBe(false)
  })

  it('is false when the request moved on, the person cannot edit, or a re-run is going', () => {
    expect(
      canRetryAgentStep({ ...ok, nodeIsCurrent: false, run: failed }),
    ).toBe(false)
    expect(canRetryAgentStep({ ...ok, canEdit: false, run: failed })).toBe(
      false,
    )
    expect(canRetryAgentStep({ ...ok, rerunning: true, run: failed })).toBe(
      false,
    )
  })
})
