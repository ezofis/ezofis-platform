import {
  Button,
  Divider,
  NumberInput,
  SegmentedControl,
  Tooltip,
} from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react'
import type {
  LogicRule,
  Question,
  QuestionType,
} from '@/pages/form-builder/store/formStore'
import type { Option } from '@/types/option'
import connectorApi from '@/api/connector'
import formApi from '@/api/form/form'
import { listDataTables } from '@/api/v6/dataTables'
import {
  getRepositoryItemFilterFields,
  getRepositorys,
} from '@/api/v6/folder/folder'
import { getGroups } from '@/api/v6/user'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputLabel from '@/components/base/inputs/InputLabel'
import InputRichText from '@/components/base/inputs/InputRichText'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelectBase from '@/components/base/inputs/InputSelect'
import InputSelectMultipleBase from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import SettingRow from '@/components/base/inputs/SettingRow'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import { classNames as baseInputClassNames } from '@/components/base/inputs/shared/constants'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import {
  editingRightsPatch,
  getEditingRights,
} from '@/pages/form-builder/helpers/editingRights'
import {
  CONVERTIBLE_TYPES,
  convertQuestionType,
  FIELD_TYPE_LABELS,
  isConvertibleType,
} from '@/pages/form-builder/helpers/fieldTypeConversion'
import {
  masterSourceOptions,
  pickableSources,
} from '@/pages/form-builder/helpers/masterSources'
import { useBuilderUiStore } from '@/pages/form-builder/store/builderUiStore'
import { generateId, useFormStore } from '@/pages/form-builder/store/formStore'
import {
  readValueSource,
  type ValueSourceId,
  valueSourceOptions,
  writeValueSource,
} from '@/pages/form-builder/helpers/valueSource'
import { toGroupRefs } from '@/pages/requests/components/workflow-request/hooks/usePredefinedFieldOptions'
import {
  fetchMasterFormColumnOptions,
  getFieldOptions,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import cn from '@/utils/cn'
import type { FieldSettingsTab } from '../../../../common/fieldSettingsTabs'
import SettingsSection from '../../../../common/SettingsSection'
import ChoiceCardSettings from './ChoiceCardSettings'
import FieldRulesList from './FieldRulesList'
import FormulaBuilder from './FormulaBuilder'
import MasterPreselectSettings from './MasterPreselectSettings'
import { settingHeadingClass, settingLabelClass } from './settingLabelClasses'
import TableColumnSettingsPanel from './TableColumnSettingsPanel'

function InputSelect(props: ComponentProps<typeof InputSelectBase>) {
  return <InputSelectBase searchable wrapOptions {...props} />
}

function InputSelectMultiple(
  props: ComponentProps<typeof InputSelectMultipleBase>,
) {
  return <InputSelectMultipleBase searchable wrapOptions {...props} />
}

const TABLE_COLUMN_TYPES: Array<{ label: string; value: QuestionType }> = [
  { label: 'Label', value: 'LABEL' },
  { label: 'Serial Number', value: 'SERIAL_NUMBER' },
  { label: 'Short Text', value: 'SHORT_TEXT' },
  { label: 'Long Text', value: 'LONG_TEXT' },
  { label: 'Number', value: 'NUMBER' },
  { label: 'Currency', value: 'CURRENCY_AMOUNT' },
  { label: 'Date', value: 'DATE' },
  { label: 'Time', value: 'TIME' },
  { label: 'Date & Time', value: 'DATE_TIME' },
  { label: 'Single Select', value: 'SINGLE_SELECT' },
  { label: 'Multi Select', value: 'MULTI_SELECT' },
  { label: 'Single Choice', value: 'SINGLE_CHOICE' },
  { label: 'Multiple Choice', value: 'MULTIPLE_CHOICE' },
  { label: 'Chips', value: 'CHIPS' },
  { label: 'File Upload', value: 'FILE_UPLOAD' },
  { label: 'Image Upload', value: 'IMAGE_UPLOAD' },
  { label: 'Image', value: 'IMAGE' },
  { label: 'Signature', value: 'SIGNATURE' },
  { label: 'Rating', value: 'RATING' },
  { label: 'Yes/No Toggle', value: 'YES_NO_TOGGLE' },
  { label: 'Phone Number', value: 'PHONE_NUMBER' },
  { label: 'Email', value: 'EMAIL' },
  { label: 'URL', value: 'URL' },
  { label: 'Calculated', value: 'CALCULATED' },
  { label: 'Address', value: 'ADDRESS' },
  { label: 'Counter', value: 'COUNTER' },
  { label: 'Opinion Scale', value: 'OPINION_SCALE' },
  { label: 'Score', value: 'SCORE' },
]

const TABLE_COLUMN_TYPE_OPTIONS: Option[] = TABLE_COLUMN_TYPES.map((t) => ({
  id: t.value,
  name: t.label,
}))

/**
 * Column name box for the table column list. It keeps what you type in local
 * state because the store refuses an empty name (normalizeFieldSchema falls
 * back to the previous label), which made a cleared box snap back and left
 * only the last character you typed. A non-empty name is saved as you type;
 * an empty box goes back to the saved name when you leave it.
 */
const TableColumnNameInput = ({
  name,
  onCommit,
}: {
  name: string
  onCommit: (name: string) => void
}) => {
  const [text, setText] = useState(name)

  useEffect(() => {
    setText(name)
  }, [name])

  return (
    <input
      className='min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-bold text-gray-12 transition-colors hover:border-gray-3 hover:bg-surface-hover focus:border-accent-primary focus:bg-surface focus:outline-none'
      placeholder='Column name...'
      type='text'
      value={text}
      onBlur={() => {
        if (!text.trim()) setText(name)
      }}
      onChange={(e) => {
        setText(e.target.value)
        if (e.target.value.trim()) onCommit(e.target.value)
      }}
    />
  )
}

interface QuestionSettingsProps {
  activeQuestion: Question
  /** tabs: the new UI's tabbed panel. classic (default): the accordion panel. */
  layout?: 'classic' | 'tabs'
}

// Display-only fields hold no value, so a master form column can never be one.
const MASTER_NON_VALUE_TYPES = [
  'DIVIDER',
  'HEADING',
  'IMAGE',
  'LABEL',
  'PARAGRAPH',
  'TEXT_BUILDER',
]

// The master form's value fields, each tagged with the panel it sits in so
// fields with the same name in different panels can be told apart.
const getMasterFieldOptions = (details: any) => {
  if (!details) return []
  let raw =
    details.formJson || details.data?.formJson || details.data || details
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  const panels: any[] = raw?.panels || []
  return panels
    .flatMap((p, index) => {
      const panelName = String(
        p.settings?.title || p.title || `Section ${index + 1}`,
      )
      return (p.fields || [])
        .filter(
          (f: any) =>
            !MASTER_NON_VALUE_TYPES.includes(
              String(f.type || '').toUpperCase(),
            ),
        )
        .map((f: any) => ({
          description: panelName,
          id: String(f.id || f.label || ''),
          name: String(f.label || f.name || f.displayLabel || f.id || ''),
        }))
    })
    .filter((col) => Boolean(col.id))
}

const QuestionSettings = ({
  activeQuestion: rawQuestion,
  layout = 'classic',
}: QuestionSettingsProps) => {
  const activeQuestion = {
    ...rawQuestion,
    settings: {
      ...rawQuestion.settings,
      general: rawQuestion.settings?.general ?? {},
      logic: rawQuestion.settings?.logic ?? [],
      lookupSettings: rawQuestion.settings?.lookupSettings ?? {},
      specific: rawQuestion.settings?.specific ?? {},
      validation: rawQuestion.settings?.validation ?? {},
    },
  }
  const updateQuestion = useFormStore((state) => state.updateQuestion)
  const panels = useFormStore((state) => state.panels)
  const updatePanel = useFormStore((state) => state.updatePanel)
  const allQuestions = (panels ?? []).flatMap((p) => p.fields ?? [])

  // The other date fields on the form: what a date field can copy its date from.
  const dateFieldOptions = allQuestions
    .filter(
      (q) =>
        q.id !== activeQuestion.id &&
        (q.type === 'DATE' || q.type === 'DATE_TIME'),
    )
    .map((q) => ({ id: q.id, name: q.label || 'Untitled field' }))

  const currentRepoId = activeQuestion.settings.specific.repositoryId || ''

  const { data: repositories = [] } = useQuery({
    queryKey: ['repositories'],
    queryFn: async () => {
      const res = await getRepositorys()
      return Array.isArray(res.data) ? res.data : []
    },
  })

  const { data: repositoryFields = [] } = useQuery({
    enabled: !!currentRepoId,
    queryKey: ['repositoryItemFilterFields', currentRepoId],
    queryFn: async () => {
      if (!currentRepoId) return []
      const res = await getRepositoryItemFilterFields(currentRepoId)
      return res.data?.fields || []
    },
  })

  const { data: masterFormList = [] } = useQuery({
    queryKey: ['masterForms'],
    queryFn: async () => {
      const payload = {
        currentPage: 1,
        filterBy: [],
        groupBy: '',
        hasSecurity: false,
        itemsPerPage: 500,
        mode: 'BROWSE',
        sortBy: { criteria: 'name', order: 'ASC' },
      }
      let res = await formApi.getForms(payload)
      if (!res?.data) {
        res = await formApi.listAllForms(1, 500, '', [])
      }

      const extractData = (obj: any): any[] => {
        if (!obj) return []
        let raw = obj
        if (typeof raw === 'string') {
          try {
            raw = JSON.parse(raw)
          } catch {
            return []
          }
        }
        if (Array.isArray(raw)) return raw
        const inner = raw.data || raw.value || raw.forms || raw.items
        if (Array.isArray(inner)) {
          if (
            inner.length > 0 &&
            inner[0]?.value &&
            Array.isArray(inner[0].value)
          ) {
            return inner.flatMap((g: any) => g.value || [])
          }
          return inner
        }
        if (typeof raw === 'object') {
          for (const key in raw) {
            const result = extractData(raw[key])
            if (result.length > 0) return result
          }
        }
        return []
      }

      const allForms = extractData(res?.data)
      return allForms
        .map((f: any) => ({
          id: String(f.id ?? f.formId ?? f.uid ?? ''),
          name: String(f.name || f.label || f.title || 'Untitled Form'),
        }))
        .filter((f) => Boolean(f.id))
    },
  })

  const currentMasterFormId =
    activeQuestion.settings.specific.masterFormId || ''

  const searchFormId = activeQuestion.settings.specific.searchFormId || ''

  const { data: searchMasterFormDetails } = useQuery({
    enabled: !!searchFormId,
    queryKey: ['searchMasterFormDetails', searchFormId],
    queryFn: async () => {
      if (!searchFormId) return null
      const res = await formApi.getFormDataById(String(searchFormId))
      return res.data
    },
  })

  const searchMasterFields = getMasterFieldOptions(searchMasterFormDetails)

  const { data: masterFormDetails } = useQuery({
    enabled: !!currentMasterFormId,
    queryKey: ['masterFormDetails', currentMasterFormId],
    queryFn: async () => {
      if (!currentMasterFormId) return null
      const res = await formApi.getFormDataById(String(currentMasterFormId))
      return res.data
    },
  })

  const { data: tables = [] } = useQuery({
    queryFn: listDataTables,
    queryKey: ['dataTables', 'masterSources'],
  })
  const masterSources = masterSourceOptions(masterFormList, tables, {
    id: String(currentMasterFormId),
    name: masterFormDetails?.name,
  })
  const masterForms = pickableSources(masterSources, currentMasterFormId)

  const masterColumns = getMasterFieldOptions(masterFormDetails)

  const selectedMasterColumn = masterColumns.find(
    (col) =>
      col.id === String(activeQuestion.settings.specific.masterFormColumn) ||
      col.name === activeQuestion.settings.specific.masterFormColumn,
  )

  const { data: connectors = [] } = useQuery({
    queryKey: ['connectors'],
    queryFn: async () => {
      const res = await connectorApi.getConnection({
        filterBy: [],
        mode: 'BROWSE',
      })
      return Array.isArray(res.payload) ? res.payload : []
    },
  })

  // Only the connections that really exist. (A made-up "Main Production
  // Connector" and "Staging Integration Connector" used to be offered when there
  // were none, which let someone pick a connection that does not exist.)
  const connectionOptions = connectors.map((c: any) => ({
    id: String(c.id),
    name: c.name || c.connectorName || c.providerCode || `Connection ${c.id}`,
  }))

  // The outside data lookup is an admin feature that only choice-type fields can use.
  // A field that already has lookup settings saved keeps showing it, so nothing
  // saved becomes impossible to reach.
  const lookupSaved = activeQuestion.settings.lookupSettings
  const hasLookupSettings = Boolean(
    lookupSaved?.hubName ||
    lookupSaved?.columnNameInAPI ||
    lookupSaved?.connectionType ||
    (lookupSaved?.connectionId && String(lookupSaved.connectionId) !== '0'),
  )

  // Options available for the activeQuestion (e.g. Master form options or Custom options)
  const isMasterSource =
    activeQuestion.settings.specific.optionsType === 'MASTER' ||
    activeQuestion.settings.specific.optionsType === 'MASTER_TABLE'
  const currentMasterColumn =
    activeQuestion.settings.specific.masterFormColumn || ''

  // Predefined Lists → User Directory: the company's groups, to limit the
  // list to their members (picked by name; the group ids are stored).
  const isPredefinedUserList =
    activeQuestion.settings.specific.optionsType === 'PREDEFINED' &&
    (activeQuestion.settings.specific.predefinedType || 'USER') === 'USER'
  const { data: groupOptions = [] } = useQuery({
    enabled: isPredefinedUserList,
    queryKey: ['formBuilderGroupOptions'],
    staleTime: 60_000,
    queryFn: async (): Promise<Option[]> => {
      const res = await getGroups()
      return (res.data || [])
        .map((g) => ({
          id: String(g.id ?? g.groupId ?? ''),
          name: String(g.name ?? ''),
        }))
        .filter((g) => g.id && g.name)
        .sort((a, b) => a.name.localeCompare(b.name))
    },
  })
  const selectedGroups = toGroupRefs(
    activeQuestion.settings.specific.listUsersByGroup,
  ).flatMap((ref) => {
    const match = groupOptions.find(
      (g) => g.id === ref || g.name.toLowerCase() === ref.toLowerCase(),
    )
    return match ? [match] : []
  })

  const { data: activeMasterOptions = [] } = useQuery({
    enabled:
      isMasterSource && Boolean(currentMasterFormId && currentMasterColumn),
    queryKey: [
      'activeFieldMasterOptions',
      currentMasterFormId,
      currentMasterColumn,
    ],
    queryFn: () =>
      fetchMasterFormColumnOptions(
        String(currentMasterFormId),
        String(currentMasterColumn),
      ),
  })

  const activeFieldOptions: Option[] = (() => {
    if (isMasterSource) {
      return activeMasterOptions.map((o) => ({
        id: String(o.id ?? o.name),
        name: String(o.name ?? o.id),
      }))
    }
    const standard = getFieldOptions(activeQuestion)
    return standard.map((o) => ({
      id: String(o.id ?? o.name),
      name: String(o.name ?? o.id),
    }))
  })()

  const [openSetup, setOpenSetup] = useState(true)
  const [openValidation, setOpenValidation] = useState(false)
  const [openAppearance, setOpenAppearance] = useState(false)
  const [openAdvanced, setOpenAdvanced] = useState(false)
  const [openLogic, setOpenLogic] = useState(false)
  const [openLookup, setOpenLookup] = useState(false)
  const [openSearchField, setOpenSearchField] = useState(true)
  const [openSpecific, setOpenSpecific] = useState(false)
  // Shared with the panel header, whose "Fix it" opens a tab.
  const settingsTab = useBuilderUiStore((state) => state.fieldTab)
  const setSettingsTab = useBuilderUiStore((state) => state.setFieldTab)
  // The source picked on the Fill data tab, so "A fixed value" stays picked
  // while its box is still empty.
  const [pickedSource, setPickedSource] = useState<{
    id: ValueSourceId
    qid: string
  } | null>(null)

  const [localLabel, setLocalLabel] = useState(activeQuestion.label || '')
  const [localDesc, setLocalDesc] = useState(
    activeQuestion.settings.general.description || '',
  )
  const [localPlaceholder, setLocalPlaceholder] = useState(
    activeQuestion.settings.general.placeholder || '',
  )
  const [localDefaultValue, setLocalDefaultValue] = useState(
    activeQuestion.settings.specific.defaultValue || '',
  )
  const [idCopied, setIdCopied] = useState(false)
  const [showMoreSetup, setShowMoreSetup] = useState(false)
  const [showSelectAdvanced, setShowSelectAdvanced] = useState(false)
  const [showTableAdvanced, setShowTableAdvanced] = useState(false)
  const [expandedColumnId, setExpandedColumnId] = useState<string | null>(null)

  useEffect(() => {
    setLocalLabel(activeQuestion.label || '')
    setLocalDesc(activeQuestion.settings.general.description || '')
    setLocalPlaceholder(activeQuestion.settings.general.placeholder || '')
    setLocalDefaultValue(activeQuestion.settings.specific.defaultValue || '')
    if (rawQuestion.type === 'CALCULATED') setOpenSpecific(true)
  }, [activeQuestion.id])

  const updateNested = (
    path: 'general' | 'validation' | 'specific' | 'lookupSettings',
    updates: any,
  ) => {
    updateQuestion(activeQuestion.id, (q: Question) => ({
      ...q,
      settings: {
        ...q.settings,
        [path]: { ...(q.settings[path] as any), ...updates },
      },
    }))
  }

  const logicRules = activeQuestion.settings.logic || []
  // A rule can only check a field that holds an answer.
  const logicFieldOptions = allQuestions
    .filter(
      (q) =>
        q?.id &&
        q.id !== activeQuestion.id &&
        !MASTER_NON_VALUE_TYPES.includes(q.type),
    )
    .map((q) => ({ id: q.id, name: q.label || 'Untitled Field' }))

  const nonFillableFieldTypes = [
    'FILE_UPLOAD',
    'IMAGE_UPLOAD',
    'DIVIDER',
    'LABEL',
    'HEADING',
    'TEXT_BUILDER',
  ]
  const assignOtherControlsOptions = allQuestions
    .filter(
      (q) =>
        q?.id &&
        q.id !== activeQuestion.id &&
        !nonFillableFieldTypes.includes(q.type),
    )
    .map((q) => ({ id: q.id, name: q.label || 'Untitled Field' }))

  const setLogicRules = (rules: LogicRule[]) => {
    updateQuestion(activeQuestion.id, (q: Question) => ({
      ...q,
      settings: { ...q.settings, logic: rules },
    }))
  }

  const addLogicRule = () => {
    const newRule: LogicRule = {
      action: 'SHOW',
      condition: 'IS',
      fieldId: logicFieldOptions[0]?.id || '',
      id: generateId(),
      value: '',
    }
    setLogicRules([...logicRules, newRule])
  }

  const updateLogicRule = (ruleId: string, updates: Partial<LogicRule>) => {
    setLogicRules(
      logicRules.map((r) => (r.id === ruleId ? { ...r, ...updates } : r)),
    )
  }

  const removeLogicRule = (ruleId: string) => {
    setLogicRules(logicRules.filter((r) => r.id !== ruleId))
  }

  const logicConditionOptions = [
    { id: 'IS', name: 'is' },
    { id: 'IS_NOT', name: 'is not' },
    { id: 'CONTAINS', name: 'contains' },
    { id: 'NOT_CONTAINS', name: 'does not contain' },
    { id: 'GT', name: 'is greater than' },
    { id: 'LT', name: 'is less than' },
    { id: 'EMPTY', name: 'is empty' },
    { id: 'NOT_EMPTY', name: 'is not empty' },
  ]

  // Panel rules that this field drives ("when this field is Yes, show the
  // Stoppage panel"). They live in each panel's own logic, the same place the
  // panel's Logic button saves to, so requests already apply them.
  const ownPanelId = panels.find((p) =>
    (p.fields || []).some((f) => f.id === activeQuestion.id),
  )?.id
  const panelTargetOptions = panels
    .filter((p) => p.id !== ownPanelId)
    .map((p, i) => ({
      id: p.id,
      name: p.settings?.title || `Section ${i + 1}`,
    }))
  const panelRules = panels.flatMap((p) =>
    (p.settings?.logic || [])
      .filter((r) => r.fieldId === activeQuestion.id)
      .map((rule) => ({ panelId: p.id, rule })),
  )
  // "Show these fields or panels" targets. Panels after the first can be
  // shown too (the rule engine never hides the first panel).
  const showRuleTargets: Option[] = [
    ...panels.slice(1).map((p, i) => ({
      description: 'Panel',
      id: p.id,
      name: p.settings?.title || `Section ${i + 2}`,
    })),
    // Dividers are lines, not something worth showing on a rule.
    ...allQuestions
      .filter((q) => q.id !== activeQuestion.id && q.type !== 'DIVIDER')
      .map((q) => ({ id: q.id, name: q.label || q.id })),
  ]
  // "Make these fields required" / "Lock these fields" targets: a panel
  // stands for every field in it (the rule engine expands it).
  const requiredLockRuleTargets: Option[] = [
    ...panels.map((p, i) => ({
      description: 'Panel',
      id: p.id,
      name: p.settings?.title || `Section ${i + 1}`,
    })),
    ...allQuestions
      .filter((q) => q.id !== activeQuestion.id && q.type !== 'DIVIDER')
      .map((q) => ({ id: q.id, name: q.label || q.id })),
  ]
  const panelActionOptions = [
    { id: 'SHOW', name: 'Show' },
    { id: 'HIDE', name: 'Hide' },
    { id: 'ENABLE', name: 'Enable' },
    { id: 'DISABLE', name: 'Disable' },
  ]
  const ownValueOptions: Option[] = [
    'SINGLE_CHOICE',
    'MULTIPLE_CHOICE',
    'SINGLE_SELECT',
    'MULTI_SELECT',
    'YES_NO_TOGGLE',
  ].includes(activeQuestion.type)
    ? getFieldOptions(activeQuestion).map((o) => ({
        id: String(o.id ?? o.name),
        name: String(o.name ?? o.id),
      }))
    : []
  const panelLogicOf = (panelId: string) =>
    panels.find((p) => p.id === panelId)?.settings?.logic || []
  const addPanelRule = () => {
    const target = panelTargetOptions[0]
    if (!target) return
    updatePanel(target.id, {
      logic: [
        ...panelLogicOf(target.id),
        {
          action: 'SHOW',
          condition: 'IS',
          fieldId: activeQuestion.id,
          id: generateId(),
          value: '',
        },
      ],
    })
  }
  const updatePanelRule = (
    panelId: string,
    ruleId: string,
    updates: Partial<LogicRule>,
  ) =>
    updatePanel(panelId, {
      logic: panelLogicOf(panelId).map((r) =>
        r.id === ruleId ? { ...r, ...updates } : r,
      ),
    })
  const removePanelRule = (panelId: string, ruleId: string) =>
    updatePanel(panelId, {
      logic: panelLogicOf(panelId).filter((r) => r.id !== ruleId),
    })
  const movePanelRule = (fromId: string, toId: string, rule: LogicRule) => {
    if (fromId === toId) return
    removePanelRule(fromId, rule.id)
    updatePanel(toId, { logic: [...panelLogicOf(toId), rule] })
  }

  const logicActionOptions = [
    { id: 'SHOW', name: 'Show' },
    { id: 'HIDE', name: 'Hide' },
    { id: 'ENABLE', name: 'Enable' },
    { id: 'DISABLE', name: 'Disable' },
    { id: 'REQUIRE', name: 'Make required' },
  ]

  const isShortText = activeQuestion.type === 'SHORT_TEXT'
  const isLongText = activeQuestion.type === 'LONG_TEXT'
  const isNumber =
    activeQuestion.type === 'NUMBER' || activeQuestion.type === 'COUNTER'
  const isCounter = activeQuestion.type === 'COUNTER'
  const isCurrency = activeQuestion.type === 'CURRENCY_AMOUNT'
  const isCalculated = activeQuestion.type === 'CALCULATED'
  const isCountryCode = activeQuestion.type === 'COUNTRY_CODE'
  const isDivider = activeQuestion.type === 'DIVIDER'
  // Layout-only fields show text but take no input: no placeholder or
  // starting value.
  const isLayoutOnly = ['DIVIDER', 'HEADING', 'LABEL', 'PARAGRAPH'].includes(
    activeQuestion.type,
  )
  const isPassword = activeQuestion.type === 'PASSWORD'
  const isFileUpload =
    activeQuestion.type === 'FILE_UPLOAD' ||
    activeQuestion.type === 'IMAGE_UPLOAD'
  const isTextBuilder = activeQuestion.type === 'TEXT_BUILDER'
  const isTable =
    activeQuestion.type === 'TABLE' || activeQuestion.type === 'DYNAMIC_TABLE'
  const isRating = activeQuestion.type === 'RATING'
  const isOpinionScale = activeQuestion.type === 'OPINION_SCALE'
  const isSignature = activeQuestion.type === 'SIGNATURE'
  const isMatrix = activeQuestion.type === 'MATRIX'
  const isYesNoToggle = activeQuestion.type === 'YES_NO_TOGGLE'
  const isAddress = activeQuestion.type === 'ADDRESS'
  const isFIB = activeQuestion.type === 'FILL_IN_THE_BLANKS'
  const isFullName = activeQuestion.type === 'FULL_NAME'
  const isDate = activeQuestion.type === 'DATE'
  const isTime = activeQuestion.type === 'TIME'
  const isDateTime = activeQuestion.type === 'DATE_TIME'
  const isSelect = [
    'SINGLE_SELECT',
    'MULTI_SELECT',
    'SINGLE_CHOICE',
    'MULTIPLE_CHOICE',
    'CURRENCY_AMOUNT',
  ].includes(activeQuestion.type)
  const isChoiceField = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(
    activeQuestion.type,
  )
  const isMulti = ['MULTI_SELECT', 'MULTIPLE_CHOICE'].includes(
    activeQuestion.type,
  )
  const isChoice = isChoiceField

  const isSearchableSupported =
    isShortText ||
    activeQuestion.type === 'NUMBER' ||
    activeQuestion.type === 'DATE' ||
    activeQuestion.type === 'DATE_TIME' ||
    activeQuestion.type === 'SINGLE_SELECT'

  const optionsPerLineOptions = [
    { id: '0', name: 'Auto (Flex Wrap)' },
    { id: '1', name: 'Vertical (1 Column)' },
    { id: '2', name: '2 Columns' },
    { id: '3', name: '3 Columns' },
    { id: '4', name: '4 Columns' },
    { id: '6', name: '6 Columns' },
  ]

  const validationOptions = isLongText
    ? [
        { id: 'TEXT', name: 'Text (Allows any character)' },
        { id: 'ALPHA', name: 'Alpha (Letters only)' },
        { id: 'ALPHA_SPACES', name: 'Alpha Spaces (Letters & Spaces)' },
        { id: 'ALPHA_DASH', name: 'Alpha Dash (Alphanumeric, - , _)' },
        { id: 'ALPHA_NUMERIC', name: 'Alpha Numeric (Letters & Numbers)' },
      ]
    : isNumber
      ? [
          { id: 'INTEGER', name: 'Integer (Whole numbers)' },
          { id: 'DECIMAL', name: 'Decimal (Allows decimal points)' },
          { id: 'COMMAS', name: 'Commas (Format with commas)' },
          { id: 'BOTH', name: 'Both (Commas & Decimals)' },
        ]
      : [
          { id: 'TEXT', name: 'Text (Allows any character)' },
          { id: 'ALPHA', name: 'Alpha (Letters only)' },
          { id: 'ALPHA_SPACES', name: 'Alpha Spaces (Letters & Spaces)' },
          { id: 'ALPHA_DASH', name: 'Alpha Dash (Alphanumeric, - , _)' },
          { id: 'ALPHA_NUMERIC', name: 'Alpha Numeric (Letters & Numbers)' },
          { id: 'EMAIL', name: 'Email (Valid email format)' },
          { id: 'WEB', name: 'Web (Valid URL format)' },
        ]

  const visibilityOptions = [
    { id: 'NORMAL', name: 'Editable' },
    { id: 'READ_ONLY', name: 'View only' },
    { id: 'HIDDEN', name: 'Hidden' },
  ]

  const editingRights = getEditingRights(activeQuestion.settings.general)

  // Same names on every field type (saved sizes are unchanged).
  const sizeOptions = [
    { id: 'col-12', name: 'Full width' },
    { id: 'col-6', name: 'Half' },
    { id: 'col-4', name: 'One third' },
  ]

  const rangeOptions = [
    { id: 'CUSTOM', name: 'Custom (Manual Range)' },
    { id: 'MIN_FIXED_MAX_FLEX', name: 'Min Fixed, Max Flexible' },
    { id: 'MIN_FLEX_MAX_FIXED', name: 'Min Flexible, Max Fixed' },
  ]

  const dateDefaultOptions = [
    { id: 'CUSTOM', name: 'A fixed date' },
    { id: 'TODAY', name: "Today's date" },
    { id: 'PARENT_FIELD', name: 'Copy from another field' },
    {
      id: 'SHIFT_DATE',
      name: 'Shift date (yesterday for an overnight shift before it ends)',
    },
  ]

  const dateLimitOptions = [
    { id: 'NONE', name: 'No Restrictions' },
    { id: 'MIN_DATE', name: 'Minimum Date (Earliest)' },
    { id: 'MAX_DATE', name: 'Maximum Date (Latest)' },
    { id: 'RANGE', name: 'Fixed Date Range' },
  ]

  const timeDefaultOptions = [
    { id: 'CUSTOM', name: 'A fixed time' },
    { id: 'NOW', name: 'The current time' },
    { id: 'NONE', name: 'Empty' },
  ]

  const timeLimitOptions = [
    { id: 'NONE', name: 'No Restrictions' },
    { id: 'MIN_TIME', name: 'Minimum Time (Current)' },
    { id: 'MAX_TIME', name: 'Maximum Time (Current)' },
    { id: 'RANGE', name: 'Select Time Range' },
    { id: 'FROM_FIELDS', name: 'Between two other Time fields' },
  ]
  // Time fields that can bound another field ("Shift Start" / "Shift End",
  // usually filled from a master table).
  const otherTimeFieldOptions: Option[] = allQuestions
    .filter((q) => q.id !== activeQuestion.id && q.type === 'TIME')
    .map((q) => ({ id: q.id, name: q.label || q.id }))
  const pickTimeField = (key: string, group: 'specific' | 'validation') => (
    <InputSelect
      options={otherTimeFieldOptions}
      placeholder='Select a Time field'
      searchable
      value={
        otherTimeFieldOptions.find(
          (o) =>
            o.id ===
            (activeQuestion.settings[group] as Record<string, unknown>)?.[key],
        ) || null
      }
      onChange={(val) => updateNested(group, { [key]: val ? val.id : '' })}
    />
  )

  const timeFormatOptions = [
    { label: '12 Hour', value: '12' },
    { label: '24 Hour', value: '24' },
  ]

  const currencyOptionsTypeOptions = [
    { id: 'ALL', name: 'All Currencies (Global List)' },
    { id: 'SPECIFIC', name: 'Specific Currencies (Restricted)' },
  ]

  const optionsTypeOptions = [
    { id: 'CUSTOM', name: 'Custom List (Manual)' },
    { id: 'MASTER', name: 'Master Table (Dynamic)' },
    { id: 'REPOSITORY', name: 'Data Repository' },
    { id: 'PREDEFINED', name: 'Predefined Lists' },
    { id: 'EXISTING', name: 'Unique Column Values' },
    { id: 'ASSIGN_PARENT_FIELD', name: 'Assign Control Field' },
    { id: 'USER_LIST', name: 'User List' },
  ]

  const separatorOptions = [
    { label: 'Newline', value: 'NEWLINE' },
    { label: 'Comma', value: 'COMMA' },
  ]

  const selectDefaultValueOptions = [
    { id: 'STATIC', name: 'A fixed choice' },
    {
      id: 'DYNAMIC',
      name: 'Filled in automatically (for example the current user)',
    },
    { id: 'NONE', name: 'Empty' },
  ]

  const autoFillOptions = [
    { id: 'USER_EMAIL', name: "Logged in user's email" },
    { id: 'USER_NAME', name: "Logged in user's full name" },
    { id: 'LOGIN_NAME', name: 'Login Username' },
  ]

  const fillValueOptions = [
    { id: 'CUSTOM', name: 'A fixed value' },
    { id: 'AUTO_GENERATE', name: 'Generated automatically' },
    { id: 'USER_EMAIL', name: "Logged in user's email" },
    { id: 'USER_NAME', name: "Logged in user's first name" },
    { id: 'LOGIN_NAME', name: "Logged in user's name" },
    { id: 'CURRENT_YEAR', name: 'Current year' },
    { id: 'MASTER', name: 'From a table' },
    { id: 'ASSIGN_PARENT_FIELD', name: 'Copy from another field' },
    { id: 'REQUEST_NO', name: 'Use value from workflow Request No' },
  ]

  const autoGenerateSuffixOptions = [
    { id: 'DATE_TIME', name: 'Datetime' },
    { id: 'DATE', name: 'Date' },
    { id: 'TIME', name: 'Time' },
  ]

  // NUMBER / DATE / DATE_TIME / TIME share V5's "Fill Value" choice: take the
  // value from a master table, from another field, or a custom default.
  const hasFillSource =
    activeQuestion.type === 'NUMBER' || isDate || isDateTime || isTime
  const fillSourceType =
    activeQuestion.settings.specific.fillValueType || 'CUSTOM'
  const isFillCustom = !hasFillSource || fillSourceType === 'CUSTOM'

  const fillSourceOptions = [
    { id: 'MASTER', name: 'From a table' },
    { id: 'ASSIGN_PARENT_FIELD', name: 'Copy from another field' },
    { id: 'CUSTOM', name: 'Custom' },
  ]

  const renderFillSourceSelector = (parentTypes: string[]) => (
    <div className='space-y-3'>
      <div>
        <label className='mb-2 block text-13 font-medium text-gray-11'>
          Fill Value
        </label>
        <InputSelect
          options={fillSourceOptions}
          placeholder='How this field is pre-filled'
          value={
            fillSourceOptions.find((o) => o.id === fillSourceType) ||
            fillSourceOptions[2]
          }
          onChange={(val) =>
            val && updateNested('specific', { fillValueType: val.id })
          }
        />
      </div>
      {fillSourceType === 'MASTER' && renderMasterFillConfig()}
      {fillSourceType === 'ASSIGN_PARENT_FIELD' &&
        renderParentFieldFillConfig(parentTypes)}
    </div>
  )

  const renderQrToggle = () => (
    <div>
      <label className='mb-1.5 block text-13 font-medium text-gray-11'>
        Read Values From QR
      </label>
      <SegmentedControl
        size='xs'
        value={activeQuestion.settings.specific.qrValue ? 'YES' : 'NO'}
        fullWidth
        data={[
          { label: 'Yes', value: 'YES' },
          { label: 'No', value: 'NO' },
        ]}
        onChange={(val) => updateNested('specific', { qrValue: val === 'YES' })}
      />
    </div>
  )

  const renderMasterFillConfig = () => (
    <div className='space-y-3 rounded-lg border border-gray-3 bg-surface p-3'>
      <div>
        <label className={settingLabelClass}>
          Field that picks the master row
        </label>
        <InputSelect
          placeholder='The field that picks the master row'
          options={allQuestions
            .filter((q) => q.id !== activeQuestion.id)
            .map((q) => ({
              id: q.id,
              name: q.label || 'Untitled Field',
            }))}
          value={
            allQuestions
              .map((q) => ({
                id: q.id,
                name: q.label || 'Untitled Field',
              }))
              .find(
                (q) =>
                  q.id ===
                  activeQuestion.settings.specific.masterFormParentColumn,
              ) || null
          }
          onChange={(val) =>
            updateNested('specific', {
              masterFormParentColumn: val?.id || '',
            })
          }
        />
      </div>
      <SettingRow
        help='The table (Settings > Tables) this comes from. It holds reference data like vendors or purchase orders.'
        label='Table'
      >
        <InputSelect
          options={masterForms}
          placeholder='Select a table'
          value={
            masterForms.find(
              (f: any) => String(f.id) === String(currentMasterFormId),
            ) || null
          }
          onChange={(val) =>
            updateNested('specific', {
              masterFormColumn: '',
              masterFormId: val?.id || '',
            })
          }
        />
      </SettingRow>
      <SettingRow
        help='The column of the master form whose value fills this field.'
        label='Master column to copy'
      >
        <InputSelect
          options={masterColumns}
          placeholder='Select a master column'
          value={
            masterColumns.find(
              (c: any) =>
                c.id === activeQuestion.settings.specific.masterFormColumn,
            ) || null
          }
          onChange={(val) =>
            updateNested('specific', {
              masterFormColumn: val?.id || '',
            })
          }
        />
      </SettingRow>
      <SettingSwitchRow
        help='When this master row is edited, requests still in progress get the new value. Completed requests never change.'
        title='Update open requests when the master changes'
        checked={Boolean(
          activeQuestion.settings.specific.masterUpdateOpenRequests,
        )}
        onChange={(checked: boolean) =>
          updateNested('specific', { masterUpdateOpenRequests: checked })
        }
      />
    </div>
  )

  // What one scan fills (read by parseQrScan in the request form). JSON codes
  // always fill fields by label; these settings handle plain-text codes.
  const renderQrScanFormatConfig = () => {
    const fmt = activeQuestion.settings.specific.qrScanFormat || {}
    const keys = fmt.keys || []
    const fieldOptions = allQuestions
      .filter((q) => q.id !== activeQuestion.id)
      .map((q) => ({ id: q.id, name: q.label || 'Untitled Field' }))
    const setFmt = (patch: Partial<typeof fmt>) =>
      updateNested('specific', { qrScanFormat: { ...fmt, ...patch } })
    const setKey = (
      index: number,
      patch: Partial<{ fieldId: string; key: string }>,
    ) =>
      setFmt({
        keys: keys.map((k, i) => (i === index ? { ...k, ...patch } : k)),
      })
    const splitOptions = [
      { id: '', name: 'Do not split' },
      { id: 'TAB', name: 'Tab' },
      { id: 'SPACE', name: 'Space' },
      { id: ',', name: 'Comma' },
      { id: '|', name: 'Pipe ( | )' },
    ]
    return (
      <div className='mt-3 space-y-3 rounded-lg border border-gray-3 bg-surface p-3'>
        <div className='text-11 text-gray-9'>
          A JSON code fills fields by their names. For plain-text codes, set
          what each part fills below.
        </div>
        <div className='text-xs font-bold text-gray-13'>
          Codes like B=123|E=Oil
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <InputText
            label='Between pairs'
            placeholder='|'
            value={fmt.pairSeparator || ''}
            onChange={(val: string) => setFmt({ pairSeparator: val })}
          />
          <InputText
            label='Between key and value'
            placeholder='='
            value={fmt.keyValueSeparator || ''}
            onChange={(val: string) => setFmt({ keyValueSeparator: val })}
          />
        </div>
        {keys.map((k, i) => (
          <div className='flex items-end gap-2' key={i}>
            <div className='w-20 shrink-0'>
              <InputText
                label={i === 0 ? 'Key' : undefined}
                placeholder='B'
                value={k.key}
                onChange={(val: string) => setKey(i, { key: val })}
              />
            </div>
            <div className='min-w-0 flex-1'>
              <InputSelect
                label={i === 0 ? 'Fills' : undefined}
                options={fieldOptions}
                placeholder='Select a field'
                value={fieldOptions.find((o) => o.id === k.fieldId) || null}
                onChange={(val) =>
                  setKey(i, { fieldId: String(val?.id ?? '') })
                }
              />
            </div>
            <IconButton
              aria-label='Remove key'
              color='gray'
              icon='lucide:trash-2'
              size='sm'
              variant='ghost'
              onClick={() => setFmt({ keys: keys.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
        <button
          className='text-xs font-medium text-primary-9 transition-colors hover:text-primary-10 active:text-primary-11'
          type='button'
          onClick={() => setFmt({ keys: [...keys, { fieldId: '', key: '' }] })}
        >
          + Add key
        </button>
        <div className='text-xs font-bold text-gray-13'>Other codes</div>
        <div className='text-11 text-gray-9'>
          The code goes into this field. Optionally split it and send the second
          part to another field.
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <InputSelect
            label='Split on'
            options={splitOptions}
            value={
              splitOptions.find((o) => o.id === (fmt.splitOn || '')) || null
            }
            onChange={(val) => setFmt({ splitOn: String(val?.id ?? '') })}
          />
          <InputSelect
            label='Second part fills'
            options={fieldOptions}
            placeholder='Select a field'
            value={fieldOptions.find((o) => o.id === fmt.secondFieldId) || null}
            onChange={(val) => setFmt({ secondFieldId: String(val?.id ?? '') })}
          />
        </div>
      </div>
    )
  }

  const renderParentFieldFillConfig = (allowedTypes: string[]) => (
    <div>
      <label className={settingLabelClass}>
        Copy the answer from another field
      </label>
      <InputSelect
        placeholder='Select the field to copy from'
        options={allQuestions
          .filter(
            (q) => q.id !== activeQuestion.id && allowedTypes.includes(q.type),
          )
          .map((q) => ({
            id: q.id,
            name: q.label || 'Untitled Field',
          }))}
        value={
          allQuestions
            .map((q) => ({
              id: q.id,
              name: q.label || 'Untitled Field',
            }))
            .find(
              (q) => q.id === activeQuestion.settings.specific.parentFieldId,
            ) || null
        }
        onChange={(val) =>
          updateNested('specific', {
            parentFieldId: val?.id || '',
          })
        }
      />
    </div>
  )

  const tableColumns = activeQuestion.settings.specific.tableColumns || []
  const handleUpdateTableColumn = (
    colId: string,
    patch: Partial<{
      displayLabel: string
      name: string
      settings: (typeof tableColumns)[number]['settings']
      size: 'SMALL' | 'MEDIUM' | 'LARGE'
      type: QuestionType
    }>,
  ) => {
    updateNested('specific', {
      tableColumns: tableColumns.map((c) =>
        c.id === colId ? { ...c, ...patch } : c,
      ),
    })
  }

  const handleUpdateTableColumnSettings = (
    colId: string,
    settingsPatch: NonNullable<(typeof tableColumns)[number]['settings']>,
  ) => {
    const col = tableColumns.find((c) => c.id === colId)
    if (!col) return
    handleUpdateTableColumn(colId, {
      // normalizeFieldSchema('save') copies a column's top-level displayLabel
      // over settings.general.displayLabel, so a stale top-level value undoes
      // every edit (the box kept its first letter). Keep both in step.
      ...(settingsPatch.general?.displayLabel !== undefined && {
        displayLabel: settingsPatch.general.displayLabel,
      }),
      settings: {
        aiSettings: {
          ...col.settings?.aiSettings,
          ...settingsPatch.aiSettings,
        },
        general: {
          ...col.settings?.general,
          ...settingsPatch.general,
        },
        lookupSettings: {
          ...col.settings?.lookupSettings,
          ...settingsPatch.lookupSettings,
        },
        specific: {
          ...col.settings?.specific,
          ...settingsPatch.specific,
        },
        validation: {
          ...col.settings?.validation,
          ...settingsPatch.validation,
        },
      },
    })
  }

  // Same condition as the Validation rules section below.
  const renderTextFillDetails = () => (
    <>
      {(activeQuestion.settings.specific.fillValueType || 'CUSTOM') ===
        'CUSTOM' && (
        <InputText
          description='The text this field starts with.'
          label='Starting text'
          placeholder='Static text to pre-fill'
          value={activeQuestion.settings.specific.customDefaultValue || ''}
          onChange={(val: string) =>
            updateNested('specific', { customDefaultValue: val })
          }
        />
      )}

      {activeQuestion.settings.specific.fillValueType === 'AUTO_GENERATE' && (
        <div className='grid grid-cols-2 gap-2'>
          <InputText
            description='Shown in front of what people type, for example $.'
            label='Text before the value'
            placeholder='e.g. Form'
            value={
              activeQuestion.settings.specific.autoGenerateValue?.prefix || ''
            }
            onChange={(v: string) =>
              updateNested('specific', {
                autoGenerateValue: {
                  ...activeQuestion.settings.specific.autoGenerateValue,
                  prefix: v,
                },
              })
            }
          />
          <SettingRow
            help='Shown after what people type, for example kg.'
            label='Text after the value'
          >
            <InputSelect
              options={autoGenerateSuffixOptions}
              value={
                autoGenerateSuffixOptions.find(
                  (o) =>
                    o.id ===
                    activeQuestion.settings.specific.autoGenerateValue?.suffix,
                ) || autoGenerateSuffixOptions[0]
              }
              onChange={(val) =>
                val &&
                updateNested('specific', {
                  autoGenerateValue: {
                    ...activeQuestion.settings.specific.autoGenerateValue,
                    suffix: val.id,
                  },
                })
              }
            />
          </SettingRow>
        </div>
      )}

      {activeQuestion.settings.specific.fillValueType === 'CURRENT_YEAR' && (
        <SettingRow
          help='Calendar year (Jan to Dec) or financial year (Apr to Mar).'
          label='Year type'
        >
          <SegmentedControl
            size='xs'
            fullWidth
            data={[
              { label: 'Calendar Year', value: 'CALENDER_YEAR' },
              { label: 'Financial Year', value: 'FINANCIAL_YEAR' },
            ]}
            value={activeQuestion.settings.specific.yearType || 'CALENDER_YEAR'}
            onChange={(v) => updateNested('specific', { yearType: v })}
          />
        </SettingRow>
      )}

      {activeQuestion.settings.specific.fillValueType === 'MASTER' &&
        renderMasterFillConfig()}

      {activeQuestion.settings.specific.fillValueType ===
        'ASSIGN_PARENT_FIELD' &&
        renderParentFieldFillConfig(['SHORT_TEXT', 'SINGLE_SELECT'])}

      {['USER_EMAIL', 'USER_NAME', 'LOGIN_NAME', 'REQUEST_NO'].includes(
        activeQuestion.settings.specific.fillValueType || '',
      ) && (
        <div className='text-11 text-gray-9'>
          {
            fillValueOptions.find(
              (o) => o.id === activeQuestion.settings.specific.fillValueType,
            )?.name
          }{' '}
          is populated automatically at runtime — no further setup needed.
        </div>
      )}
    </>
  )

  const renderTextQr = () => (
    <>
      <div className='flex items-center justify-between gap-3'>
        <div>
          <div className='text-xs font-bold text-gray-13'>
            Read Values from QR Code
          </div>
          <div className='text-11 text-gray-9'>
            Show a scan button beside the field
          </div>
        </div>
        <InputSwitch
          checked={activeQuestion.settings.specific.qrValue || false}
          onChange={(checked) => updateNested('specific', { qrValue: checked })}
        />
      </div>
      {activeQuestion.settings.specific.qrValue && renderQrScanFormatConfig()}
    </>
  )

  const renderNumberAutoFields = () => (
    <div className='mt-2 grid grid-cols-2 gap-2'>
      <InputText
        description='Shown in front of what people type, for example $.'
        label='Text before the value'
        placeholder='e.g. INV-'
        value={activeQuestion.settings.specific.autoGenerateValue?.prefix || ''}
        onChange={(v) =>
          updateNested('specific', {
            autoGenerateValue: {
              ...activeQuestion.settings.specific.autoGenerateValue,
              prefix: v,
            },
          })
        }
      />
      <InputText
        description='Shown after what people type, for example kg.'
        label='Text after the value'
        placeholder='e.g. -2024'
        value={activeQuestion.settings.specific.autoGenerateValue?.suffix || ''}
        onChange={(v) =>
          updateNested('specific', {
            autoGenerateValue: {
              ...activeQuestion.settings.specific.autoGenerateValue,
              suffix: v,
            },
          })
        }
      />
    </div>
  )

  const renderNumberStartValue = () => (
    <SettingRow
      help='What this field shows when the form first opens.'
      label='Starting value'
    >
      <NumberInput
        placeholder='Enter starting value'
        size='xs'
        value={activeQuestion.settings.specific.customDefaultValue || undefined}
        onChange={(v) => updateNested('specific', { customDefaultValue: v })}
      />
    </SettingRow>
  )

  const renderDateShift = () => (
    <div className='grid grid-cols-2 gap-2 rounded-lg border border-gray-3 bg-surface p-3'>
      <SettingRow
        help='The Time field holding when the shift starts.'
        label='Shift start'
      >
        {pickTimeField('shiftStartFieldId', 'specific')}
      </SettingRow>
      <SettingRow
        help='The Time field holding when the shift ends.'
        label='Shift end'
      >
        {pickTimeField('shiftEndFieldId', 'specific')}
      </SettingRow>
      <SettingRow
        help='Leave the date empty for the person to pick while this field has one of these values, e.g. Shift = Shift 2.'
        label='Leave empty when'
      >
        <InputSelect
          placeholder='Any field (optional)'
          clearable
          searchable
          options={allQuestions
            .filter((q) => q.id !== activeQuestion.id)
            .map((q) => ({
              id: q.id,
              name: q.label || q.id,
            }))}
          value={
            allQuestions
              .filter(
                (q) =>
                  q.id === activeQuestion.settings.specific.shiftSkipFieldId,
              )
              .map((q) => ({
                id: q.id,
                name: q.label || q.id,
              }))[0] || null
          }
          onChange={(val) =>
            updateNested('specific', {
              shiftSkipFieldId: val ? val.id : '',
            })
          }
        />
      </SettingRow>
      <SettingRow
        help='One value, or several separated by commas.'
        label='Equals'
      >
        <InputText
          placeholder='e.g. Shift 2'
          value={activeQuestion.settings.specific.shiftSkipValue || ''}
          onChange={(v) => updateNested('specific', { shiftSkipValue: v })}
        />
      </SettingRow>
    </div>
  )

  const renderDateFixed = () => (
    <div className='rounded-lg border border-gray-3 bg-surface p-3'>
      <label className={settingLabelClass}>
        {isDateTime ? 'Fixed date and time' : 'Fixed date'}
      </label>
      <input
        className='w-full rounded border border-gray-3 bg-surface px-2 py-1 text-sm outline-none focus:border-primary-8'
        type={isDateTime ? 'datetime-local' : 'date'}
        value={activeQuestion.settings.specific.defaultValue || ''}
        onChange={(e) =>
          updateNested('specific', {
            defaultValue: e.target.value,
          })
        }
      />
    </div>
  )

  const renderDateParent = () => (
    <div className='space-y-3 rounded-lg border border-gray-2 bg-surface p-3'>
      <SettingRow
        help='The date follows the date in the field you pick.'
        label='Copy the answer from another field'
      >
        <InputSelect
          options={dateFieldOptions}
          placeholder='Select the field to copy from'
          value={
            dateFieldOptions.find(
              (o) =>
                o.id ===
                (activeQuestion.settings.specific.parentDateFieldId ||
                  // older forms only have this name
                  (
                    activeQuestion.settings.specific as {
                      parentDateField?: string
                    }
                  ).parentDateField),
            ) || null
          }
          onChange={(val) =>
            updateNested('specific', {
              parentDateFieldId: val?.id || '',
            })
          }
        />
      </SettingRow>
      <div className='flex items-center gap-2'>
        <SettingRow
          help='Move the copied date forward by this many days. Use a negative number to go back.'
          label='Days to add or subtract'
        >
          <NumberInput
            className='flex-1'
            placeholder='0'
            size='xs'
            value={activeQuestion.settings.specific.parentDateOffset || 0}
            onChange={(v) =>
              updateNested('specific', {
                parentDateOffset: v,
              })
            }
          />
        </SettingRow>
        <div className='mt-5 text-xs text-gray-9 italic'>
          (+ For Future, - For Past)
        </div>
      </div>
    </div>
  )

  const renderTimeFixed = () => (
    <div className='rounded-lg border border-gray-3 bg-surface p-3'>
      <label className={settingLabelClass}>Pick Fixed Time</label>
      <input
        className='w-full rounded border border-gray-3 bg-surface px-2 py-1 text-sm outline-none focus:border-primary-8'
        type='time'
        value={activeQuestion.settings.specific.defaultValue || ''}
        onChange={(e) =>
          updateNested('specific', {
            defaultValue: e.target.value,
          })
        }
      />
    </div>
  )

  const showValidationSection =
    !isDivider &&
    (isShortText ||
      isLongText ||
      isNumber ||
      isDate ||
      isTime ||
      isDateTime ||
      isSelect ||
      isCurrency ||
      isCalculated ||
      isCountryCode ||
      isFileUpload ||
      isPassword ||
      isTable ||
      isRating ||
      isOpinionScale ||
      isSignature ||
      isMatrix ||
      isYesNoToggle ||
      isAddress ||
      isFIB ||
      isFullName ||
      isTextBuilder)

  const valueSources = valueSourceOptions(activeQuestion.type)

  const settingsTabs: Array<{ id: FieldSettingsTab; label: string }> = [
    { id: 'setup', label: 'Setup' },
    ...(showValidationSection || !isLayoutOnly
      ? [{ id: 'validation' as const, label: 'Validation' }]
      : []),
    ...(!isDivider ? [{ id: 'rules' as const, label: 'Rules' }] : []),
    ...((!isDivider && (isSelect || hasLookupSettings)) ||
    isSearchableSupported ||
    valueSources.length > 0
      ? [{ id: 'fill' as const, label: 'Fill data' }]
      : []),
  ]
  const shownTab = settingsTabs.some((x) => x.id === settingsTab)
    ? settingsTab
    : 'setup'
  // The open tab in the new UI, or null in the classic panel.
  const fieldTab: FieldSettingsTab | null = layout === 'tabs' ? shownTab : null

  // How many choices are typed in a custom list (shown under the list).
  const typedChoiceCount = String(
    activeQuestion.settings.specific.customOptions || '',
  )
    .split(
      activeQuestion.settings.specific.separateOptionsUsing === 'COMMA'
        ? ','
        : '\n',
    )
    .filter((x) => x.trim()).length

  const sourceGroupNames = {
    auto: 'Filled in automatically',
    elsewhere: 'From somewhere else',
    people: 'People type it',
  }
  const sourceParentTypes: Record<string, string[]> = {
    DATE: ['DATE', 'DATE_TIME'],
    DATE_TIME: ['DATE', 'DATE_TIME'],
    NUMBER: ['NUMBER', 'COUNTER', 'CALCULATED', 'CURRENCY_AMOUNT'],
    SHORT_TEXT: ['SHORT_TEXT', 'SINGLE_SELECT'],
    TIME: ['TIME'],
  }

  // Fill data tab of the new UI: one "Value comes from" choice, then the
  // settings for that choice (the same controls the old panel shows).
  const renderValueSourceCards = () => {
    if (valueSources.length === 0) return null
    const type = activeQuestion.type
    const id = readValueSource(
      type,
      activeQuestion.settings.specific,
      pickedSource?.qid === activeQuestion.id ? pickedSource.id : null,
    )
    const options = valueSources.map((o) => ({
      description: o.description
        ? `${sourceGroupNames[o.group]} · ${o.description}`
        : sourceGroupNames[o.group],
      id: o.id,
      name: o.name,
    }))
    const current = options.find((o) => o.id === id) || options[0]

    let details: ReactNode = null
    if (id === 'table') details = renderMasterFillConfig()
    else if (id === 'copy')
      details = renderParentFieldFillConfig(sourceParentTypes[type] || [type])
    else if (isShortText)
      details = id === 'none' ? null : renderTextFillDetails()
    else if (isNumber)
      details =
        id === 'auto'
          ? renderNumberAutoFields()
          : id === 'fixed'
            ? renderNumberStartValue()
            : null
    else if (isDate || isDateTime)
      details =
        id === 'fixed'
          ? renderDateFixed()
          : id === 'shift'
            ? renderDateShift()
            : id === 'dateCopy'
              ? renderDateParent()
              : null
    else if (isTime) details = id === 'fixed' ? renderTimeFixed() : null

    const scan = isShortText
      ? renderTextQr()
      : activeQuestion.type === 'NUMBER' || isDate || isDateTime
        ? renderQrToggle()
        : null

    return (
      <>
        <SettingsSection
          icon='lucide:arrow-down-to-line'
          isOpen
          openTab={fieldTab}
          tab='fill'
          title='Value comes from'
          onToggle={() => undefined}
        >
          <InputSelect
            options={options}
            value={current}
            onChange={(val) => {
              if (!val) return
              const next = val.id as ValueSourceId
              setPickedSource({ id: next, qid: activeQuestion.id })
              updateNested(
                'specific',
                writeValueSource(type, next, activeQuestion.settings.specific),
              )
            }}
          />
          {id === 'none' && (
            <div className='text-11 text-gray-9'>
              People type the answer. Pick a source to fill it in for them.
            </div>
          )}
        </SettingsSection>
        {details && (
          <SettingsSection
            icon='lucide:sliders-horizontal'
            isOpen
            openTab={fieldTab}
            tab='fill'
            title={current.name}
            onToggle={() => undefined}
          >
            {details}
          </SettingsSection>
        )}
        {scan && (
          <SettingsSection
            icon='lucide:scan-line'
            isOpen
            openTab={fieldTab}
            tab='fill'
            title='Scan'
            onToggle={() => undefined}
          >
            {scan}
          </SettingsSection>
        )}
      </>
    )
  }

  const hasDisplayName =
    isShortText ||
    isLongText ||
    isNumber ||
    isDate ||
    isTime ||
    isDateTime ||
    isSelect ||
    isTable
  const hasAnsweredMark =
    isShortText ||
    isLongText ||
    isNumber ||
    isDate ||
    isTime ||
    isDateTime ||
    isSelect
  const editingRightsOptions = visibilityOptions.map((o) => ({
    id: o.id,
    name: o.id === 'READ_ONLY' ? 'View only' : o.name,
  }))
  const widthOptions = [
    { id: 'col-4', name: '1/3' },
    { id: 'col-6', name: '1/2' },
    { id: 'col-12', name: 'Full' },
  ]

  // New UI, Setup tab: the Basics card from the design. The same settings as
  // the classic "Field setup" section, saved the same way.
  const renderBasicsCard = () => (
    <SettingsSection
      icon='lucide:settings-2'
      isOpen
      openTab={fieldTab}
      title='Basics'
      onToggle={() => undefined}
    >
      <div
        className={cn(
          'grid gap-2.5',
          isConvertibleType(activeQuestion.type) &&
            !activeQuestion.notEditable &&
            'grid-cols-2',
        )}
      >
        <InputText
          label='Field name'
          placeholder='e.g. What is your name?'
          value={localLabel}
          onBlur={() =>
            updateQuestion(activeQuestion.id, { label: localLabel })
          }
          onChange={(val: string) => setLocalLabel(val)}
        />
        {isConvertibleType(activeQuestion.type) &&
          !activeQuestion.notEditable && (
            <SettingRow label='Field type'>
              <InputSelect
                options={CONVERTIBLE_TYPES.map((t) => ({
                  id: t,
                  name: FIELD_TYPE_LABELS[t] ?? t,
                }))}
                value={{
                  id: activeQuestion.type,
                  name:
                    FIELD_TYPE_LABELS[activeQuestion.type] ??
                    activeQuestion.type,
                }}
                onChange={(val) =>
                  val &&
                  updateQuestion(activeQuestion.id, (q: Question) =>
                    convertQuestionType(q, val.id as QuestionType),
                  )
                }
              />
            </SettingRow>
          )}
      </div>

      {activeQuestion.type === 'PARAGRAPH' && (
        <SettingRow label='Paragraph text'>
          <InputRichText
            minHeight={140}
            value={activeQuestion.settings.specific.textContent || ''}
            onChange={(html) => updateNested('specific', { textContent: html })}
          />
        </SettingRow>
      )}

      {!isCalculated && !isLayoutOnly && (
        <InputText
          label='Placeholder text'
          value={localPlaceholder}
          placeholder='Grey example text shown inside an empty box'
          onBlur={() =>
            updateNested('general', { placeholder: localPlaceholder })
          }
          onChange={(val: string) => setLocalPlaceholder(val)}
        />
      )}

      {hasDisplayName && (
        <InputText
          label='Hint on hover'
          placeholder='Text shown when someone hovers over the ? icon'
          value={activeQuestion.settings.general.tooltip || ''}
          onChange={(val: string) => updateNested('general', { tooltip: val })}
        />
      )}

      {!isShortText &&
        !isNumber &&
        !isDate &&
        !isDateTime &&
        !isTime &&
        !isSelect &&
        !isCalculated &&
        !isLayoutOnly && (
          <InputText
            label='Starting value'
            placeholder='No default'
            value={localDefaultValue}
            onBlur={() =>
              updateNested('specific', { defaultValue: localDefaultValue })
            }
            onChange={(val: string) => setLocalDefaultValue(val)}
          />
        )}

      <SettingRow label='Can users change this field?'>
        <InputSegmentedControl
          options={editingRightsOptions}
          value={
            editingRightsOptions.find((o) => o.id === editingRights) ||
            editingRightsOptions[0]
          }
          variant='compact'
          onChange={(val) =>
            updateNested('general', editingRightsPatch(String(val.id)))
          }
        />
      </SettingRow>

      <SettingRow label='Field width'>
        <InputSegmentedControl
          options={widthOptions}
          variant='compact'
          value={
            widthOptions.find(
              (o) => o.id === activeQuestion.settings.general.size,
            ) || widthOptions[2]
          }
          onChange={(val) => updateNested('general', { size: String(val.id) })}
        />
      </SettingRow>
    </SettingsSection>
  )

  // New UI, Setup tab: how the field name shows on the form.
  const renderDisplayCard = () => (
    <SettingsSection
      icon='lucide:eye'
      isOpen
      openTab={fieldTab}
      title='Display'
      onToggle={() => undefined}
    >
      {hasDisplayName && (
        <InputText
          description='Leave empty to show the field name.'
          label='Name shown on the form'
          placeholder='A different name to show users'
          value={activeQuestion.displayLabel || ''}
          onChange={(val: string) =>
            updateQuestion(activeQuestion.id, { displayLabel: val })
          }
        />
      )}
      <SettingSwitchRow
        checked={activeQuestion.settings.general.hideLabel || false}
        help="Don't show the field name above this field."
        title='Hide the field name'
        onChange={(checked: boolean) =>
          updateNested('general', { hideLabel: checked })
        }
      />
      {hasAnsweredMark && (
        <SettingSwitchRow
          help='Show whether this field has been answered yet.'
          title='Show if answered'
          checked={
            activeQuestion.settings.specific.showStatusIndicator || false
          }
          onChange={(checked) =>
            updateNested('specific', { showStatusIndicator: checked })
          }
        />
      )}
    </SettingsSection>
  )

  // New UI, Validation tab: the instruction shown under the field.
  const renderInstructionCard = () => (
    <SettingsSection
      icon='lucide:text'
      isOpen
      openTab={fieldTab}
      tab='validation'
      title='Instruction under the field'
      onToggle={() => undefined}
    >
      <textarea
        aria-label='Instruction under the field'
        className='min-h-[64px] w-full resize-none rounded-md border border-gray-3 bg-surface px-3 py-2 text-13 font-medium text-gray-12 transition-all outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
        placeholder='Add extra instructions...'
        value={localDesc}
        onBlur={() => updateNested('general', { description: localDesc })}
        onChange={(e) => setLocalDesc(e.target.value)}
      />
    </SettingsSection>
  )

  const activeTableColumn = isTable
    ? tableColumns.find((c) => c.id === expandedColumnId)
    : undefined

  if (activeTableColumn) {
    return (
      <div className='custom-scrollbar content-scrollbar animate-in fade-in slide-in-from-right-4 flex-1 overflow-y-auto bg-surface duration-200'>
        <div className='sticky top-0 z-10 flex items-center gap-2 border-b border-gray-2 bg-surface px-3 py-2.5'>
          <IconButton
            aria-label='Back to table columns'
            color='gray'
            icon='lucide:arrow-left'
            size='sm'
            variant='ghost'
            onClick={() => setExpandedColumnId(null)}
          />
          <div className='min-w-0 flex-1'>
            <div className='truncate text-13 font-bold text-gray-12'>
              {activeTableColumn.name || 'Column'}
            </div>
            <div className='truncate text-[11px] text-gray-8'>
              Column settings · {activeQuestion.label || 'Table'}
            </div>
          </div>
          <button
            className='cursor-pointer rounded-md bg-primary-9 px-3 py-1 text-xs font-bold text-white transition-all hover:bg-primary-10 active:scale-95'
            type='button'
            onClick={() => setExpandedColumnId(null)}
          >
            Done
          </button>
        </div>
        <div className='space-y-4 p-4'>
          <SettingRow
            help='How wide this column is in the table.'
            label='Column width'
          >
            <SegmentedControl
              size='xs'
              value={activeTableColumn.size || 'MEDIUM'}
              fullWidth
              data={[
                { label: 'Small', value: 'SMALL' },
                { label: 'Medium', value: 'MEDIUM' },
                { label: 'Large', value: 'LARGE' },
              ]}
              onChange={(val) =>
                handleUpdateTableColumn(activeTableColumn.id, {
                  size: val as any,
                })
              }
            />
          </SettingRow>
          <TableColumnSettingsPanel
            column={activeTableColumn}
            masterForms={masterSources}
            formFields={allQuestions.filter(
              (q) =>
                q.id !== activeQuestion.id &&
                q.type !== 'TABLE' &&
                q.type !== 'DYNAMIC_TABLE',
            )}
            repositories={repositories.map((r: any) => ({
              id: String(r.id),
              name: r.name,
            }))}
            siblingColumns={tableColumns.filter(
              (c) => c.id !== activeTableColumn.id,
            )}
            onUpdate={(patch) =>
              handleUpdateTableColumnSettings(activeTableColumn.id, patch)
            }
          />
        </div>
      </div>
    )
  }

  return (
    <div
      key={fieldTab ?? undefined}
      className={cn(
        'custom-scrollbar content-scrollbar animate-in fade-in flex-1 space-y-1 overflow-y-auto bg-surface p-4 duration-500',
        fieldTab !== null &&
          'fb-compact flex flex-col gap-2.5 space-y-0 bg-surface-muted p-0 pb-4',
      )}
    >
      {fieldTab !== null && (
        <div className='sticky top-0 z-10 shrink-0 border-b border-gray-3 bg-surface'>
          <Tabs
            color='primary'
            listClassName='flex-nowrap gap-1 overflow-x-auto px-3 [scrollbar-width:none]'
            tabClassName='h-10 !px-2.5 whitespace-nowrap data-[active]:!text-primary-9 data-[active]:font-semibold'
            value={fieldTab}
            onChange={(v) => v && setSettingsTab(v as FieldSettingsTab)}
          >
            {settingsTabs.map((x) => (
              <Tab key={x.id} label={x.label} value={x.id} />
            ))}
          </Tabs>
        </div>
      )}

      {fieldTab === 'setup' && renderBasicsCard()}
      {fieldTab === 'fill' && renderValueSourceCards()}
      {fieldTab === 'rules' && (
        <FieldRulesList
          fieldLabel={activeQuestion.label || ''}
          lockTargets={requiredLockRuleTargets}
          showTargets={showRuleTargets}
          valueOptions={activeFieldOptions}
          rules={{
            enableSettings: activeQuestion.settings.validation.enableSettings,
            mandatorySettings:
              activeQuestion.settings.validation.mandatorySettings,
            readonlySettings:
              activeQuestion.settings.validation.readonlySettings,
          }}
          onChange={(patch) => updateNested('validation', patch)}
        />
      )}

      {/* 1. GENERAL SETUP SECTION */}
      <SettingsSection
        icon='lucide:settings-2'
        isOpen={openSetup}
        openTab={fieldTab}
        // The new UI shows these settings as the Basics and Display cards.
        tab={[]}
        title='Field setup'
        variant='premium'
        onToggle={() => setOpenSetup(!openSetup)}
      >
        <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
          {/* Primary controls - the ones edited most often */}
          <InputText
            description='The name people see for this field.'
            label='Field name'
            placeholder='e.g. What is your name?'
            value={localLabel}
            onBlur={() =>
              updateQuestion(activeQuestion.id, { label: localLabel })
            }
            onChange={(val: string) => setLocalLabel(val)}
          />

          {activeQuestion.type === 'PARAGRAPH' && (
            <SettingRow
              help='The text shown on the form. People read it; they do not fill it in.'
              label='Paragraph text'
            >
              <InputRichText
                minHeight={140}
                value={activeQuestion.settings.specific.textContent || ''}
                onChange={(html) =>
                  updateNested('specific', { textContent: html })
                }
              />
            </SettingRow>
          )}

          {isConvertibleType(activeQuestion.type) &&
            !activeQuestion.notEditable && (
              <SettingRow
                help='Change what kind of field this is.'
                label='Field type'
              >
                <InputSelect
                  options={CONVERTIBLE_TYPES.map((t) => ({
                    id: t,
                    name: FIELD_TYPE_LABELS[t] ?? t,
                  }))}
                  value={{
                    id: activeQuestion.type,
                    name:
                      FIELD_TYPE_LABELS[activeQuestion.type] ??
                      activeQuestion.type,
                  }}
                  onChange={(val) =>
                    val &&
                    updateQuestion(activeQuestion.id, (q: Question) =>
                      convertQuestionType(q, val.id as QuestionType),
                    )
                  }
                />
              </SettingRow>
            )}

          <Tooltip label={activeQuestion.id} position='top' withArrow>
            <button
              className='flex w-fit items-center gap-1.5 rounded-md px-1 py-0.5 text-[10px] font-medium text-gray-9 transition-colors hover:bg-surface-hover hover:text-gray-9'
              type='button'
              onClick={() => {
                navigator.clipboard?.writeText(activeQuestion.id)
                setIdCopied(true)
                setTimeout(() => setIdCopied(false), 1500)
              }}
            >
              <Icon
                height={11}
                name={idCopied ? 'lucide:check' : 'lucide:hash'}
                width={11}
              />
              {idCopied ? 'Copied' : 'Copy field ID'}
            </button>
          </Tooltip>

          {!isCalculated && !isLayoutOnly && (
            <InputText
              description='Grey example text shown inside an empty box.'
              label='Placeholder text'
              value={localPlaceholder}
              placeholder={
                isNumber
                  ? '0'
                  : isDate
                    ? 'YYYY-MM-DD'
                    : isTime
                      ? 'HH:MM'
                      : isDateTime
                        ? 'YYYY-MM-DD HH:MM'
                        : 'e.g. Type here...'
              }
              onBlur={() =>
                updateNested('general', { placeholder: localPlaceholder })
              }
              onChange={(val: string) => setLocalPlaceholder(val)}
            />
          )}

          {!isShortText &&
            !isNumber &&
            !isDate &&
            !isDateTime &&
            !isSelect &&
            !isCalculated &&
            !isLayoutOnly && (
              <InputText
                description='What this field shows when the form first opens.'
                label='Starting value'
                placeholder='No default'
                value={localDefaultValue}
                onBlur={() =>
                  updateNested('specific', { defaultValue: localDefaultValue })
                }
                onChange={(val: string) => setLocalDefaultValue(val)}
              />
            )}

          <SettingRow
            help='How much of the row this field takes: one third, half, or full width.'
            label='Field width'
          >
            <InputSelect
              options={sizeOptions}
              placeholder='Select width'
              value={
                sizeOptions.find(
                  (o) => o.id === activeQuestion.settings.general.size,
                ) || sizeOptions[0]
              }
              onChange={(val) =>
                val && updateNested('general', { size: val.id })
              }
            />
          </SettingRow>

          {/* Secondary controls - collapsed by default */}
          <button
            className='flex w-full items-center justify-between rounded-lg py-1 text-left transition-colors outline-none hover:text-accent-primary focus-visible:ring-2 focus-visible:ring-primary-6'
            type='button'
            onClick={() => setShowMoreSetup(!showMoreSetup)}
          >
            <span className='text-13 font-medium text-gray-11'>
              More options
            </span>
            <Icon
              height={14}
              name='lucide:chevron-down'
              width={14}
              className={cn(
                'text-gray-9 transition-transform duration-200',
                showMoreSetup && 'rotate-180',
              )}
            />
          </button>

          {showMoreSetup && (
            <div className='animate-in fade-in slide-in-from-top-1 space-y-4 duration-200'>
              {(isShortText ||
                isLongText ||
                isNumber ||
                isDate ||
                isTime ||
                isDateTime ||
                isSelect ||
                isTable) && (
                <InputText
                  description='Leave empty to show the field name.'
                  label='Name shown on the form'
                  placeholder='A different name to show users'
                  value={activeQuestion.displayLabel || ''}
                  onChange={(val: string) =>
                    updateQuestion(activeQuestion.id, { displayLabel: val })
                  }
                />
              )}

              <SettingSwitchRow
                checked={activeQuestion.settings.general.hideLabel || false}
                help="Don't show the field name above this field."
                title='Hide the field name'
                onChange={(checked: boolean) =>
                  updateNested('general', { hideLabel: checked })
                }
              />

              <SettingRow
                help='Shown under the field so people know what to enter.'
                label='Instruction under the field'
              >
                <div className='relative'>
                  <textarea
                    className='min-h-[80px] w-full resize-none rounded-md border border-gray-3 bg-surface px-3 py-2 text-13 font-medium text-gray-12 transition-all outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
                    placeholder='Add extra instructions...'
                    value={localDesc}
                    onBlur={() =>
                      updateNested('general', { description: localDesc })
                    }
                    onChange={(e) => setLocalDesc(e.target.value)}
                  />
                </div>
              </SettingRow>

              {(isShortText ||
                isLongText ||
                isNumber ||
                isDate ||
                isTime ||
                isDateTime ||
                isSelect ||
                isTable) && (
                <InputText
                  description='Text shown when someone hovers over the ? icon.'
                  label='Hint on hover'
                  placeholder='e.g. You can find this on your invoice'
                  value={activeQuestion.settings.general.tooltip || ''}
                  onChange={(val: string) =>
                    updateNested('general', { tooltip: val })
                  }
                />
              )}

              {(isShortText ||
                isLongText ||
                isNumber ||
                isDate ||
                isTime ||
                isDateTime ||
                isSelect) && (
                <SettingSwitchRow
                  help='Show whether this field has been answered yet.'
                  title='Show if answered'
                  checked={
                    activeQuestion.settings.specific.showStatusIndicator ||
                    false
                  }
                  onChange={(checked) =>
                    updateNested('specific', {
                      showStatusIndicator: checked,
                    })
                  }
                />
              )}

              <Divider className='border-gray-3' />

              <SettingRow
                help='Choose whether people can edit this field, only see it, or not see it at all.'
                label='Can users change this field?'
              >
                <InputSelect
                  options={visibilityOptions}
                  placeholder='Editable'
                  value={
                    visibilityOptions.find((o) => o.id === editingRights) ||
                    visibilityOptions[0]
                  }
                  onChange={(val) =>
                    val &&
                    updateNested('general', editingRightsPatch(String(val.id)))
                  }
                />
              </SettingRow>
            </div>
          )}
        </div>
      </SettingsSection>

      {/* 2. SPECIFIC SETTINGS */}
      {(isShortText ||
        isNumber ||
        isDate ||
        isTime ||
        isDateTime ||
        isSelect ||
        isCurrency ||
        isCalculated ||
        isCountryCode ||
        isTextBuilder ||
        isTable ||
        isRating ||
        isOpinionScale ||
        isSignature ||
        isMatrix ||
        isYesNoToggle ||
        isAddress ||
        isFIB ||
        isFullName ||
        isFileUpload ||
        isPassword) && (
        <SettingsSection
          isOpen={openSpecific}
          openTab={fieldTab}
          // Date and time options are all fill settings, on Fill data.
          tab={isDate || isDateTime || isTime ? [] : undefined}
          title={fieldTab !== null && isSelect ? 'Choices' : 'Field options'}
          variant='premium'
          icon={
            isDate
              ? 'lucide:calendar'
              : isTime
                ? 'lucide:clock'
                : isDateTime
                  ? 'lucide:calendar-clock'
                  : isSelect
                    ? 'lucide:list-todo'
                    : isCurrency
                      ? 'lucide:banknote'
                      : isCalculated
                        ? 'lucide:calculator'
                        : isCountryCode
                          ? 'lucide:globe'
                          : 'lucide:sliders'
          }
          onToggle={() => setOpenSpecific(!openSpecific)}
        >
          <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
            {isShortText && (
              <div className='space-y-4'>
                {fieldTab === null && (
                  <>
                    <SettingRow
                      help='Choose how this starts: empty, a fixed value, today, or copied from another field.'
                      label='Start with'
                    >
                      <InputSelect
                        options={fillValueOptions}
                        placeholder='How this field is pre-filled'
                        value={
                          fillValueOptions.find(
                            (o) =>
                              o.id ===
                              (activeQuestion.settings.specific.fillValueType ||
                                'CUSTOM'),
                          ) || fillValueOptions[0]
                        }
                        onChange={(val) =>
                          val &&
                          updateNested('specific', { fillValueType: val.id })
                        }
                      />
                    </SettingRow>
                    {renderTextFillDetails()}
                  </>
                )}

                <Divider className='border-dashed border-gray-3' />

                <div className='flex items-center justify-between gap-3'>
                  <div>
                    <div className='text-xs font-bold text-gray-13'>
                      Address Autocomplete
                    </div>
                    <div className='text-11 text-gray-9'>
                      Geocode typed address, split into other fields
                    </div>
                  </div>
                  <InputSwitch
                    checked={
                      activeQuestion.settings.specific.isAddressField || false
                    }
                    onChange={(checked) =>
                      updateNested('specific', { isAddressField: checked })
                    }
                  />
                </div>

                {activeQuestion.settings.specific.isAddressField && (
                  <div className='space-y-2 rounded-lg border border-gray-3 bg-surface p-3'>
                    <div className='text-13 font-medium text-gray-11'>
                      Address matching fields
                    </div>
                    {(
                      activeQuestion.settings.specific.addressMatchingFields ||
                      []
                    ).map((row, rIdx) => (
                      <div
                        className='grid grid-cols-2 items-center gap-2'
                        key={row.id}
                      >
                        <span className='text-xs font-medium text-gray-10'>
                          {row.addressColumn}
                        </span>
                        <InputSelectMultiple
                          placeholder='Target field(s)'
                          options={allQuestions
                            .filter((q) => q.id !== activeQuestion.id)
                            .map((q) => ({
                              id: q.id,
                              name: q.label || 'Untitled Field',
                            }))}
                          value={allQuestions
                            .filter((q) =>
                              (row.selectFieldColumn || []).includes(q.id),
                            )
                            .map((q) => ({
                              id: q.id,
                              name: q.label || 'Untitled Field',
                            }))}
                          onChange={(opts: Option[]) => {
                            const current = [
                              ...(activeQuestion.settings.specific
                                .addressMatchingFields || []),
                            ]
                            current[rIdx] = {
                              ...current[rIdx],
                              selectFieldColumn: opts.map((o) => String(o.id)),
                            }
                            updateNested('specific', {
                              addressMatchingFields: current,
                            })
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}

                {fieldTab === null && (
                  <>
                    <Divider className='border-dashed border-gray-3' />
                    {renderTextQr()}
                  </>
                )}
              </div>
            )}

            {isCountryCode && (
              <div className='space-y-4'>
                <InputText
                  description='The phone country code shown first, for example +91.'
                  label='Starting country code'
                  placeholder='e.g. +971'
                  value={
                    activeQuestion.settings.specific.defaultCountryCode || ''
                  }
                  onChange={(val: string) =>
                    updateNested('specific', { defaultCountryCode: val })
                  }
                />
                <SettingSwitchRow
                  help='Allow users to search by name/code'
                  title='Enable Search'
                  checked={
                    activeQuestion.settings.specific.countryCodeSearchEnabled ??
                    true
                  }
                  onChange={(checked) =>
                    updateNested('specific', {
                      countryCodeSearchEnabled: checked,
                    })
                  }
                />
              </div>
            )}

            {isCalculated && (
              <FormulaBuilder
                activeQuestion={activeQuestion}
                fields={allQuestions}
                onChange={(formulaTokens) =>
                  updateNested('specific', { formulaTokens })
                }
              />
            )}

            {isCurrency && (
              <div className='space-y-4'>
                <SettingRow
                  help='Choose whether people see every currency or a limited list.'
                  label='Which currencies to offer'
                >
                  <InputSelect
                    options={currencyOptionsTypeOptions}
                    placeholder='Select mode'
                    value={
                      currencyOptionsTypeOptions.find(
                        (o) =>
                          o.id ===
                          activeQuestion.settings.specific.currencyOptionsType,
                      ) || currencyOptionsTypeOptions[0]
                    }
                    onChange={(val) =>
                      val &&
                      updateNested('specific', {
                        currencyOptionsType: val.id,
                      })
                    }
                  />
                </SettingRow>

                {activeQuestion.settings.specific.currencyOptionsType ===
                  'SPECIFIC' && (
                  <SettingRow
                    className='animate-in fade-in slide-in-from-top-1'
                    help='Only these currencies can be picked.'
                    label='Limit to these currencies'
                  >
                    <InputText
                      placeholder='e.g. USD, EUR, GBP (Comma separated)'
                      value={(
                        activeQuestion.settings.specific.specificCurrencies ||
                        []
                      ).join(', ')}
                      onChange={(val: string) =>
                        updateNested('specific', {
                          specificCurrencies: val
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </SettingRow>
                )}

                <Divider className='border-dashed border-gray-3' />

                <SettingRow
                  help='The currency follows the answer in the field you pick.'
                  label='Take the currency from another field'
                >
                  <InputSelect
                    placeholder='Inherit currency from...'
                    value={null}
                    options={[
                      { id: 'none', name: 'No Link' },
                      ...panels
                        .flatMap((p: any) => p.fields)
                        .filter(
                          (f: any) =>
                            f.id !== activeQuestion.id &&
                            f.type === 'CURRENCY_AMOUNT',
                        )
                        .map((f: any) => ({ id: f.id, name: f.label })),
                    ]}
                    onChange={(val) =>
                      val &&
                      updateNested('specific', {
                        currencyParentFieldId: val.id,
                      })
                    }
                  />
                  <div className='mt-1 text-11 text-gray-9'>
                    Automatically match units with the parent field.
                  </div>
                </SettingRow>
              </div>
            )}

            {isSelect && !isCurrency && (
              <div className='space-y-4'>
                <SettingRow
                  help='Type them yourself, or take them from a master form, a repository or a list of users.'
                  label='Where the choices come from'
                >
                  <InputSelect
                    options={optionsTypeOptions}
                    placeholder='Select where the choices come from'
                    value={
                      optionsTypeOptions.find(
                        (o) =>
                          o.id ===
                          (activeQuestion.settings.specific.optionsType ||
                            activeQuestion.settings.specific.optionsSource),
                      ) || optionsTypeOptions[0]
                    }
                    onChange={(val) =>
                      val &&
                      updateNested('specific', {
                        optionsSource: val.id,
                        optionsType: val.id,
                        ...(val.id !== 'CUSTOM' ? { customOptions: '' } : {}),
                      })
                    }
                  />
                </SettingRow>

                {(activeQuestion.settings.specific.optionsType === 'MASTER' ||
                  activeQuestion.settings.specific.optionsType ===
                    'MASTER_TABLE') && (
                  <div className='space-y-4 rounded-lg border border-gray-2 bg-surface p-3.5'>
                    <label className={settingHeadingClass}>
                      Master Table Configuration
                    </label>

                    <SettingRow
                      help='The table (Settings > Tables) to read from.'
                      label='Table'
                    >
                      <InputSelect
                        options={masterForms}
                        placeholder='Select a table'
                        value={
                          masterForms.find(
                            (f: any) =>
                              String(f.id) ===
                              String(
                                activeQuestion.settings.specific.masterFormId,
                              ),
                          ) || null
                        }
                        onChange={(val) => {
                          updateNested('specific', {
                            masterFormColumn: '',
                            masterFormId: val?.id ? String(val.id) : '',
                          })
                        }}
                      />
                    </SettingRow>

                    <SettingRow
                      help='The master form column shown as the choices.'
                      label='Master column to show'
                    >
                      <InputSelect
                        options={masterColumns}
                        placeholder='Select a master column'
                        value={selectedMasterColumn || null}
                        onChange={(val) => {
                          updateNested('specific', {
                            masterFormColumn: val?.id ? String(val.id) : '',
                          })
                        }}
                      />
                    </SettingRow>

                    <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                      <div>
                        <div className='text-xs font-medium text-gray-11'>
                          Same Master Evaluation
                        </div>
                        <div className='text-11 text-gray-9'>
                          Evaluate against the same master form instance
                        </div>
                      </div>
                      <InputSwitch
                        checked={
                          activeQuestion.settings.specific.isSameMaster || false
                        }
                        onChange={(checked) =>
                          updateNested('specific', { isSameMaster: checked })
                        }
                      />
                    </div>

                    {/* Condition Mappings (shown ONLY when Same Master is OFF / NO) */}
                    {!activeQuestion.settings.specific.isSameMaster && (
                      <div className='space-y-2.5 border-t border-gray-2 pt-3'>
                        <div className='flex items-center justify-between'>
                          <SettingRow label='Condition Mappings (Form Field → Master Column)'>
                            <span className='text-11 text-gray-9'>
                              Filter master records using another form field
                            </span>
                          </SettingRow>
                          <button
                            className='flex cursor-pointer items-center gap-1 text-11 font-medium text-primary-9 hover:text-primary-10 hover:underline'
                            type='button'
                            onClick={() => {
                              const current =
                                activeQuestion.settings.specific
                                  .masterFormConditionColumn || []
                              updateNested('specific', {
                                masterFormConditionColumn: [
                                  ...current,
                                  { formField: '', masterColumn: '' },
                                ],
                              })
                            }}
                          >
                            <Icon height={10} name='lucide:plus' width={10} />
                            Add Condition
                          </button>
                        </div>

                        {(
                          activeQuestion.settings.specific
                            .masterFormConditionColumn || []
                        ).map((cond, cIdx) => (
                          <div className='flex items-center gap-2' key={cIdx}>
                            <div className='flex-1'>
                              <InputSelect
                                placeholder='Form Field'
                                options={allQuestions
                                  .filter((q) => q.id !== activeQuestion.id)
                                  .map((q) => ({ id: q.id, name: q.label }))}
                                value={
                                  allQuestions
                                    .filter((q) => q.id !== activeQuestion.id)
                                    .map((q) => ({ id: q.id, name: q.label }))
                                    .find((q) => q.id === cond.formField) ||
                                  null
                                }
                                onChange={(val) => {
                                  const current = [
                                    ...(activeQuestion.settings.specific
                                      .masterFormConditionColumn || []),
                                  ]
                                  current[cIdx] = {
                                    ...current[cIdx],
                                    formField: val?.id ? String(val.id) : '',
                                  }
                                  updateNested('specific', {
                                    masterFormConditionColumn: current,
                                  })
                                }}
                              />
                            </div>
                            <span className='text-xs font-bold text-gray-9'>
                              &rarr;
                            </span>
                            <div className='flex-1'>
                              <InputSelect
                                placeholder='Select a master column'
                                options={masterColumns.map((col: any) => ({
                                  id: col.id || col.label,
                                  name: col.label || col.name || col.id,
                                }))}
                                value={
                                  masterColumns
                                    .map((col: any) => ({
                                      id: col.id || col.label,
                                      name: col.label || col.name || col.id,
                                    }))
                                    .find(
                                      (col: any) =>
                                        col.id === cond.masterColumn,
                                    ) || null
                                }
                                onChange={(val) => {
                                  const current = [
                                    ...(activeQuestion.settings.specific
                                      .masterFormConditionColumn || []),
                                  ]
                                  current[cIdx] = {
                                    ...current[cIdx],
                                    masterColumn: val?.id ? String(val.id) : '',
                                  }
                                  updateNested('specific', {
                                    masterFormConditionColumn: current,
                                  })
                                }}
                              />
                            </div>
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              variant='ghost'
                              onClick={() => {
                                const current = (
                                  activeQuestion.settings.specific
                                    .masterFormConditionColumn || []
                                ).filter((_, idx) => idx !== cIdx)
                                updateNested('specific', {
                                  masterFormConditionColumn: current,
                                })
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Cascading Parent Field (shown ONLY when Same Master is ON / YES) */}
                    {/* The parent field filters the choices whether or not Same Master is on. */}
                    {
                      <div className='space-y-3 border-t border-gray-2 pt-3'>
                        <SettingRow
                          help="Choose a field. The choices here change based on that field's answer."
                          label='Options depend on another field'
                        >
                          <InputSelect
                            placeholder='Select the field this depends on'
                            options={allQuestions
                              .filter((q) => q.id !== activeQuestion.id)
                              .map((q) => ({ id: q.id, name: q.label }))}
                            value={
                              allQuestions
                                .filter((q) => q.id !== activeQuestion.id)
                                .map((q) => ({ id: q.id, name: q.label }))
                                .find(
                                  (q) =>
                                    q.id ===
                                    activeQuestion.settings.specific
                                      .masterFormParentColumn,
                                ) || null
                            }
                            onChange={(val) => {
                              updateNested('specific', {
                                masterFormParentColumn: val?.id || '',
                              })
                            }}
                          />
                        </SettingRow>

                        <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                          <div>
                            <div className='text-xs font-medium text-gray-11'>
                              Display All Data When Parent Empty
                            </div>
                            <div className='text-11 text-gray-9'>
                              Show all options without filtering if parent field
                              is empty
                            </div>
                          </div>
                          <InputSwitch
                            checked={
                              activeQuestion.settings.specific.showAllData ||
                              false
                            }
                            onChange={(checked) =>
                              updateNested('specific', {
                                showAllData: checked,
                              })
                            }
                          />
                        </div>
                      </div>
                    }

                    <div className='space-y-3 border-t border-gray-2 pt-3'>
                      <SettingRow
                        help='Pick which item from the list starts selected.'
                        label='Starting value from the list'
                      >
                        <InputSelect
                          placeholder='Select dynamic default'
                          options={[
                            { id: 'NONE', name: 'None' },
                            {
                              id: 'USER_EMAIL',
                              name: "Logged in user's email",
                            },
                            {
                              id: 'USER_NAME',
                              name: "Logged in user's full name",
                            },
                            {
                              id: 'LOGIN_NAME',
                              name: 'Login Username',
                            },
                          ]}
                          value={
                            [
                              { id: 'NONE', name: 'None' },
                              {
                                id: 'USER_EMAIL',
                                name: "Logged in user's email",
                              },
                              {
                                id: 'USER_NAME',
                                name: "Logged in user's full name",
                              },
                              {
                                id: 'LOGIN_NAME',
                                name: 'Login Username',
                              },
                            ].find(
                              (o) =>
                                o.id ===
                                (activeQuestion.settings.specific
                                  .defaultValueInSelectField || 'NONE'),
                            ) || { id: 'NONE', name: 'None' }
                          }
                          onChange={(val) =>
                            updateNested('specific', {
                              defaultValueInSelectField: val?.id || 'NONE',
                            })
                          }
                        />
                      </SettingRow>

                      <SettingRow label='Login Type'>
                        <InputSelect
                          placeholder='Select Login Type'
                          options={[
                            { id: 'EZOFIS_LOGIN', name: 'EZOFIS Login' },
                            { id: 'GOOGLE_LOGIN', name: 'Google Login' },
                            {
                              id: 'MICROSOFT_LOGIN',
                              name: 'Microsoft Login',
                            },
                          ]}
                          value={
                            [
                              { id: 'EZOFIS_LOGIN', name: 'EZOFIS Login' },
                              { id: 'GOOGLE_LOGIN', name: 'Google Login' },
                              {
                                id: 'MICROSOFT_LOGIN',
                                name: 'Microsoft Login',
                              },
                            ].find(
                              (o) =>
                                o.id ===
                                (activeQuestion.settings.specific.loginType ||
                                  'EZOFIS_LOGIN'),
                            ) || { id: 'EZOFIS_LOGIN', name: 'EZOFIS Login' }
                          }
                          onChange={(val) =>
                            updateNested('specific', {
                              loginType: val?.id || 'EZOFIS_LOGIN',
                            })
                          }
                        />
                      </SettingRow>

                      <SettingRow label='Additional Login Types'>
                        <InputSelectMultiple
                          placeholder='Select additional login types'
                          options={[
                            { id: 'GOOGLE_LOGIN', name: 'Google Login' },
                            {
                              id: 'MICROSOFT_LOGIN',
                              name: 'Microsoft Login',
                            },
                            { id: 'EZOFIS_LOGIN', name: 'EZOFIS Login' },
                          ]}
                          value={[
                            { id: 'GOOGLE_LOGIN', name: 'Google Login' },
                            {
                              id: 'MICROSOFT_LOGIN',
                              name: 'Microsoft Login',
                            },
                            { id: 'EZOFIS_LOGIN', name: 'EZOFIS Login' },
                          ].filter((o) =>
                            (
                              activeQuestion.settings.specific
                                .additionalLoginTypes || []
                            ).includes(o.id),
                          )}
                          onChange={(vals) =>
                            updateNested('specific', {
                              additionalLoginTypes: vals.map((v) =>
                                String(v.id),
                              ),
                            })
                          }
                        />
                      </SettingRow>

                      <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                        <div>
                          <div className='text-xs font-medium text-gray-11'>
                            Has Same Form
                          </div>
                          <div className='text-11 text-gray-9'>
                            Evaluate against the same form instance
                          </div>
                        </div>
                        <InputSwitch
                          checked={
                            activeQuestion.settings.specific.hasSameForm ===
                              'YES' ||
                            activeQuestion.settings.specific.hasSameForm ===
                              true
                          }
                          onChange={(checked) =>
                            updateNested('specific', {
                              hasSameForm: checked ? 'YES' : 'NO',
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}

                {activeQuestion.settings.specific.optionsType ===
                  'REPOSITORY' && (
                  <div className='space-y-3 rounded-lg border border-gray-2 bg-surface p-3.5'>
                    <label className={settingHeadingClass}>
                      Repository Source Builder
                    </label>
                    <div className='space-y-3'>
                      <SettingRow
                        help='The repository (folder) the choices are read from.'
                        label='Repository'
                      >
                        <InputSelect
                          placeholder='Select Repository'
                          options={repositories.map((r: any) => ({
                            id: r.id,
                            name: r.name || r.title || r.id,
                          }))}
                          value={
                            repositories
                              .map((r: any) => ({
                                id: r.id,
                                name: r.name || r.title || r.id,
                              }))
                              .find(
                                (r: any) =>
                                  r.id ===
                                  activeQuestion.settings.specific.repositoryId,
                              ) || null
                          }
                          onChange={(val) => {
                            updateNested('specific', {
                              repositoryField: '',
                              repositoryId: val?.id || '',
                            })
                          }}
                        />
                      </SettingRow>
                      <SettingRow
                        help='The repository column shown as the choices.'
                        label='Column to show'
                      >
                        <InputSelect
                          placeholder='Select a column'
                          options={repositoryFields.map((f: any) => ({
                            id: f.sqlColumnName || f.name,
                            name: f.name || f.sqlColumnName,
                          }))}
                          value={
                            repositoryFields
                              .map((f: any) => ({
                                id: f.sqlColumnName || f.name,
                                name: f.name || f.sqlColumnName,
                              }))
                              .find(
                                (f: any) =>
                                  f.id ===
                                  activeQuestion.settings.specific
                                    .repositoryField,
                              ) || null
                          }
                          onChange={(val) => {
                            updateNested('specific', {
                              repositoryField: val?.id || '',
                            })
                          }}
                        />
                      </SettingRow>
                      <SettingRow
                        help="Choose a field. The choices here change based on that field's answer."
                        label='Options depend on another field'
                      >
                        <InputSelect
                          placeholder='Select the field this depends on'
                          options={allQuestions
                            .filter((q) => q.id !== activeQuestion.id)
                            .map((q) => ({ id: q.id, name: q.label }))}
                          value={
                            allQuestions
                              .filter((q) => q.id !== activeQuestion.id)
                              .map((q) => ({ id: q.id, name: q.label }))
                              .find(
                                (q) =>
                                  q.id ===
                                  activeQuestion.settings.specific
                                    .repositoryFieldParent,
                              ) || null
                          }
                          onChange={(val) => {
                            updateNested('specific', {
                              repositoryFieldParent: val?.id || '',
                            })
                          }}
                        />
                      </SettingRow>
                    </div>
                  </div>
                )}

                {activeQuestion.settings.specific.optionsType ===
                  'PREDEFINED' && (
                  <div className='space-y-3.5 rounded-lg border border-gray-2 bg-surface p-3.5'>
                    <label className={settingHeadingClass}>
                      Predefined Entity Configuration
                    </label>

                    <SettingRow
                      help='Choose the kind of items that fill the list: users, workspaces, folders or workflows.'
                      label='What should the list show?'
                    >
                      <InputSelect
                        placeholder='Select a built-in list'
                        options={[
                          { id: 'USER', name: 'User Directory' },
                          // V6 has no workspaces: only kept for forms that already use it.
                          ...(activeQuestion.settings.specific
                            .predefinedType === 'WORKSPACE'
                            ? [{ id: 'WORKSPACE', name: 'Workspaces' }]
                            : []),
                          { id: 'FOLDER', name: 'Folders / Repositories' },
                          { id: 'WORKFLOW', name: 'Workflows' },
                        ]}
                        value={
                          [
                            { id: 'USER', name: 'User Directory' },
                            { id: 'WORKSPACE', name: 'Workspaces' },
                            { id: 'FOLDER', name: 'Folders / Repositories' },
                            { id: 'WORKFLOW', name: 'Workflows' },
                          ].find(
                            (o) =>
                              o.id ===
                              activeQuestion.settings.specific.predefinedType,
                          ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            predefinedType: val?.id || 'USER',
                          })
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      help='Pick the detail shown in the list, for example email address or username.'
                      label='What to show for each item'
                    >
                      <InputSelect
                        placeholder='Select Display Attribute'
                        options={
                          activeQuestion.settings.specific.predefinedType ===
                            'USER' ||
                          !activeQuestion.settings.specific.predefinedType
                            ? [
                                { id: 'email', name: 'Email Address' },
                                { id: 'username', name: 'Username' },
                                { id: 'firstName', name: 'First Name' },
                                { id: 'department', name: 'Department' },
                                { id: 'jobTitle', name: 'Job Title' },
                                { id: 'phoneNumber', name: 'Phone Number' },
                              ]
                            : [
                                { id: 'name', name: 'Name / Title' },
                                { id: 'id', name: 'ID / Code' },
                              ]
                        }
                        value={
                          [
                            { id: 'email', name: 'Email Address' },
                            { id: 'username', name: 'Username' },
                            { id: 'firstName', name: 'First Name' },
                            { id: 'department', name: 'Department' },
                            { id: 'jobTitle', name: 'Job Title' },
                            { id: 'phoneNumber', name: 'Phone Number' },
                            { id: 'name', name: 'Name / Title' },
                            { id: 'id', name: 'ID / Code' },
                          ].find(
                            (o) =>
                              o.id ===
                              activeQuestion.settings.specific.predefinedColumn,
                          ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            predefinedColumn: val?.id || '',
                          })
                        }
                      />
                    </SettingRow>

                    {(activeQuestion.settings.specific.predefinedType ===
                      'USER' ||
                      !activeQuestion.settings.specific.predefinedType) && (
                      <SettingRow
                        help='Pick groups to list only their members, shown under each group name. Picking a group name on the form selects all its members. Leave empty to include everyone.'
                        label='Only people in these groups'
                      >
                        <InputSelectMultiple
                          options={groupOptions}
                          placeholder='All users'
                          value={selectedGroups}
                          searchable
                          onChange={(vals: Option[]) =>
                            updateNested('specific', {
                              listUsersByGroup: vals.map((v) => String(v.id)),
                            })
                          }
                        />
                      </SettingRow>
                    )}

                    <SettingRow
                      help="Choose a field. The choices here change based on that field's answer."
                      label='Options depend on another field'
                    >
                      <InputSelect
                        placeholder='Select the field this depends on'
                        options={allQuestions
                          .filter((q) => q.id !== activeQuestion.id)
                          .map((q) => ({ id: q.id, name: q.label }))}
                        value={
                          allQuestions
                            .filter((q) => q.id !== activeQuestion.id)
                            .map((q) => ({ id: q.id, name: q.label }))
                            .find(
                              (q) =>
                                q.id ===
                                activeQuestion.settings.specific
                                  .predefinedParentColumn,
                            ) || null
                        }
                        onChange={(val) => {
                          updateNested('specific', {
                            predefinedParentColumn: val?.id || '',
                          })
                        }}
                      />
                    </SettingRow>

                    <SettingRow
                      help='Choose how this starts: empty, a fixed value, today, or copied from another field.'
                      label='Start with'
                    >
                      <InputSelect
                        placeholder='Select dynamic default'
                        options={[
                          { id: 'NONE', name: 'None' },
                          {
                            id: 'USER_EMAIL',
                            name: "Logged in user's email",
                          },
                          {
                            id: 'USER_NAME',
                            name: "Logged in user's full name",
                          },
                          { id: 'LOGIN_NAME', name: 'Login Username' },
                        ]}
                        value={
                          [
                            { id: 'NONE', name: 'None' },
                            {
                              id: 'USER_EMAIL',
                              name: "Logged in user's email",
                            },
                            {
                              id: 'USER_NAME',
                              name: "Logged in user's full name",
                            },
                            { id: 'LOGIN_NAME', name: 'Login Username' },
                          ].find(
                            (o) =>
                              o.id ===
                              (activeQuestion.settings.specific
                                .defaultValueInSelectField || 'NONE'),
                          ) || { id: 'NONE', name: 'None' }
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            defaultValueInSelectField: val?.id || 'NONE',
                          })
                        }
                      />
                    </SettingRow>
                  </div>
                )}

                {activeQuestion.settings.specific.optionsType ===
                  'EXISTING' && (
                  <div className='space-y-3.5 rounded-lg border border-gray-2 bg-surface p-3.5'>
                    <label className={settingHeadingClass}>
                      Unique Column Values
                    </label>
                    <SettingRow label='Form Field Column'>
                      <InputSelect
                        placeholder='Select Field'
                        options={allQuestions
                          .filter((q) => q.id !== activeQuestion.id)
                          .map((q) => ({ id: q.id, name: q.label }))}
                        value={
                          allQuestions
                            .filter((q) => q.id !== activeQuestion.id)
                            .map((q) => ({ id: q.id, name: q.label }))
                            .find(
                              (q) =>
                                q.id ===
                                activeQuestion.settings.specific
                                  .existingFieldId,
                            ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            existingFieldId: val?.id || '',
                          })
                        }
                      />
                      <div className='mt-1 text-11 text-gray-9'>
                        Options will be dynamically collected from unique values
                        of submitted entries for this field.
                      </div>
                    </SettingRow>
                  </div>
                )}

                {activeQuestion.settings.specific.optionsType ===
                  'ASSIGN_PARENT_FIELD' && (
                  <div className='space-y-3 rounded-lg border border-gray-2 bg-surface p-3.5'>
                    <label className={settingHeadingClass}>
                      Assign Control Field
                    </label>
                    <SettingRow label='Target Control Field'>
                      <InputSelect
                        placeholder='Select a field'
                        options={allQuestions
                          .filter((q) => q.id !== activeQuestion.id)
                          .map((q) => ({ id: q.id, name: q.label }))}
                        value={
                          allQuestions
                            .filter((q) => q.id !== activeQuestion.id)
                            .map((q) => ({ id: q.id, name: q.label }))
                            .find(
                              (q) =>
                                q.id ===
                                activeQuestion.settings.specific.parentFieldId,
                            ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            parentFieldId: val?.id || '',
                          })
                        }
                      />
                      <div className='mt-1 text-11 text-gray-9'>
                        Options will dynamically match the selected control
                        field's choices.
                      </div>
                    </SettingRow>
                  </div>
                )}

                {activeQuestion.settings.specific.optionsType ===
                  'USER_LIST' && (
                  <div className='border-line-strong rounded-lg border bg-gray-2 p-3 text-13 text-gray-11'>
                    Options will be dynamically populated with system user
                    emails.
                  </div>
                )}

                {(activeQuestion.settings.specific.optionsType === 'CUSTOM' ||
                  !activeQuestion.settings.specific.optionsType) && (
                  <div className='space-y-3'>
                    <div className='flex items-center justify-between'>
                      <label className={settingLabelClass}>
                        Type the choices
                      </label>
                      <SegmentedControl
                        data={separatorOptions}
                        size='xs'
                        value={
                          activeQuestion.settings.specific
                            .separateOptionsUsing || 'NEWLINE'
                        }
                        onChange={(v) =>
                          updateNested('specific', {
                            separateOptionsUsing: v,
                          })
                        }
                      />
                    </div>
                    <textarea
                      className='min-h-[100px] w-full resize-none rounded-md border border-gray-3 bg-surface px-3 py-2 text-13 font-medium text-gray-12 transition-all outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
                      placeholder={
                        activeQuestion.settings.specific
                          .separateOptionsUsing === 'COMMA'
                          ? 'Option 1, Option 2, Option 3...'
                          : 'Option 1\nOption 2\nOption 3...'
                      }
                      value={
                        activeQuestion.settings.specific.customOptions || ''
                      }
                      onChange={(e) =>
                        updateNested('specific', {
                          customOptions: e.target.value,
                        })
                      }
                    />
                    {fieldTab !== null && (
                      <div className='text-11 text-gray-9'>
                        {typedChoiceCount === 1
                          ? '1 choice'
                          : `${typedChoiceCount} choices`}
                      </div>
                    )}

                    {/* Custom Default Value Picker */}
                    <SettingRow
                      help='What this field shows when the form first opens.'
                      label='Starting value'
                    >
                      <InputSelect
                        placeholder='Select default value (Optional)'
                        options={[
                          { id: '', name: 'None' },
                          ...(activeQuestion.settings.specific.customOptions
                            ? (activeQuestion.settings.specific
                                .separateOptionsUsing === 'COMMA'
                                ? activeQuestion.settings.specific.customOptions.split(
                                    ',',
                                  )
                                : activeQuestion.settings.specific.customOptions.split(
                                    '\n',
                                  )
                              )
                                .map((opt) => opt.trim())
                                .filter(Boolean)
                                .map((opt) => ({ id: opt, name: opt }))
                            : []),
                        ]}
                        value={
                          activeQuestion.settings.specific.customDefaultValue
                            ? {
                                id: activeQuestion.settings.specific
                                  .customDefaultValue,
                                name: activeQuestion.settings.specific
                                  .customDefaultValue,
                              }
                            : { id: '', name: 'None' }
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            customDefaultValue: val?.id || '',
                          })
                        }
                      />
                    </SettingRow>

                    {isChoice && (
                      <ChoiceCardSettings
                        details={activeQuestion.settings.specific.optionDetails}
                        key={activeQuestion.id}
                        choices={[
                          ...new Set(
                            getFieldOptions(activeQuestion).map((o) => o.name),
                          ),
                        ]}
                        onChange={(optionDetails) =>
                          updateNested('specific', { optionDetails })
                        }
                      />
                    )}
                  </div>
                )}

                {/* Allow to Add New Options (Available for all option sources) */}
                <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                  <div>
                    <div className='text-xs font-medium text-gray-11'>
                      Allow to Add New Options
                    </div>
                    <div className='text-11 text-gray-9'>
                      Users can type and add custom new values dynamically
                    </div>
                  </div>
                  <InputSwitch
                    checked={
                      activeQuestion.settings.specific.allowToAddNewOptions ||
                      false
                    }
                    onChange={(checked) =>
                      updateNested('specific', {
                        allowToAddNewOptions: checked,
                      })
                    }
                  />
                </div>

                <button
                  className='flex w-full items-center justify-between rounded-lg py-1 text-left transition-colors outline-none hover:text-accent-primary focus-visible:ring-2 focus-visible:ring-primary-6'
                  type='button'
                  onClick={() => setShowSelectAdvanced(!showSelectAdvanced)}
                >
                  <span className='text-13 font-medium text-gray-11'>
                    Advanced options
                  </span>
                  <Icon
                    height={14}
                    name='lucide:chevron-down'
                    width={14}
                    className={cn(
                      'text-gray-9 transition-transform duration-200',
                      showSelectAdvanced && 'rotate-180',
                    )}
                  />
                </button>

                {showSelectAdvanced && (
                  <>
                    {isMulti && (
                      <div className='space-y-4 rounded-xl border border-gray-3 bg-surface p-3'>
                        <div className='flex items-center justify-between gap-3'>
                          <div>
                            <div className='text-xs font-bold text-gray-10'>
                              Bulk Actions
                            </div>
                            <div className='text-11 text-gray-9'>
                              Select All / Unselect All
                            </div>
                          </div>
                          <InputSwitch
                            checked={
                              activeQuestion.settings.specific
                                .bulkActionsEnabled || false
                            }
                            onChange={(checked) =>
                              updateNested('specific', {
                                bulkActionsEnabled: checked,
                              })
                            }
                          />
                        </div>

                        {['MULTI_SELECT', 'MULTIPLE_CHOICE'].includes(
                          activeQuestion.type,
                        ) &&
                          (activeQuestion.settings.specific.optionsType ===
                            'CUSTOM' ||
                            !activeQuestion.settings.specific.optionsType) && (
                            <>
                              <Divider className='border-dashed border-gray-3' />

                              <div className='space-y-3'>
                                <SettingSwitchRow
                                  help='Users can type in new options'
                                  title='Allow Custom Entries'
                                  checked={
                                    activeQuestion.settings.specific
                                      .allowCustomEntries || false
                                  }
                                  onChange={(checked) =>
                                    updateNested('specific', {
                                      allowCustomEntries: checked,
                                    })
                                  }
                                />

                                {activeQuestion.settings.specific
                                  .allowCustomEntries && (
                                  <SettingRow
                                    className='animate-in fade-in slide-in-from-top-1 duration-200'
                                    help='The format rule for values people add themselves.'
                                    label='Format for typed-in choices'
                                  >
                                    <InputSelect
                                      options={validationOptions}
                                      placeholder='Format for custom entry'
                                      value={
                                        validationOptions.find(
                                          (o) =>
                                            o.id ===
                                            activeQuestion.settings.validation
                                              .contentRule,
                                        ) || validationOptions[0]
                                      }
                                      onChange={(val) =>
                                        val &&
                                        updateNested('validation', {
                                          contentRule: val.id,
                                        })
                                      }
                                    />
                                  </SettingRow>
                                )}
                              </div>
                            </>
                          )}
                      </div>
                    )}

                    {isChoice && (
                      <div className='space-y-4 rounded-xl border border-gray-3 bg-surface p-3'>
                        <div className='flex items-center justify-between gap-3'>
                          <div>
                            <div className='text-xs font-bold text-gray-13'>
                              Show Options Wrapper
                            </div>
                            <div className='text-11 text-gray-9'>
                              Add border and padding to group
                            </div>
                          </div>
                          <InputSwitch
                            checked={
                              activeQuestion.settings.specific
                                .showOptionsWrapper || false
                            }
                            onChange={(checked) =>
                              updateNested('specific', {
                                showOptionsWrapper: checked,
                              })
                            }
                          />
                        </div>

                        {activeQuestion.type === 'SINGLE_CHOICE' && (
                          <>
                            <Divider className='border-dashed border-gray-3' />
                            <div className='flex items-center justify-between gap-3'>
                              <div>
                                <div className='text-xs font-bold text-gray-13'>
                                  QR Code Value Scan
                                </div>
                                <div className='text-11 text-gray-9'>
                                  Display barcode/QR scan button beside label
                                </div>
                              </div>
                              <InputSwitch
                                checked={
                                  activeQuestion.settings.specific
                                    .qrCodeEnabled || false
                                }
                                onChange={(checked) =>
                                  updateNested('specific', {
                                    qrCodeEnabled: checked,
                                  })
                                }
                              />
                            </div>
                          </>
                        )}

                        <Divider className='border-dashed border-gray-3' />

                        <SettingRow label='Choices layout'>
                          <InputSelect
                            options={optionsPerLineOptions}
                            placeholder='Items per row'
                            value={
                              optionsPerLineOptions.find(
                                (o) =>
                                  Number(o.id) ===
                                  (activeQuestion.settings.specific
                                    .optionsPerLine ?? 3),
                              ) || optionsPerLineOptions[3]
                            }
                            onChange={(val) =>
                              val &&
                              updateNested('specific', {
                                optionsPerLine: Number(val.id),
                              })
                            }
                          />
                          <div className='text-11 text-gray-9'>
                            Control layout grid (0 = Auto Flex, 1 = Vertical
                            List).
                          </div>
                        </SettingRow>
                      </div>
                    )}

                    <Divider className='border-dashed border-gray-3' />

                    <SettingRow
                      help="Choose a field. The choices here change based on that field's answer."
                      label='Options depend on another field'
                    >
                      {(() => {
                        const cascadeOptions = [
                          { id: 'none', name: 'No Filter' },
                          ...panels
                            .flatMap((p: any) => p.fields)
                            .filter(
                              (f: any) =>
                                f.id !== activeQuestion.id &&
                                ['SINGLE_SELECT', 'SINGLE_CHOICE'].includes(
                                  f.type,
                                ),
                            )
                            .map((f: any) => ({
                              id: f.id,
                              name: f.label || 'Untitled Field',
                            })),
                          ...panels
                            .flatMap((p: any) => p.fields)
                            .filter((f: any) =>
                              ['TABLE', 'DYNAMIC_TABLE'].includes(f.type),
                            )
                            .flatMap((t: any) =>
                              (t.settings?.specific?.tableColumns || [])
                                .filter((c: any) =>
                                  ['SINGLE_SELECT', 'SINGLE_CHOICE'].includes(
                                    c.type,
                                  ),
                                )
                                .map((c: any) => ({
                                  id: c.id,
                                  name: `${t.label || 'Table'} › ${c.name || 'Column'}`,
                                })),
                            ),
                        ]
                        const savedParentId =
                          activeQuestion.settings.specific
                            .masterFormParentColumn ||
                          activeQuestion.settings.specific.parentFieldId
                        return (
                          <InputSelect
                            options={cascadeOptions}
                            placeholder='Filter by another field'
                            value={
                              cascadeOptions.find(
                                (o) => o.id === savedParentId,
                              ) || null
                            }
                            onChange={(val) => {
                              if (!val) return
                              const parentId = val.id === 'none' ? '' : val.id
                              // masterFormParentColumn is what the runtime
                              // option fetchers read to cascade-filter.
                              updateNested('specific', {
                                masterFormParentColumn: parentId,
                                parentFieldId: parentId,
                              })
                            }}
                          />
                        )
                      })()}
                      <div className='mt-1 text-11 text-gray-9'>
                        Options will change based on parent selection.
                      </div>
                    </SettingRow>

                    {isMulti && (
                      <MasterPreselectSettings
                        activeQuestion={activeQuestion}
                        allQuestions={allQuestions}
                        onUpdate={(updates) =>
                          updateNested('specific', updates)
                        }
                      />
                    )}

                    <SettingRow
                      help='Pick which choice is selected when the form first opens, or none.'
                      label='Choice that starts selected'
                    >
                      <InputSelect
                        options={selectDefaultValueOptions}
                        placeholder='Initial value mode'
                        value={
                          selectDefaultValueOptions.find(
                            (o) =>
                              o.id ===
                              activeQuestion.settings.specific.defaultValueType,
                          ) || selectDefaultValueOptions[2]
                        }
                        onChange={(val) => {
                          if (!val) return
                          updateNested('specific', {
                            // The automatic fill lives in defaultValueInSelectField: pick one when
                            // switching it on, and drop it when switching it off.
                            defaultValueInSelectField:
                              val.id === 'DYNAMIC'
                                ? [
                                    'USER_EMAIL',
                                    'USER_NAME',
                                    'LOGIN_NAME',
                                  ].includes(
                                    String(
                                      activeQuestion.settings.specific
                                        .defaultValueInSelectField,
                                    ),
                                  )
                                  ? activeQuestion.settings.specific
                                      .defaultValueInSelectField
                                  : 'USER_EMAIL'
                                : 'NONE',
                            defaultValueType: val.id,
                          })
                        }}
                      />
                    </SettingRow>

                    {activeQuestion.settings.specific.defaultValueType ===
                      'DYNAMIC' && (
                      <SettingRow
                        help='What the field is filled with when the form opens.'
                        label='Fill with'
                      >
                        <InputSelect
                          placeholder='Select what to fill in'
                          options={
                            activeQuestion.settings.specific.optionsType ===
                            'USER_LIST'
                              ? autoFillOptions.slice(0, 1)
                              : autoFillOptions
                          }
                          value={
                            autoFillOptions.find(
                              (o) =>
                                o.id ===
                                activeQuestion.settings.specific
                                  .defaultValueInSelectField,
                            ) || autoFillOptions[0]
                          }
                          onChange={(val) =>
                            val &&
                            updateNested('specific', {
                              defaultValueInSelectField: val.id,
                            })
                          }
                        />
                      </SettingRow>
                    )}

                    {activeQuestion.settings.specific.defaultValueType ===
                      'STATIC' && (
                      <div className='animate-in fade-in slide-in-from-top-1 space-y-3 duration-200'>
                        {isCurrency ? (
                          <div className='grid grid-cols-2 gap-2'>
                            <InputText
                              description='The currency shown first.'
                              label='Starting currency'
                              placeholder='USD'
                              value={
                                (
                                  activeQuestion.settings.specific
                                    .defaultValue as any
                                )?.currency || ''
                              }
                              onChange={(val: string) =>
                                updateNested('specific', {
                                  defaultValue: {
                                    ...((activeQuestion.settings.specific
                                      .defaultValue as any) || {}),
                                    currency: val.toUpperCase(),
                                  },
                                })
                              }
                            />
                            <SettingRow
                              help='The amount this field starts with.'
                              label='Starting amount'
                            >
                              <NumberInput
                                placeholder='0.00'
                                value={
                                  (
                                    activeQuestion.settings.specific
                                      .defaultValue as any
                                  )?.amount || undefined
                                }
                                onChange={(val) =>
                                  updateNested('specific', {
                                    defaultValue: {
                                      ...((activeQuestion.settings.specific
                                        .defaultValue as any) || {}),
                                      amount: val,
                                    },
                                  })
                                }
                              />
                            </SettingRow>
                          </div>
                        ) : (
                          <InputText
                            value={localDefaultValue}
                            label={
                              isMulti
                                ? 'Static Default Values (Comma separated)'
                                : 'Static Default Value'
                            }
                            placeholder={
                              isMulti ? 'Option A, Option B' : 'Option A'
                            }
                            onBlur={() =>
                              updateNested('specific', {
                                defaultValue: localDefaultValue,
                              })
                            }
                            onChange={(val: string) =>
                              setLocalDefaultValue(val)
                            }
                          />
                        )}
                      </div>
                    )}

                    {activeQuestion.type === 'SINGLE_SELECT' && (
                      <>
                        <Divider className='border-dashed border-gray-3' />

                        <div className='space-y-3'>
                          <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                            <div>
                              <div className='text-xs font-medium text-gray-11'>
                                Option Type: Year-Based
                              </div>
                              <div className='text-11 text-gray-9'>
                                Automatically generate years as options
                              </div>
                            </div>
                            <InputSwitch
                              checked={Boolean(
                                activeQuestion.settings.specific.hasYearType ||
                                activeQuestion.settings.specific.yearType,
                              )}
                              onChange={(checked) =>
                                updateNested('specific', {
                                  hasYearType: checked,
                                  yearType: checked
                                    ? activeQuestion.settings.specific
                                        .yearType || 'CALENDER_YEAR'
                                    : '',
                                })
                              }
                            />
                          </div>

                          {(activeQuestion.settings.specific.hasYearType ||
                            activeQuestion.settings.specific.yearType) && (
                            <div className='animate-in fade-in slide-in-from-top-1 space-y-1.5 rounded-lg border border-gray-2 bg-surface p-3 duration-200'>
                              <label className={settingLabelClass}>
                                Year type
                              </label>
                              <InputSelect
                                placeholder='Select Year Type'
                                options={[
                                  {
                                    id: 'CALENDER_YEAR',
                                    name: 'Calendar Year [Jan to Dec]',
                                  },
                                  {
                                    id: 'FINANCIAL_YEAR',
                                    name: 'Financial Year [Apr to Mar]',
                                  },
                                ]}
                                value={
                                  [
                                    {
                                      id: 'CALENDER_YEAR',
                                      name: 'Calendar Year [Jan to Dec]',
                                    },
                                    {
                                      id: 'FINANCIAL_YEAR',
                                      name: 'Financial Year [Apr to Mar]',
                                    },
                                  ].find(
                                    (o) =>
                                      o.id ===
                                      (activeQuestion.settings.specific
                                        .yearType || 'CALENDER_YEAR'),
                                  ) || null
                                }
                                onChange={(val) =>
                                  updateNested('specific', {
                                    hasYearType: true,
                                    yearType: val?.id || 'CALENDER_YEAR',
                                  })
                                }
                              />
                            </div>
                          )}

                          <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                            <div>
                              <div className='text-xs font-medium text-gray-11'>
                                Read Values From QR
                              </div>
                              <div className='text-11 text-gray-9'>
                                Allow populating selection by scanning QR /
                                Barcode
                              </div>
                            </div>
                            <InputSwitch
                              checked={Boolean(
                                activeQuestion.settings.specific.qrValue ??
                                activeQuestion.settings.specific.qrCodeEnabled,
                              )}
                              onChange={(checked) =>
                                updateNested('specific', {
                                  qrCodeEnabled: checked,
                                  qrValue: checked,
                                })
                              }
                            />
                          </div>
                        </div>
                        {(activeQuestion.settings.specific.qrValue ||
                          activeQuestion.settings.specific.qrCodeEnabled) &&
                          renderQrScanFormatConfig()}
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {isNumber && (
              <div className='space-y-4'>
                <div className='space-y-3 rounded-xl border border-gray-3 bg-surface p-3'>
                  <div className='flex items-center justify-between gap-3'>
                    <div>
                      <div className='text-xs font-bold text-gray-13'>
                        Enforce Integer
                      </div>
                      <div className='text-11 text-gray-9'>
                        Discard decimals
                      </div>
                    </div>
                    <InputSwitch
                      checked={
                        activeQuestion.settings.specific.isInteger ||
                        (isCounter ? true : false)
                      }
                      onChange={(checked) =>
                        updateNested('specific', { isInteger: checked })
                      }
                    />
                  </div>

                  {isCounter && (
                    <>
                      <Divider className='border-dashed border-gray-3' />
                      <div className='flex items-center justify-between gap-3'>
                        <div>
                          <div className='text-xs font-bold text-gray-13'>
                            Prevent Negative
                          </div>
                          <div className='text-11 text-gray-9'>
                            Safety check for 0
                          </div>
                        </div>
                        <InputSwitch
                          checked={
                            activeQuestion.settings.specific.preventNegative ||
                            true
                          }
                          onChange={(checked) =>
                            updateNested('specific', {
                              preventNegative: checked,
                            })
                          }
                        />
                      </div>
                    </>
                  )}
                </div>

                {fieldTab === null &&
                  activeQuestion.type === 'NUMBER' &&
                  renderFillSourceSelector([
                    'NUMBER',
                    'COUNTER',
                    'CALCULATED',
                    'CURRENCY_AMOUNT',
                  ])}

                {fieldTab === null && isFillCustom && (
                  <div className='space-y-3 rounded-lg border border-gray-2 bg-surface p-3'>
                    <div className='flex items-center justify-between gap-3'>
                      <div className='text-xs font-bold text-gray-12'>
                        Auto-Generate Number
                      </div>
                      <InputSwitch
                        checked={
                          activeQuestion.settings.specific.autoGenerateValue
                            ?.enabled || false
                        }
                        onChange={(checked) =>
                          updateNested('specific', {
                            autoGenerateValue: {
                              ...(activeQuestion.settings.specific
                                .autoGenerateValue || {
                                prefix: '',
                                suffix: '',
                              }),
                              enabled: checked,
                            },
                          })
                        }
                      />
                    </div>
                    {activeQuestion.settings.specific.autoGenerateValue?.enabled
                      ? renderNumberAutoFields()
                      : renderNumberStartValue()}
                  </div>
                )}

                <div className='grid grid-cols-2 gap-3'>
                  <InputText
                    label='Prefix Label'
                    placeholder='e.g. $'
                    value={activeQuestion.settings.specific.prefixLabel || ''}
                    onChange={(val: string) =>
                      updateNested('specific', { prefixLabel: val })
                    }
                  />
                  <InputText
                    label='Suffix Label'
                    placeholder='e.g. kg'
                    value={activeQuestion.settings.specific.suffixLabel || ''}
                    onChange={(val: string) =>
                      updateNested('specific', { suffixLabel: val })
                    }
                  />
                </div>

                {fieldTab === null &&
                  activeQuestion.type === 'NUMBER' &&
                  renderQrToggle()}
              </div>
            )}

            {(isDate || isDateTime) && (
              <div className='space-y-4'>
                {fieldTab === null &&
                  renderFillSourceSelector(['DATE', 'DATE_TIME'])}

                {fieldTab === null && isFillCustom && (
                  <>
                    <SettingRow
                      help='Choose how the starting value is set: empty, a fixed value, today, or copied from another field.'
                      label='Start with'
                    >
                      <InputSelect
                        options={dateDefaultOptions}
                        placeholder='Select mode'
                        value={
                          dateDefaultOptions.find(
                            (o) =>
                              o.id ===
                              activeQuestion.settings.specific
                                .dateDefaultValueType,
                          ) || dateDefaultOptions[0]
                        }
                        onChange={(val) =>
                          val &&
                          updateNested('specific', {
                            dateDefaultValueType: val.id,
                          })
                        }
                      />
                    </SettingRow>

                    {activeQuestion.settings.specific.dateDefaultValueType ===
                      'SHIFT_DATE' && renderDateShift()}

                    {activeQuestion.settings.specific.dateDefaultValueType ===
                      'CUSTOM' && renderDateFixed()}

                    {activeQuestion.settings.specific.dateDefaultValueType ===
                      'PARENT_FIELD' && renderDateParent()}
                  </>
                )}

                {fieldTab === null && renderQrToggle()}
              </div>
            )}

            {isTime && (
              <div className='space-y-4'>
                {fieldTab === null && renderFillSourceSelector(['TIME'])}

                {fieldTab === null && isFillCustom && (
                  <>
                    <SettingRow
                      help='Choose how the starting value is set: empty, a fixed value, today, or copied from another field.'
                      label='Start with'
                    >
                      <InputSelect
                        options={timeDefaultOptions}
                        placeholder='Select mode'
                        value={
                          timeDefaultOptions.find(
                            (o) =>
                              o.id ===
                              activeQuestion.settings.specific
                                .timeDefaultValueType,
                          ) || timeDefaultOptions[0]
                        }
                        onChange={(val) =>
                          val &&
                          updateNested('specific', {
                            timeDefaultValueType: val.id,
                          })
                        }
                      />
                    </SettingRow>

                    {activeQuestion.settings.specific.timeDefaultValueType ===
                      'CUSTOM' && renderTimeFixed()}
                  </>
                )}
              </div>
            )}

            {isFileUpload && (
              <div className='space-y-4'>
                <SettingSwitchRow
                  checked={activeQuestion.settings.specific.allowMultipleFiles}
                  help='Let people attach several files here.'
                  title='Allow more than one file'
                  onChange={(v) =>
                    updateNested('specific', { allowMultipleFiles: v })
                  }
                />
                <SettingSwitchRow
                  help='Show a small preview of an uploaded image or the first page of a PDF, and a large one on hover.'
                  title='Show image and PDF thumbnails'
                  checked={Boolean(
                    activeQuestion.settings.specific.showImageThumbnails,
                  )}
                  onChange={(v) =>
                    updateNested('specific', { showImageThumbnails: v })
                  }
                />
                <SettingSwitchRow
                  title='Enable QR Upload'
                  checked={
                    activeQuestion.settings.specific.qrCodeEnabled !== false
                  }
                  onChange={(v) =>
                    updateNested('specific', { qrCodeEnabled: v })
                  }
                />
                <SettingSwitchRow
                  checked={activeQuestion.settings.specific.fileInStageOnly}
                  title='File in Stage Only'
                  onChange={(v) =>
                    updateNested('specific', { fileInStageOnly: v })
                  }
                />
              </div>
            )}

            {isTextBuilder && (
              <div className='space-y-4'>
                <SettingRow
                  help='The text this field starts with.'
                  label='Starting text'
                >
                  <InputRichText
                    minHeight={120}
                    value={activeQuestion.settings.specific.defaultValue || ''}
                    onChange={(html) =>
                      updateNested('specific', { defaultValue: html })
                    }
                  />
                </SettingRow>
              </div>
            )}

            {isTable &&
              (() => {
                const handleAddTableColumn = () => {
                  const newColNumber = tableColumns.length + 1
                  updateNested('specific', {
                    tableColumns: [
                      ...tableColumns,
                      {
                        id: generateId(),
                        name: `Column ${newColNumber}`,
                        size: 'MEDIUM',
                        type: 'SHORT_TEXT',
                        settings: { specific: {}, validation: {} },
                      },
                    ],
                  })
                }

                const handleDeleteTableColumn = (colId: string) => {
                  if (tableColumns.length <= 1) return
                  updateNested('specific', {
                    tableColumns: tableColumns.filter((c) => c.id !== colId),
                  })
                }

                const handleReorderTableColumns = (newOrderIds: string[]) => {
                  const reordered = newOrderIds
                    .map((id) => tableColumns.find((c) => c.id === id))
                    .filter(Boolean) as typeof tableColumns
                  updateNested('specific', { tableColumns: reordered })
                }

                return (
                  <div className='space-y-6'>
                    {/* Columns Builder */}
                    <div className='space-y-3'>
                      <div className='flex items-center justify-between'>
                        <label className={settingLabelClass}>Columns</label>
                        <button
                          className='flex cursor-pointer items-center gap-1 rounded border border-accent-soft/20 bg-accent-soft/10 px-2 py-0.5 text-[10px] font-bold text-accent-primary transition-colors hover:bg-accent-soft/20'
                          type='button'
                          onClick={handleAddTableColumn}
                        >
                          <Icon height={10} name='lucide:plus' width={10} />
                          Add Column
                        </button>
                      </div>

                      {tableColumns.length === 0 ? (
                        <div className='rounded-lg border border-dashed border-gray-2 p-4 text-center text-xs text-gray-8'>
                          No columns yet. Click "Add Column" to configure
                          columns.
                        </div>
                      ) : (
                        <SortableContainer
                          items={tableColumns.map((c) => c.id)}
                          onItemsChange={handleReorderTableColumns}
                        >
                          <div className='space-y-2'>
                            {tableColumns.map((col) => (
                              <SortableItem
                                className='items-stretch'
                                handlerPosition='before'
                                id={col.id}
                                key={col.id}
                              >
                                <div
                                  className={cn(
                                    'group/col flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg border bg-surface p-1.5 transition-colors',
                                    expandedColumnId === col.id
                                      ? 'border-primary-5 bg-primary-1/40'
                                      : 'border-gray-2 hover:border-gray-3',
                                  )}
                                >
                                  <div className='flex min-w-0 items-center gap-1.5'>
                                    <TableColumnNameInput
                                      name={col.name}
                                      onCommit={(name) =>
                                        handleUpdateTableColumn(col.id, {
                                          name,
                                        })
                                      }
                                    />
                                    <div className='flex shrink-0 items-center gap-0.5'>
                                      <IconButton
                                        icon='lucide:settings'
                                        size='xs'
                                        color={
                                          expandedColumnId === col.id
                                            ? 'primary'
                                            : 'gray'
                                        }
                                        variant={
                                          expandedColumnId === col.id
                                            ? 'subtle'
                                            : 'ghost'
                                        }
                                        onClick={() =>
                                          setExpandedColumnId(
                                            expandedColumnId === col.id
                                              ? null
                                              : col.id,
                                          )
                                        }
                                      />
                                      <IconButton
                                        color='red'
                                        disabled={tableColumns.length <= 1}
                                        icon='lucide:trash-2'
                                        size='xs'
                                        variant='ghost'
                                        onClick={() =>
                                          handleDeleteTableColumn(col.id)
                                        }
                                      />
                                    </div>
                                  </div>
                                  <div className='w-full'>
                                    <InputSelect
                                      options={TABLE_COLUMN_TYPE_OPTIONS}
                                      wrapOptions={false}
                                      value={
                                        TABLE_COLUMN_TYPE_OPTIONS.find(
                                          (o) =>
                                            o.id === (col.type || 'SHORT_TEXT'),
                                        ) || null
                                      }
                                      onChange={(opt) =>
                                        opt &&
                                        handleUpdateTableColumn(col.id, {
                                          type: opt.id as QuestionType,
                                        })
                                      }
                                    />
                                  </div>
                                </div>
                              </SortableItem>
                            ))}
                          </div>
                        </SortableContainer>
                      )}
                    </div>

                    <Divider className='border-dashed border-gray-3' />

                    <button
                      className='flex w-full items-center justify-between rounded-lg py-1 text-left transition-colors outline-none hover:text-accent-primary focus-visible:ring-2 focus-visible:ring-primary-6'
                      type='button'
                      onClick={() => setShowTableAdvanced(!showTableAdvanced)}
                    >
                      <span className='text-13 font-medium text-gray-11'>
                        Row & export options
                      </span>
                      <Icon
                        height={14}
                        name='lucide:chevron-down'
                        width={14}
                        className={cn(
                          'text-gray-9 transition-transform duration-200',
                          showTableAdvanced && 'rotate-180',
                        )}
                      />
                    </button>

                    {showTableAdvanced && (
                      <>
                        {/* Row Management */}
                        <div className='space-y-4'>
                          <SettingRow
                            help='Users add rows as needed, the table has a fixed number of rows, or the number comes from a Number field in this form.'
                            label='How rows are added'
                          >
                            <SegmentedControl
                              className='bg-surface'
                              size='xs'
                              fullWidth
                              data={[
                                { label: 'On Demand', value: 'ON_DEMAND' },
                                { label: 'Fixed Rows', value: 'FIXED' },
                                {
                                  label: 'From a field',
                                  value: 'FROM_FIELD',
                                },
                              ]}
                              value={
                                activeQuestion.settings.specific.rowsType ||
                                'ON_DEMAND'
                              }
                              onChange={(v) =>
                                updateNested('specific', {
                                  rowsType: v as
                                    'ON_DEMAND' | 'FIXED' | 'FROM_FIELD',
                                })
                              }
                            />
                          </SettingRow>

                          {activeQuestion.settings.specific.rowsType ===
                            'FROM_FIELD' &&
                            (() => {
                              // Section name added, so fields with the same
                              // label in different sections can be told apart
                              const numberFields = (panels ?? []).flatMap((p) =>
                                (p.fields ?? [])
                                  .filter(
                                    (q) =>
                                      q.id !== activeQuestion.id &&
                                      ['NUMBER', 'COUNTER'].includes(
                                        String(q.type),
                                      ),
                                  )
                                  .map((q) => ({
                                    id: String(q.id),
                                    name: p.settings?.title
                                      ? `${q.label || q.id} (${p.settings.title})`
                                      : String(q.label || q.id),
                                  })),
                              )
                              const sourceId =
                                activeQuestion.settings.specific
                                  .rowCountFieldId || ''
                              const prefixPlaceholder = (() => {
                                const first = String(
                                  tableColumns[0]?.name || '',
                                ).trim()
                                return first
                                  ? first.charAt(0).toUpperCase() +
                                      first.slice(1)
                                  : 'Row'
                              })()
                              return (
                                <>
                                  <InputSelect
                                    description='The table shows one row for each, e.g. 4 gives 4 rows.'
                                    label='Number of rows comes from'
                                    options={numberFields}
                                    placeholder={
                                      numberFields.length
                                        ? 'Select a number field'
                                        : 'Add a Number field to this form first'
                                    }
                                    value={
                                      numberFields.find(
                                        (o) => o.id === sourceId,
                                      ) || null
                                    }
                                    onChange={(v) =>
                                      updateNested('specific', {
                                        rowCountFieldId: v?.id || '',
                                      })
                                    }
                                  />
                                  <SettingRow
                                    help={`Each row is named this plus its number: ${prefixPlaceholder} 1, ${prefixPlaceholder} 2…`}
                                    label='Row name'
                                  >
                                    <InputText
                                      placeholder={prefixPlaceholder}
                                      value={
                                        activeQuestion.settings.specific
                                          .rowLabelPrefix || ''
                                      }
                                      onChange={(val: string) =>
                                        updateNested('specific', {
                                          rowLabelPrefix: val,
                                        })
                                      }
                                    />
                                  </SettingRow>
                                  <SettingSwitchRow
                                    help='People can fill one row for all, or untick it to fill each row.'
                                    title='Show "Same for all" option'
                                    checked={
                                      activeQuestion.settings.specific
                                        .allowSameForAllRows !== false
                                    }
                                    onChange={(v) =>
                                      updateNested('specific', {
                                        allowSameForAllRows: v,
                                      })
                                    }
                                  />
                                </>
                              )
                            })()}

                          {activeQuestion.settings.specific.rowsType ===
                            'FIXED' && (
                            <>
                              <SettingRow
                                help='How many rows the table always shows.'
                                label='Number of rows'
                              >
                                <NumberInput
                                  max={100}
                                  min={1}
                                  size='xs'
                                  value={
                                    activeQuestion.settings.specific
                                      .fixedRowCount || 5
                                  }
                                  onChange={(v) =>
                                    updateNested('specific', {
                                      fixedRowCount: v,
                                    })
                                  }
                                />
                              </SettingRow>

                              <div className='space-y-2 rounded-lg border border-dashed border-gray-3 p-2.5'>
                                <label className={settingLabelClass}>
                                  Row Labels (optional)
                                </label>
                                <div className='text-11 text-gray-9'>
                                  Pre-fill a static label for each frozen row
                                  (e.g. "Director Approval", "Finance Review")
                                  instead of just a row number.
                                </div>
                                {Array.from({
                                  length:
                                    activeQuestion.settings.specific
                                      .fixedRowCount || 5,
                                }).map((_, rowLabelIdx) => {
                                  const labels: any[] =
                                    activeQuestion.settings.specific
                                      .tableFixedRowLabels || []
                                  const currentEntry = labels[rowLabelIdx]
                                  const labelCol = tableColumns.find(
                                    (c) => c.type === 'LABEL',
                                  )
                                  const labelVal =
                                    typeof currentEntry === 'string'
                                      ? currentEntry
                                      : currentEntry &&
                                          typeof currentEntry === 'object'
                                        ? (labelCol
                                            ? currentEntry[labelCol.id]
                                            : currentEntry.label) || ''
                                        : ''

                                  return (
                                    <InputText
                                      key={rowLabelIdx}
                                      placeholder={`Row ${rowLabelIdx + 1}`}
                                      value={labelVal}
                                      onChange={(val: string) => {
                                        const next = [...labels]
                                        if (
                                          currentEntry &&
                                          typeof currentEntry === 'object' &&
                                          labelCol
                                        ) {
                                          next[rowLabelIdx] = {
                                            ...currentEntry,
                                            [labelCol.id]: val,
                                          }
                                        } else {
                                          next[rowLabelIdx] = val
                                        }
                                        updateNested('specific', {
                                          tableFixedRowLabels: next,
                                        })
                                      }}
                                    />
                                  )
                                })}
                              </div>
                            </>
                          )}

                          <InputSelect
                            description='Let users select no rows, one row, or many rows.'
                            label='Row selection'
                            options={[
                              { id: 'NONE', name: 'None' },
                              { id: 'SINGLE', name: 'Single Row' },
                              { id: 'MULTIPLE', name: 'Multiple Rows' },
                            ]}
                            value={{
                              id:
                                activeQuestion.settings.specific.rowSelection ||
                                'NONE',
                              name:
                                activeQuestion.settings.specific
                                  .rowSelection === 'MULTIPLE'
                                  ? 'Multiple Rows'
                                  : activeQuestion.settings.specific
                                        .rowSelection === 'SINGLE'
                                    ? 'Single Row'
                                    : 'None',
                            }}
                            onChange={(v) =>
                              v &&
                              updateNested('specific', { rowSelection: v.id })
                            }
                          />

                          <SettingRow label='Table layout'>
                            <SegmentedControl
                              className='bg-surface'
                              size='xs'
                              fullWidth
                              data={[
                                { label: 'Normal (Grid)', value: 'NORMAL' },
                                {
                                  label: 'Advance (Card Rows)',
                                  value: 'ADVANCE',
                                },
                              ]}
                              value={
                                activeQuestion.settings.specific
                                  .tableViewMode || 'NORMAL'
                              }
                              onChange={(v) =>
                                updateNested('specific', { tableViewMode: v })
                              }
                            />
                            <div className='text-11 text-gray-9'>
                              Advance view switches each row to a vertical card
                              form — better for mobile or many columns.
                              Automatically used when a column is a File/Image
                              Upload, even if Normal is selected here.
                            </div>
                          </SettingRow>
                        </div>

                        <Divider className='border-dashed border-gray-3' />

                        {/* Bulk Actions & View */}
                        <div className='space-y-3'>
                          <SettingSwitchRow
                            help='Let people upload rows from a file or download the table.'
                            title='Allow import and export'
                            checked={Boolean(
                              activeQuestion.settings.specific
                                .importExportEnabled ||
                              activeQuestion.settings.specific.importOption,
                            )}
                            onChange={(v) =>
                              updateNested('specific', {
                                importExportEnabled: v,
                                importOption: v,
                              })
                            }
                          />
                          <SettingSwitchRow
                            help='Show a total row at the bottom of the table.'
                            title='Show table totals'
                            checked={
                              activeQuestion.settings.specific.showSummaryRow ||
                              false
                            }
                            onChange={(v) =>
                              updateNested('specific', { showSummaryRow: v })
                            }
                          />
                          <SettingSwitchRow
                            help='Show a scan button that fills the table from a QR code or barcode.'
                            title='Fill from QR or barcode scan'
                            checked={
                              activeQuestion.settings.specific.qrCodeEnabled ||
                              false
                            }
                            onChange={(v) =>
                              updateNested('specific', { qrCodeEnabled: v })
                            }
                          />
                        </div>

                        <Divider className='border-dashed border-gray-3' />

                        {/* Master Table Sync */}
                        <div className='space-y-3'>
                          <SettingSwitchRow
                            help='When another field changes, look up its master row and fill this table.'
                            title='Fill from a master form'
                            checked={
                              activeQuestion.settings.specific.fillValueType ===
                              'MASTER'
                            }
                            onChange={(checked) =>
                              updateNested('specific', {
                                fillValueType: checked ? 'MASTER' : 'CUSTOM',
                              })
                            }
                          />

                          {activeQuestion.settings.specific.fillValueType ===
                            'MASTER' && (
                            <div className='space-y-3 rounded-lg border border-gray-3 bg-surface p-3'>
                              <SettingRow
                                help='The answer in this field decides which master row is used.'
                                label='Field that picks the master row'
                              >
                                <InputSelect
                                  placeholder='The field that picks the master row'
                                  options={allQuestions
                                    .filter((q) => q.id !== activeQuestion.id)
                                    .map((q) => ({
                                      id: q.id,
                                      name: q.label || 'Untitled Field',
                                    }))}
                                  value={
                                    allQuestions
                                      .map((q) => ({
                                        id: q.id,
                                        name: q.label || 'Untitled Field',
                                      }))
                                      .find(
                                        (q) =>
                                          q.id ===
                                          activeQuestion.settings.specific
                                            .masterFormParentColumn,
                                      ) || null
                                  }
                                  onChange={(val) =>
                                    updateNested('specific', {
                                      masterFormParentColumn: val?.id || '',
                                    })
                                  }
                                />
                              </SettingRow>
                              <SettingRow
                                help='The table (Settings > Tables) this comes from. It holds reference data like vendors or purchase orders.'
                                label='Table'
                              >
                                <InputSelect
                                  options={masterForms}
                                  placeholder='Select a table'
                                  value={
                                    masterForms.find(
                                      (f: any) =>
                                        String(f.id) ===
                                        String(currentMasterFormId),
                                    ) || null
                                  }
                                  onChange={(val) =>
                                    updateNested('specific', {
                                      masterFormId: val?.id || '',
                                      masterFormTableColumns: [],
                                    })
                                  }
                                />
                              </SettingRow>

                              <div className='space-y-2.5 border-t border-border-default pt-3'>
                                <div className='flex items-center justify-between'>
                                  <label className={settingLabelClass}>
                                    Which master column fills which table column
                                  </label>
                                  <button
                                    className='flex cursor-pointer items-center gap-1 text-[10px] font-bold text-accent-primary hover:underline'
                                    type='button'
                                    onClick={() => {
                                      const current =
                                        activeQuestion.settings.specific
                                          .masterFormTableColumns || []
                                      updateNested('specific', {
                                        masterFormTableColumns: [
                                          ...current,
                                          {
                                            id: generateId(),
                                            masterColumn: '',
                                            tableColumn: '',
                                          },
                                        ],
                                      })
                                    }}
                                  >
                                    <Icon
                                      height={10}
                                      name='lucide:plus'
                                      width={10}
                                    />
                                    Add Row
                                  </button>
                                </div>

                                {(
                                  activeQuestion.settings.specific
                                    .masterFormTableColumns || []
                                ).map((row, mIdx) => (
                                  <div
                                    className='flex items-center gap-2'
                                    key={row.id}
                                  >
                                    <InputSelect
                                      placeholder='Table Column'
                                      options={tableColumns.map((c) => ({
                                        id: c.id,
                                        name: c.name || 'Column',
                                      }))}
                                      value={
                                        tableColumns
                                          .map((c) => ({
                                            id: c.id,
                                            name: c.name || 'Column',
                                          }))
                                          .find(
                                            (c) => c.id === row.tableColumn,
                                          ) || null
                                      }
                                      onChange={(val) => {
                                        const current = [
                                          ...(activeQuestion.settings.specific
                                            .masterFormTableColumns || []),
                                        ]
                                        current[mIdx] = {
                                          ...current[mIdx],
                                          tableColumn: val?.id
                                            ? String(val.id)
                                            : '',
                                        }
                                        updateNested('specific', {
                                          masterFormTableColumns: current,
                                        })
                                      }}
                                    />
                                    <Icon
                                      className='shrink-0 text-gray-8'
                                      height={12}
                                      name='lucide:arrow-left'
                                      width={12}
                                    />
                                    <InputSelect
                                      options={masterColumns}
                                      placeholder='Select a master column'
                                      value={
                                        masterColumns.find(
                                          (c: any) => c.id === row.masterColumn,
                                        ) || null
                                      }
                                      onChange={(val) => {
                                        const current = [
                                          ...(activeQuestion.settings.specific
                                            .masterFormTableColumns || []),
                                        ]
                                        current[mIdx] = {
                                          ...current[mIdx],
                                          masterColumn: val?.id
                                            ? String(val.id)
                                            : '',
                                        }
                                        updateNested('specific', {
                                          masterFormTableColumns: current,
                                        })
                                      }}
                                    />
                                    <IconButton
                                      color='red'
                                      icon='lucide:trash-2'
                                      size='xs'
                                      title='Delete mapping'
                                      variant='ghost'
                                      onClick={() => {
                                        const current = (
                                          activeQuestion.settings.specific
                                            .masterFormTableColumns || []
                                        ).filter((_, idx) => idx !== mIdx)
                                        updateNested('specific', {
                                          masterFormTableColumns: current,
                                        })
                                      }}
                                    />
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        <Divider className='border-dashed border-gray-3' />

                        {/* AI Line-Item Extraction */}
                        <SettingRow
                          help='Read an uploaded document and add its line items as table rows.'
                          label='Fill table rows from a document'
                        >
                          <InputSelect
                            placeholder='Select a File Upload field'
                            clearable
                            options={allQuestions
                              .filter(
                                (q) =>
                                  q?.id &&
                                  (q.type === 'FILE_UPLOAD' ||
                                    q.type === 'IMAGE_UPLOAD'),
                              )
                              .map((q) => ({
                                id: q.id,
                                name: q.label || 'Untitled Field',
                              }))}
                            value={
                              activeQuestion.settings.aiSettings
                                ?.lineItemSourceFieldId
                                ? {
                                    id: activeQuestion.settings.aiSettings
                                      .lineItemSourceFieldId,
                                    name:
                                      allQuestions.find(
                                        (q) =>
                                          q.id ===
                                          activeQuestion.settings.aiSettings
                                            ?.lineItemSourceFieldId,
                                      )?.label || 'Selected Field',
                                  }
                                : null
                            }
                            onChange={(v) =>
                              updateQuestion(
                                activeQuestion.id,
                                (q: Question) => ({
                                  ...q,
                                  settings: {
                                    ...q.settings,
                                    aiSettings: {
                                      ...q.settings.aiSettings,
                                      lineItemSourceFieldId: v?.id,
                                    },
                                  },
                                }),
                              )
                            }
                          />
                        </SettingRow>
                      </>
                    )}
                  </div>
                )
              })()}

            {isRating && (
              <div className='space-y-4'>
                <SettingRow
                  help='Choose which icon is used, such as stars.'
                  label='Icon style'
                >
                  <SegmentedControl
                    className='bg-surface drop-shadow-sm'
                    size='xs'
                    value={activeQuestion.settings.specific.iconType || 'STAR'}
                    fullWidth
                    data={[
                      { label: 'Star', value: 'STAR' },
                      { label: 'Heart', value: 'HEART' },
                      { label: 'Smiley', value: 'SMILEY' },
                    ]}
                    onChange={(v) => updateNested('specific', { iconType: v })}
                  />
                </SettingRow>
                <SettingRow
                  help='How many stars or icons are shown.'
                  label='Number of icons'
                >
                  <NumberInput
                    max={10}
                    min={3}
                    size='xs'
                    value={activeQuestion.settings.specific.iconCount || 5}
                    onChange={(v) => updateNested('specific', { iconCount: v })}
                  />
                </SettingRow>
                <SettingSwitchRow
                  help='Let people give half-point ratings such as 3.5.'
                  title='Allow half stars'
                  checked={
                    activeQuestion.settings.specific.allowHalfRating || false
                  }
                  onChange={(v) =>
                    updateNested('specific', { allowHalfRating: v })
                  }
                />
              </div>
            )}

            {isOpinionScale && (
              <div className='space-y-4'>
                <div className='grid grid-cols-3 gap-2'>
                  <SettingRow
                    help='Text shown under the lowest number, for example Not likely.'
                    label='Caption for the lowest value'
                  >
                    <input
                      className='w-full rounded border border-gray-3 bg-surface px-2 py-1 text-xs transition-all outline-none focus:border-accent-primary'
                      type='text'
                      value={
                        activeQuestion.settings.specific.opinionLabels?.min ||
                        'Not Likely'
                      }
                      onChange={(e: any) =>
                        updateNested('specific', {
                          opinionLabels: {
                            ...activeQuestion.settings.specific.opinionLabels,
                            min: e.target.value,
                          },
                        })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    help='Text shown under the middle number.'
                    label='Caption for the middle'
                  >
                    <input
                      className='w-full rounded border border-gray-3 bg-surface px-2 py-1 text-xs transition-all outline-none focus:border-accent-primary'
                      type='text'
                      value={
                        activeQuestion.settings.specific.opinionLabels?.mid ||
                        ''
                      }
                      onChange={(e: any) =>
                        updateNested('specific', {
                          opinionLabels: {
                            ...activeQuestion.settings.specific.opinionLabels,
                            mid: e.target.value,
                          },
                        })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    help='Text shown under the highest number, for example Very likely.'
                    label='Caption for the highest value'
                  >
                    <input
                      className='w-full rounded border border-gray-3 bg-surface px-2 py-1 text-xs transition-all outline-none focus:border-accent-primary'
                      type='text'
                      value={
                        activeQuestion.settings.specific.opinionLabels?.max ||
                        'Extremely Likely'
                      }
                      onChange={(e: any) =>
                        updateNested('specific', {
                          opinionLabels: {
                            ...activeQuestion.settings.specific.opinionLabels,
                            max: e.target.value,
                          },
                        })
                      }
                    />
                  </SettingRow>
                </div>
                <SettingRow
                  help='The numbers shown, for example 0 to 10.'
                  label='Scale range'
                >
                  <SegmentedControl
                    className='bg-surface drop-shadow-sm'
                    size='xs'
                    fullWidth
                    data={[
                      { label: '0 to 5', value: '5' },
                      { label: '0 to 10', value: '10' },
                    ]}
                    value={(
                      activeQuestion.settings.specific.maxLevel || 10
                    ).toString()}
                    onChange={(v) =>
                      updateNested('specific', { maxLevel: parseInt(v) })
                    }
                  />
                </SettingRow>
              </div>
            )}

            {isSignature && (
              <div className='space-y-4'>
                <SettingRow
                  help='The color of the signature line.'
                  label='Pen color'
                >
                  <div className='flex items-center gap-3 p-1'>
                    {['#000000', '#0000FF', '#FF0000'].map((color) => (
                      <div
                        key={color}
                        style={{ backgroundColor: color }}
                        className={cn(
                          'h-8 w-8 cursor-pointer rounded-full border-2 transition-all hover:scale-105',
                          activeQuestion.settings.specific.signaturePenColor ===
                            color
                            ? 'scale-110 border-accent-primary shadow-md'
                            : 'border-white shadow-sm',
                        )}
                        onClick={() =>
                          updateNested('specific', {
                            signaturePenColor: color,
                          })
                        }
                      />
                    ))}
                  </div>
                </SettingRow>
                <SettingSwitchRow
                  help='Let people add more than one signature in this field.'
                  title='Allow more than one signature'
                  checked={
                    activeQuestion.settings.specific.allowMultipleSignatures ||
                    false
                  }
                  onChange={(v) =>
                    updateNested('specific', { allowMultipleSignatures: v })
                  }
                />
              </div>
            )}

            {isMatrix && (
              <div className='space-y-4'>
                <SettingRow
                  help='Type one column heading per line.'
                  label='Matrix columns'
                >
                  <textarea
                    className='min-h-[80px] w-full resize-none rounded-lg border border-gray-3 p-3 text-sm transition-all outline-none focus:border-accent-primary'
                    placeholder='Type one column heading per line'
                    value={
                      activeQuestion.settings.specific.matrixColumns?.join(
                        '\n',
                      ) || ''
                    }
                    onChange={(e) =>
                      updateNested('specific', {
                        matrixColumns: e.target.value
                          .split('\n')
                          .filter(Boolean),
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  help='Type one row heading per line.'
                  label='Matrix rows'
                >
                  <textarea
                    className='min-h-[80px] w-full resize-none rounded-lg border border-gray-3 p-3 text-sm transition-all outline-none focus:border-accent-primary'
                    placeholder='Row 1\nRow 2'
                    value={
                      activeQuestion.settings.specific.matrixRows?.join('\n') ||
                      ''
                    }
                    onChange={(e) =>
                      updateNested('specific', {
                        matrixRows: e.target.value.split('\n').filter(Boolean),
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  help='One choice (radio buttons) or several (checkboxes).'
                  label='Pick one or many'
                >
                  <InputSelect
                    options={[
                      { id: 'SINGLE', name: 'Single Selection (Radio)' },
                      {
                        id: 'MULTIPLE',
                        name: 'Multiple Selection (Checkbox)',
                      },
                    ]}
                    value={{
                      id:
                        activeQuestion.settings.specific.matrixSelectionType ||
                        'SINGLE',
                      name:
                        activeQuestion.settings.specific.matrixSelectionType ===
                        'MULTIPLE'
                          ? 'Multiple Selection (Checkbox)'
                          : 'Single Selection (Radio)',
                    }}
                    onChange={(v) =>
                      v &&
                      updateNested('specific', { matrixSelectionType: v.id })
                    }
                  />
                </SettingRow>
              </div>
            )}

            {isYesNoToggle && (
              <div className='space-y-4'>
                <div className='grid grid-cols-2 gap-3'>
                  <InputText
                    description='The words shown for the Yes choice.'
                    label='Text for "Yes"'
                    placeholder='Yes'
                    value={activeQuestion.settings.specific.yesLabel || ''}
                    onChange={(val: string) =>
                      updateNested('specific', { yesLabel: val })
                    }
                  />
                  <InputText
                    description='The words shown for the No choice.'
                    label='Text for "No"'
                    placeholder='No'
                    value={activeQuestion.settings.specific.noLabel || ''}
                    onChange={(val: string) =>
                      updateNested('specific', { noLabel: val })
                    }
                  />
                </div>
                <SettingSwitchRow
                  help='Show a tick and a cross next to Yes and No.'
                  title='Show tick and cross icons'
                  checked={
                    activeQuestion.settings.specific.showYesNoIcons !== false
                  }
                  onChange={(v) =>
                    updateNested('specific', { showYesNoIcons: v })
                  }
                />
              </div>
            )}

            {isFullName && (
              <div className='space-y-4'>
                <div className='space-y-3 rounded-xl border border-gray-3 bg-surface p-3'>
                  <div className='text-13 font-medium text-gray-11'>
                    Field options
                  </div>
                  <div className='grid grid-cols-2 gap-2'>
                    <SettingSwitchRow
                      help='People must fill in the first name.'
                      title='First name is required'
                      checked={
                        activeQuestion.settings.specific.requireFirst !== false
                      }
                      onChange={(v) =>
                        updateNested('specific', { requireFirst: v })
                      }
                    />
                    <SettingSwitchRow
                      help='People must fill in the last name.'
                      title='Last name is required'
                      checked={
                        activeQuestion.settings.specific.requireLast !== false
                      }
                      onChange={(v) =>
                        updateNested('specific', { requireLast: v })
                      }
                    />
                    <SettingSwitchRow
                      help='Add a middle-name box.'
                      title='Ask for a middle name'
                      checked={
                        activeQuestion.settings.specific.showMiddle || false
                      }
                      onChange={(v) =>
                        updateNested('specific', { showMiddle: v })
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            {isFIB && (
              <div className='space-y-4'>
                <div className='space-y-2'>
                  <label className={settingLabelClass}>
                    Blanks Mapping (e.g. {1})
                  </label>
                  <textarea
                    className='min-h-[100px] w-full resize-none rounded-lg border border-gray-3 p-3 font-mono text-sm transition-all outline-none focus:border-accent-primary'
                    placeholder='{1}: field_id_1\n{2}: field_id_2'
                    value={activeQuestion.settings.specific.fibMapping || ''}
                    onChange={(e) =>
                      updateNested('specific', { fibMapping: e.target.value })
                    }
                  />
                  <div className='text-11 text-gray-9'>
                    Map bracketed numbers to other form fields for dynamic
                    substitution.
                  </div>
                </div>
              </div>
            )}

            {isAddress && (
              <div className='space-y-4'>
                <SettingRow
                  help='Choose one free-text address, or a layout for a specific country.'
                  label='Address style'
                >
                  <InputSelect
                    options={[
                      {
                        id: 'INTERNATIONAL',
                        name: 'International (Freeform)',
                      },
                      { id: 'SPECIFIC', name: 'Specific Country Format' },
                    ]}
                    value={{
                      id:
                        activeQuestion.settings.specific.addressMode ||
                        'INTERNATIONAL',
                      name:
                        activeQuestion.settings.specific.addressMode ===
                        'SPECIFIC'
                          ? 'Specific Country Format'
                          : 'International (Freeform)',
                    }}
                    onChange={(v) =>
                      v && updateNested('specific', { addressMode: v.id })
                    }
                  />
                </SettingRow>
                <div className='space-y-3 rounded-xl border border-gray-3 bg-surface p-3'>
                  <div className='text-13 font-medium text-gray-11'>
                    Required fields
                  </div>
                  <div className='grid grid-cols-2 gap-2'>
                    <SettingSwitchRow
                      checked={true}
                      help='Ask for the street.'
                      title='Street'
                      disabled
                    />
                    <SettingSwitchRow
                      checked={true}
                      help='Ask for the city.'
                      title='City'
                      disabled
                    />
                    <SettingSwitchRow
                      help='Ask for the state.'
                      title='State'
                      checked={
                        activeQuestion.settings.specific.requireState !== false
                      }
                      onChange={(v) =>
                        updateNested('specific', { requireState: v })
                      }
                    />
                    <SettingSwitchRow
                      help='Ask for the postal code.'
                      title='Postal code'
                      checked={
                        activeQuestion.settings.specific.requirePostalCode !==
                        false
                      }
                      onChange={(v) =>
                        updateNested('specific', { requirePostalCode: v })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      {/* 3. VALIDATION SECTION */}
      {!isDivider &&
        (isShortText ||
          isLongText ||
          isNumber ||
          isDate ||
          isTime ||
          isDateTime ||
          isSelect ||
          isCurrency ||
          isCalculated ||
          isCountryCode ||
          isFileUpload ||
          isPassword ||
          isTable ||
          isRating ||
          isOpinionScale ||
          isSignature ||
          isMatrix ||
          isYesNoToggle ||
          isAddress ||
          isFIB ||
          isFullName ||
          isTextBuilder) && (
          <SettingsSection
            icon='lucide:shield-check'
            isOpen={openValidation}
            openTab={fieldTab}
            // The new UI's Rules tab shows these rules as one list.
            tab='validation'
            title={
              fieldTab === 'rules'
                ? 'Rules for other fields'
                : 'Validation rules'
            }
            variant='premium'
            onToggle={() => setOpenValidation(!openValidation)}
          >
            <div
              className={cn(
                'animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300',
                fieldTab === 'rules' && '[&>*:not([data-rules])]:hidden',
              )}
            >
              <div className='space-y-3 rounded-lg border border-accent-soft/10 bg-accent-soft/5 p-2'>
                <SettingSwitchRow
                  help='Users must fill this in before they can submit.'
                  title='Required'
                  checked={
                    activeQuestion.settings.validation.fieldRule === 'REQUIRED'
                  }
                  onChange={(checked) =>
                    updateNested('validation', {
                      fieldRule: checked ? 'REQUIRED' : 'OPTIONAL',
                    })
                  }
                />

                {activeQuestion.type === 'MULTIPLE_CHOICE' &&
                  activeQuestion.settings.validation.fieldRule ===
                    'REQUIRED' && (
                    <>
                      <Divider className='border-dashed border-gray-3' />
                      <SettingRow label='How many must be picked'>
                        <SegmentedControl
                          size='xs'
                          fullWidth
                          data={[
                            { label: 'At least one (ANY)', value: 'ANY' },
                            { label: 'All required (ALL)', value: 'ALL' },
                          ]}
                          value={
                            activeQuestion.settings.validation
                              .requiredValidation || 'ANY'
                          }
                          onChange={(v) =>
                            updateNested('validation', {
                              requiredValidation: v as 'ANY' | 'ALL',
                            })
                          }
                        />
                        <div className='text-11 text-gray-9'>
                          {activeQuestion.settings.validation
                            .requiredValidation === 'ALL'
                            ? 'User must check all options to proceed (e.g. compliance checklists).'
                            : 'User must check at least one option to proceed.'}
                        </div>
                      </SettingRow>
                    </>
                  )}

                {isCurrency && (
                  <>
                    <Divider className='border-dashed border-gray-3' />
                    <div className='flex items-center justify-between gap-3'>
                      <div>
                        <div className='text-xs font-bold text-gray-10'>
                          Require Currency Unit
                        </div>
                        <div className='text-11 text-gray-9'>
                          Both currency and amount are needed
                        </div>
                      </div>
                      <InputSwitch
                        checked={
                          activeQuestion.settings.validation
                            .requireCurrencyUnit || false
                        }
                        onChange={(checked) =>
                          updateNested('validation', {
                            requireCurrencyUnit: checked,
                          })
                        }
                      />
                    </div>
                  </>
                )}

                {isCalculated && (
                  <>
                    <Divider className='border-dashed border-gray-3' />
                    <div className='flex items-center justify-between gap-3'>
                      <div>
                        <div className='text-xs font-bold text-gray-10'>
                          Live Formula
                        </div>
                        <div className='text-11 text-gray-9'>
                          Recalculate when source fields change
                        </div>
                      </div>
                      <InputSwitch
                        checked={
                          activeQuestion.settings.specific.liveFormula !== false
                        }
                        onChange={(checked) =>
                          updateNested('specific', { liveFormula: checked })
                        }
                      />
                    </div>
                  </>
                )}
              </div>

              {(isShortText ||
                isLongText ||
                isNumber ||
                isTime ||
                isDateTime ||
                activeQuestion.type === 'SINGLE_SELECT') && (
                <div className='space-y-3'>
                  <div>
                    <label className={settingLabelClass}>
                      {isNumber
                        ? 'Number Format'
                        : isTime || isDateTime
                          ? 'Time Format'
                          : 'Content / Validation Rule'}
                    </label>
                    <InputSelect
                      options={
                        isTime || isDateTime
                          ? timeFormatOptions.map((o) => ({
                              id: o.value,
                              name: o.label,
                            }))
                          : activeQuestion.type === 'SINGLE_SELECT'
                            ? [
                                { id: '', name: 'Standard (Any / Text)' },
                                {
                                  id: 'INTEGER',
                                  name: 'Integer (Numbers only)',
                                },
                              ]
                            : validationOptions
                      }
                      placeholder={
                        isNumber
                          ? 'Select numeric format'
                          : isTime || isDateTime
                            ? 'Select display format'
                            : 'Select validation rule'
                      }
                      value={
                        isTime || isDateTime
                          ? timeFormatOptions.find(
                              (o) =>
                                o.value ===
                                activeQuestion.settings.validation.timeFormat,
                            )
                            ? {
                                id: activeQuestion.settings.validation
                                  .timeFormat!,
                                name: timeFormatOptions.find(
                                  (o) =>
                                    o.value ===
                                    activeQuestion.settings.validation
                                      .timeFormat,
                                )!.label,
                              }
                            : { id: '12', name: '12 Hour' }
                          : activeQuestion.type === 'SINGLE_SELECT'
                            ? [
                                { id: '', name: 'Standard (Any / Text)' },
                                {
                                  id: 'INTEGER',
                                  name: 'Integer (Numbers only)',
                                },
                              ].find(
                                (o) =>
                                  o.id ===
                                  (activeQuestion.settings.validation
                                    .contentRule || ''),
                              ) || { id: '', name: 'Standard (Any / Text)' }
                            : validationOptions.find(
                                (o) =>
                                  o.id ===
                                  activeQuestion.settings.validation
                                    .contentRule,
                              ) || validationOptions[0]
                      }
                      onChange={(val) =>
                        val &&
                        updateNested(
                          'validation',
                          isTime || isDateTime
                            ? { timeFormat: val.id }
                            : { contentRule: val.id },
                        )
                      }
                    />
                  </div>

                  {activeQuestion.type === 'SINGLE_SELECT' &&
                    activeQuestion.settings.validation.contentRule ===
                      'INTEGER' && (
                      <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                        <div>
                          <div className='text-xs font-medium text-gray-11'>
                            Calculated Field Participation
                          </div>
                          <div className='text-11 text-gray-9'>
                            Allow numeric value of this dropdown to participate
                            in formulas
                          </div>
                        </div>
                        <InputSwitch
                          checked={
                            activeQuestion.settings.validation
                              .hasCalculatedField || false
                          }
                          onChange={(checked) =>
                            updateNested('validation', {
                              hasCalculatedField: checked,
                            })
                          }
                        />
                      </div>
                    )}
                </div>
              )}

              {isNumber &&
                (activeQuestion.settings.validation.contentRule === 'DECIMAL' ||
                  activeQuestion.settings.validation.contentRule ===
                    'BOTH') && (
                  <SettingRow
                    help='How many digits are allowed after the decimal point.'
                    label='Decimal places'
                  >
                    <NumberInput
                      max={10}
                      min={0}
                      size='xs'
                      value={
                        activeQuestion.settings.validation.decimalDigits || 0
                      }
                      onChange={(v) =>
                        updateNested('validation', { decimalDigits: v })
                      }
                    />
                  </SettingRow>
                )}
              {(isDate || isDateTime) && (
                <div className='space-y-4'>
                  <SettingRow
                    help='Limit which dates can be picked.'
                    label='Allowed dates'
                  >
                    <InputSelect
                      options={dateLimitOptions}
                      value={
                        dateLimitOptions.find(
                          (o) =>
                            o.id ===
                            activeQuestion.settings.validation.dateLimitType,
                        ) || dateLimitOptions[0]
                      }
                      onChange={(val) =>
                        val &&
                        updateNested('validation', { dateLimitType: val.id })
                      }
                    />
                  </SettingRow>

                  {activeQuestion.settings.validation.dateLimitType ===
                    'MIN_DATE' && (
                    <div className='grid grid-cols-2 items-end gap-3'>
                      <SettingRow
                        help='How many days from today. Use a negative number for before today.'
                        label='Days from today'
                      >
                        <NumberInput
                          placeholder='0'
                          size='xs'
                          value={
                            activeQuestion.settings.validation.minDateOffset ||
                            0
                          }
                          onChange={(v) =>
                            updateNested('validation', { minDateOffset: v })
                          }
                        />
                      </SettingRow>
                      <div className='pb-2 text-11 text-gray-9'>
                        Current date is default min.
                      </div>
                    </div>
                  )}

                  {activeQuestion.settings.validation.dateLimitType ===
                    'MAX_DATE' && (
                    <div className='grid grid-cols-2 items-end gap-3'>
                      <SettingRow
                        help='1 allows today and tomorrow only. 0 or a negative number only sets the latest date; past dates stay open.'
                        label='Days from today'
                      >
                        <NumberInput
                          placeholder='0'
                          size='xs'
                          value={
                            activeQuestion.settings.validation.maxDateOffset ||
                            0
                          }
                          onChange={(v) =>
                            updateNested('validation', { maxDateOffset: v })
                          }
                        />
                      </SettingRow>
                      <div className='pb-2 text-11 text-gray-9'>
                        Current date is default max.
                      </div>
                    </div>
                  )}

                  {activeQuestion.settings.validation.dateLimitType ===
                    'RANGE' && (
                    <div className='grid grid-cols-2 gap-2 rounded-lg border border-gray-3 bg-surface p-3'>
                      <SettingRow
                        help='The first date people can pick.'
                        label='Earliest date'
                      >
                        <input
                          className='w-full rounded border p-1 text-xs'
                          type='date'
                          value={
                            activeQuestion.settings.validation.fixedStartDate ||
                            ''
                          }
                          onChange={(e) =>
                            updateNested('validation', {
                              fixedStartDate: e.target.value,
                            })
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        help='The last date people can pick.'
                        label='Latest date'
                      >
                        <input
                          className='w-full rounded border p-1 text-xs'
                          type='date'
                          value={
                            activeQuestion.settings.validation.fixedEndDate ||
                            ''
                          }
                          onChange={(e) =>
                            updateNested('validation', {
                              fixedEndDate: e.target.value,
                            })
                          }
                        />
                      </SettingRow>
                    </div>
                  )}
                </div>
              )}

              {isTime && (
                <div className='space-y-4'>
                  <SettingRow
                    help='Limit which times can be picked.'
                    label='Allowed times'
                  >
                    <InputSelect
                      options={timeLimitOptions}
                      value={
                        timeLimitOptions.find(
                          (o) =>
                            o.id ===
                            activeQuestion.settings.validation.timeLimitType,
                        ) || timeLimitOptions[0]
                      }
                      onChange={(val) =>
                        val &&
                        updateNested('validation', { timeLimitType: val.id })
                      }
                    />
                  </SettingRow>

                  {activeQuestion.settings.validation.timeLimitType ===
                    'MIN_TIME' && (
                    <div className='grid grid-cols-2 items-end gap-3'>
                      <SettingRow
                        help='How many hours from the current time. Use a negative number for before now.'
                        label='Hours from now'
                      >
                        <NumberInput
                          placeholder='0'
                          size='xs'
                          value={
                            activeQuestion.settings.validation.minTimeOffset ||
                            0
                          }
                          onChange={(v) =>
                            updateNested('validation', { minTimeOffset: v })
                          }
                        />
                      </SettingRow>
                      <div className='pb-2 text-11 text-gray-9'>
                        Current time is default min.
                      </div>
                    </div>
                  )}

                  {activeQuestion.settings.validation.timeLimitType ===
                    'MAX_TIME' && (
                    <div className='grid grid-cols-2 items-end gap-3'>
                      <SettingRow
                        help='How many hours from the current time. Use a negative number for before now.'
                        label='Hours from now'
                      >
                        <NumberInput
                          placeholder='0'
                          size='xs'
                          value={
                            activeQuestion.settings.validation.maxTimeOffset ||
                            0
                          }
                          onChange={(v) =>
                            updateNested('validation', { maxTimeOffset: v })
                          }
                        />
                      </SettingRow>
                      <div className='pb-2 text-11 text-gray-9'>
                        Current time is default max.
                      </div>
                    </div>
                  )}

                  {activeQuestion.settings.validation.timeLimitType ===
                    'FROM_FIELDS' && (
                    <div className='grid grid-cols-2 gap-2 rounded-lg border border-gray-3 bg-surface p-3'>
                      <SettingRow
                        help='The earliest time comes from this field. A range that ends before it starts runs overnight.'
                        label='Earliest time from'
                      >
                        {pickTimeField('timeRangeStartFieldId', 'validation')}
                      </SettingRow>
                      <SettingRow
                        help='The latest time comes from this field.'
                        label='Latest time from'
                      >
                        {pickTimeField('timeRangeEndFieldId', 'validation')}
                      </SettingRow>
                    </div>
                  )}

                  {activeQuestion.settings.validation.timeLimitType ===
                    'RANGE' && (
                    <div className='grid grid-cols-2 gap-2 rounded-lg border border-gray-3 bg-surface p-3'>
                      <SettingRow
                        help='The first time people can pick.'
                        label='Earliest time'
                      >
                        <input
                          className='w-full rounded border p-1 text-xs'
                          type='time'
                          value={
                            activeQuestion.settings.validation.fixedStartTime ||
                            ''
                          }
                          onChange={(e) =>
                            updateNested('validation', {
                              fixedStartTime: e.target.value,
                            })
                          }
                        />
                      </SettingRow>
                      <SettingRow
                        help='The last time people can pick.'
                        label='Latest time'
                      >
                        <input
                          className='w-full rounded border p-1 text-xs'
                          type='time'
                          value={
                            activeQuestion.settings.validation.fixedEndTime ||
                            ''
                          }
                          onChange={(e) =>
                            updateNested('validation', {
                              fixedEndTime: e.target.value,
                            })
                          }
                        />
                      </SettingRow>
                    </div>
                  )}
                </div>
              )}

              {isNumber && !isDate ? (
                <div className='space-y-3'>
                  <SettingRow
                    help='Limit numbers to a range: a minimum, a maximum, or both.'
                    label='Allowed number range'
                  >
                    <InputSelect
                      options={rangeOptions}
                      value={
                        rangeOptions.find(
                          (o) =>
                            o.id ===
                            activeQuestion.settings.validation.rangeType,
                        ) || rangeOptions[0]
                      }
                      onChange={(val) =>
                        val && updateNested('validation', { rangeType: val.id })
                      }
                    />
                  </SettingRow>

                  <div className='grid grid-cols-2 gap-3'>
                    <SettingRow
                      help='Numbers below this are refused.'
                      label='Lowest number allowed'
                    >
                      <NumberInput
                        size='xs'
                        disabled={
                          activeQuestion.settings.validation.rangeType ===
                          'MIN_FLEX_MAX_FIXED'
                        }
                        placeholder={
                          activeQuestion.settings.validation.rangeType ===
                          'MIN_FLEX_MAX_FIXED'
                            ? 'Flexible'
                            : '0'
                        }
                        value={
                          Number(activeQuestion.settings.validation.minimum) ||
                          undefined
                        }
                        onChange={(v) =>
                          updateNested('validation', { minimum: v })
                        }
                      />
                    </SettingRow>
                    <SettingRow
                      help='Numbers above this are refused.'
                      label='Highest number allowed'
                    >
                      <NumberInput
                        size='xs'
                        disabled={
                          activeQuestion.settings.validation.rangeType ===
                          'MIN_FIXED_MAX_FLEX'
                        }
                        placeholder={
                          activeQuestion.settings.validation.rangeType ===
                          'MIN_FIXED_MAX_FLEX'
                            ? 'Flexible'
                            : '100'
                        }
                        value={
                          Number(activeQuestion.settings.validation.maximum) ||
                          undefined
                        }
                        onChange={(v) =>
                          updateNested('validation', { maximum: v })
                        }
                      />
                    </SettingRow>
                  </div>
                </div>
              ) : isNumber || isCurrency ? (
                <div className='grid grid-cols-2 gap-3'>
                  <SettingRow
                    help='Numbers below this are refused.'
                    label='Lowest number allowed'
                  >
                    <NumberInput
                      placeholder='0'
                      size='xs'
                      value={
                        Number(activeQuestion.settings.validation.minimum) ||
                        undefined
                      }
                      onChange={(v) =>
                        updateNested('validation', { minimum: v })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    help='Numbers above this are refused.'
                    label='Highest number allowed'
                  >
                    <NumberInput
                      placeholder='1000000'
                      size='xs'
                      value={
                        Number(activeQuestion.settings.validation.maximum) ||
                        undefined
                      }
                      onChange={(v) =>
                        updateNested('validation', { maximum: v })
                      }
                    />
                  </SettingRow>
                  {isCurrency && (
                    <div className='col-span-2'>
                      <SettingRow
                        help='How many digits are allowed after the decimal point.'
                        label='Decimal places'
                      >
                        <NumberInput
                          description='Number of decimal places (e.g. 2 for 0.00)'
                          max={4}
                          min={0}
                          size='xs'
                          value={
                            activeQuestion.settings.specific.decimalPrecision ||
                            2
                          }
                          onChange={(v) =>
                            updateNested('specific', { decimalPrecision: v })
                          }
                        />
                      </SettingRow>
                    </div>
                  )}
                </div>
              ) : (
                (isShortText ||
                  isLongText ||
                  isNumber ||
                  isTime ||
                  isCountryCode ||
                  isPassword) && (
                  <div className='grid grid-cols-2 gap-3'>
                    <NumberInput
                      placeholder={isPassword ? '8' : '0'}
                      size='xs'
                      label={
                        isCountryCode
                          ? 'Min Code Length'
                          : isMulti
                            ? 'Min Selections'
                            : 'Min Length'
                      }
                      value={
                        Number(activeQuestion.settings.validation.minimum) ||
                        undefined
                      }
                      onChange={(v) =>
                        updateNested('validation', { minimum: v })
                      }
                    />
                    <NumberInput
                      size='xs'
                      label={
                        isCountryCode
                          ? 'Max Code Length'
                          : isMulti
                            ? 'Max Selections'
                            : 'Max Length'
                      }
                      placeholder={
                        isPassword
                          ? '16'
                          : isCountryCode
                            ? '5'
                            : isMulti
                              ? '10'
                              : '2000'
                      }
                      value={
                        Number(activeQuestion.settings.validation.maximum) ||
                        undefined
                      }
                      onChange={(v) =>
                        updateNested('validation', { maximum: v })
                      }
                    />
                  </div>
                )
              )}

              {isFileUpload && (
                <div className='space-y-4'>
                  <div className='space-y-1.5'>
                    <div className='text-xs font-bold text-gray-10'>
                      Allowed File Types
                    </div>
                    <div className='flex flex-wrap gap-2'>
                      {['pdf', 'jpg', 'png', 'docx', 'xlsx'].map((ext) => (
                        <div
                          key={ext}
                          className={cn(
                            'cursor-pointer rounded border px-2 py-1 text-[10px] font-bold uppercase transition-colors',
                            (
                              activeQuestion.settings.validation
                                .allowedFileTypes || []
                            ).includes(ext)
                              ? 'border-accent-primary bg-accent-soft text-accent-primary'
                              : 'border-gray-2 bg-surface text-gray-8 hover:border-accent-primary/40 hover:bg-surface-hover',
                          )}
                          onClick={() => {
                            const current =
                              activeQuestion.settings.validation
                                .allowedFileTypes || []
                            const next = current.includes(ext)
                              ? current.filter((t) => t !== ext)
                              : [...current, ext]
                            updateNested('validation', {
                              allowedFileTypes: next,
                            })
                          }}
                        >
                          {ext}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className='grid grid-cols-2 items-start gap-3'>
                    <SettingRow
                      help='Files bigger than this are refused. Leave empty for no limit.'
                      label='Largest file allowed (MB)'
                    >
                      <NumberInput
                        placeholder='5'
                        classNames={{
                          input: baseInputClassNames.input,
                          label: baseInputClassNames.label,
                        }}
                        value={
                          Number(
                            activeQuestion.settings.validation.maxFileSize,
                          ) || undefined
                        }
                        onChange={(v) =>
                          updateNested('validation', { maxFileSize: v })
                        }
                      />
                    </SettingRow>
                    <InputSelect
                      description="The date field that holds the document's expiry date."
                      label='Expiry date field'
                      placeholder='Select Date Field'
                      options={allQuestions
                        .filter(
                          (q) =>
                            q.type === 'DATE' && q.id !== activeQuestion.id,
                        )
                        .map((q) => ({ id: q.id, name: q.label }))}
                      value={
                        activeQuestion.settings.validation.expiryFieldId
                          ? {
                              id: activeQuestion.settings.validation
                                .expiryFieldId,
                              name:
                                allQuestions.find(
                                  (q) =>
                                    q.id ===
                                    activeQuestion.settings.validation
                                      .expiryFieldId,
                                )?.label || 'Selected Field',
                            }
                          : null
                      }
                      onChange={(v) =>
                        updateNested('validation', {
                          expiryFieldId: v?.id || null,
                        })
                      }
                    />
                  </div>

                  <div className='space-y-1.5'>
                    <InputSelectMultiple
                      // description='Fields to auto-fill from this document via AI OCR. OCR only runs on upload when at least one field is assigned.'
                      label='Fill from an uploaded document'
                      options={assignOtherControlsOptions}
                      placeholder='Select fields to auto-fill from OCR'
                      clearable
                      searchable
                      value={assignOtherControlsOptions.filter((o) =>
                        (
                          activeQuestion.settings.validation
                            .assignOtherControls || []
                        ).includes(o.id),
                      )}
                      onChange={(vals) =>
                        updateNested('validation', {
                          assignOtherControls: vals.map((v) => v.id),
                        })
                      }
                    />
                  </div>
                </div>
              )}

              {/* Conditional Rules (mandatorySettings & readonlySettings) */}
              <div
                data-rules
                className={cn(
                  'space-y-4',
                  fieldTab === null && 'border-t border-gray-2 pt-4',
                  fieldTab === 'validation' && 'hidden',
                )}
              >
                {/* Conditional Mandatory Rules */}
                <div className='space-y-3 rounded-xl border border-gray-2 bg-surface p-3.5'>
                  <div className='flex items-center justify-between'>
                    <div>
                      <div className='text-xs font-medium text-gray-11'>
                        Make other fields required when…
                      </div>
                      <div className='text-11 text-gray-9'>
                        Make other fields required when this field matches a
                        value
                      </div>
                    </div>
                    <button
                      className='flex cursor-pointer items-center gap-1 text-11 font-medium text-primary-9 hover:text-primary-10 hover:underline'
                      type='button'
                      onClick={() => {
                        const current =
                          activeQuestion.settings.validation
                            .mandatorySettings || []
                        updateNested('validation', {
                          mandatorySettings: [
                            ...current,
                            {
                              controls: [],
                              id: generateId(),
                              value: '',
                            },
                          ],
                        })
                      }}
                    >
                      <Icon height={12} name='lucide:plus' width={12} />
                      Add Rule
                    </button>
                  </div>

                  {(activeQuestion.settings.validation.mandatorySettings || [])
                    .length === 0 ? (
                    <div className='text-11 text-gray-9 italic'>
                      No conditional mandatory rules configured.
                    </div>
                  ) : (
                    <div className='space-y-2.5'>
                      {(
                        activeQuestion.settings.validation.mandatorySettings ||
                        []
                      ).map((rule, rIdx) => (
                        <div
                          className='space-y-2 rounded-lg border border-gray-2 bg-surface p-2.5 shadow-2xs'
                          key={rule.id || rIdx}
                        >
                          <div className='flex items-center justify-between'>
                            <span className='text-[10px] font-medium tracking-wider text-gray-9 uppercase'>
                              If this field equals:
                            </span>
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              variant='ghost'
                              onClick={() => {
                                const current = (
                                  activeQuestion.settings.validation
                                    .mandatorySettings || []
                                ).filter((_, idx) => idx !== rIdx)
                                updateNested('validation', {
                                  mandatorySettings: current,
                                })
                              }}
                            />
                          </div>
                          {activeFieldOptions.length > 0 ? (
                            <InputSelect
                              placeholder='Select or type value (e.g. jbaldanza@belltemple.com)'
                              creatable
                              options={
                                rule.value &&
                                !activeFieldOptions.some(
                                  (o) => o.id === rule.value,
                                )
                                  ? [
                                      ...activeFieldOptions,
                                      { id: rule.value, name: rule.value },
                                    ]
                                  : activeFieldOptions
                              }
                              value={
                                rule.value
                                  ? { id: rule.value, name: rule.value }
                                  : null
                              }
                              onChange={(val) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .mandatorySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: String(val?.id || val?.name || ''),
                                }
                                updateNested('validation', {
                                  mandatorySettings: current,
                                })
                              }}
                            />
                          ) : (
                            <InputText
                              placeholder='Value (e.g. jbaldanza@belltemple.com)'
                              value={rule.value || ''}
                              onChange={(val: string) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .mandatorySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: val,
                                }
                                updateNested('validation', {
                                  mandatorySettings: current,
                                })
                              }}
                            />
                          )}
                          <SettingRow
                            help='These fields (and every field in these panels) must be filled in when the rule matches.'
                            label='Make these fields or panels required:'
                          >
                            <InputSelectMultiple
                              options={requiredLockRuleTargets}
                              placeholder='Select target controls'
                              value={requiredLockRuleTargets.filter((o) =>
                                (rule.controls || []).includes(String(o.id)),
                              )}
                              onChange={(vals) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .mandatorySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  controls: vals.map((v) => String(v.id)),
                                }
                                updateNested('validation', {
                                  mandatorySettings: current,
                                })
                              }}
                            />
                          </SettingRow>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Conditional Read-Only Rules */}
                <div className='space-y-3 rounded-xl border border-gray-2 bg-surface p-3.5'>
                  <div className='flex items-center justify-between'>
                    <div>
                      <div className='text-xs font-medium text-gray-11'>
                        Lock other fields when…
                      </div>
                      <div className='text-11 text-gray-9'>
                        Lock other fields based on this field value
                      </div>
                    </div>
                    <button
                      className='flex cursor-pointer items-center gap-1 text-11 font-medium text-primary-9 hover:text-primary-10 hover:underline'
                      type='button'
                      onClick={() => {
                        const current =
                          activeQuestion.settings.validation.readonlySettings ||
                          []
                        updateNested('validation', {
                          readonlySettings: [
                            ...current,
                            {
                              controls: [],
                              id: generateId(),
                              notEqual: false,
                              value: '',
                            },
                          ],
                        })
                      }}
                    >
                      <Icon height={12} name='lucide:plus' width={12} />
                      Add Rule
                    </button>
                  </div>

                  {(activeQuestion.settings.validation.readonlySettings || [])
                    .length === 0 ? (
                    <div className='text-11 text-gray-9 italic'>
                      No conditional read-only rules configured.
                    </div>
                  ) : (
                    <div className='space-y-2.5'>
                      {(
                        activeQuestion.settings.validation.readonlySettings ||
                        []
                      ).map((rule, rIdx) => (
                        <div
                          className='space-y-2 rounded-lg border border-gray-2 bg-surface p-2.5 shadow-2xs'
                          key={rule.id || rIdx}
                        >
                          <div className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 bg-surface px-3 py-2.5 shadow-xs transition-colors hover:border-primary-5'>
                            <div className='flex items-center gap-2'>
                              <span className='text-[10px] font-medium tracking-wider text-gray-9 uppercase'>
                                Condition:
                              </span>
                              <InputSwitch
                                checked={rule.notEqual || false}
                                onChange={(checked) => {
                                  const current = [
                                    ...(activeQuestion.settings.validation
                                      .readonlySettings || []),
                                  ]
                                  current[rIdx] = {
                                    ...current[rIdx],
                                    notEqual: checked,
                                  }
                                  updateNested('validation', {
                                    readonlySettings: current,
                                  })
                                }}
                              />
                              <span className='text-[11px] font-medium text-gray-9'>
                                {rule.notEqual
                                  ? 'Is NOT equal to'
                                  : 'Is equal to'}
                              </span>
                            </div>
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              variant='ghost'
                              onClick={() => {
                                const current = (
                                  activeQuestion.settings.validation
                                    .readonlySettings || []
                                ).filter((_, idx) => idx !== rIdx)
                                updateNested('validation', {
                                  readonlySettings: current,
                                })
                              }}
                            />
                          </div>
                          {activeFieldOptions.length > 0 ? (
                            <InputSelect
                              placeholder='Select or type value (e.g. jbaldanza@belltemple.com)'
                              creatable
                              options={
                                rule.value &&
                                !activeFieldOptions.some(
                                  (o) => o.id === rule.value,
                                )
                                  ? [
                                      ...activeFieldOptions,
                                      { id: rule.value, name: rule.value },
                                    ]
                                  : activeFieldOptions
                              }
                              value={
                                rule.value
                                  ? { id: rule.value, name: rule.value }
                                  : null
                              }
                              onChange={(val) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .readonlySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: String(val?.id || val?.name || ''),
                                }
                                updateNested('validation', {
                                  readonlySettings: current,
                                })
                              }}
                            />
                          ) : (
                            <InputText
                              placeholder='Value (e.g. jbaldanza@belltemple.com)'
                              value={rule.value || ''}
                              onChange={(val: string) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .readonlySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: val,
                                }
                                updateNested('validation', {
                                  readonlySettings: current,
                                })
                              }}
                            />
                          )}
                          <SettingRow
                            help="These fields can't be changed when the rule matches."
                            label='Lock these fields or panels:'
                          >
                            <InputSelectMultiple
                              options={requiredLockRuleTargets}
                              placeholder='Select target controls'
                              value={requiredLockRuleTargets.filter((o) =>
                                (rule.controls || []).includes(String(o.id)),
                              )}
                              onChange={(vals) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .readonlySettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  controls: vals.map((v) => String(v.id)),
                                }
                                updateNested('validation', {
                                  readonlySettings: current,
                                })
                              }}
                            />
                          </SettingRow>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Conditional Enable / Show Rules */}
                <div className='space-y-3 rounded-xl border border-gray-2 bg-surface p-3.5'>
                  <div className='flex items-center justify-between'>
                    <div>
                      <div className='text-xs font-medium text-gray-11'>
                        Show other fields when…
                      </div>
                      <div className='text-11 text-gray-9'>
                        Show other fields when this field matches a value
                      </div>
                    </div>
                    <button
                      className='flex cursor-pointer items-center gap-1 text-11 font-medium text-primary-9 hover:text-primary-10 hover:underline'
                      type='button'
                      onClick={() => {
                        const current =
                          activeQuestion.settings.validation.enableSettings ||
                          []
                        updateNested('validation', {
                          enableSettings: [
                            ...current,
                            {
                              controls: [],
                              id: generateId(),
                              value: '',
                            },
                          ],
                        })
                      }}
                    >
                      <Icon height={12} name='lucide:plus' width={12} />
                      Add Rule
                    </button>
                  </div>

                  {(activeQuestion.settings.validation.enableSettings || [])
                    .length === 0 ? (
                    <div className='text-11 text-gray-9 italic'>
                      No conditional show rules configured.
                    </div>
                  ) : (
                    <div className='space-y-2.5'>
                      {(
                        activeQuestion.settings.validation.enableSettings || []
                      ).map((rule, rIdx) => (
                        <div
                          className='space-y-2 rounded-lg border border-gray-2 bg-surface p-2.5 shadow-2xs'
                          key={rule.id || rIdx}
                        >
                          <div className='flex items-center justify-between'>
                            <span className='text-[10px] font-medium tracking-wider text-gray-9 uppercase'>
                              When this field equals:
                            </span>
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              variant='ghost'
                              onClick={() => {
                                const current = (
                                  activeQuestion.settings.validation
                                    .enableSettings || []
                                ).filter((_, idx) => idx !== rIdx)
                                updateNested('validation', {
                                  enableSettings: current,
                                })
                              }}
                            />
                          </div>
                          {activeFieldOptions.length > 0 ? (
                            <InputSelect
                              placeholder='Select or type trigger value'
                              creatable
                              options={
                                rule.value &&
                                !activeFieldOptions.some(
                                  (o) => o.id === rule.value,
                                )
                                  ? [
                                      ...activeFieldOptions,
                                      { id: rule.value, name: rule.value },
                                    ]
                                  : activeFieldOptions
                              }
                              value={
                                rule.value
                                  ? { id: rule.value, name: rule.value }
                                  : null
                              }
                              onChange={(val) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .enableSettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: String(val?.id || val?.name || ''),
                                }
                                updateNested('validation', {
                                  enableSettings: current,
                                })
                              }}
                            />
                          ) : (
                            <InputText
                              placeholder='Trigger value (e.g. Option A)'
                              value={rule.value || ''}
                              onChange={(val: string) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .enableSettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  value: val,
                                }
                                updateNested('validation', {
                                  enableSettings: current,
                                })
                              }}
                            />
                          )}
                          <SettingRow
                            help='These fields and panels appear when the rule matches.'
                            label='Show these fields or panels:'
                          >
                            <InputSelectMultiple
                              options={showRuleTargets}
                              placeholder='Select fields or panels to show'
                              value={showRuleTargets.filter((o) =>
                                (rule.controls || []).includes(String(o.id)),
                              )}
                              onChange={(vals) => {
                                const current = [
                                  ...(activeQuestion.settings.validation
                                    .enableSettings || []),
                                ]
                                current[rIdx] = {
                                  ...current[rIdx],
                                  controls: vals.map((v) => String(v.id)),
                                }
                                updateNested('validation', {
                                  enableSettings: current,
                                })
                              }}
                            />
                          </SettingRow>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </SettingsSection>
        )}

      {fieldTab === 'validation' && renderInstructionCard()}
      {fieldTab === 'setup' && renderDisplayCard()}

      {/* 4. DATA LOOKUP SECTION */}
      {!isDivider && (isSelect || hasLookupSettings) && (
        <SettingsSection
          icon='lucide:database'
          isOpen={openLookup}
          openTab={fieldTab}
          tab='fill'
          title='Outside data lookup (for admins)'
          variant='premium'
          onToggle={() => setOpenLookup(!openLookup)}
        >
          <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
            <SettingRow
              help='How to reach the outside data.'
              label='Connection type'
            >
              <InputSelect
                placeholder='Select connection type'
                options={[
                  { id: 'API', name: 'RESTful API' },
                  { id: 'SQL', name: 'Internal SQL Database' },
                  { id: 'ORACLE', name: 'Oracle DB' },
                  { id: 'GOOGLE_SHEETS', name: 'Google Sheets API' },
                  { id: 'SALESFORCE', name: 'Salesforce API' },
                ]}
                value={
                  [
                    { id: 'API', name: 'RESTful API' },
                    { id: 'SQL', name: 'Internal SQL Database' },
                    { id: 'ORACLE', name: 'Oracle DB' },
                    { id: 'GOOGLE_SHEETS', name: 'Google Sheets API' },
                    { id: 'SALESFORCE', name: 'Salesforce API' },
                  ].find(
                    (o) =>
                      o.id ===
                      activeQuestion.settings.lookupSettings?.connectionType,
                  ) || null
                }
                onChange={(val) =>
                  val &&
                  updateNested('lookupSettings', { connectionType: val.id })
                }
              />
            </SettingRow>

            <SettingRow
              help='Pick the saved login used to reach the outside data.'
              label='Saved connection login'
            >
              <InputSelect
                options={connectionOptions}
                placeholder={
                  connectionOptions.length > 0
                    ? 'Select saved login'
                    : 'No saved connections yet'
                }
                value={
                  connectionOptions.find(
                    (o) =>
                      o.id ===
                      String(
                        activeQuestion.settings.lookupSettings?.connectionId,
                      ),
                  ) || null
                }
                onChange={(val) =>
                  val &&
                  updateNested('lookupSettings', {
                    connectionId: val.id,
                  })
                }
              />
            </SettingRow>

            <InputText
              description='The name of the service or function that returns the list.'
              label='Service or function name'
              placeholder='e.g. get_customer_details'
              value={activeQuestion.settings.lookupSettings?.hubName || ''}
              onChange={(val: string) =>
                updateNested('lookupSettings', { hubName: val })
              }
            />

            <div className='space-y-3 rounded-xl border border-gray-3 bg-surface p-3'>
              <div className='text-xs font-bold text-gray-12'>
                Column Mappings
              </div>
              <InputText
                description='The column from the outside service whose value is shown as the name of each item.'
                label='Name column'
                placeholder='e.g. display_name'
                value={
                  activeQuestion.settings.lookupSettings?.columnNameInAPI || ''
                }
                onChange={(val: string) =>
                  updateNested('lookupSettings', { columnNameInAPI: val })
                }
              />
              <InputText
                description='Optional column shown as a smaller second line for each item.'
                label='Second-line column'
                placeholder='e.g. subtitle, description'
                value={
                  activeQuestion.settings.lookupSettings?.secondaryName || ''
                }
                onChange={(val: string) =>
                  updateNested('lookupSettings', { secondaryName: val })
                }
              />
              <InputText
                description='The column whose value is saved when someone picks an item, for example id or code.'
                label='Value column'
                placeholder='e.g. id or code'
                value={activeQuestion.settings.lookupSettings?.columnName || ''}
                onChange={(val: string) =>
                  updateNested('lookupSettings', { columnName: val })
                }
              />
            </div>

            {/* Sync Fields for API Input Parameters */}
            <div className='space-y-2.5 border-t border-gray-3 pt-3'>
              <div className='flex items-center justify-between'>
                <label className={settingLabelClass}>
                  Send these answers to the service
                </label>
                <button
                  className='flex cursor-pointer items-center gap-1 text-[10px] font-bold text-accent-primary hover:underline'
                  type='button'
                  onClick={() => {
                    const current =
                      activeQuestion.settings.lookupSettings
                        ?.syncFieldsForAPI || []
                    updateNested('lookupSettings', {
                      syncFieldsForAPI: [
                        ...current,
                        { apiParam: '', formField: '' },
                      ],
                    })
                  }}
                >
                  <Icon height={10} name='lucide:plus' width={10} />
                  Add Parameter Sync
                </button>
              </div>

              {(
                activeQuestion.settings.lookupSettings?.syncFieldsForAPI || []
              ).map((sync, sIdx) => (
                <div className='flex items-center gap-2' key={sIdx}>
                  <div className='flex-1'>
                    <InputSelect
                      placeholder='Form Field'
                      options={allQuestions
                        .filter((q) => q.id !== activeQuestion.id)
                        .map((q) => ({ id: q.id, name: q.label }))}
                      value={
                        allQuestions
                          .filter((q) => q.id !== activeQuestion.id)
                          .map((q) => ({ id: q.id, name: q.label }))
                          .find((q) => q.id === sync.formField) || null
                      }
                      onChange={(val) => {
                        const current = [
                          ...(activeQuestion.settings.lookupSettings
                            ?.syncFieldsForAPI || []),
                        ]
                        current[sIdx] = {
                          ...current[sIdx],
                          formField: val?.id ? String(val.id) : '',
                        }
                        updateNested('lookupSettings', {
                          syncFieldsForAPI: current,
                        })
                      }}
                    />
                  </div>
                  <span className='text-xs font-bold text-gray-9'>&rarr;</span>
                  <div className='flex-1'>
                    <InputText
                      placeholder='Name the service expects'
                      value={sync.apiParam || ''}
                      onChange={(val: string) => {
                        const current = [
                          ...(activeQuestion.settings.lookupSettings
                            ?.syncFieldsForAPI || []),
                        ]
                        current[sIdx] = {
                          ...current[sIdx],
                          apiParam: val,
                        }
                        updateNested('lookupSettings', {
                          syncFieldsForAPI: current,
                        })
                      }}
                    />
                  </div>
                  <IconButton
                    color='red'
                    icon='lucide:trash-2'
                    size='xs'
                    variant='ghost'
                    onClick={() => {
                      const current = (
                        activeQuestion.settings.lookupSettings
                          ?.syncFieldsForAPI || []
                      ).filter((_, idx) => idx !== sIdx)
                      updateNested('lookupSettings', {
                        syncFieldsForAPI: current,
                      })
                    }}
                  />
                </div>
              ))}
            </div>

            {/* Cascading Lookup Dependent Conditions */}
            <div className='space-y-3 border-t border-gray-3 pt-3'>
              <div className='text-xs font-bold text-gray-12'>
                Cascading Dependent Lookup
              </div>
              <div>
                <label className={settingLabelClass}>
                  Options depend on another field
                </label>
                <InputSelect
                  placeholder='Select the field this depends on'
                  options={allQuestions
                    .filter((q) => q.id !== activeQuestion.id)
                    .map((q) => ({ id: q.id, name: q.label }))}
                  value={
                    allQuestions
                      .filter((q) => q.id !== activeQuestion.id)
                      .map((q) => ({ id: q.id, name: q.label }))
                      .find(
                        (q) =>
                          q.id ===
                          activeQuestion.settings.lookupSettings?.parentField,
                      ) || null
                  }
                  onChange={(val) => {
                    updateNested('lookupSettings', {
                      parentField: val?.id || '',
                    })
                  }}
                />
              </div>
              <InputText
                description='The name the outside service uses for the value taken from the other field, for example parent_id.'
                label='Name the service expects'
                placeholder='e.g. parent_id'
                value={
                  activeQuestion.settings.lookupSettings?.mappingField || ''
                }
                onChange={(val: string) =>
                  updateNested('lookupSettings', { mappingField: val })
                }
              />
              <SettingSwitchRow
                help="Use the same connection as the other field's lookup."
                title='Use the same connection'
                checked={
                  activeQuestion.settings.lookupSettings?.hasSameConnection ||
                  false
                }
                onChange={(checked) =>
                  updateNested('lookupSettings', {
                    hasSameConnection: checked,
                  })
                }
              />
            </div>
          </div>
        </SettingsSection>
      )}

      {/* SEARCH FIELD (LOOKUP / AUTO-SYNC) SECTION */}
      {isSearchableSupported && (
        <SettingsSection
          icon='lucide:search'
          isOpen={openSearchField}
          openTab={fieldTab}
          tab='fill'
          title='Search Field Settings'
          variant='premium'
          onToggle={() => setOpenSearchField(!openSearchField)}
        >
          <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
            <SettingRow
              help='When the user types, look for a match in earlier entries or a master form and fill other fields.'
              label='Match this field against other data'
            >
              <SegmentedControl
                size='xs'
                fullWidth
                data={[
                  { label: 'Yes', value: 'YES' },
                  { label: 'No', value: 'NO' },
                ]}
                value={
                  activeQuestion.settings.specific.isSearchField === 'YES'
                    ? 'YES'
                    : 'NO'
                }
                onChange={(val) =>
                  updateNested('specific', { isSearchField: val })
                }
              />
            </SettingRow>

            {activeQuestion.settings.specific.isSearchField === 'YES' && (
              <div className='space-y-4 rounded-lg border border-border-default bg-surface p-3.5'>
                <SettingRow
                  help='Yes: match earlier entries of this same form. No: match a master form.'
                  label="Use this form's earlier entries"
                >
                  <SegmentedControl
                    size='xs'
                    fullWidth
                    data={[
                      { label: 'Yes', value: 'YES' },
                      { label: 'No', value: 'NO' },
                    ]}
                    value={
                      activeQuestion.settings.specific.hasSameForm === 'NO'
                        ? 'NO'
                        : 'YES'
                    }
                    onChange={(val) =>
                      updateNested('specific', { hasSameForm: val })
                    }
                  />
                </SettingRow>

                {activeQuestion.settings.specific.hasSameForm === 'YES' ||
                !activeQuestion.settings.specific.hasSameForm ? (
                  <SettingRow
                    help='When a match is found in earlier entries of this form, these fields are filled.'
                    label='Fields to fill from earlier entries'
                    required
                  >
                    <InputSelectMultiple
                      placeholder='Select the fields to fill'
                      options={allQuestions
                        .filter(
                          (q) =>
                            q.id !== activeQuestion.id &&
                            ![
                              'DIVIDER',
                              'HEADING',
                              'LABEL',
                              'FILE_UPLOAD',
                              'IMAGE_UPLOAD',
                            ].includes(q.type),
                        )
                        .map((q) => ({
                          id: q.id,
                          name: q.label || 'Untitled Field',
                        }))}
                      value={allQuestions
                        .filter((q) =>
                          (
                            activeQuestion.settings.specific.formSyncField || []
                          ).includes(q.id),
                        )
                        .map((q) => ({
                          id: q.id,
                          name: q.label || 'Untitled Field',
                        }))}
                      onChange={(opts: Option[]) =>
                        updateNested('specific', {
                          formSyncField: opts.map((o) => o.id),
                        })
                      }
                    />
                    <div className='mt-1 text-11 text-gray-9'>
                      Matches previous entries of current form and populates
                      selected fields.
                    </div>
                  </SettingRow>
                ) : (
                  <div className='space-y-4'>
                    <SettingRow
                      help='The master form to look up. A master form holds reference data like vendors or customers.'
                      label='Master form'
                      required
                    >
                      <InputSelect
                        options={masterFormList}
                        placeholder='Select a master form'
                        value={
                          masterFormList.find(
                            (f: any) =>
                              String(f.id) ===
                              String(
                                activeQuestion.settings.specific.searchFormId,
                              ),
                          ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            masterFormSyncSettings: [],
                            masterSyncField: '',
                            searchFormId: val?.id ? String(val.id) : '',
                          })
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      help='The master field that is compared with what the user types.'
                      label='Master field to match'
                      required
                    >
                      <InputSelect
                        options={searchMasterFields}
                        placeholder='Select a master column'
                        value={
                          searchMasterFields.find(
                            (col: any) =>
                              String(col.id) ===
                              String(
                                activeQuestion.settings.specific
                                  .masterSyncField,
                              ),
                          ) || null
                        }
                        onChange={(val) =>
                          updateNested('specific', {
                            masterSyncField: val?.id ? String(val.id) : '',
                          })
                        }
                      />
                    </SettingRow>

                    <div className='space-y-2.5 border-t border-border-default pt-3'>
                      <div className='flex items-center justify-between'>
                        <InputLabel
                          className={settingLabelClass}
                          label='Fields to fill from the match'
                          required
                        />
                        <button
                          className='flex cursor-pointer items-center gap-1 text-[10px] font-bold text-accent-primary hover:underline'
                          type='button'
                          onClick={() => {
                            const current =
                              activeQuestion.settings.specific
                                .masterFormSyncSettings || []
                            updateNested('specific', {
                              masterFormSyncSettings: [
                                ...current,
                                {
                                  formField: '',
                                  id: generateId(),
                                  masterField: '',
                                },
                              ],
                            })
                          }}
                        >
                          <Icon height={10} name='lucide:plus' width={10} />
                          Add Row
                        </button>
                      </div>

                      {(
                        activeQuestion.settings.specific
                          .masterFormSyncSettings || []
                      ).map((row: any, rIdx: number) => (
                        <div
                          className='relative space-y-2.5 rounded-lg border border-border-default bg-surface p-3 shadow-2xs'
                          key={row.id || rIdx}
                        >
                          <div className='flex items-center justify-between border-b border-border-default/60 pb-1.5'>
                            <span className='text-[11px] font-semibold text-gray-11'>
                              Sync Field #{rIdx + 1}
                            </span>
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              title='Delete sync mapping'
                              variant='ghost'
                              onClick={() => {
                                const current = (
                                  activeQuestion.settings.specific
                                    .masterFormSyncSettings || []
                                ).filter((_: any, idx: number) => idx !== rIdx)
                                updateNested('specific', {
                                  masterFormSyncSettings: current,
                                })
                              }}
                            />
                          </div>

                          <div className='space-y-2'>
                            <SettingRow
                              help='The field on this form that is matched or filled.'
                              label='Field on this form'
                            >
                              <InputSelect
                                placeholder='Select Form Field'
                                options={allQuestions
                                  .filter(
                                    (q) =>
                                      q.id !== activeQuestion.id &&
                                      !['DIVIDER', 'HEADING', 'LABEL'].includes(
                                        q.type,
                                      ),
                                  )
                                  .map((q) => ({
                                    id: q.id,
                                    name: q.label || 'Untitled',
                                  }))}
                                value={
                                  allQuestions
                                    .filter((q) => q.id !== activeQuestion.id)
                                    .map((q) => ({
                                      id: q.id,
                                      name: q.label || 'Untitled',
                                    }))
                                    .find((q) => q.id === row.formField) || null
                                }
                                onChange={(val) => {
                                  const current = [
                                    ...(activeQuestion.settings.specific
                                      .masterFormSyncSettings || []),
                                  ]
                                  current[rIdx] = {
                                    ...current[rIdx],
                                    formField: val?.id ? String(val.id) : '',
                                  }
                                  updateNested('specific', {
                                    masterFormSyncSettings: current,
                                  })
                                }}
                              />
                            </SettingRow>

                            <div className='flex items-center gap-1.5 py-0.5 text-accent-primary'>
                              <Icon
                                className='size-3.5 shrink-0'
                                name='lucide:arrow-down'
                              />
                              <span className='text-[10px] font-medium text-gray-10'>
                                Populates from Master Field
                              </span>
                            </div>

                            <div>
                              <InputSelect
                                options={searchMasterFields}
                                placeholder='Select a master column'
                                value={
                                  searchMasterFields.find(
                                    (col: any) => col.id === row.masterField,
                                  ) || null
                                }
                                onChange={(val) => {
                                  const current = [
                                    ...(activeQuestion.settings.specific
                                      .masterFormSyncSettings || []),
                                  ]
                                  current[rIdx] = {
                                    ...current[rIdx],
                                    masterField: val?.id ? String(val.id) : '',
                                  }
                                  updateNested('specific', {
                                    masterFormSyncSettings: current,
                                  })
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      {/* 5. APPEARANCE & STYLING */}
      {!isLongText && (
        <SettingsSection
          icon='lucide:palette'
          isOpen={openAppearance}
          openTab={fieldTab}
          title='Appearance'
          variant='premium'
          onToggle={() => setOpenAppearance(!openAppearance)}
        >
          <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
            <div className='grid grid-cols-2 gap-3'>
              <InputText
                description='A small icon shown in front of the box.'
                label='Icon before the value'
                placeholder='lucide:user'
                value={activeQuestion.settings.specific.prefixIcon || ''}
                leftSection={
                  activeQuestion.settings.specific.prefixIcon ? (
                    <Icon
                      height={14}
                      name={activeQuestion.settings.specific.prefixIcon}
                      width={14}
                    />
                  ) : null
                }
                onChange={(val: string) =>
                  updateNested('specific', { prefixIcon: val })
                }
              />
              <InputText
                description='A small icon shown after the box.'
                label='Icon after the value'
                placeholder='lucide:info'
                value={activeQuestion.settings.specific.suffixIcon || ''}
                rightSection={
                  activeQuestion.settings.specific.suffixIcon ? (
                    <Icon
                      height={14}
                      name={activeQuestion.settings.specific.suffixIcon}
                      width={14}
                    />
                  ) : null
                }
                onChange={(val: string) =>
                  updateNested('specific', { suffixIcon: val })
                }
              />
            </div>

            {!isNumber && !isDate && !isDateTime && !isSelect && (
              <InputText
                description='Format typed text automatically, for example (999) 999-9999.'
                label='Input pattern'
                placeholder='e.g. (###) ###-####'
                value={activeQuestion.settings.specific.inputMask || ''}
                onChange={(val: string) =>
                  updateNested('specific', { inputMask: val })
                }
              />
            )}

            <SettingRow
              help='How the input box looks: outlined, filled or minimal.'
              label='Box style'
            >
              <SegmentedControl
                className='w-full border border-gray-3 bg-surface'
                size='xs'
                value={activeQuestion.settings.specific.variant || 'default'}
                data={[
                  { label: 'Outlined', value: 'default' },
                  { label: 'Filled', value: 'filled' },
                  { label: 'Minimal', value: 'unstyled' },
                ]}
                onChange={(v) => updateNested('specific', { variant: v })}
              />
            </SettingRow>

            {isDivider && (
              <div className='space-y-4 pt-2'>
                <Divider className='border-gray-3' />
                <SettingRow
                  help='Choose how the divider line looks.'
                  label='Line style'
                >
                  <SegmentedControl
                    className='border border-gray-3 bg-surface'
                    size='xs'
                    fullWidth
                    data={[
                      { label: 'Solid', value: 'SOLID' },
                      { label: 'Dashed', value: 'DASHED' },
                      { label: 'Dotted', value: 'DOTTED' },
                      { label: 'Double', value: 'DOUBLE' },
                    ]}
                    value={
                      activeQuestion.settings.specific.dividerType || 'SOLID'
                    }
                    onChange={(val) =>
                      updateNested('specific', { dividerType: val })
                    }
                  />
                </SettingRow>
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      {/* 6. ADVANCED SECTION */}
      <SettingsSection
        icon='lucide:zap'
        isOpen={openAdvanced}
        openTab={fieldTab}
        tab='setup'
        title='Advanced (for admins)'
        variant='premium'
        onToggle={() => setOpenAdvanced(!openAdvanced)}
      >
        <div className='animate-in fade-in slide-in-from-bottom-2 space-y-4 duration-300'>
          <div className='rounded-lg border border-gray-3 bg-surface p-3'>
            <div className='mb-1 text-xs font-bold tracking-wider text-gray-11 uppercase'>
              Field ID (for developers)
            </div>
            <div className='font-mono text-xs break-all text-gray-9'>
              {activeQuestion.id}
            </div>
          </div>

          <div className='space-y-2'>
            <SettingSwitchRow
              checked={activeQuestion.settings.specific.prefillFromUrl || false}
              title='Pre-fill from URL'
              onChange={(checked) =>
                updateNested('specific', { prefillFromUrl: checked })
              }
            />

            <SettingSwitchRow
              checked={activeQuestion.settings.specific.uniqueCheck || false}
              title='Unique Value Check'
              onChange={(checked) =>
                updateNested('specific', { uniqueCheck: checked })
              }
            />
          </div>
        </div>
      </SettingsSection>

      {/* 7. LOGIC SECTION */}
      {!isDivider && (
        <SettingsSection
          icon='lucide:split'
          isOpen={openLogic}
          openTab={fieldTab}
          tab='rules'
          title='Show or hide this field or panels'
          variant='premium'
          onToggle={() => setOpenLogic(!openLogic)}
        >
          <div className='animate-in fade-in slide-in-from-bottom-2 space-y-3 duration-300'>
            {logicRules.length === 0 ? (
              <div className='rounded-xl border border-gray-2 bg-surface p-4 text-center'>
                <div className='mb-1 text-13 font-medium text-gray-11'>
                  No rules yet
                </div>
                <div className='mb-3 text-[11px] text-gray-9'>
                  Set rules to show or hide this field based on other responses.
                </div>
                {logicFieldOptions.length === 0 ? (
                  <div className='text-[11px] text-gray-9 italic'>
                    Add another field to this form to create a rule.
                  </div>
                ) : (
                  <Button
                    color='primary'
                    size='xs'
                    variant='subtle'
                    leftSection={
                      <Icon height={12} name='lucide:plus' width={12} />
                    }
                    onClick={addLogicRule}
                  >
                    Add Rule
                  </Button>
                )}
              </div>
            ) : (
              <div className='space-y-2.5'>
                {logicRules.map((rule, idx) => {
                  const needsValue = !['EMPTY', 'NOT_EMPTY'].includes(
                    rule.condition,
                  )
                  const sourceField = allQuestions.find(
                    (q) => q.id === rule.fieldId,
                  )
                  const sourceOptions: Option[] =
                    sourceField &&
                    [
                      'SINGLE_CHOICE',
                      'MULTIPLE_CHOICE',
                      'SINGLE_SELECT',
                      'MULTI_SELECT',
                      'YES_NO_TOGGLE',
                    ].includes(sourceField.type)
                      ? getFieldOptions(sourceField).map((o) => ({
                          id: String(o.id ?? o.name),
                          name: String(o.name ?? o.id),
                        }))
                      : []
                  return (
                    <div
                      className='space-y-2 rounded-xl border border-gray-3 bg-surface p-3 shadow-sm'
                      key={rule.id}
                    >
                      <div className='flex items-center justify-between'>
                        <span className='text-[10px] font-bold tracking-wider text-gray-9 uppercase'>
                          {idx === 0 ? 'If' : 'And if'}
                        </span>
                        <button
                          className='text-gray-8 transition-colors hover:text-red-9'
                          title='Remove rule'
                          onClick={() => removeLogicRule(rule.id)}
                        >
                          <Icon height={13} name='lucide:x' width={13} />
                        </button>
                      </div>

                      <InputSelect
                        options={logicFieldOptions}
                        placeholder='Select a field'
                        searchable
                        value={
                          logicFieldOptions.find(
                            (o) => o.id === rule.fieldId,
                          ) || null
                        }
                        onChange={(val) =>
                          val &&
                          updateLogicRule(rule.id, {
                            fieldId: String(val.id),
                            value: '',
                          })
                        }
                      />

                      <div
                        className={cn(
                          'grid gap-2',
                          needsValue ? 'grid-cols-2' : 'grid-cols-1',
                        )}
                      >
                        <InputSelect
                          options={logicConditionOptions}
                          value={
                            logicConditionOptions.find(
                              (o) => o.id === rule.condition,
                            ) || logicConditionOptions[0]
                          }
                          onChange={(val) =>
                            val &&
                            updateLogicRule(rule.id, {
                              condition: val.id as LogicRule['condition'],
                            })
                          }
                        />
                        {needsValue &&
                          (sourceOptions.length > 0 ? (
                            <InputSelect
                              options={sourceOptions}
                              placeholder='Select option'
                              value={
                                sourceOptions.find(
                                  (o) => o.name === rule.value,
                                ) || null
                              }
                              onChange={(val) =>
                                val &&
                                updateLogicRule(rule.id, {
                                  value: String(val.name),
                                })
                              }
                            />
                          ) : (
                            <InputText
                              placeholder='Value'
                              value={rule.value ?? ''}
                              onChange={(val: string) =>
                                updateLogicRule(rule.id, { value: val })
                              }
                            />
                          ))}
                      </div>

                      <div className='flex items-center gap-2 border-t border-dashed border-gray-3 pt-2'>
                        <span className='text-13 font-medium text-gray-11'>
                          Then
                        </span>
                        <div className='flex-1'>
                          <InputSelect
                            options={logicActionOptions}
                            value={
                              logicActionOptions.find(
                                (o) => o.id === rule.action,
                              ) || logicActionOptions[0]
                            }
                            onChange={(val) =>
                              val &&
                              updateLogicRule(rule.id, {
                                action: val.id as LogicRule['action'],
                              })
                            }
                          />
                        </div>
                        <span className='shrink-0 text-[11px] text-gray-9'>
                          this field
                        </span>
                      </div>
                    </div>
                  )
                })}

                <Button
                  className='w-full border border-dashed border-gray-2 bg-surface'
                  color='gray'
                  disabled={logicRules.length >= logicFieldOptions.length}
                  size='xs'
                  variant='subtle'
                  fullWidth
                  leftSection={
                    <Icon height={12} name='lucide:plus' width={12} />
                  }
                  onClick={addLogicRule}
                >
                  Add Another Rule
                </Button>
              </div>
            )}

            {!MASTER_NON_VALUE_TYPES.includes(activeQuestion.type) && (
              <div className='space-y-2.5 border-t border-gray-2 pt-3'>
                <div>
                  <div className='text-13 font-medium text-gray-11'>
                    Show or hide panels
                  </div>
                  <div className='text-11 text-gray-9'>
                    Show, hide, enable or disable a whole panel based on this
                    field&apos;s answer.
                  </div>
                </div>

                {panelRules.map(({ panelId, rule }) => {
                  const needsValue = !['EMPTY', 'NOT_EMPTY'].includes(
                    rule.condition,
                  )
                  return (
                    <div
                      className='space-y-2 rounded-xl border border-gray-3 bg-surface p-3 shadow-sm'
                      key={rule.id}
                    >
                      <div className='flex items-center justify-between'>
                        <span className='text-[10px] font-bold tracking-wider text-gray-9 uppercase'>
                          When this field
                        </span>
                        <button
                          className='text-gray-8 transition-colors hover:text-red-9'
                          title='Remove rule'
                          onClick={() => removePanelRule(panelId, rule.id)}
                        >
                          <Icon height={13} name='lucide:x' width={13} />
                        </button>
                      </div>

                      <div
                        className={cn(
                          'grid gap-2',
                          needsValue ? 'grid-cols-2' : 'grid-cols-1',
                        )}
                      >
                        <InputSelect
                          options={logicConditionOptions}
                          value={
                            logicConditionOptions.find(
                              (o) => o.id === rule.condition,
                            ) || logicConditionOptions[0]
                          }
                          onChange={(val) =>
                            val &&
                            updatePanelRule(panelId, rule.id, {
                              condition: val.id as LogicRule['condition'],
                            })
                          }
                        />
                        {needsValue &&
                          (ownValueOptions.length > 0 ? (
                            <InputSelect
                              options={ownValueOptions}
                              placeholder='Select option'
                              value={
                                ownValueOptions.find(
                                  (o) => o.name === rule.value,
                                ) || null
                              }
                              onChange={(val) =>
                                val &&
                                updatePanelRule(panelId, rule.id, {
                                  value: String(val.name),
                                })
                              }
                            />
                          ) : (
                            <InputText
                              placeholder='Value'
                              value={rule.value ?? ''}
                              onChange={(val: string) =>
                                updatePanelRule(panelId, rule.id, {
                                  value: val,
                                })
                              }
                            />
                          ))}
                      </div>

                      <div className='grid grid-cols-[auto_1fr_1fr] items-center gap-2 border-t border-dashed border-gray-3 pt-2'>
                        <span className='text-13 font-medium text-gray-11'>
                          Then
                        </span>
                        <InputSelect
                          options={panelActionOptions}
                          value={
                            panelActionOptions.find(
                              (o) => o.id === rule.action,
                            ) || panelActionOptions[0]
                          }
                          onChange={(val) =>
                            val &&
                            updatePanelRule(panelId, rule.id, {
                              action: val.id as LogicRule['action'],
                            })
                          }
                        />
                        <InputSelect
                          options={panelTargetOptions}
                          placeholder='Select a panel'
                          value={
                            panelTargetOptions.find((o) => o.id === panelId) ||
                            null
                          }
                          onChange={(val) =>
                            val && movePanelRule(panelId, String(val.id), rule)
                          }
                        />
                      </div>
                    </div>
                  )
                })}

                {panelTargetOptions.length === 0 ? (
                  <div className='text-[11px] text-gray-9 italic'>
                    Add another panel to this form to create a panel rule.
                  </div>
                ) : (
                  <Button
                    className='w-full border border-dashed border-gray-2 bg-surface'
                    color='gray'
                    size='xs'
                    variant='subtle'
                    fullWidth
                    leftSection={
                      <Icon height={12} name='lucide:plus' width={12} />
                    }
                    onClick={addPanelRule}
                  >
                    Add Panel Rule
                  </Button>
                )}
              </div>
            )}
          </div>
        </SettingsSection>
      )}
    </div>
  )
}

export default QuestionSettings
