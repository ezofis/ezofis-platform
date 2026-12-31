import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  agentEvaluationApi,
  agentEvaluationKeys,
  type EvalCase,
  type EvalTestSet,
} from '@/api/v6/agentEvaluation'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Skeleton from '@/components/base/Skeleton'
import EvalImport from './EvalImport'
import {
  type CaseForm,
  caseToForm,
  EMPTY_CASE_FORM,
  formToBody,
} from './evaluationModel'
import useEvalErrorText from './useEvalErrorText'

interface FormProps {
  slug: string
  original?: EvalCase
  setId: string
  onDone: () => void
}

interface Props {
  canEdit: boolean
  /** Starts an evaluation of one set or one case; disabled while one runs. */
  canRun: boolean
  slug: string
  onRunCase: (caseId: string) => void
  onRunSet: (setId: string) => void
}

/** Test sets and their cases: list, add, edit, delete (all through the evaluation API). */
export default function EvalCases({
  canEdit,
  canRun,
  slug,
  onRunCase,
  onRunSet,
}: Props) {
  const { t } = useLingui()
  const errorText = useEvalErrorText()
  const [chosen, setChosen] = useState<null | string>(null)
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const sets = useQuery({
    queryKey: agentEvaluationKeys.sets(slug),
    retry: false,
    queryFn: () => agentEvaluationApi.listSets(slug),
  })
  const list = sets.data ?? []
  const current = list.find((s) => s.id === chosen) ?? list[0]
  const cases = useQuery({
    enabled: Boolean(current),
    queryKey: agentEvaluationKeys.cases(slug, current?.id ?? ''),
    retry: false,
    queryFn: () => agentEvaluationApi.listCases(current!.id),
  })

  if (sets.isLoading) return <Skeleton className='h-24' />
  if (sets.isError)
    return (
      <p className='text-13 text-red-11' role='alert'>
        {errorText(sets.error)}
      </p>
    )

  const options = list.map((s) => ({
    id: s.id,
    name: `${s.name} (${s.caseCount})`,
  }))

  return (
    <section
      aria-label={t`Test cases`}
      className='space-y-3'
      data-testid='eval-cases'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 className='text-14 font-semibold text-gray-13'>{t`Test cases`}</h3>
        {current && canRun ? (
          <Button
            color='gray'
            data-testid='eval-run-set'
            icon='lucide:play'
            label={t`Run this set`}
            size='sm'
            variant='outline'
            onClick={() => onRunSet(current.id)}
          />
        ) : null}
      </div>

      {!list.length ? (
        <p className='text-13 text-gray-10' data-testid='eval-no-sets'>
          {t`You have no test sets yet. Start by giving your first one a name below, for example “Everyday invoices”. After that you add examples to it. A case is one example plus the answer you expect. You can also save a run from Try it as a case.`}
        </p>
      ) : (
        <InputSegmentedControl
          className='max-w-full'
          options={options}
          value={options.find((o) => o.id === current?.id) ?? options[0]}
          variant='compact'
          onChange={(o) => {
            setChosen(String(o.id))
            setAdding(false)
            setImporting(false)
          }}
        />
      )}

      {current ? (
        cases.isLoading ? (
          <Skeleton className='h-24' />
        ) : cases.isError ? (
          <p className='text-13 text-red-11' role='alert'>
            {errorText(cases.error)}
          </p>
        ) : (
          <>
            {cases.data?.length ? (
              <ul className='divide-y divide-gray-4 rounded-xl border border-gray-4'>
                {cases.data.map((c) => (
                  <CaseLine
                    canEdit={canEdit}
                    item={c}
                    key={c.id}
                    slug={slug}
                    onRun={canRun ? () => onRunCase(c.id) : undefined}
                  />
                ))}
              </ul>
            ) : (
              <p className='text-13 text-gray-10' data-testid='eval-no-cases'>
                {t`This set has no cases yet.`}
              </p>
            )}
            {canEdit ? (
              adding ? (
                <CaseEditor
                  slug={slug}
                  setId={current.id}
                  onDone={() => setAdding(false)}
                />
              ) : importing ? (
                <EvalImport
                  key={current.id}
                  set={current}
                  slug={slug}
                  onDone={() => setImporting(false)}
                />
              ) : (
                <div className='flex flex-wrap gap-2'>
                  <Button
                    color='primary'
                    data-testid='eval-add-case'
                    icon='lucide:plus'
                    label={t`Add test case`}
                    size='sm'
                    onClick={() => setAdding(true)}
                  />
                  <Button
                    color='gray'
                    data-testid='eval-import-open'
                    icon='lucide:upload'
                    label={t`Import cases`}
                    size='sm'
                    variant='outline'
                    onClick={() => setImporting(true)}
                  />
                </div>
              )
            ) : null}
          </>
        )
      ) : null}

      {canEdit ? (
        <NewSet
          autoFocus={!list.length}
          slug={slug}
          onCreated={(s) => {
            setChosen(s.id)
            setAdding(true)
          }}
        />
      ) : null}
    </section>
  )
}

