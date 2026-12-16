import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { StaffTemplate, TemplateModule } from '@/api/v6/templates'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  deleteStaffTemplate,
  listStaffTemplates,
  saveStaffTemplate,
} from '@/api/v6/templates'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import MenuLabel from '@/components/base/menu/MenuLabel'
import Skeleton from '@/components/base/Skeleton'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import { templateIcon } from '@/components/common/templates/moduleTemplates'
import { MODULE_ICON } from '@/components/common/templates/useTemplatePlan'

/**
 * Staff console › Templates: the templates every tenant sees. Make a card, open the real builder to design it, and save that design here.
 * The builders are not changed: the item built there is read once and removed.
 */
const TemplatesSection = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const initial = (useSearch({ strict: false }) as { module?: string }).module
  const [module, setModule] = useState<TemplateModule>(
    (['agents', 'folders', 'forms', 'tables'].includes(initial ?? '')
      ? initial
      : 'workflows') as TemplateModule,
  )
  const [search, setSearch] = useState('')
  const [deleting, setDeleting] = useState<null | StaffTemplate>(null)

  const modules = [
    { id: 'workflows', name: t`Workflows` },
    { id: 'agents', name: t`Agents` },
    { id: 'folders', name: t`Folders` },
    { id: 'forms', name: t`Forms` },
    { id: 'tables', name: t`Tables` },
  ]

  const list = useQuery({
    queryKey: ['staff-templates', module],
    queryFn: () => listStaffTemplates(module),
  })
  const items = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (list.data ?? []).filter(
      (x) =>
        !q ||
        x.title.toLowerCase().includes(q) ||
        x.category.toLowerCase().includes(q) ||
        x.key.includes(q),
    )
  }, [list.data, search])

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['staff-templates'] })

  const onError = (e: unknown) =>
    showToast({
      message: getV6ApiErrorMessage(
        (e as { response?: { data?: unknown } }).response?.data,
        t`Could not save the template`,
      ),
      variant: 'error',
    })

  /** Show or hide a template without opening it. */
  const toggle = useMutation({
    mutationFn: (tpl: StaffTemplate) =>
      saveStaffTemplate(module, tpl.key, {
        badge: tpl.badge ?? '',
        category: tpl.category,
        description: tpl.description,
        icon: tpl.icon,
        isActive: !tpl.isActive,
        sortOrder: tpl.sortOrder,
        strip: tpl.strip ?? '',
        tags: tpl.tags,
        title: tpl.title,
      }),
    onError,
    onSuccess: () => void refresh(),
  })

  /** Drag and drop: the new order is shown at once, then each template whose position changed is saved. */
  const reorder = useMutation({
    mutationFn: async (ordered: StaffTemplate[]) => {
      await Promise.all(
        ordered.map((x, i) =>
          x.sortOrder === i + 1
            ? Promise.resolve()
            : saveStaffTemplate(module, x.key, {
                badge: x.badge ?? '',
                category: x.category,
                description: x.description,
                icon: x.icon,
                isActive: x.isActive,
                sortOrder: i + 1,
                strip: x.strip ?? '',
                tags: x.tags,
                title: x.title,
              }),
        ),
      )
    },
    onError,
    onSettled: () => void refresh(),
  })

  const onReorder = (keys: string[]) => {
    const all = list.data ?? []
    const ordered = keys
      .map((k) => all.find((x) => x.key === k))
      .filter((x): x is StaffTemplate => x != null)
      .map((x, i) => ({ ...x, sortOrder: i + 1 }))
    queryClient.setQueryData(['staff-templates', module], ordered)
    reorder.mutate(
      keys
        .map((k) => all.find((x) => x.key === k))
        .filter((x): x is StaffTemplate => x != null),
    )
  }

  const remove = useMutation({
    mutationFn: (key: string) => deleteStaffTemplate(module, key),
    onError: () =>
      showToast({
        message: t`Could not delete the template`,
        variant: 'error',
      }),
    onSuccess: () => {
      setDeleting(null)
      void refresh()
      showToast({ message: t`Template deleted.`, variant: 'success' })
    },
  })

  const openEditor = (key: string, target: TemplateModule = module) =>
    navigate({
      search: { edit: key, module: target, section: 'templates' },
      to: '/staff',
    })

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-4'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <Title
          description={t`The templates every customer sees in the Templates tab of each module.`}
          level={3}
          title={t`Templates`}
        />
        <Menu
          position='bottom-end'
          target={<Button icon='lucide:plus' label={t`Create template`} />}
          width={220}
          withinPortal
        >
          <MenuLabel>{t`What do you want to make?`}</MenuLabel>
          {modules.map((m) => (
            <MenuItem
              icon={MODULE_ICON[m.id as TemplateModule]}
              key={m.id}
              label={m.name}
              onClick={() => void openEditor('new', m.id as TemplateModule)}
            />
          ))}
        </Menu>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Tabs
          color='primary'
          tabClassName='h-10'
          value={module}
          onChange={(v) => {
            if (v) {
              setModule(v as TemplateModule)
              setSearch('')
            }
          }}
        >
          {modules.map((m) => (
            <Tab key={m.id} label={m.name} value={m.id} />
          ))}
        </Tabs>
        <div className='w-64'>
          <InputText
            leftSection={<Icon className='size-4' name='lucide:search' />}
            placeholder={t`Search templates`}
            value={search}
            onChange={setSearch}
          />
        </div>
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto rounded-xl border border-gray-4 bg-surface'>
        {list.isLoading ? (
          <div aria-busy='true' aria-label={t`Loading…`}>
            {Array.from({ length: 6 }, (_, i) => (
              <div
                className='flex items-center gap-4 border-b border-gray-4 px-4 py-3 last:border-b-0'
                key={i}
              >
                <Skeleton className='h-4 w-4' />
                <Skeleton className='size-9 rounded-lg' />
                <div className='flex-1 space-y-2'>
                  <Skeleton className='h-4 w-48' />
                  <Skeleton className='h-3 w-24' />
                </div>
                <Skeleton className='h-5 w-20 rounded-full' />
                <Skeleton className='h-4 w-40' />
                <Skeleton className='h-5 w-16' />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className='flex h-full min-h-72 w-full items-center justify-center'>
            <EmptyState
              description={t`Create the first one with the button above.`}
              icon='lucide:layout-template'
              title={t`No templates found`}
            />
          </div>
        ) : (
          <>
            <div className='sticky top-0 z-10 grid grid-cols-[32px_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_110px_90px_48px] items-center gap-4 border-b border-gray-4 bg-surface-muted px-4 py-2 text-12 font-medium text-gray-11'>
              <span />
              <span>{t`Template`}</span>
              <span>{t`Category`}</span>
              <span>{t`On the card`}</span>
              <span>{t`Design`}</span>
              <span>{t`Visible`}</span>
              <span />
            </div>
            <SortableContainer
              items={items.map((x) => x.key)}
              onItemsChange={onReorder}
            >
              {items.map((tpl) => {
                const cells = (
                  <>
                    <div className='flex min-w-0 items-center gap-3'>
                      <span className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
                        <Icon
                          className='size-5'
                          name={templateIcon(tpl.icon)}
                        />
                      </span>
                      <div className='min-w-0'>
                        <div className='truncate text-14 font-medium text-gray-12'>
                          {tpl.title}
                        </div>
                        <div className='truncate text-12 text-gray-11'>
                          {tpl.key}
                        </div>
                      </div>
                    </div>
                    <div className='min-w-0'>
                      <span className='inline-block max-w-full truncate rounded-full bg-secondary-3 px-2.5 py-0.5 text-12 font-medium text-secondary-11'>
                        {tpl.category}
                      </span>
                    </div>
                    <div className='truncate text-13 text-gray-11'>
                      {tpl.strip || tpl.badge || '—'}
                    </div>
                    <div>
                      <Badge
                        color={tpl.hasDesign ? 'green' : 'gray'}
                        label={tpl.hasDesign ? t`Saved` : t`Card only`}
                      />
                    </div>
                    <div>
                      <InputSwitch
                        checked={tpl.isActive}
                        onChange={() => toggle.mutate(tpl)}
                      />
                    </div>
                    <div className='flex justify-end'>
                      <Menu
                        position='bottom-end'
                        width={160}
                        withinPortal
                        target={
                          <IconButton
                            ariaLabel={t`More actions`}
                            color='gray'
                            icon='lucide:ellipsis-vertical'
                            size='sm'
                            tooltip={t`More actions`}
                            variant='ghost'
                          />
                        }
                      >
                        <MenuItem
                          icon='lucide:pencil'
                          label={t`Edit`}
                          onClick={() => void openEditor(tpl.key)}
                        />
                        <MenuItem
                          className='text-red-11'
                          icon='lucide:trash-2'
                          label={t`Delete`}
                          onClick={() => setDeleting(tpl)}
                        />
                      </Menu>
                    </div>
                  </>
                )
                const rowClass =
                  'grid grid-cols-[32px_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_110px_90px_48px] items-center gap-4 border-b border-gray-4 bg-surface px-4 py-3 transition-colors last:border-b-0 hover:bg-gray-2'
                return search === '' ? (
                  <SortableItem
                    className={rowClass}
                    handlerClassName='-ml-2'
                    handlerPosition='before'
                    id={tpl.key}
                    key={tpl.key}
                  >
                    {cells}
                  </SortableItem>
                ) : (
                  <div className={rowClass} key={tpl.key}>
                    <span />
                    {cells}
                  </div>
                )
              })}
            </SortableContainer>
          </>
        )}
      </div>

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`This removes the template for every customer. Copies customers already made are not affected.`}
        isConfirming={remove.isPending}
        opened={deleting != null}
        title={t`Delete this template?`}
        variant='danger'
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.key)}
      />
    </div>
  )
}

export default TemplatesSection
