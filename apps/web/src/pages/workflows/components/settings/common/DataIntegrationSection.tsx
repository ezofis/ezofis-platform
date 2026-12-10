import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import formApi from '@/api/form/form'
import { getMasterFormsQueryOptions } from '@/api/form/queries'
import { requestApi } from '@/api/requests/requests'
import { suggestFieldMapping } from '@/api/v6/fieldMapping'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Tooltip from '@/components/base/Tooltip'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import { useSamplePreviewOn } from '../../../stores/useSamplePreviewStore'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import {
  areTypesCompatible,
  buildFieldMappingPayload,
  type DataSyncSettings,
  extractFormFields,
  type FieldMappingRow,
  type IntegrationField,
  mergeSuggestedMappings,
  resolveSuggestedMappings,
  type SyncTarget,
  toStoredDataSync,
  validateDataSync,
} from '../../../utils/dataIntegrationMapping'
import { SamplePreviewSwitch } from '../../agent/SamplePreviews'
import PanelCard from '../../panel-shell/PanelCard'
import PlainWords from '../../panel-shell/PlainWords'
import { ExternalRecordPreview, SaveFailurePreview } from './DataSyncPreviews'

const toConnectionOptions = (raw: any, fallback: string) =>
  Array.isArray(raw)
    ? raw.map((item: any) => ({
        id: String(item.id),
        name:
          item.name ||
          item.externalAccountEmail ||
          item.email ||
          `${fallback} (${item.id})`,
      }))
    : []

const toOptions = (fields: IntegrationField[]): Option[] =>
  fields.map((field) => ({ id: field.id, name: field.label }))

const EMPTY_ROW: FieldMappingRow = {
  IsMainField: false,
  masterFieldId: '',
  workflowFieldId: '',
}

/** Compact select with the full selected label on hover (narrow panel). */
const MappingSelect = ({
  error,
  options,
  placeholder,
  value,
  onChange,
}: {
  error?: boolean
  options: Option[]
  placeholder: string
  value: Option | null
  onChange: (value: Option | null) => void
}) => (
  <Tooltip
    className='w-full'
    content={value?.name || ''}
    disabled={!value}
    position='top'
  >
    <InputSelect
      className={cn('w-full min-w-0', error && '[&_input]:border-red-7')}
      options={options}
      placeholder={placeholder}
      rightSectionIcon='lucide:chevrons-up-down'
      value={value}
      searchable
      wrapOptions
      onChange={onChange}
    />
  </Tooltip>
)

/**
 * "Data Integration" for any workflow block: sync the request's data to a
 * Master Form (matched on a main field, with a workflow → master field
 * mapping), QuickBooks or SAP. Saved per block on `node.data.endSync`.
 */
