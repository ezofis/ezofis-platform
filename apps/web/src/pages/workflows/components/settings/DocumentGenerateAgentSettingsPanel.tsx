/* eslint-disable @typescript-eslint/no-explicit-any -- node data is open-ended workflow JSON */
import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import {
  createPdfTemplate,
  getPdfTemplate,
  listPdfTemplates,
  PDF_TEMPLATES_KEY,
} from '@/api/v6/pdfTemplates'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import useDefaultSectionOpen from '@/pages/workflows/utils/useDefaultSectionOpen'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { isFilledValue } from '../../utils/validateWorkflowSettings'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'
import { hasDesign, withoutLinkedMark } from './document-designer/designerModel'
import DocumentTemplateDesigner from './document-designer/DocumentTemplateDesigner'
import TemplateFileCard from './document-designer/TemplateFileCard'
import {
  SaveAsTemplateDialog,
  type SaveChoice,
} from './document-designer/templateLibrary/PdfTemplateDialogs'
import {
  freeName,
  nameFromSlug,
} from './document-designer/templateLibrary/templateLibrary'

const outputFormatOptions: Option[] = [
  { id: 1, name: 'PDF Document (.pdf)' },
  { id: 2, name: 'Microsoft Word Document (.docx)' },
  { id: 3, name: 'HTML Web Report (.html)' },
  { id: 4, name: 'Rich Text Format (.rtf)' },
]

const PDF_TEMPLATE_PLACEHOLDER = `{
  "name": "",
  "fields": []
}`

const readTemplateValue = (nodeData: Record<string, any>): unknown => {
  const candidates = [
    nodeData.templateJson,
    nodeData.settings?.templateJson,
    nodeData.documentGenerateAgent?.templateJson,
    nodeData.documentGenerate?.templateJson,
    nodeData.pdfTemplateJson,
    nodeData.settings?.pdfTemplateJson,
    nodeData.pdfTemplate,
    nodeData.settings?.pdfTemplate,
  ]
  return candidates.find((value) => {
    if (typeof value === 'string') return value.trim().length > 0
    return value != null && typeof value === 'object'
  })
}

const toTemplateJsonString = (value: unknown): string => {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return value
    }
  }
  if (value && typeof value === 'object') {
    return JSON.stringify(value, null, 2)
  }
  return ''
}