/** Inline add / edit form of one case (no modal, per the web style rules). */
function CaseEditor({ original, slug, setId, onDone }: FormProps) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useEvalErrorText()
  const [form, setForm] = useState<CaseForm>(() =>
    original ? caseToForm(original) : EMPTY_CASE_FORM,
  )
  const [error, setError] = useState('')
  const set =
    <K extends keyof CaseForm>(key: K) =>
    (value: CaseForm[K]) =>
      setForm((f) => ({ ...f, [key]: value }))
  const { body, problems } = formToBody(form, original)
  const save = useMutation({
    mutationFn: () =>
      original
        ? agentEvaluationApi.updateCase(original.id, body)
        : agentEvaluationApi.addCase(setId, body),
    onError: (e) => setError(errorText(e)),
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: agentEvaluationKeys.all(slug),
      })
      onDone()
    },
  })
  const hasInput = Boolean(form.message.trim() || form.fields.trim())
  return (
    <div
      className='space-y-2 rounded-lg border border-gray-4 bg-surface-muted p-3'
      data-testid='eval-case-form'
    >
      <InputText label={t`Name`} value={form.name} onChange={set('name')} />
      <InputTextarea
        label={t`Message`}
        minRows={3}
        placeholder={t`What a person would send to the agent.`}
        value={form.message}
        autosize
        onChange={set('message')}
      />
      <InputTextarea
        description={t`One per line, for example "amount: 450".`}
        label={t`Fields`}
        minRows={2}
        value={form.fields}
        autosize
        onChange={set('fields')}
      />
      {problems.length ? (
        <p className='text-12 text-red-11' data-testid='eval-fields-invalid'>
          {t`Write each field as "name: value".`}
        </p>
      ) : null}
      {original?.inputs.form ? null : (
        <InputText
          description={t`What a person expects the agent to decide, for example "approve".`}
          label={t`Expected decision`}
          value={form.decision}
          onChange={set('decision')}
        />
      )}
      <InputCheckbox
        checked={form.important}
        label={t`Important case (it must always be right)`}
        onChange={set('important')}
      />
      <InputText label={t`Notes`} value={form.notes} onChange={set('notes')} />
      {error ? (
        <p className='text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
      <div className='flex gap-2'>
        <Button
          color='primary'
          data-testid='eval-case-save'
          disabled={!form.name.trim() || !hasInput || problems.length > 0}
          label={original ? t`Save changes` : t`Add case`}
          loading={save.isPending}
          size='sm'
          onClick={() => save.mutate()}
        />
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={onDone}
        />
      </div>
    </div>
  )
}

/** One case line with edit and an inline delete confirmation. */
function CaseLine({
  canEdit,
  item,
  slug,
  onRun,
}: {
  canEdit: boolean
  item: EvalCase
  slug: string
  /** Runs only this case; absent while an evaluation runs. */
  onRun?: () => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useEvalErrorText()
  const [mode, setMode] = useState<'confirm' | 'edit' | 'view'>('view')
  const [error, setError] = useState('')
  const remove = useMutation({
    mutationFn: () => agentEvaluationApi.deleteCase(item.id),
    onError: (e) => {
      setError(errorText(e))
      setMode('view')
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: agentEvaluationKeys.all(slug) }),
  })
  if (mode === 'edit')
    return (
      <li className='p-3'>
        <CaseEditor
          original={item}
          slug={slug}
          setId={item.testSetId}
          onDone={() => setMode('view')}
        />
      </li>
    )
  const decision =
    item.expected?.decision == null ? null : String(item.expected.decision)
  const values = item.expected?.values
  const filled =
    values && typeof values === 'object' ? Object.keys(values).length : 0
  const files = 'files' in item.inputs || 'ticket' in item.inputs
  return (
    <li className='space-y-2 p-3' data-testid={`eval-case-${item.id}`}>
      <div className='flex items-start gap-3'>
        <div className='min-w-0 flex-1'>
          <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
            <span className='text-13 leading-5 font-medium text-gray-13'>
              {item.name}
            </span>
            {item.important ? (
              <Badge color='violet' label={t`Important`} />
            ) : null}
            {item.kind === 'holdout' ? (
              <Badge color='gold' label={t`Holdout (admins only)`} />
            ) : null}
            {files ? <Badge color='orange' label={t`Uses files`} /> : null}
          </div>
          <p className='mt-0.5 text-12 leading-4 text-gray-10'>
            {decision != null
              ? t`Expects: ${decision}`
              : filled
                ? t`Expected form fields: ${filled}`
                : t`No expected decision yet`}
          </p>
        </div>
        {canEdit && mode === 'view' ? (
          <div className='flex shrink-0 flex-wrap items-center justify-end gap-2'>
            {onRun && !files ? (
              <Button
                color='gray'
                data-testid={`eval-case-run-${item.id}`}
                icon='lucide:play'
                label={t`Run this case`}
                size='xs'
                variant='outline'
                onClick={onRun}
              />
            ) : null}
            <Button
              color='gray'
              data-testid={`eval-case-edit-${item.id}`}
              icon='lucide:pencil'
              label={t`Edit`}
              size='xs'
              variant='outline'
              onClick={() => setMode('edit')}
            />
            <Button
              color='gray'
              data-testid={`eval-case-delete-${item.id}`}
              icon='lucide:trash-2'
              label={t`Delete`}
              size='xs'
              variant='outline'
              onClick={() => setMode('confirm')}
            />
          </div>
        ) : null}
      </div>
      {item.inputs.message ? (
        <p className='line-clamp-2 text-12 leading-4 text-gray-11'>
          {String(item.inputs.message)}
        </p>
      ) : null}
      {mode === 'confirm' ? (
        <div
          className='flex flex-wrap items-center gap-2 rounded-md border border-red-4 bg-red-2 p-2 text-12 text-red-12'
          data-testid='eval-case-confirm'
        >
          <span className='flex-1'>{t`Delete this test case?`}</span>
          <Button
            color='red'
            data-testid='eval-case-delete-confirm'
            label={t`Delete`}
            loading={remove.isPending}
            size='xs'
            onClick={() => remove.mutate()}
          />
          <Button
            color='gray'
            label={t`Keep`}
            size='xs'
            variant='outline'
            onClick={() => setMode('view')}
          />
        </div>
      ) : null}
      {error ? (
        <p className='text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
    </li>
  )
}

/** A new test set, inline. */
function NewSet({
  autoFocus,
  slug,
  onCreated,
}: {
  autoFocus?: boolean
  slug: string
  onCreated: (s: EvalTestSet) => void
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useEvalErrorText()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => agentEvaluationApi.createSet(slug, { name: name.trim() }),
    onError: (e) => setError(errorText(e)),
    onSuccess: async (s) => {
      await client.invalidateQueries({
        queryKey: agentEvaluationKeys.sets(slug),
      })
      setName('')
      onCreated(s)
    },
  })
  return (
    <form
      className='flex flex-wrap items-end gap-2 rounded-xl border border-gray-4 bg-surface p-3'
      data-testid='eval-new-set'
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim() && !create.isPending) create.mutate()
      }}
    >
      <InputText
        autoFocus={autoFocus}
        className='min-w-56 flex-1'
        label={t`Name your test set`}
        placeholder={t`For example "Everyday invoices"`}
        value={name}
        onChange={setName}
      />
      <Button
        color={autoFocus ? 'primary' : 'gray'}
        data-testid='eval-new-set-create'
        disabled={!name.trim()}
        label={t`Create`}
        loading={create.isPending}
        size='md'
        type='submit'
        variant={autoFocus ? 'solid' : 'outline'}
      />
      {error ? (
        <p className='w-full text-12 text-red-11' role='alert'>
          {error}
        </p>
      ) : null}
    </form>
  )
}
