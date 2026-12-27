import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import {
  Check,
  ColorField,
  FieldLabel,
  Group,
  IconToggleGroup,
  NumberField,
  SelectField,
} from './DesignerFields'
import {
  type AlignMode,
  type DocTemplate,
  evenWidths,
  fieldElementKind,
  findBoundField,
  FONT_FAMILIES,
  type FontFamily,
  getPageSize,
  isDataBound,
  joinFontName,
  matchPageSize,
  PAGE_SIZES,
  type SmartPart,
  smartTextPreview,
  splitFontName,
  type TemplateElement,
  type WorkflowField,
} from './designerModel'

type ElementUpdate = (el: TemplateElement) => TemplateElement
interface Props {
  element: TemplateElement | undefined
  fields: WorkflowField[]
  pageCount: number
  pageElements: TemplateElement[]
  pageIndex: number
  selectedCount: number
  template: DocTemplate
  /** Set in the template library, where the name is changed from the list. */
  fixedName?: string
  onAlign: (mode: AlignMode) => void
  onBind: (field: WorkflowField | null) => void
  onChange: (update: ElementUpdate, coalesceKey?: string) => void
  onCopyToAllPages: () => void
  onDelete: () => void
  onDistribute: (axis: 'horizontal' | 'vertical') => void
  onDuplicate: () => void
  onRename: (name: string) => void
  onTemplateChange: (
    update: (t: DocTemplate) => DocTemplate,
    coalesceKey?: string,
  ) => void
}

type TabId = 'data' | 'general' | 'logic' | 'style'

const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024

const readImage = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

const setKey =
  (key: string, value: unknown): ElementUpdate =>
  (el) => {
    const next = { ...el }
    if (value === undefined || value === '' || value === false) delete next[key]
    else next[key] = value
    return next
  }

const setStyle =
  (group: string, key: string, value: unknown): ElementUpdate =>
  (el) => {
    const style = { ...(el[group] || {}) }
    if (value === undefined || value === '') delete style[key]
    else style[key] = value
    // The renderer reads textColor, the canvas reads fontColor: keep both.
    if (key === 'fontColor') {
      if (value) style.textColor = value
      else delete style.textColor
    }
    return { ...el, [group]: style }
  }