export default function DocumentGenerateAgentSettingsPanel({
  node: initialNode,
}: {
  node?: Node
}) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const hasFolder = useWorkflowStore((s) => isFilledValue(s.folder))
  const liveNodes = useNodes()

  const currentNode = initialNode
    ? liveNodes.find((n) => n.id === initialNode.id) || initialNode
    : null
  const nodeData = (currentNode?.data || {}) as Record<string, any>

  const [outputFormat, setOutputFormat] = useState<Option>(
    nodeData.outputFormat || outputFormatOptions[0],
  )

  // Template JSON Input State
  const [templateJson, setTemplateJson] = useState(() =>
    toTemplateJsonString(readTemplateValue(nodeData)),
  )
  const [jsonError, setJsonError] = useState('')
  const [jsonCopied, setJsonCopied] = useState(false)
  const [designerOpen, setDesignerOpen] = useState(false)
  const designed = hasDesign(templateJson)

  const defaultOpen = useDefaultSectionOpen()
  const [openBasic, setOpenBasic] = useState(defaultOpen)

  // Saved PDF templates (Settings › PDF Templates).
  const queryClient = useQueryClient()
  const templatesQuery = useQuery({
    queryFn: listPdfTemplates,
    queryKey: PDF_TEMPLATES_KEY,
  })
  const linkedId = String(nodeData.pdfTemplateId || '')
  const linkedName = linkedId
    ? templatesQuery.data?.find((x) => x.id === linkedId)?.name ||
      String(nodeData.pdfTemplateName || '')
    : ''
  const templateOptions = useMemo<Option[]>(
    () =>
      (templatesQuery.data || []).map((x) => ({
        description: x.description || undefined,
        id: x.id,
        name: x.name,
      })),
    [templatesQuery.data],
  )
  const selectedTemplate =
    templateOptions.find((o) => o.id === linkedId) ||
    (linkedId && linkedName ? { id: linkedId, name: linkedName } : null)
  const [pendingPick, setPendingPick] = useState<null | Option>(null)
  const [picking, setPicking] = useState(false)
  // Design waiting for the "save as a template too?" answer.
  const [pendingSave, setPendingSave] = useState<null | string>(null)
  const [savingChoice, setSavingChoice] = useState(false)
  const [saveError, setSaveError] = useState('')

  const updateNodeFields = (fields: Record<string, unknown>) => {
    if (!currentNode) return
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === currentNode.id
          ? {
              ...n,
              data: {
                ...n.data,
                ...fields,
              },
            }
          : n,
      ),
    )
  }

  const updateNodeData = (key: string, value: unknown) =>
    updateNodeFields({ [key]: value })

  const linkTemplate = (id: string, name: string) =>
    updateNodeFields({ pdfTemplateId: id, pdfTemplateName: name })

  // Sync state if node changes externally
  useEffect(() => {
    setTemplateJson(toTemplateJsonString(readTemplateValue(nodeData)))
    setJsonError('')
    // Reload when a different node is selected. Typing updates node data and
    // must not overwrite the field on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentNode?.id])

  const handleTemplateJsonChange = (val: string) => {
    setTemplateJson(val)
    updateNodeData('templateJson', val)
    updateNodeData('pdfTemplateJson', val)
    if (!val.trim()) {
      setJsonError('')
      return
    }
    try {
      JSON.parse(val)
      setJsonError('')
    } catch {
      setJsonError('Enter valid JSON')
    }
  }

  const applyPick = async (option: Option) => {
    setPicking(true)
    try {
      const full = await getPdfTemplate(String(option.id))
      // A fresh copy for this block: its fields are linked by label once,
      // the first time it opens in the designer.
      handleTemplateJsonChange(
        withoutLinkedMark(toTemplateJsonString(full.templateJson)),
      )
      linkTemplate(full.id, full.name)
      const name = full.name
      showToast({
        message: t`“${name}” added to this block. Changes here don't change the saved template.`,
        variant: 'success',
      })
    } catch (error) {
      showToast({ message: (error as Error).message, variant: 'error' })
    } finally {
      setPicking(false)
    }
  }

  const pickTemplate = (option: null | Option) => {
    if (!option) {
      // Unlink only: the design stays in the block.
      updateNodeFields({ pdfTemplateId: '', pdfTemplateName: '' })
      return
    }
    if (String(option.id) === linkedId) return
    if (hasDesign(templateJson)) setPendingPick(option)
    else void applyPick(option)
  }

  const finishSave = async (choice: SaveChoice) => {
    const json = pendingSave
    if (json == null) return
    setSaveError('')
    setSavingChoice(true)
    try {
      // Edits to a picked template stay in this workflow: the saved
      // template in Settings › PDF Templates is never overwritten from here.
      if (choice.kind === 'new') {
        const created = await createPdfTemplate({
          ...choice.details,
          templateJson: withoutLinkedMark(json),
        })
        linkTemplate(created.id, created.name)
      }
      if (choice.kind !== 'workflow')
        void queryClient.invalidateQueries({ queryKey: PDF_TEMPLATES_KEY })
      handleTemplateJsonChange(json)
      setPendingSave(null)
      setDesignerOpen(false)
      showToast({
        message:
          choice.kind === 'workflow'
            ? t`Template saved to the Document Generator block.`
            : t`Saved to this block and to Settings › Document Designer.`,
        variant: 'success',
      })
    } catch (error) {
      setSaveError((error as Error).message)
    } finally {
      setSavingChoice(false)
    }
  }

  const suggestedName = useMemo(() => {
    let slug: unknown = ''
    try {
      slug = JSON.parse(pendingSave || templateJson || '{}')?.template
    } catch {
      slug = ''
    }
    const fromSlug = nameFromSlug(slug)
    const base =
      fromSlug && fromSlug !== 'Document Template'
        ? fromSlug
        : String(nodeData.label || '') || t`PDF template`
    return freeName(
      base,
      (templatesQuery.data || []).map((x) => x.name),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSave, templatesQuery.data])

  const handleCopyJson = async () => {
    if (!templateJson.trim()) return
    await navigator.clipboard?.writeText(templateJson)
    setJsonCopied(true)
    setTimeout(() => setJsonCopied(false), 1500)
  }

  return (
    <div className='flex h-full flex-col space-y-3.5 overflow-y-auto p-4 font-sans'>
      {/* Basic Configuration */}
      {!hasFolder && (
        <div className='space-y-2'>
          <Alert
            text={t`Pick a Folder in Workflow settings. The generated PDF is saved there; without it the step fails when a request reaches it.`}
            variant='red'
          />
          <Button
            color='gray'
            size='xs'
            variant='outline'
            onClick={() => useWorkflowStore.getState().openSettings()}
          >
            {t`Open Workflow settings`}
          </Button>
        </div>
      )}
      <SettingsSection
        icon='lucide:file-code'
        isOpen={openBasic}
        title='Document Template & Format'
        onToggle={() => setOpenBasic(!openBasic)}
      >
        <div className='space-y-4'>
          <div className='space-y-1.5'>
            <span className='block text-13 font-normal text-gray-12'>
              Output File Format
            </span>
            <InputSelect
              options={outputFormatOptions}
              value={outputFormat}
              onChange={(val) => {
                if (val) {
                  setOutputFormat(val)
                  updateNodeData('outputFormat', val)
                }
              }}
            />
          </div>

          <InputSelect
            label={t`Start from a saved PDF template`}
            loading={templatesQuery.isLoading || picking}
            options={templateOptions}
            value={selectedTemplate}
            clearable
            searchable
            description={
              linkedId
                ? t`This block uses its own copy. Changing the saved template later does not change this block.`
                : t`Pick a template from Settings › Document Designer, or design one below.`
            }
            placeholder={
              templatesQuery.isError
                ? t`Saved templates could not be loaded`
                : templateOptions.length
                  ? t`Choose a saved template`
                  : t`No saved templates yet`
            }
            onChange={pickTemplate}
          />

          {designed && (
            <div className='space-y-1.5'>
              <span className='block text-13 font-normal text-gray-12'>
                {t`Template file`}
              </span>
              <TemplateFileCard
                json={templateJson}
                onOpen={() => setDesignerOpen(true)}
              />
            </div>
          )}

          {/* Template JSON */}
          <div className='space-y-2'>
            <div className='flex items-center justify-between'>
              <span className='text-13 font-normal text-gray-12'>
                Template JSON <span className='text-red-11'>*</span>
              </span>
              <IconButton
                ariaLabel={jsonCopied ? 'Copied' : 'Copy JSON'}
                color={jsonCopied ? 'green' : 'gray'}
                disabled={!templateJson.trim()}
                icon={jsonCopied ? 'lucide:check' : 'lucide:copy'}
                size='xs'
                tooltip={jsonCopied ? 'Copied' : 'Copy JSON'}
                type='button'
                variant='ghost'
                onClick={handleCopyJson}
              />
            </div>

            <div className='[&_textarea]:!h-[220px] [&_textarea]:max-h-[220px] [&_textarea]:resize-none [&_textarea]:overflow-y-auto [&_textarea]:font-mono [&_textarea]:text-12'>
              <InputTextarea
                error={jsonError || undefined}
                placeholder={PDF_TEMPLATE_PLACEHOLDER}
                value={templateJson}
                onChange={handleTemplateJsonChange}
              />
            </div>
          </div>

          <div className='flex items-center justify-end gap-3 border-t border-gray-4 pt-3'>
            <span className='mr-auto text-12 text-gray-10'>
              {designed
                ? t`Change the layout, fields and pages visually.`
                : t`No template yet. Lay out the PDF on a page and map workflow fields.`}
            </span>
            <Button
              icon={designed ? 'lucide:pencil-ruler' : 'lucide:layout-template'}
              label={designed ? t`Edit Design` : t`Design Template`}
              size='sm'
              variant={designed ? 'outline' : 'solid'}
              onClick={() => setDesignerOpen(true)}
            />
          </div>
        </div>
      </SettingsSection>

      <DocumentTemplateDesigner
        initialJson={templateJson}
        opened={designerOpen}
        paused={pendingSave != null}
        savedMessage={null}
        title={String(nodeData.label || nodeData.name || '')}
        onClose={() => setDesignerOpen(false)}
        onSave={(json) => {
          // Ask first whether it also goes to the template list.
          setSaveError('')
          setPendingSave(json)
          return false
        }}
      />

      <SaveAsTemplateDialog
        error={saveError}
        linkedName={linkedName}
        opened={pendingSave != null}
        saving={savingChoice}
        suggestedName={suggestedName}
        onCancel={() => setPendingSave(null)}
        onChoose={(choice) => void finishSave(choice)}
      />

      <ConfirmDialog
        cancelLabel={t`Keep current design`}
        confirmLabel={t`Use template`}
        description={t`The design in this block is replaced by a copy of the saved template.`}
        opened={!!pendingPick}
        title={t`Replace this block's design?`}
        onCancel={() => setPendingPick(null)}
        onConfirm={() => {
          const option = pendingPick
          setPendingPick(null)
          if (option) void applyPick(option)
        }}
      />

      {/* Connections & Routing */}
      {currentNode && <ConnectionsRouting node={currentNode} />}
    </div>
  )
}