export default function DataIntegrationSection({ node }: { node: Node }) {
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const currentNode = liveNodes.find((n) => n.id === node.id) || node
  const { t } = useLingui()
  const previewOn = useSamplePreviewOn()
  const sync: DataSyncSettings = (currentNode.data as any)?.endSync || {
    enabled: false,
  }
  const target: SyncTarget = sync.target || 'MASTER_FORM'
  const isMasterSync = sync.enabled && target === 'MASTER_FORM'
  const mappings = useMemo(() => sync.fieldMappings || [], [sync.fieldMappings])

  // Latest settings for async callbacks (auto-map resolves after edits).
  const syncRef = useRef(sync)
  syncRef.current = sync

  const update = useCallback(
    (patch: Partial<DataSyncSettings>) =>
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: {
                  ...n.data,
                  // Ids only in the saved JSON (labels come from the forms).
                  endSync: toStoredDataSync({
                    ...((n.data as any)?.endSync || { enabled: false }),
                    ...patch,
                  }),
                },
              }
            : n,
        ),
      ),
    [node.id, setNodes],
  )

  const { data: masterForms = [] } = useQuery({
    ...getMasterFormsQueryOptions(),
    enabled: sync.enabled,
  })
  const { data: qbRaw = [] } = useQuery({
    ...getConnectionQueryOptions('QUICKBOOKS'),
    enabled: sync.enabled && target === 'QUICKBOOKS',
  })
  const { data: sapRaw = [] } = useQuery({
    ...getConnectionQueryOptions('SAP'),
    enabled: sync.enabled && target === 'SAP',
  })
  const connectionOptions = useMemo(
    () =>
      target === 'QUICKBOOKS'
        ? toConnectionOptions(qbRaw, 'QuickBooks')
        : toConnectionOptions(sapRaw, 'SAP'),
    [qbRaw, sapRaw, target],
  )

  // Workflow form controls (left column) and master form controls (right).
  const workflowFormId = useWorkflowStore((state) => state.form)
  const workflowFieldsQuery = useQuery({
    enabled: isMasterSync && Boolean(workflowFormId),
    queryKey: ['data-integration-workflow-fields', workflowFormId],
    staleTime: 60_000,
    queryFn: async () =>
      extractFormFields((await requestApi.getForm(workflowFormId!))?.formJson),
  })
  const masterFieldsQuery = useQuery({
    enabled: isMasterSync && Boolean(sync.masterFormId),
    queryKey: ['data-integration-master-fields', sync.masterFormId],
    staleTime: 60_000,
    queryFn: async () => {
      const response = await formApi.getFormDataById(String(sync.masterFormId))
      if (response?.error) throw new Error(response.error)
      const data = response?.data || {}
      return extractFormFields(data.formJson || data._json)
    },
  })
  const workflowFields = useMemo(
    () => workflowFieldsQuery.data || [],
    [workflowFieldsQuery.data],
  )
  const masterFields = useMemo(
    () => masterFieldsQuery.data || [],
    [masterFieldsQuery.data],
  )
  const fieldsReady =
    workflowFieldsQuery.isSuccess && masterFieldsQuery.isSuccess

  // --- Auto map (POST /field-mapping) -----------------------------------
  const [isMapping, setIsMapping] = useState(false)
  const [mapMessage, setMapMessage] = useState<{
    text: string
    tone: 'error' | 'info'
  } | null>(null)
  const requestSeqRef = useRef(0)
  const autoMappedKeyRef = useRef('')

  const runAutoMap = useCallback(async () => {
    const current = syncRef.current
    const masterFormId = current.masterFormId
    if (!masterFormId) return
    if (!workflowFields.length) {
      setMapMessage({
        text: 'The workflow form has no fields to map.',
        tone: 'info',
      })
      return
    }
    const payload = buildFieldMappingPayload(workflowFields, masterFields)
    if (!payload.headerFields.length) {
      setMapMessage({
        text: 'The master form has no other fields to map.',
        tone: 'info',
      })
      return
    }
    const seq = ++requestSeqRef.current
    setIsMapping(true)
    setMapMessage(null)
    const { data, error } = await suggestFieldMapping(payload)
    // A newer request, or a different master form since: drop this result.
    if (seq !== requestSeqRef.current) return
    setIsMapping(false)
    if (syncRef.current.masterFormId !== masterFormId) return
    if (error || !data) {
      setMapMessage({
        text: `${error || 'No suggestions returned.'} Existing mappings were kept.`,
        tone: 'error',
      })
      return
    }
    const suggested = resolveSuggestedMappings(
      data,
      workflowFields,
      masterFields,
    )
    const { added, rows } = mergeSuggestedMappings(
      syncRef.current.fieldMappings || [],
      suggested,
    )
    if (added > 0) update({ fieldMappings: rows })
    setMapMessage({
      text:
        added > 0
          ? `Added ${added} suggested mapping${added === 1 ? '' : 's'}. Your existing rows were kept.`
          : 'No new matches found. Add rows to map the remaining fields.',
      tone: 'info',
    })
  }, [masterFields, update, workflowFields])

  // Auto map once per master form / field set while nothing is mapped yet,
  // never on every render or dropdown change.
  const autoMapKey = `${sync.masterFormId}|${workflowFields.map((f) => f.id).join(',')}|${masterFields.map((f) => f.id).join(',')}`
  useEffect(() => {
    if (!isMasterSync || !sync.masterFormId || !fieldsReady) return
    if (mappings.length > 0) return
    if (autoMappedKeyRef.current === autoMapKey) return
    autoMappedKeyRef.current = autoMapKey
    void runAutoMap()
  }, [
    autoMapKey,
    fieldsReady,
    isMasterSync,
    mappings.length,
    runAutoMap,
    sync.masterFormId,
  ])

  // --- Handlers ------------------------------------------------------------
  const handleTargetChange = (next: SyncTarget) =>
    // Switching target clears the previous target's selections.
    update({
      connectorId: '',
      fieldMappings: [],
      masterFormId: '',
      target: next,
    })

  const handleMasterFormChange = (value: Option | null) => {
    // Field ids belong to the old form: clear the mappings.
    requestSeqRef.current += 1
    setIsMapping(false)
    setMapMessage(null)
    update({
      connectorId: '',
      fieldMappings: [],
      masterFormId: value ? String(value.id) : '',
    })
  }

  const updateRow = (index: number, patch: Partial<FieldMappingRow>) =>
    update({
      fieldMappings: mappings.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    })

  const removeRow = (index: number) =>
    update({ fieldMappings: mappings.filter((_, i) => i !== index) })

  const addRow = () =>
    update({ fieldMappings: [...mappings, { ...EMPTY_ROW }] })

  // --- Derived view state --------------------------------------------------
  const workflowById = useMemo(
    () => new Map(workflowFields.map((field) => [field.id, field])),
    [workflowFields],
  )
  const masterById = useMemo(
    () => new Map(masterFields.map((field) => [field.id, field])),
    [masterFields],
  )
  const workflowOptions = useMemo(
    () => toOptions(workflowFields),
    [workflowFields],
  )
  const mappedCount = mappings.filter(
    (row) => row.workflowFieldId && row.masterFieldId,
  ).length
  const mainCount = mappings.filter((row) => row.IsMainField).length
  const errors = validateDataSync(sync, (id) => masterById.get(id)?.label)

  const selectedForm = masterForms.find(
    (form: any) => String(form.id) === String(sync.masterFormId),
  )
  const selectedConnection = connectionOptions.find(
    (option) => option.id === String(sync.connectorId),
  )

  const destName =
    target === 'MASTER_FORM'
      ? String(selectedForm?.name || t`the table`)
      : target === 'QUICKBOOKS'
        ? 'QuickBooks'
        : 'SAP'
  const destinations: {
    desc: string
    icon: string
    id: SyncTarget
    title: string
  }[] = [
    {
      desc: t`A master form table in EZOFIS`,
      icon: 'lucide:database',
      id: 'MASTER_FORM',
      title: t`EZOFIS table`,
    },
    {
      desc: t`Send it to your QuickBooks account`,
      icon: 'brand:quickbooks',
      id: 'QUICKBOOKS',
      title: 'QuickBooks',
    },
    {
      desc: t`Send it to your SAP system`,
      icon: 'brand:sap',
      id: 'SAP',
      title: 'SAP',
    },
  ]
  const connectionName = selectedConnection?.name ?? ''
  const summary = !sync.enabled
    ? t`This step doesn't save its data anywhere else.`
    : target === 'MASTER_FORM'
      ? sync.masterFormId
        ? t`The request's form data is saved in ${destName}. ${mappedCount} fields are matched.`
        : t`Choose the table the data goes to.`
      : selectedConnection
        ? t`The request's data is sent to ${destName} using ${connectionName}.`
        : t`Choose the ${destName} connection to use.`

  return (
    <>
      <PanelCard
        description={t`Copy the request's form data to an EZOFIS table, QuickBooks or SAP as it moves through this step.`}
        icon='lucide:refresh-cw'
        title={t`Save this step's data somewhere else?`}
      >
        <div className='flex items-center gap-3'>
          <span className='flex-1 text-13 font-medium text-gray-12'>
            {t`Save the data`}
          </span>
          <InputSwitch
            aria-label={t`Save the data`}
            checked={!!sync.enabled}
            onChange={(checked) =>
              update({ enabled: checked, target: sync.target || 'MASTER_FORM' })
            }
          />
        </div>
        <PlainWords>{summary}</PlainWords>
      </PanelCard>

      {sync.enabled && (
        <PanelCard
          description={t`Save it in an EZOFIS table, or send it to an external app such as SAP or QuickBooks.`}
          icon='lucide:map-pin'
          title={t`Where should the data go?`}
        >
          <div className='grid grid-cols-3 gap-2' role='radiogroup'>
            {destinations.map((d) => {
              const active = target === d.id
              return (
                <button
                  aria-checked={active}
                  key={d.id}
                  role='radio'
                  type='button'
                  className={cn(
                    'flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors duration-150',
                    active
                      ? 'border-primary-8 bg-primary-1 ring-2 ring-primary-3'
                      : 'border-gray-3 bg-surface hover:border-primary-6 active:bg-primary-1',
                  )}
                  onClick={() => !active && handleTargetChange(d.id)}
                >
                  <span className='flex items-center gap-2'>
                    <Icon className='size-4 text-primary-10' name={d.icon} />
                    <span className='text-13 font-semibold text-gray-13'>
                      {d.title}
                    </span>
                  </span>
                  <span className='text-12 text-gray-10'>{d.desc}</span>
                </button>
              )
            })}
          </div>

          {target === 'MASTER_FORM' ? (
            <InputSelect
              label={t`Table`}
              options={masterForms}
              placeholder={t`Choose a table`}
              rightSectionIcon='lucide:chevrons-up-down'
              searchable={true}
              value={selectedForm ?? null}
              onChange={handleMasterFormChange}
            />
          ) : (
            <InputSelect
              label={t`Connection`}
              options={connectionOptions}
              placeholder={t`Choose a connection`}
              rightSectionIcon='lucide:chevrons-up-down'
              searchable={true}
              value={selectedConnection ?? null}
              onChange={(val) =>
                update({
                  connectorId: val ? String(val.id) : '',
                })
              }
            />
          )}
        </PanelCard>
      )}

      {sync.enabled && target !== 'MASTER_FORM' && previewOn && (
        <ExternalRecordPreview destName={destName} />
      )}

      {isMasterSync && sync.masterFormId ? (
        <PanelCard
          description={t`Each request form field on the left is copied to the ${destName} field on the right.`}
          icon='lucide:git-compare-arrows'
          title={t`Match fields · ${mappedCount} matched`}
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='flex-1 text-12 text-gray-10'>
              {t`Choose a match key: the field used to find the row to update, usually an ID like PO Number.`}
            </p>
            <Button
              disabled={isMapping || !fieldsReady}
              size='sm'
              variant='outline'
              leftSection={
                isMapping ? (
                  <Icon
                    className='size-3.5 animate-spin'
                    name='lucide:loader-2'
                  />
                ) : (
                  <AiBrandIcon className='size-3.5' />
                )
              }
              onClick={() => void runAutoMap()}
            >
              {isMapping ? t`Matching…` : t`Auto-map again`}
            </Button>
          </div>

          {workflowFieldsQuery.isError || masterFieldsQuery.isError ? (
            <p className='rounded-md bg-red-2 px-2.5 py-1.5 text-12 text-red-11'>
              {t`Could not load the form fields. Close and reopen this step to try again.`}
            </p>
          ) : !workflowFormId ? (
            <p className='rounded-md bg-orange-2 px-2.5 py-1.5 text-12 text-orange-11'>
              {t`Choose the workflow's form in Workflow settings to match its fields.`}
            </p>
          ) : null}

          {mapMessage ? (
            <p
              className={cn(
                'rounded-md px-2.5 py-1.5 text-12',
                mapMessage.tone === 'error'
                  ? 'bg-red-2 text-red-11'
                  : 'bg-primary-1 text-primary-11',
              )}
            >
              {mapMessage.text}
            </p>
          ) : null}

          {mappings.length > 0 && mainCount === 0 && (
            <p className='rounded-md bg-orange-2 px-2.5 py-1.5 text-12 text-orange-11'>
              {t`Choose a match key. Tap the key icon on a row.`}
            </p>
          )}

          {mappings.length === 0 ? (
            <div className='flex flex-col items-center gap-1 rounded-lg border border-dashed border-gray-5 px-3 py-4 text-center'>
              <p className='text-12 font-medium text-gray-11'>
                {isMapping ? t`Matching fields…` : t`No fields matched yet`}
              </p>
              <p className='text-12 text-gray-9'>
                {t`Use Auto-map again, or add a field.`}
              </p>
            </div>
          ) : (
            <div className='flex flex-col gap-1.5'>
              <div className='grid grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)_3.5rem] items-center gap-2 px-1 text-11 font-semibold tracking-wide text-gray-9 uppercase'>
                <span>{t`Request form field`}</span>
                <span />
                <span className='truncate'>{destName}</span>
                <span className='text-center'>{t`Key`}</span>
              </div>
              {mappings.map((row, index) => {
                const workflowField = workflowById.get(row.workflowFieldId)
                const masterField = masterById.get(row.masterFieldId)
                const takenByOthers = new Set(
                  mappings
                    .filter((_, i) => i !== index)
                    .map((other) => other.masterFieldId),
                )
                const masterOptions = toOptions(
                  masterFields.filter(
                    (field) =>
                      !takenByOthers.has(field.id) ||
                      field.id === row.masterFieldId,
                  ),
                )
                const workflowMissing =
                  workflowFieldsQuery.isSuccess &&
                  Boolean(row.workflowFieldId) &&
                  !workflowField
                const masterMissing =
                  masterFieldsQuery.isSuccess &&
                  Boolean(row.masterFieldId) &&
                  !masterField
                const isDuplicate =
                  Boolean(row.masterFieldId) &&
                  takenByOthers.has(row.masterFieldId)
                const incompatible =
                  workflowField &&
                  masterField &&
                  !areTypesCompatible(
                    workflowField.dataType,
                    masterField.dataType,
                  )
                const fromType = workflowField?.dataType ?? ''
                const toType = masterField?.dataType ?? ''
                return (
                  <div
                    key={`${index}-${row.workflowFieldId}-${row.masterFieldId}`}
                    className={cn(
                      'animate-in fade-in flex flex-col gap-1 rounded-lg border p-1.5 transition-colors duration-150',
                      row.IsMainField
                        ? 'border-primary-6 bg-primary-1'
                        : 'border-gray-3 bg-surface hover:border-gray-5',
                    )}
                  >
                    <div className='grid grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)_3.5rem] items-center gap-2'>
                      <MappingSelect
                        error={workflowMissing || !row.workflowFieldId}
                        options={workflowOptions}
                        placeholder={t`Request form field`}
                        value={
                          workflowField
                            ? {
                                id: workflowField.id,
                                name: workflowField.label,
                              }
                            : null
                        }
                        onChange={(value) =>
                          updateRow(index, {
                            workflowFieldId: value ? String(value.id) : '',
                          })
                        }
                      />
                      <Icon
                        className='size-4 text-gray-8'
                        name='lucide:arrow-right'
                      />
                      <MappingSelect
                        options={masterOptions}
                        placeholder={t`Table field`}
                        error={
                          masterMissing || isDuplicate || !row.masterFieldId
                        }
                        value={
                          masterField
                            ? { id: masterField.id, name: masterField.label }
                            : null
                        }
                        onChange={(value) =>
                          updateRow(index, {
                            masterFieldId: value ? String(value.id) : '',
                          })
                        }
                      />
                      <div className='flex items-center justify-center gap-0.5'>
                        <Tooltip
                          content={t`Use this field to find the row to update`}
                          position='top'
                        >
                          <button
                            aria-label={t`Match key`}
                            aria-pressed={Boolean(row.IsMainField)}
                            type='button'
                            className={cn(
                              'inline-flex size-6 items-center justify-center rounded-md transition-all active:scale-95',
                              row.IsMainField
                                ? 'bg-primary-9 text-white hover:bg-primary-10'
                                : 'text-gray-9 hover:bg-primary-2 hover:text-primary-10',
                            )}
                            onClick={() =>
                              updateRow(index, {
                                IsMainField: !row.IsMainField,
                              })
                            }
                          >
                            <Icon
                              className='size-3.5'
                              name='lucide:key-round'
                            />
                          </button>
                        </Tooltip>
                        <Tooltip content={t`Remove`} position='top'>
                          <button
                            aria-label={t`Remove`}
                            className='inline-flex size-6 items-center justify-center rounded-md text-gray-9 transition-all hover:bg-red-2 hover:text-red-10 active:scale-95'
                            type='button'
                            onClick={() => removeRow(index)}
                          >
                            <Icon className='size-3.5' name='lucide:x' />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                    {workflowMissing || masterMissing ? (
                      <p className='px-1 text-11 text-red-11'>
                        {workflowMissing
                          ? t`This field was removed from the request form.`
                          : t`This field was removed from the table.`}
                      </p>
                    ) : isDuplicate ? (
                      <p className='px-1 text-11 text-red-11'>
                        {t`This table field is already matched.`}
                      </p>
                    ) : incompatible ? (
                      <p className='px-1 text-11 text-orange-11'>
                        {t`Review: ${fromType} doesn't fit a ${toType} field.`}
                      </p>
                    ) : row.IsMainField ? (
                      <p className='px-1 text-11 text-primary-11'>
                        {t`Match key · finds the row to update`}
                      </p>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          <div>
            <Button
              icon='lucide:plus'
              size='sm'
              variant='outline'
              onClick={addRow}
            >
              {t`Add a field`}
            </Button>
          </div>
        </PanelCard>
      ) : null}

      {sync.enabled && errors.length > 0 ? (
        <ul className='space-y-0.5 rounded-lg bg-orange-2 px-3 py-2 text-12 text-orange-11'>
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}

      {sync.enabled && previewOn && <SaveFailurePreview />}
      {sync.enabled && <SamplePreviewSwitch />}
    </>
  )
}