export default function DesignerProperties(props: Props) {
  const {
    element: el,
    fields,
    pageCount,
    pageElements,
    selectedCount,
    onAlign,
    onBind,
    onChange,
    onCopyToAllPages,
    onDelete,
    onDistribute,
    onDuplicate,
    onRename,
  } = props
  const { t } = useLingui()
  const [tab, setTab] = useState<TabId>('general')
  const [nameDraft, setNameDraft] = useState(el?.name || '')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => setNameDraft(el?.name || ''), [el?.name])

  if (selectedCount > 1) {
    const aligns: { icon: string; id: AlignMode; title: string }[] = [
      { icon: 'lucide:align-start-vertical', id: 'left', title: t`Align left` },
      {
        icon: 'lucide:align-center-vertical',
        id: 'center',
        title: t`Align centre`,
      },
      { icon: 'lucide:align-end-vertical', id: 'right', title: t`Align right` },
      { icon: 'lucide:align-start-horizontal', id: 'top', title: t`Align top` },
      {
        icon: 'lucide:align-center-horizontal',
        id: 'middle',
        title: t`Align middle`,
      },
      {
        icon: 'lucide:align-end-horizontal',
        id: 'bottom',
        title: t`Align bottom`,
      },
    ]
    return (
      <div className='space-y-3 p-4'>
        <div className='text-14 font-semibold text-gray-12'>{t`${selectedCount} elements selected`}</div>
        <Group title={t`Align`}>
          <div className='flex flex-wrap gap-1.5'>
            {aligns.map((a) => (
              <IconButton
                ariaLabel={a.title}
                icon={a.icon}
                key={a.id}
                size='md'
                tooltip={a.title}
                variant='outline'
                onClick={() => onAlign(a.id)}
              />
            ))}
          </div>
        </Group>
        <Group title={t`Distribute`}>
          <div className='flex gap-1.5'>
            <Button
              disabled={selectedCount < 3}
              icon='lucide:align-horizontal-space-around'
              label={t`Horizontally`}
              size='sm'
              variant='outline'
              onClick={() => onDistribute('horizontal')}
            />
            <Button
              disabled={selectedCount < 3}
              icon='lucide:align-vertical-space-around'
              label={t`Vertically`}
              size='sm'
              variant='outline'
              onClick={() => onDistribute('vertical')}
            />
          </div>
        </Group>
        <div className='flex gap-2'>
          <Button
            icon='lucide:copy'
            label={t`Duplicate`}
            size='sm'
            variant='outline'
            onClick={onDuplicate}
          />
          <Button
            color='red'
            icon='lucide:trash-2'
            label={t`Delete`}
            size='sm'
            variant='outline'
            onClick={onDelete}
          />
        </div>
      </div>
    )
  }

  if (!el) {
    return (
      <div className='p-4'>
        <PageSettings {...props} />
      </div>
    )
  }

  const bound = isDataBound(el)
  const dataKey = String(el.dataKey ?? '')
  const boundField = findBoundField(el, fields)
  const boundName = boundField?.label || String(el.dataKey ?? '')
  const isText = ['text', 'multiVariableText', 'smartText'].includes(el.type)
  const isTable = el.type === 'table'
  const isImage = el.type === 'image'
  const isSmart = el.type === 'smartText'
  const canBind = (isText && !isSmart) || isTable || isImage
  const compatibleFields = fields.filter((f) => {
    const kind = fieldElementKind(f)
    if (isTable) return kind === 'table'
    if (isImage) return kind === 'image'
    return kind === 'text' || kind === 'multiLineText'
  })

  const tabs: { id: TabId; label: string }[] = [
    { id: 'general', label: t`General` },
    ...(el.type !== 'container'
      ? [{ id: 'style' as TabId, label: t`Style` }]
      : []),
    ...(canBind || isSmart ? [{ id: 'data' as TabId, label: t`Data` }] : []),
    { id: 'logic', label: t`Logic` },
  ]
  const activeTab = tabs.some((x) => x.id === tab) ? tab : 'general'

  const uploadImage = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      showToast({
        message: t`Choose a PNG, JPG or SVG image.`,
        variant: 'error',
      })
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showToast({
        message: t`The image is larger than 1.5 MB. Use a smaller file.`,
        variant: 'error',
      })
      return
    }
    const dataUrl = await readImage(file)
    onChange(setKey('content', dataUrl))
  }

  const flowOptions = [
    { id: '', name: t`Fixed position` },
    ...pageElements
      .filter((x) => x.name !== el.name)
      .map((x) => ({ id: x.name, name: x.name })),
  ]

  return (
    <div className='flex h-full flex-col'>
      <div className='border-b border-gray-4 px-4 pt-3'>
        <div className='mb-2 flex items-center gap-2'>
          <span className='rounded bg-gray-3 px-1.5 py-0.5 text-11 font-medium text-gray-11 uppercase'>
            {el.type}
          </span>
          {bound && (
            <span className='flex items-center gap-1 rounded bg-primary-3 px-1.5 py-0.5 text-11 font-medium text-primary-11'>
              <Icon className='size-3' name='lucide:link' />
              {t`Workflow field`}
            </span>
          )}
          <div className='ml-auto flex'>
            <IconButton
              ariaLabel={t`Duplicate`}
              icon='lucide:copy'
              size='sm'
              tooltip={t`Duplicate (Ctrl+D)`}
              variant='ghost'
              onClick={onDuplicate}
            />
            <IconButton
              ariaLabel={t`Delete`}
              color='red'
              icon='lucide:trash-2'
              size='sm'
              tooltip={t`Delete`}
              variant='ghost'
              onClick={onDelete}
            />
          </div>
        </div>
        <div className='flex gap-4'>
          {tabs.map((x) => (
            <button
              key={x.id}
              type='button'
              className={cn(
                '-mb-px border-b-2 pb-2 text-12 font-semibold tracking-wide uppercase transition-colors',
                activeTab === x.id
                  ? 'border-primary-9 text-primary-11'
                  : 'border-transparent text-gray-10 hover:text-gray-12',
              )}
              onClick={() => setTab(x.id)}
            >
              {x.label}
            </button>
          ))}
        </div>
      </div>

      <div className='min-h-0 flex-1 space-y-3 overflow-y-auto bg-gray-1 p-4'>
        {activeTab === 'general' && (
          <>
            <Group>
              <div>
                <FieldLabel>{t`Name`}</FieldLabel>
                <InputText
                  value={nameDraft}
                  onBlur={() => {
                    const next = nameDraft.trim()
                    if (!next || next === el.name) return setNameDraft(el.name)
                    if (pageElements.some((x) => x.name === next)) {
                      showToast({
                        message: t`Another element on this page already uses that name.`,
                        variant: 'error',
                      })
                      return setNameDraft(el.name)
                    }
                    onRename(next)
                  }}
                  onChange={setNameDraft}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && (e.target as HTMLInputElement).blur()
                  }
                />
              </div>
            </Group>
            {isText && !isSmart && (
              <Group title={t`Text`}>
                {bound ? (
                  <div className='flex gap-2 rounded-md border border-primary-5 bg-primary-2 px-2.5 py-2 text-12 leading-5 text-primary-11'>
                    <Icon
                      className='mt-0.5 size-4 shrink-0'
                      name='lucide:lock'
                    />
                    <span>
                      {t`Filled from the workflow field "${boundName}" when the PDF is generated.`}
                    </span>
                  </div>
                ) : (
                  <>
                    <InputTextarea
                      minRows={2}
                      placeholder={t`Type the text to print`}
                      value={String(el.content ?? '')}
                      autosize
                      onChange={(v) =>
                        onChange((c) => ({ ...c, content: v }), 'content')
                      }
                    />
                    <p className='text-11 text-gray-10'>
                      {t`Tip: double-click the text on the page to type straight into it.`}
                    </p>
                  </>
                )}
              </Group>
            )}
            <Group title={t`Position & size (mm)`}>
              <div className='grid grid-cols-2 gap-2'>
                <NumberField
                  label='X'
                  value={el.position.x}
                  onChange={(v) =>
                    onChange(
                      (c) => ({ ...c, position: { ...c.position, x: v ?? 0 } }),
                      'x',
                    )
                  }
                />
                {el.flowAfter ? (
                  <NumberField
                    label={t`Gap below (mm)`}
                    min={0}
                    value={Number(el.flowGap) || 0}
                    onChange={(v) =>
                      onChange(setKey('flowGap', v ?? 0), 'flowGap')
                    }
                  />
                ) : (
                  <NumberField
                    label='Y'
                    value={el.position.y}
                    onChange={(v) =>
                      onChange(
                        (c) => ({
                          ...c,
                          position: { ...c.position, y: v ?? 0 },
                        }),
                        'y',
                      )
                    }
                  />
                )}
                <NumberField
                  label={t`Width`}
                  min={1}
                  value={Number(el.width) || undefined}
                  onChange={(v) => onChange(setKey('width', v ?? 1), 'w')}
                />
                <NumberField
                  label={t`Height`}
                  min={1}
                  value={Number(el.height) || undefined}
                  onChange={(v) => onChange(setKey('height', v), 'h')}
                />
              </div>
              {isTable && !el.height && (
                <p className='text-11 text-gray-10'>{t`No height: the table grows with its rows.`}</p>
              )}
              <div className='grid grid-cols-2 gap-2'>
                <NumberField
                  label={t`Rotate (°)`}
                  max={360}
                  min={-360}
                  step={1}
                  value={Number(el.rotate) || 0}
                  onChange={(v) =>
                    onChange(setKey('rotate', v || undefined), 'rotate')
                  }
                />
                <NumberField
                  label={t`Opacity`}
                  max={1}
                  min={0}
                  step={0.05}
                  value={el.opacity != null ? Number(el.opacity) : 1}
                  onChange={(v) =>
                    onChange(
                      setKey('opacity', v == null || v >= 1 ? undefined : v),
                      'opacity',
                    )
                  }
                />
              </div>
            </Group>
            <Group title={t`Quick align on page`}>
              <div className='flex flex-wrap gap-1.5'>
                {(
                  [
                    ['left', 'lucide:align-start-vertical', t`Left edge`],
                    [
                      'center',
                      'lucide:align-center-vertical',
                      t`Centre horizontally`,
                    ],
                    ['right', 'lucide:align-end-vertical', t`Right edge`],
                    ['top', 'lucide:align-start-horizontal', t`Top edge`],
                    [
                      'middle',
                      'lucide:align-center-horizontal',
                      t`Centre vertically`,
                    ],
                    ['bottom', 'lucide:align-end-horizontal', t`Bottom edge`],
                  ] as [AlignMode, string, string][]
                ).map(([id, icon, title]) => (
                  <IconButton
                    ariaLabel={title}
                    icon={icon}
                    key={id}
                    size='md'
                    tooltip={title}
                    variant='outline'
                    onClick={() => onAlign(id)}
                  />
                ))}
              </div>
            </Group>
          </>
        )}

        {activeTab === 'style' && isText && (
          <>
            <Group title={t`Text`}>
              <FontControls
                fontName={el.fontName}
                fontSize={el.fontSize}
                onFont={(f) => onChange(setKey('fontName', f))}
                onSize={(s) => onChange(setKey('fontSize', s), 'fontSize')}
              />
              <ColorField
                allowEmpty={false}
                label={t`Text colour`}
                value={el.fontColor}
                onChange={(v) => onChange(setKey('fontColor', v))}
              />
              <div className='flex flex-wrap gap-3'>
                <IconToggleGroup
                  label={t`Horizontal`}
                  value={el.alignment || 'left'}
                  options={[
                    { icon: 'lucide:align-left', id: 'left', title: t`Left` },
                    {
                      icon: 'lucide:align-center',
                      id: 'center',
                      title: t`Centre`,
                    },
                    {
                      icon: 'lucide:align-right',
                      id: 'right',
                      title: t`Right`,
                    },
                    {
                      icon: 'lucide:align-justify',
                      id: 'justify',
                      title: t`Justify`,
                    },
                  ]}
                  onChange={(v) =>
                    onChange(setKey('alignment', v === 'left' ? undefined : v))
                  }
                />
                <IconToggleGroup
                  label={t`Vertical`}
                  value={el.verticalAlignment || 'top'}
                  options={[
                    {
                      icon: 'lucide:arrow-up-to-line',
                      id: 'top',
                      title: t`Top`,
                    },
                    {
                      icon: 'lucide:fold-vertical',
                      id: 'middle',
                      title: t`Middle`,
                    },
                    {
                      icon: 'lucide:arrow-down-to-line',
                      id: 'bottom',
                      title: t`Bottom`,
                    },
                  ]}
                  onChange={(v) => onChange(setKey('verticalAlignment', v))}
                />
              </div>
              <div className='grid grid-cols-2 gap-2'>
                <NumberField
                  label={t`Line spacing`}
                  max={4}
                  min={0.5}
                  step={0.05}
                  value={Number(el.lineHeight) || 1}
                  onChange={(v) =>
                    onChange(
                      setKey('lineHeight', v === 1 ? undefined : v),
                      'lineHeight',
                    )
                  }
                />
                <NumberField
                  label={t`Letter spacing`}
                  max={20}
                  min={-2}
                  step={0.1}
                  value={Number(el.characterSpacing) || 0}
                  onChange={(v) =>
                    onChange(
                      setKey('characterSpacing', v || undefined),
                      'charSpacing',
                    )
                  }
                />
              </div>
            </Group>
            <Group title={t`Box`}>
              <ColorField
                label={t`Background`}
                value={el.backgroundColor}
                onChange={(v) => onChange(setKey('backgroundColor', v))}
              />
              <Check
                checked={!!el.boxed}
                description={t`Draws a bordered box with padding around the text`}
                label={t`Boxed`}
                onChange={(v) => onChange(setKey('boxed', v || undefined))}
              />
              {el.boxed && (
                <div className='grid grid-cols-2 gap-2'>
                  <ColorField
                    label={t`Box fill`}
                    value={el.boxBackgroundColor}
                    onChange={(v) => onChange(setKey('boxBackgroundColor', v))}
                  />
                  <ColorField
                    label={t`Box border`}
                    value={el.boxBorderColor}
                    onChange={(v) => onChange(setKey('boxBorderColor', v))}
                  />
                  <NumberField
                    label={t`Box padding`}
                    min={0}
                    value={Number(el.boxPadding) || 0}
                    onChange={(v) =>
                      onChange(setKey('boxPadding', v), 'boxPadding')
                    }
                  />
                </div>
              )}
            </Group>
          </>
        )}

        {activeTab === 'style' && isTable && (
          <>
            <Group title={t`Table`}>
              <div className='flex flex-wrap gap-x-4 gap-y-2'>
                <Check
                  checked={el.showHead !== false}
                  label={t`Show header`}
                  onChange={(v) => onChange((c) => ({ ...c, showHead: v }))}
                />
                <Check
                  checked={!!el.repeatHead}
                  description={t`Header repeats when rows spill onto the next page`}
                  label={t`Repeat header`}
                  onChange={(v) =>
                    onChange(setKey('repeatHead', v || undefined))
                  }
                />
              </div>
              <div className='grid grid-cols-2 gap-2'>
                <ColorField
                  label={t`Border colour`}
                  value={el.tableStyles?.borderColor}
                  onChange={(v) =>
                    onChange(setStyle('tableStyles', 'borderColor', v))
                  }
                />
                <NumberField
                  label={t`Border width`}
                  min={0}
                  step={0.1}
                  value={Number(el.tableStyles?.borderWidth) || 0}
                  onChange={(v) =>
                    onChange(
                      setStyle('tableStyles', 'borderWidth', v),
                      'tableBorder',
                    )
                  }
                />
              </div>
            </Group>
            <TableColumns
              bound={bound && !!boundField?.columns?.length}
              el={el}
              onChange={onChange}
            />
            {(['headStyles', 'bodyStyles'] as const).map((group) => (
              <Group
                key={group}
                title={group === 'headStyles' ? t`Header style` : t`Row style`}
              >
                <FontControls
                  fontName={el[group]?.fontName}
                  fontSize={el[group]?.fontSize}
                  onFont={(f) => onChange(setStyle(group, 'fontName', f))}
                  onSize={(s) =>
                    onChange(setStyle(group, 'fontSize', s), `${group}-size`)
                  }
                />
                <div className='grid grid-cols-2 gap-2'>
                  <ColorField
                    label={t`Text colour`}
                    value={el[group]?.fontColor || el[group]?.textColor}
                    onChange={(v) => onChange(setStyle(group, 'fontColor', v))}
                  />
                  <ColorField
                    label={t`Background`}
                    value={el[group]?.backgroundColor}
                    onChange={(v) =>
                      onChange(setStyle(group, 'backgroundColor', v))
                    }
                  />
                  {group === 'bodyStyles' && (
                    <ColorField
                      label={t`Alternate rows`}
                      value={el.bodyStyles?.alternateBackgroundColor}
                      onChange={(v) =>
                        onChange(
                          setStyle('bodyStyles', 'alternateBackgroundColor', v),
                        )
                      }
                    />
                  )}
                </div>
                <IconToggleGroup
                  label={t`Alignment`}
                  value={el[group]?.alignment || 'left'}
                  options={[
                    { icon: 'lucide:align-left', id: 'left', title: t`Left` },
                    {
                      icon: 'lucide:align-center',
                      id: 'center',
                      title: t`Centre`,
                    },
                    {
                      icon: 'lucide:align-right',
                      id: 'right',
                      title: t`Right`,
                    },
                  ]}
                  onChange={(v) =>
                    onChange(
                      setStyle(
                        group,
                        'alignment',
                        v === 'left' ? undefined : v,
                      ),
                    )
                  }
                />
              </Group>
            ))}
          </>
        )}

        {activeTab === 'style' &&
          (el.type === 'line' || el.type === 'rectangle') && (
            <Group title={el.type === 'line' ? t`Line` : t`Rectangle`}>
              {el.type === 'line' ? (
                <div className='grid grid-cols-2 gap-2'>
                  <ColorField
                    allowEmpty={false}
                    label={t`Colour`}
                    value={el.color}
                    onChange={(v) => onChange(setKey('color', v))}
                  />
                  <NumberField
                    label={t`Thickness (pt)`}
                    min={0.5}
                    step={0.25}
                    value={Number(el.lineWidth) || 1}
                    onChange={(v) =>
                      onChange(setKey('lineWidth', v), 'lineWidth')
                    }
                  />
                </div>
              ) : (
                <div className='grid grid-cols-2 gap-2'>
                  <ColorField
                    label={t`Fill`}
                    value={el.backgroundColor}
                    onChange={(v) => onChange(setKey('backgroundColor', v))}
                  />
                  <ColorField
                    label={t`Border`}
                    value={el.borderColor}
                    onChange={(v) => onChange(setKey('borderColor', v))}
                  />
                  <NumberField
                    label={t`Border width`}
                    min={0}
                    step={0.25}
                    value={Number(el.borderWidth) || 0}
                    onChange={(v) =>
                      onChange(
                        setKey('borderWidth', v || undefined),
                        'borderWidth',
                      )
                    }
                  />
                </div>
              )}
            </Group>
          )}

        {activeTab === 'style' && isImage && (
          <Group title={t`Image`}>
            <p className='text-12 text-gray-10'>{t`The image keeps its proportions inside the box.`}</p>
            <Button
              icon='lucide:upload'
              label={el.content ? t`Replace image` : t`Upload image`}
              size='sm'
              variant='outline'
              onClick={() => fileRef.current?.click()}
            />
          </Group>
        )}

        {activeTab === 'data' && isSmart && (
          <SmartTextParts el={el} fields={fields} onChange={onChange} />
        )}

        {activeTab === 'data' && canBind && (
          <>
            <Group title={t`Value source`}>
              <div className='grid grid-cols-2 gap-1 rounded-md bg-gray-3 p-1'>
                {[
                  {
                    active: !bound,
                    label: t`Static`,
                    onClick: () => bound && onBind(null),
                  },
                  {
                    active: bound,
                    label: t`Workflow field`,
                    onClick: () => {
                      if (bound) return
                      if (!compatibleFields.length) {
                        showToast({
                          message: t`The workflow form has no field of this kind.`,
                          variant: 'error',
                        })
                        return
                      }
                      onBind(compatibleFields[0])
                    },
                  },
                ].map((o) => (
                  <button
                    key={o.label}
                    type='button'
                    className={cn(
                      'rounded px-2 py-1.5 text-12 font-medium transition-colors',
                      o.active
                        ? 'bg-white text-primary-11 shadow-sm'
                        : 'text-gray-11 hover:text-gray-12',
                    )}
                    onClick={o.onClick}
                  >
                    {o.label}
                  </button>
                ))}
              </div>

              {bound ? (
                <>
                  <div>
                    <FieldLabel>{t`Workflow field`}</FieldLabel>
                    <InputSelect
                      options={compatibleFields.map((f) => ({
                        id: f.id,
                        name: f.label,
                      }))}
                      placeholder={
                        el.dataKey ? String(el.dataKey) : t`Choose a field`
                      }
                      value={
                        boundField
                          ? { id: boundField.id, name: boundField.label }
                          : null
                      }
                      onChange={(o) => {
                        const f = compatibleFields.find((x) => x.id === o?.id)
                        if (f) onBind(f)
                      }}
                    />
                  </div>
                  {!boundField && (
                    <p className='text-11 text-orange-11'>
                      {t`Mapped by data key "${dataKey}", which is not a field of this workflow's form.`}
                    </p>
                  )}
                  <div className='flex gap-2 rounded-md border border-primary-5 bg-primary-2 px-2.5 py-2 text-12 leading-5 text-primary-11'>
                    <Icon
                      className='mt-0.5 size-4 shrink-0'
                      name='lucide:lock'
                    />
                    <span>
                      {isTable
                        ? t`Rows come from the request when the PDF is generated.`
                        : t`The value comes from the request when the PDF is generated, so it can't be typed here or in the template JSON.`}
                    </span>
                  </div>
                  {isText && (
                    <div>
                      <FieldLabel>{t`Value`}</FieldLabel>
                      <InputText
                        value={`{${boundField?.label || el.dataKey}}`}
                        disabled
                        readOnly
                        onChange={() => undefined}
                      />
                    </div>
                  )}
                  {isImage && (
                    <div className='space-y-1.5'>
                      <p className='text-12 text-gray-10'>{t`Optional image shown when the request has none:`}</p>
                      <div className='flex gap-2'>
                        <Button
                          icon='lucide:upload'
                          size='xs'
                          variant='outline'
                          label={
                            el.content
                              ? t`Replace fallback`
                              : t`Upload fallback`
                          }
                          onClick={() => fileRef.current?.click()}
                        />
                        {el.content && (
                          <Button
                            color='red'
                            label={t`Remove`}
                            size='xs'
                            variant='ghost'
                            onClick={() =>
                              onChange(setKey('content', undefined))
                            }
                          />
                        )}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {isText && (
                    <div>
                      <FieldLabel>{t`Text`}</FieldLabel>
                      <InputTextarea
                        minRows={3}
                        placeholder={t`Type the text to print`}
                        value={String(el.content ?? '')}
                        autosize
                        onChange={(v) =>
                          onChange(
                            setKey('content', v === '' ? '' : v),
                            'content',
                          )
                        }
                      />
                    </div>
                  )}
                  {isImage && (
                    <div className='space-y-2'>
                      {el.content ? (
                        <img
                          alt={el.name}
                          className='max-h-32 w-full rounded border border-gray-4 bg-white object-contain'
                          src={el.content}
                        />
                      ) : (
                        <p className='text-12 text-gray-10'>{t`No image yet.`}</p>
                      )}
                      <div className='flex gap-2'>
                        <Button
                          icon='lucide:upload'
                          size='sm'
                          variant='outline'
                          label={
                            el.content ? t`Replace image` : t`Upload image`
                          }
                          onClick={() => fileRef.current?.click()}
                        />
                        {el.content && (
                          <Button
                            color='red'
                            label={t`Remove`}
                            size='sm'
                            variant='ghost'
                            onClick={() =>
                              onChange(setKey('content', undefined))
                            }
                          />
                        )}
                      </div>
                    </div>
                  )}
                  {isTable && (
                    <p className='text-12 text-gray-10'>{t`A static table prints only its header. Map it to a workflow table field to fill its rows.`}</p>
                  )}
                  {isText && (
                    <Check
                      checked={!!el.readOnly}
                      description={t`Always print this text, never replace it with request data`}
                      label={t`Fixed label`}
                      onChange={(v) =>
                        onChange(setKey('readOnly', v || undefined))
                      }
                    />
                  )}
                </>
              )}
            </Group>
            {isText && (
              <Group title={t`Format`}>
                <SelectField<string>
                  label={t`Show value as`}
                  value={String(el.format || '')}
                  options={[
                    { id: '', name: t`As entered` },
                    { id: 'money', name: t`Money (1,234.50)` },
                  ]}
                  onChange={(v) => onChange(setKey('format', v || undefined))}
                />
              </Group>
            )}
          </>
        )}

        {activeTab === 'logic' && (
          <>
            <Group title={t`Pages`}>
              <Check
                checked={!!el.keepOnEveryPage}
                description={t`New pages start with a copy of this element. Each page's copy can then be changed or left as is.`}
                label={t`Keep on every page`}
                onChange={(v) =>
                  onChange(setKey('keepOnEveryPage', v || undefined))
                }
              />
              {pageCount > 1 && (
                <Button
                  icon='lucide:copy-plus'
                  label={t`Copy to all other pages now`}
                  size='sm'
                  variant='outline'
                  onClick={onCopyToAllPages}
                />
              )}
            </Group>
            <Group title={t`Visibility`}>
              <Check
                checked={!!el.hideIfEmpty}
                description={t`Skip this element when its value is empty`}
                label={t`Hide if empty`}
                onChange={(v) =>
                  onChange(setKey('hideIfEmpty', v || undefined))
                }
              />
              {isText && (
                <Check
                  checked={!!el.dynamicHeight}
                  description={t`Long values make the box taller instead of being cut off`}
                  label={t`Grow with content`}
                  onChange={(v) =>
                    onChange(setKey('dynamicHeight', v || undefined))
                  }
                />
              )}
            </Group>
            <Group title={t`Flow`}>
              <SelectField<string>
                label={t`Place after`}
                options={flowOptions}
                value={String(el.flowAfter || '')}
                onChange={(v) =>
                  onChange(
                    v
                      ? (c) => ({ ...c, flowAfter: v, flowGap: c.flowGap ?? 4 })
                      : (c) => {
                          const next = { ...c }
                          delete next.flowAfter
                          delete next.flowGap
                          return next
                        },
                  )
                }
              />
              {el.flowAfter && (
                <NumberField
                  label={t`Gap (mm)`}
                  min={0}
                  value={Number(el.flowGap) || 0}
                  onChange={(v) =>
                    onChange(setKey('flowGap', v ?? 0), 'flowGap')
                  }
                />
              )}
              <p className='text-11 text-gray-10'>{t`A flowing element moves down when the element above it grows, for example below a long table.`}</p>
            </Group>
          </>
        )}

        <input
          accept='image/png,image/jpeg,image/svg+xml,image/webp'
          className='hidden'
          ref={fileRef}
          type='file'
          onChange={(e) => {
            void uploadImage(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}

function FontControls({
  fontName,
  fontSize,
  onFont,
  onSize,
}: {
  fontName: unknown
  fontSize: unknown
  onFont: (fontName: string) => void
  onSize: (size: number | undefined) => void
}) {
  const { t } = useLingui()
  const font = splitFontName(fontName)
  return (
    <>
      <div className='grid grid-cols-[1fr_88px] gap-2'>
        <SelectField<FontFamily>
          label={t`Font`}
          options={FONT_FAMILIES.map((f) => ({ id: f, name: f }))}
          value={font.family}
          onChange={(family) =>
            onFont(joinFontName(family, font.bold, font.italic))
          }
        />
        <NumberField
          label={t`Size (pt)`}
          max={96}
          min={4}
          value={Number(fontSize) || undefined}
          onChange={onSize}
        />
      </div>
      <div className='flex gap-1.5'>
        {[
          {
            active: font.bold,
            icon: 'lucide:bold',
            key: 'bold',
            title: t`Bold`,
          },
          {
            active: font.italic,
            icon: 'lucide:italic',
            key: 'italic',
            title: t`Italic`,
          },
        ].map((b) => (
          <button
            aria-pressed={b.active}
            key={b.key}
            title={b.title}
            type='button'
            className={cn(
              'flex size-8 items-center justify-center rounded-md border transition-colors active:scale-95',
              b.active
                ? 'border-primary-8 bg-primary-3 text-primary-11'
                : 'border-gray-6 text-gray-11 hover:bg-gray-3',
            )}
            onClick={() =>
              onFont(
                joinFontName(
                  font.family,
                  b.key === 'bold' ? !font.bold : font.bold,
                  b.key === 'italic' ? !font.italic : font.italic,
                ),
              )
            }
          >
            <Icon className='size-4' name={b.icon} />
          </button>
        ))}
      </div>
    </>
  )
}

function PageSettings({
  fixedName,
  pageCount,
  pageIndex,
  template,
  onTemplateChange,
}: Pick<
  Props,
  'fixedName' | 'onTemplateChange' | 'pageCount' | 'pageIndex' | 'template'
>) {
  const { t } = useLingui()
  const size = getPageSize(template)
  const pageNumber = pageIndex + 1
  const match = matchPageSize(size.width, size.height)
  const basePdf =
    template.basePdf && typeof template.basePdf === 'object'
      ? template.basePdf
      : {}
  const padding: number[] = Array.isArray(basePdf.padding)
    ? basePdf.padding
    : [0, 0, 0, 0]
  const setSize = (width: number, height: number) =>
    onTemplateChange(
      (tpl) => ({
        ...tpl,
        basePdf: {
          ...(tpl.basePdf && typeof tpl.basePdf === 'object'
            ? tpl.basePdf
            : {}),
          height,
          width,
        },
      }),
      'page-size',
    )
  return (
    <div className='space-y-3'>
      <div className='rounded-lg bg-primary-2 px-3 py-2.5 text-12 leading-5 text-primary-11'>
        {t`Select an element on the page to edit it. Shift + click selects several.`}
      </div>
      <Group title={t`Document`}>
        <div>
          <FieldLabel>{t`Template name`}</FieldLabel>
          {fixedName ? (
            <p className='text-13 break-words text-gray-12'>{fixedName}</p>
          ) : (
            <InputText
              value={String(template.template ?? '')}
              onChange={(v) =>
                onTemplateChange(
                  (tpl) => ({ ...tpl, template: v }),
                  'template-name',
                )
              }
            />
          )}
        </div>
        <p className='text-12 text-gray-10'>
          {t`Page ${pageNumber} of ${pageCount}`}
        </p>
      </Group>
      <Group title={t`Page size`}>
        <div className='grid grid-cols-2 gap-2'>
          <SelectField<string>
            label={t`Paper`}
            value={match.id}
            options={[
              ...PAGE_SIZES.map((p) => ({ id: p.id, name: p.id })),
              { id: 'Custom', name: t`Custom` },
            ]}
            onChange={(id) => {
              const preset = PAGE_SIZES.find((p) => p.id === id)
              if (!preset) return
              if (match.landscape) setSize(preset.height, preset.width)
              else setSize(preset.width, preset.height)
            }}
          />
          <SelectField<'landscape' | 'portrait'>
            label={t`Orientation`}
            value={match.landscape ? 'landscape' : 'portrait'}
            options={[
              { id: 'portrait', name: t`Portrait` },
              { id: 'landscape', name: t`Landscape` },
            ]}
            onChange={(o) => {
              const landscape = o === 'landscape'
              if (landscape === size.width > size.height) return
              setSize(size.height, size.width)
            }}
          />
          <NumberField
            label={t`Width (mm)`}
            min={20}
            value={size.width}
            onChange={(w) => w && setSize(w, size.height)}
          />
          <NumberField
            label={t`Height (mm)`}
            min={20}
            value={size.height}
            onChange={(h) => h && setSize(size.width, h)}
          />
        </div>
      </Group>
      <Group title={t`Page margins (mm)`}>
        <div className='grid grid-cols-4 gap-2'>
          {[t`Top`, t`Right`, t`Bottom`, t`Left`].map((label, i) => (
            <NumberField
              key={label}
              label={label}
              min={0}
              value={Number(padding[i]) || 0}
              onChange={(v) =>
                onTemplateChange((tpl) => {
                  const base =
                    tpl.basePdf && typeof tpl.basePdf === 'object'
                      ? tpl.basePdf
                      : {}
                  const next = [
                    ...(Array.isArray(base.padding)
                      ? base.padding
                      : [0, 0, 0, 0]),
                  ]
                  next[i] = v ?? 0
                  return { ...tpl, basePdf: { ...base, padding: next } }
                }, `padding-${i}`)
              }
            />
          ))}
        </div>
      </Group>
      <Group title={t`Shortcuts`}>
        <ul className='space-y-1 text-12 text-gray-11'>
          <li>{t`Arrow keys: move 1 mm (Shift: 5 mm)`}</li>
          <li>{t`Alt while dragging: no snapping`}</li>
          <li>{t`Ctrl+C / Ctrl+V: copy and paste, also to another page`}</li>
          <li>{t`Ctrl+D: duplicate · Delete: remove`}</li>
          <li>{t`Ctrl+Z / Ctrl+Y: undo and redo`}</li>
        </ul>
      </Group>
    </div>
  )
}

function SmartTextParts({
  el,
  fields,
  onChange,
}: {
  el: TemplateElement
  fields: WorkflowField[]
  onChange: Props['onChange']
}) {
  const { t } = useLingui()
  const parts: SmartPart[] = Array.isArray(el.parts) ? el.parts : []
  const textFields = fields.filter((f) => fieldElementKind(f) !== 'table')
  const write = (next: SmartPart[], key?: string) =>
    onChange((c) => ({ ...c, parts: next }), key)
  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= parts.length) return
    const next = [...parts]
    ;[next[i], next[j]] = [next[j], next[i]]
    write(next)
  }
  return (
    <Group title={t`Smart Text parts`}>
      <p className='text-12 leading-5 text-gray-10'>
        {t`Parts print one after another. Fixed text prints as typed; a field part prints the request value.`}
      </p>
      <div className='rounded-md border border-gray-4 bg-white px-2.5 py-2 text-12 text-gray-12'>
        {smartTextPreview(el, fields) || (
          <span className='text-gray-9 italic'>{t`Empty`}</span>
        )}
      </div>
      <div className='space-y-1.5'>
        {parts.map((part, i) => (
          <div className='flex items-center gap-1.5' key={i}>
            <Icon
              name={part.kind === 'field' ? 'lucide:link' : 'lucide:type'}
              className={cn(
                'size-4 shrink-0',
                part.kind === 'field' ? 'text-primary-10' : 'text-gray-10',
              )}
            />
            <div className='min-w-0 flex-1'>
              {part.kind === 'field' ? (
                <InputSelect
                  options={textFields.map((f) => ({ id: f.id, name: f.label }))}
                  placeholder={part.dataKey || t`Choose a field`}
                  value={
                    textFields.find((f) => f.id === part.sourceFieldId)
                      ? {
                          id: String(part.sourceFieldId),
                          name: textFields.find(
                            (f) => f.id === part.sourceFieldId,
                          )!.label,
                        }
                      : null
                  }
                  onChange={(o) => {
                    const f = textFields.find((x) => x.id === o?.id)
                    if (!f) return
                    const next = [...parts]
                    next[i] = {
                      dataKey: f.label,
                      kind: 'field',
                      sourceFieldId: f.id,
                    }
                    write(next)
                  }}
                />
              ) : (
                <InputText
                  placeholder={t`Fixed text`}
                  value={String(part.value ?? '')}
                  onChange={(v) => {
                    const next = [...parts]
                    next[i] = { kind: 'text', value: v }
                    write(next, `part-${i}`)
                  }}
                />
              )}
            </div>
            <IconButton
              ariaLabel={t`Move up`}
              disabled={i === 0}
              icon='lucide:arrow-up'
              size='xs'
              variant='ghost'
              onClick={() => move(i, -1)}
            />
            <IconButton
              ariaLabel={t`Move down`}
              disabled={i === parts.length - 1}
              icon='lucide:arrow-down'
              size='xs'
              variant='ghost'
              onClick={() => move(i, 1)}
            />
            <IconButton
              ariaLabel={t`Remove part`}
              color='red'
              icon='lucide:x'
              size='xs'
              variant='ghost'
              onClick={() => write(parts.filter((_, k) => k !== i))}
            />
          </div>
        ))}
      </div>
      <div className='flex gap-2'>
        <Button
          icon='lucide:type'
          label={t`Add text`}
          size='xs'
          variant='outline'
          onClick={() => write([...parts, { kind: 'text', value: ' ' }])}
        />
        <Button
          disabled={!textFields.length}
          icon='lucide:link'
          label={t`Add field`}
          size='xs'
          variant='outline'
          onClick={() => {
            const f = textFields[0]
            if (f)
              write([
                ...parts,
                { dataKey: f.label, kind: 'field', sourceFieldId: f.id },
              ])
          }}
        />
      </div>
    </Group>
  )
}

function TableColumns({
  bound,
  el,
  onChange,
}: {
  bound: boolean
  el: TemplateElement
  onChange: Props['onChange']
}) {
  const { t } = useLingui()
  const head: string[] = Array.isArray(el.head) ? el.head : []
  const columns: string[] = Array.isArray(el.columns) ? el.columns : [...head]
  const widths: number[] = Array.isArray(el.headWidthPercentages)
    ? el.headWidthPercentages
    : evenWidths(head.length)
  const total = Number(
    widths.reduce((s, w) => s + (Number(w) || 0), 0).toFixed(2),
  )

  const write = (
    nextHead: string[],
    nextCols: string[],
    nextWidths: number[],
    key?: string,
  ) =>
    onChange(
      (cur) => ({
        ...cur,
        columns: nextCols,
        head: nextHead,
        headWidthPercentages: nextWidths,
      }),
      key,
    )

  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= head.length) return
    const swap = <T,>(list: T[]) => {
      const next = [...list]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    }
    write(swap(head), swap(columns), swap(widths))
  }

  return (
    <Group title={t`Columns`}>
      <div className='grid grid-cols-[1fr_1fr_64px_auto] items-center gap-1.5 text-11 font-medium text-gray-10'>
        <span>{t`Header`}</span>
        <span>{t`Data key`}</span>
        <span>{t`Width %`}</span>
        <span />
      </div>
      <div className='space-y-1.5'>
        {head.map((h, i) => (
          <div
            className='grid grid-cols-[1fr_1fr_64px_auto] items-center gap-1.5'
            key={i}
          >
            <InputText
              value={h}
              onChange={(v) => {
                const next = [...head]
                next[i] = v
                write(next, columns, widths, `head-${i}`)
              }}
            />
            <InputText
              disabled={bound}
              tooltip={bound ? t`Set by the workflow table column` : undefined}
              value={columns[i] ?? ''}
              onChange={(v) => {
                const next = [...columns]
                next[i] = v
                write(head, next, widths, `col-${i}`)
              }}
            />
            <InputText
              value={String(widths[i] ?? '')}
              onChange={(v) => {
                const next = [...widths]
                next[i] = Number(v) || 0
                write(head, columns, next, `width-${i}`)
              }}
            />
            <div className='flex'>
              <IconButton
                ariaLabel={t`Move left`}
                disabled={i === 0}
                icon='lucide:arrow-up'
                size='xs'
                variant='ghost'
                onClick={() => move(i, -1)}
              />
              <IconButton
                ariaLabel={t`Move right`}
                disabled={i === head.length - 1}
                icon='lucide:arrow-down'
                size='xs'
                variant='ghost'
                onClick={() => move(i, 1)}
              />
              <IconButton
                ariaLabel={t`Remove column`}
                color='red'
                disabled={head.length <= 1}
                icon='lucide:x'
                size='xs'
                variant='ghost'
                onClick={() =>
                  write(
                    head.filter((_, k) => k !== i),
                    columns.filter((_, k) => k !== i),
                    evenWidths(head.length - 1),
                  )
                }
              />
            </div>
          </div>
        ))}
      </div>
      <div className='flex items-center justify-between gap-2'>
        <span
          className={cn(
            'text-11',
            Math.abs(total - 100) > 0.5 ? 'text-orange-11' : 'text-gray-10',
          )}
        >
          {t`Total width: ${total}%`}
        </span>
        <div className='flex gap-1.5'>
          <Button
            label={t`Even widths`}
            size='xs'
            variant='outline'
            onClick={() => write(head, columns, evenWidths(head.length))}
          />
          <Button
            icon='lucide:plus'
            label={t`Column`}
            size='xs'
            variant='outline'
            onClick={() => {
              const n = head.length + 1
              write(
                [...head, t`Column ${n}`],
                [...columns, `Column${n}`],
                evenWidths(n),
              )
            }}
          />
        </div>
      </div>
    </Group>
  )
}
