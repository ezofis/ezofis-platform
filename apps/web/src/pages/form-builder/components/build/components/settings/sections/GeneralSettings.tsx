import { useLingui } from '@lingui/react/macro'
import { UnstyledButton } from '@mantine/core'
import { useState } from 'react'
import type {
  FormLayout,
  FormType,
  PublishStatus,
} from '@/pages/form-builder/store/formStore'
import Icon from '@/components/base/icon/Icon'
import Input from '@/components/base/inputs/InputText'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import { mapV5LayoutToV6 } from '@/pages/form-builder/helpers/v5SchemaAdapter'
import { useBuilderUiStore } from '@/pages/form-builder/store/builderUiStore'
import { useFormStore } from '@/pages/form-builder/store/formStore'
import cn from '@/utils/cn'
import ChatAgentPicker from './ChatAgentPicker'
import MasterAccessSettings from './MasterAccessSettings'

const LAYOUT_OPTIONS: {
  desc: string
  icon: string
  name: string
  value: FormLayout
}[] = [
  {
    desc: 'One section per step, Back / Next',
    icon: 'tabler:square-rotated',
    name: 'Single Page',
    value: 'SINGLE',
  },
  {
    desc: 'All sections open on one page',
    icon: 'tabler:layout-grid',
    name: 'Classic Grid',
    value: 'CLASSIC',
  },
  {
    desc: 'Chat with an agent that fills the form',
    icon: 'tabler:message-chatbot',
    name: 'Conversational',
    value: 'CONVERSATIONAL',
  },
]

