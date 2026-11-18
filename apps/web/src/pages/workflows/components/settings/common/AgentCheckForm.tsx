import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import {
  agentChecksApi,
  type Check,
  type ChecksEditorData,
  type CheckView,
} from '@/api/v6/agentChecks'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import { newBuilder } from '../../../utils/agentChecksModel'
import AgentCheckBuilder from './AgentCheckBuilder'
import AgentCheckTester from './AgentCheckTester'

interface Props {
  check: CheckView
  editor: ChecksEditorData
  slug: string
  onChange: (next: CheckView) => void
}

/** One check: name, severity, message, rule id, then the builder or (under Advanced) the expression, and the tester. */
export default function AgentCheckForm({
  check,
  editor,
  slug,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [busy, setBusy] = useState(false)
  const advanced = !check.builder
  const severity = [
    { id: 'error', name: t`Blocks the answer (error)` },
    { id: 'warn', name: t`Shown only (warning)` },
  ]
  const patch = (change: Partial<Check>) => onChange({ ...check, ...change })

  const toAdvanced = async () => {
    if (!check.builder) return
    setBusy(true)
    try {
      const r = await agentChecksApi.compile(slug, check.builder)
      if (r.ok && r.expect)
        onChange({
          ...check,
          builder: null,
          expect: r.expect,
          explanation: r.summary,
          plain: undefined,
          when: r.when ?? undefined,
        } as CheckView)
    } finally {
      setBusy(false)
    }
  }

  const toBuilder = () => {
    const first = editor.templates[0]
    if (!first) return
    onChange({
      ...check,
      builder: newBuilder(first),
      expect: undefined,
      explanation: undefined,
      when: undefined,
    })
  }

  return (
    <div
      className='space-y-3 border-t border-gray-3 px-2.5 py-3'
      data-testid='agent-check-form'
    >
      <InputText
        label={t`Name`}
        value={check.name ?? ''}
        onChange={(name) => patch({ name })}
      />
      <InputSelect
        label={t`When it fails`}
        options={severity}
        value={severity.find((s) => s.id === check.severity) ?? null}
        onChange={(v) => v && patch({ severity: v.id as Check['severity'] })}
      />
      <InputText
        description={t`Shown to the agent and the reviewer when the check fails. Leave empty to use the plain sentence.`}
        label={t`Message`}
        value={check.message ?? ''}
        onChange={(message) => patch({ message })}
      />
      <InputText
        description={t`The rule this check enforces, if any.`}
        label={t`Rule id`}
        value={check.rule_id ?? ''}
        optional
        onChange={(rule_id) => patch({ rule_id })}
      />

      {advanced ? (
        <div className='space-y-2' data-testid='agent-check-advanced'>
          <div className='rounded-lg bg-orange-2 px-2.5 py-1.5 text-11 text-orange-11'>
            {t`Advanced: this check is written as an expression. Most checks can be built from a template instead.`}
          </div>
          <InputTextarea
            label={t`Expression (must be true for the answer to pass)`}
            minRows={3}
            value={check.expect ?? ''}
            onChange={(expect) => patch({ expect })}
          />
          <InputText
            description={t`Optional: the check only applies when this is true.`}
            label={t`Applies when`}
            value={check.when ?? ''}
            optional
            onChange={(when) => patch({ when })}
          />
          <InputTextarea
            description={t`In plain words, what does this check do?`}
            label={t`Plain explanation`}
            minRows={2}
            value={check.explanation ?? check.plain?.text ?? ''}
            onChange={(explanation) => patch({ explanation })}
          />
          <Button
            label={t`Use a template instead`}
            size='xs'
            variant='ghost'
            onClick={toBuilder}
          />
        </div>
      ) : (
        <>
          <AgentCheckBuilder
            builder={check.builder!}
            editor={editor}
            slug={slug}
            onChange={(builder) => patch({ builder })}
          />
          <Button
            disabled={busy}
            label={t`Open as advanced (expression)`}
            size='xs'
            variant='ghost'
            onClick={toAdvanced}
          />
        </>
      )}
      <AgentCheckTester
        check={{ ...check, plain: undefined } as Check}
        slug={slug}
      />
    </div>
  )
}
