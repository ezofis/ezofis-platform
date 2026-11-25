import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useMemo, useState } from 'react'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import { DRAG_MIME } from './DesignerCanvas'
import {
  activeDrag,
  ELEMENT_ICONS,
  type ElementKind,
  fieldElementKind,
  findBoundField,
  PRESET_ICONS,
  type PresetKind,
  type TemplateElement,
  type WorkflowField,
} from './designerModel'

interface Props {
  elements: TemplateElement[]
  fields: WorkflowField[]
  fieldsLoading: boolean
  hasForm: boolean
  selected: string[]
  onAddComponent: (kind: ElementKind) => void
  onAddField: (field: WorkflowField) => void
  onAddPreset: (kind: PresetKind) => void
  onDelete: (name: string) => void
  onReorder: (name: string, direction: 'down' | 'up') => void
  onSelect: (names: string[]) => void
}

const fieldIcon = (field: WorkflowField) =>
  ELEMENT_ICONS[fieldElementKind(field)] || 'lucide:type'

export default function DesignerSidebar({
  elements,
  fields,
  fieldsLoading,
  hasForm,
  selected,
  onAddComponent,
  onAddField,
  onAddPreset,
  onDelete,
  onReorder,
  onSelect,
}: Props) {
  const { t } = useLingui()
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState({
    advanced: true,
    components: true,
    fields: true,
    layers: true,
  })

  const components: { hint: string; kind: ElementKind; label: string }[] = [
    {
      hint: t`Single line of static text or a label`,
      kind: 'text',
      label: t`Text`,
    },
    {
      hint: t`Paragraphs, notes and addresses`,
      kind: 'multiLineText',
      label: t`Multi-Line Text`,
    },
    { hint: t`Rows with columns and a header`, kind: 'table', label: t`Table` },
    { hint: t`Logo, stamp or picture`, kind: 'image', label: t`Image` },
    { hint: t`Horizontal divider`, kind: 'line', label: t`Line` },
    {
      hint: t`Coloured box or background band`,
      kind: 'rectangle',
      label: t`Rectangle`,
    },
  ]

  const advanced: {
    hint: string
    icon: string
    label: string
    payload: string
    onAdd: () => void
  }[] = [
    {
      hint: t`Fixed text mixed with workflow field values`,
      icon: ELEMENT_ICONS.smartText,
      label: t`Smart Text`,
      payload: 'component:smartText',
      onAdd: () => onAddComponent('smartText'),
    },
    ...(
      [
        ['labelValue', t`Label + Value`, t`A caption with its value beside it`],
        ['notesBox', t`Notes Box`, t`Heading with a boxed area that grows`],
        ['signature', t`Signature Block`, t`Signature image, line and caption`],
        [
          'headerBand',
          t`Header Band`,
          t`Coloured band with a title, on every page`,
        ],
        ['footer', t`Footer`, t`Line with left and right text, on every page`],
        [
          'watermark',
          t`Watermark`,
          t`Large faint diagonal text, on every page`,
        ],
      ] as [PresetKind, string, string][]
    ).map(([kind, label, hint]) => ({
      hint,
      icon: PRESET_ICONS[kind],
      label,
      payload: `preset:${kind}`,
      onAdd: () => onAddPreset(kind),
    })),
  ]

  const query = search.trim().toLowerCase()
  const shownAdvanced = advanced.filter(
    (c) => !query || c.label.toLowerCase().includes(query),
  )
  const shownComponents = components.filter(
    (c) => !query || c.label.toLowerCase().includes(query),
  )
  const shownFields = fields.filter(
    (f) =>
      !query ||
      f.label.toLowerCase().includes(query) ||
      f.type.toLowerCase().includes(query),
  )
  const placedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const el of elements) {
      const field = findBoundField(el, fields)
      if (field) ids.add(field.id)
    }
    return ids
  }, [elements, fields])

  const groups = useMemo(() => {
    const map = new Map<string, WorkflowField[]>()
    for (const f of shownFields) {
      const key = f.panel || ''
      map.set(key, [...(map.get(key) || []), f])
    }
    return [...map.entries()]
  }, [shownFields])

  // Topmost element first, like a layers panel.
  const layers = [...elements].reverse()

  return (
    <aside className='flex w-72 shrink-0 flex-col border-r border-gray-4 bg-white'>
      <div className='border-b border-gray-4 p-3'>
        <InputText
          placeholder={t`Search components and fields...`}
          value={search}
          leftSection={
            <Icon className='size-4 text-gray-9' name='lucide:search' />
          }
          onChange={setSearch}
        />
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto'>
        <Section
          icon='lucide:layout-template'
          open={open.components}
          title={t`Standard Components`}
          onToggle={() => setOpen((o) => ({ ...o, components: !o.components }))}
        >
          <div className='space-y-0.5'>
            {shownComponents.map((c) => (
              <Tile
                dragPayload={`component:${c.kind}`}
                hint={c.hint}
                icon={ELEMENT_ICONS[c.kind]}
                key={c.kind}
                label={c.label}
                onClick={() => onAddComponent(c.kind)}
              />
            ))}
            {!shownComponents.length && (
              <p className='px-2 py-1 text-12 text-gray-10'>{t`No matching components`}</p>
            )}
          </div>
        </Section>

        <Section
          icon='lucide:sparkles'
          open={open.advanced}
          title={t`Advanced Components`}
          onToggle={() => setOpen((o) => ({ ...o, advanced: !o.advanced }))}
        >
          <div className='space-y-0.5'>
            {shownAdvanced.map((c) => (
              <Tile
                dragPayload={c.payload}
                hint={c.hint}
                icon={c.icon}
                key={c.payload}
                label={c.label}
                onClick={c.onAdd}
              />
            ))}
            {!shownAdvanced.length && (
              <p className='px-2 py-1 text-12 text-gray-10'>{t`No matching components`}</p>
            )}
          </div>
        </Section>

        <Section
          count={fields.length}
          icon='lucide:database'
          open={open.fields}
          title={t`Field Mapping`}
          onToggle={() => setOpen((o) => ({ ...o, fields: !o.fields }))}
        >
          <p className='mb-2 rounded-md bg-primary-2 px-2.5 py-2 text-11 leading-4 text-primary-11'>
            {t`Workflow fields are filled from the request when the document is generated. Their value can't be typed in.`}
          </p>
          {fieldsLoading && (
            <p className='px-2 py-1 text-12 text-gray-10'>{t`Loading fields...`}</p>
          )}
          {!fieldsLoading && !hasForm && (
            <p className='px-2 py-1 text-12 text-gray-10'>
              {t`Pick the workflow's form in workflow settings to map its fields.`}
            </p>
          )}
          {!fieldsLoading && hasForm && !shownFields.length && (
            <p className='px-2 py-1 text-12 text-gray-10'>{t`No matching fields`}</p>
          )}
          <div className='space-y-2'>
            {groups.map(([panel, list]) => (
              <div key={panel}>
                {groups.length > 1 && panel && (
                  <div className='px-2 pt-1 pb-0.5 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
                    {panel}
                  </div>
                )}
                <div className='space-y-0.5'>
                  {list.map((f) => (
                    <Tile
                      dragPayload={`field:${f.id}`}
                      hint={f.type.replaceAll('_', ' ').toLowerCase()}
                      icon={fieldIcon(f)}
                      key={f.id}
                      label={f.label}
                      placed={placedIds.has(f.id)}
                      onClick={() => onAddField(f)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section
          count={elements.length}
          icon='lucide:layers'
          open={open.layers}
          title={t`Layers on this page`}
          onToggle={() => setOpen((o) => ({ ...o, layers: !o.layers }))}
        >
          {!layers.length && (
            <p className='px-2 py-1 text-12 text-gray-10'>{t`Nothing on this page yet`}</p>
          )}
          <div className='space-y-0.5'>
            {layers.map((el, i) => {
              const active = selected.includes(el.name)
              const kind =
                el.type === 'text' && Number(el.height) > 10
                  ? 'multiLineText'
                  : el.type
              return (
                <div
                  key={el.name}
                  className={cn(
                    'group flex items-center gap-2 rounded-md px-2 py-1 transition-colors',
                    active ? 'bg-primary-3' : 'hover:bg-gray-2',
                  )}
                >
                  <button
                    className='flex min-w-0 flex-1 items-center gap-2 text-left'
                    type='button'
                    onClick={(e) =>
                      onSelect(
                        e.shiftKey || e.ctrlKey || e.metaKey
                          ? active
                            ? selected.filter((n) => n !== el.name)
                            : [...selected, el.name]
                          : [el.name],
                      )
                    }
                  >
                    <Icon
                      name={ELEMENT_ICONS[kind] || 'lucide:box'}
                      className={cn(
                        'size-3.5 shrink-0',
                        el.dataKey ? 'text-primary-10' : 'text-gray-10',
                      )}
                    />
                    <span className='truncate text-12 text-gray-12'>
                      {el.name}
                    </span>
                    {el.keepOnEveryPage && (
                      <Icon
                        className='size-3 shrink-0 text-secondary-10'
                        name='lucide:copy'
                      />
                    )}
                  </button>
                  <div className='flex opacity-0 group-hover:opacity-100'>
                    <IconButton
                      ariaLabel={t`Bring forward`}
                      disabled={i === 0}
                      icon='lucide:chevron-up'
                      size='xs'
                      variant='ghost'
                      onClick={() => onReorder(el.name, 'up')}
                    />
                    <IconButton
                      ariaLabel={t`Send backward`}
                      disabled={i === layers.length - 1}
                      icon='lucide:chevron-down'
                      size='xs'
                      variant='ghost'
                      onClick={() => onReorder(el.name, 'down')}
                    />
                    <IconButton
                      ariaLabel={t`Delete`}
                      color='red'
                      icon='lucide:trash-2'
                      size='xs'
                      variant='ghost'
                      onClick={() => onDelete(el.name)}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </Section>
      </div>
    </aside>
  )
}

function Section({
  children,
  count,
  icon,
  open,
  title,
  onToggle,
}: {
  children: ReactNode
  count?: number
  icon: string
  open: boolean
  title: string
  onToggle: () => void
}) {
  return (
    <div className='border-b border-gray-4 last:border-b-0'>
      <button
        className='flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-gray-2 active:bg-gray-3'
        type='button'
        onClick={onToggle}
      >
        <span className='flex size-7 items-center justify-center rounded-md bg-primary-3 text-primary-11'>
          <Icon className='size-4' name={icon} />
        </span>
        <span className='flex-1 text-13 font-semibold text-gray-12'>
          {title}
        </span>
        {count != null && (
          <span className='rounded-full bg-gray-3 px-1.5 text-11 text-gray-11'>
            {count}
          </span>
        )}
        <Icon
          name='lucide:chevron-down'
          className={cn(
            'size-4 text-gray-10 transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {open && <div className='animate-in fade-in px-3 pb-3'>{children}</div>}
    </div>
  )
}

function Tile({
  dragPayload,
  hint,
  icon,
  label,
  placed,
  onClick,
}: {
  dragPayload: string
  hint?: string
  icon: string
  label: string
  placed?: boolean
  onClick: () => void
}) {
  return (
    <button
      className='group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-primary-2 active:bg-primary-3'
      title={hint}
      type='button'
      draggable
      onClick={onClick}
      onDragEnd={() => {
        activeDrag.payload = ''
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, dragPayload)
        e.dataTransfer.effectAllowed = 'copy'
        activeDrag.payload = dragPayload
      }}
    >
      <span className='flex size-7 shrink-0 items-center justify-center rounded-md bg-gray-3 text-gray-11 group-hover:bg-primary-4 group-hover:text-primary-11'>
        <Icon className='size-4' name={icon} />
      </span>
      <span className='min-w-0 flex-1'>
        <span className='block truncate text-13 font-medium text-gray-12'>
          {label}
        </span>
        {hint && (
          <span className='block truncate text-11 text-gray-10'>{hint}</span>
        )}
      </span>
      {placed && (
        <Icon
          className='size-3.5 shrink-0 text-green-10'
          name='lucide:check-circle-2'
        />
      )}
      <Icon
        className='size-3.5 shrink-0 text-gray-8 opacity-0 group-hover:opacity-100'
        name='lucide:grip-vertical'
      />
    </button>
  )
}