const ClassicGeneralSettings = () => {
  const {
    description,
    formType,
    layout,
    name,
    publishStatus,
    setDescription,
    setLayout,
    setName,
    setPublishStatus,
  } = useFormStore()

  return (
    <div className='custom-scrollbar animate-in fade-in flex-1 space-y-4 overflow-y-auto p-4 duration-500'>
      {/* 1. Form Name */}
      <Input
        label='Form Name'
        value={name}
        clearable
        required
        onChange={setName}
      />

      {/* 2. Description */}
      <div>
        <label className='mb-2 block text-13 font-medium text-gray-11'>
          Description
        </label>
        <div className='relative'>
          <textarea
            className='min-h-[80px] w-full resize-none rounded-md border border-gray-6 bg-transparent px-3 py-2 text-13 font-medium text-gray-12 outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
            placeholder='What is this form for?'
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>

      {/* Master forms: who can edit the form, add entries or only view entries */}
      {formType === 'MASTER' && <MasterAccessSettings />}

      {/* 3. Form Layout Cards */}
      <div className='space-y-2.5'>
        <div className='flex items-center gap-2 text-13 font-medium text-gray-11'>
          <Icon height={15} name='lucide:layout-template' width={15} /> Form
          Layout
        </div>
        <div className='flex flex-col gap-2'>
          {LAYOUT_OPTIONS.map((l) => {
            const active = mapV5LayoutToV6(layout) === l.value
            return (
              <UnstyledButton
                key={l.value}
                className={cn(
                  'flex items-center gap-3 rounded-xl border p-2.5 transition-all duration-200',
                  active
                    ? 'border-primary-9 bg-primary-1/60 shadow-xs ring-2 ring-primary-6/20'
                    : 'border-gray-4 bg-transparent hover:bg-surface-hover',
                )}
                onClick={() => setLayout(l.value)}
              >
                <div
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                    active
                      ? 'border-primary-9 bg-primary-9 text-white'
                      : 'border-gray-3 bg-surface text-gray-8',
                  )}
                >
                  <Icon height={16} name={l.icon} width={16} />
                </div>
                <div className='min-w-0 flex-1 text-left'>
                  <div
                    className={cn(
                      'text-12 font-semibold',
                      active ? 'text-primary-9' : 'text-gray-12',
                    )}
                  >
                    {l.name}
                  </div>
                  <div className='truncate text-[10px] text-gray-10'>
                    {l.desc}
                  </div>
                </div>
                {active && (
                  <Icon
                    className='shrink-0 text-primary-9'
                    height={16}
                    name='lucide:check-circle-2'
                    width={16}
                  />
                )}
              </UnstyledButton>
            )
          })}
        </div>
      </div>

      {layout === 'CONVERSATIONAL' && <ChatAgentPicker />}

      {/* 5. Publish Option */}
      <div className='flex flex-col gap-1.5 pt-1'>
        <label className='text-13 font-medium text-gray-11'>
          Publish Option
        </label>
        <div className='flex rounded-lg border border-gray-3 bg-surface-muted p-1'>
          {[
            { id: 'DRAFT', label: 'Draft' },
            { id: 'PUBLISHED', label: 'Published' },
          ].map((opt) => {
            const active = String(publishStatus).toUpperCase() === opt.id
            return (
              <button
                key={opt.id}
                type='button'
                className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all duration-200 ${
                  active
                    ? 'bg-primary-9 text-white shadow-sm'
                    : 'text-gray-9 hover:bg-surface/50 hover:text-gray-12'
                }`}
                onClick={() => setPublishStatus(opt.id as PublishStatus)}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** A flat card of the new settings panel, like the field settings cards. */
const Card = ({
  children,
  icon,
  title,
}: {
  children: React.ReactNode
  icon: string
  title: string
}) => (
  <section className='animate-in fade-in mx-3 flex shrink-0 flex-col gap-2.5 rounded-[10px] border border-gray-3 bg-surface px-3.5 py-3 duration-200'>
    <h3 className='flex items-center gap-2 text-13 font-semibold text-gray-12'>
      <Icon className='size-4 text-primary-9' name={icon} />
      {title}
    </h3>
    <div className='flex flex-col gap-2.5'>{children}</div>
  </section>
)

type FormSettingsTab = 'general' | 'layout'

/** Form settings in the new UI: General and Layout tabs of cards. */
const NewGeneralSettings = () => {
  const { t } = useLingui()
  const [tab, setTab] = useState<FormSettingsTab>('general')
  const {
    description,
    formType,
    layout,
    name,
    publishStatus,
    setDescription,
    setLayout,
    setName,
    setPublishStatus,
  } = useFormStore()

  const typeNames: Partial<Record<FormType, string>> = {
    'EXTRA': t`Extra form`,
    'FEEDBACK': t`Feedback form`,
    'Feedback Form': t`Feedback form`,
    'MASTER': t`Master form`,
    'SLA': t`SLA form`,
    'TASK': t`Task form`,
    'WORKFLOW': t`Workflow form`,
  }
  const layoutNames: Record<FormLayout, { desc: string; name: string }> = {
    CLASSIC: {
      desc: t`Every section shows at once; people scroll down`,
      name: t`All sections on one page`,
    },
    CONVERSATIONAL: {
      desc: t`Chat with an agent that fills the form`,
      name: t`Conversational`,
    },
    SINGLE: {
      desc: t`People move between sections with Back / Next`,
      name: t`One section at a time`,
    },
  } as Record<FormLayout, { desc: string; name: string }>

  return (
    <div className='custom-scrollbar animate-in fade-in flex flex-1 flex-col gap-2.5 overflow-y-auto bg-surface-muted pb-4 duration-500'>
      <div className='sticky top-0 z-10 shrink-0 border-b border-gray-3 bg-surface'>
        <Tabs
          color='primary'
          listClassName='flex-nowrap gap-1 overflow-x-auto px-3 [scrollbar-width:none]'
          tabClassName='h-10 !px-2.5 whitespace-nowrap data-[active]:!text-primary-9 data-[active]:font-semibold'
          value={tab}
          onChange={(v) => v && setTab(v as FormSettingsTab)}
        >
          <Tab label={t`General`} value='general' />
          <Tab label={t`Layout`} value='layout' />
        </Tabs>
      </div>

      {tab === 'general' && (
        <>
          <Card icon='lucide:file-text' title={t`About this form`}>
            <Input
              label={t`Form Name`}
              value={name}
              clearable
              required
              onChange={setName}
            />
            <div>
              <label
                className='mb-2 block text-13 font-medium text-gray-11'
                htmlFor='form-settings-description'
              >
                {t`Description`}
              </label>
              <textarea
                className='min-h-[80px] w-full resize-y rounded-md border border-gray-6 bg-transparent px-3 py-2 text-13 font-medium text-gray-12 outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
                id='form-settings-description'
                placeholder={t`Add a description for your team...`}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </Card>

          <Card icon='lucide:shapes' title={t`Form type`}>
            <span className='self-start rounded-md bg-primary-1 px-2.5 py-1 text-12 font-semibold text-primary-9'>
              {typeNames[formType] ?? String(formType)}
            </span>
            <span className='text-12 text-gray-10'>
              {formType === 'MASTER'
                ? t`Chosen when the form is created. A master form holds reference data, such as vendors, that other forms read.`
                : t`Chosen when the form is created.`}
            </span>
          </Card>

          {formType === 'MASTER' && (
            <div className='mx-3 rounded-[10px] border border-gray-3 bg-surface px-3.5 py-3'>
              <MasterAccessSettings />
            </div>
          )}

          <Card icon='lucide:send' title={t`Publish Option`}>
            <div className='flex rounded-lg border border-gray-3 bg-surface-muted p-1'>
              {[
                { id: 'DRAFT', label: t`Draft` },
                { id: 'PUBLISHED', label: t`Published` },
              ].map((opt) => {
                const active = String(publishStatus).toUpperCase() === opt.id
                return (
                  <button
                    aria-pressed={active}
                    key={opt.id}
                    type='button'
                    className={cn(
                      'flex-1 rounded-md py-1.5 text-xs font-semibold transition-all duration-200',
                      active
                        ? 'bg-primary-9 text-white shadow-sm'
                        : 'text-gray-9 hover:bg-surface/50 hover:text-gray-12',
                    )}
                    onClick={() => setPublishStatus(opt.id as PublishStatus)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <span className='text-12 text-gray-10'>
              {t`Published forms can be used in workflows. Publishing runs the same checks as the Publish button.`}
            </span>
          </Card>
        </>
      )}

      {tab === 'layout' && (
        <>
          <p className='mx-3 text-13 leading-relaxed text-gray-11'>
            {t`How people see the form. Try it in Preview.`}
          </p>
          <div className='mx-3 flex flex-col gap-2'>
            {LAYOUT_OPTIONS.map((l) => {
              const active = mapV5LayoutToV6(layout) === l.value
              const words = layoutNames[l.value]
              return (
                <UnstyledButton
                  aria-pressed={active}
                  key={l.value}
                  className={cn(
                    'flex items-center gap-3 rounded-xl border bg-surface p-3 transition-all duration-200',
                    active
                      ? 'border-primary-9 bg-primary-1/60 ring-2 ring-primary-6/20'
                      : 'border-gray-3 hover:bg-surface-hover',
                  )}
                  onClick={() => setLayout(l.value)}
                >
                  <div
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      active
                        ? 'border-primary-9 bg-primary-9 text-white'
                        : 'border-gray-3 bg-surface text-gray-8',
                    )}
                  >
                    <Icon height={16} name={l.icon} width={16} />
                  </div>
                  <div className='min-w-0 flex-1 text-left'>
                    <div
                      className={cn(
                        'text-13 font-semibold',
                        active ? 'text-primary-9' : 'text-gray-12',
                      )}
                    >
                      {words.name}
                    </div>
                    <div className='text-12 text-gray-10'>{words.desc}</div>
                  </div>
                  {active && (
                    <Icon
                      className='shrink-0 text-primary-9'
                      height={16}
                      name='lucide:check-circle-2'
                      width={16}
                    />
                  )}
                </UnstyledButton>
              )
            })}
          </div>
          {layout === 'CONVERSATIONAL' && (
            <div className='mx-3 rounded-[10px] border border-gray-3 bg-surface px-3.5 py-3'>
              <ChatAgentPicker />
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** The new UI shows tabs of cards; the team-only old UI keeps the classic panel. */
const GeneralSettings = () => {
  const isNewUi = useBuilderUiStore((state) => state.ui === 'new')
  return isNewUi ? <NewGeneralSettings /> : <ClassicGeneralSettings />
}

export default GeneralSettings
