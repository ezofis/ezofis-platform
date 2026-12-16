import { useLingui } from '@lingui/react/macro'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import {
  deleteDesignItem,
  listDesignItems,
  readDesignJson,
} from './designSource'
import useTemplateStudioStore, {
  editorLocation,
} from './useTemplateStudioStore'

/**
 * Top bar while a template is being made in an agent, form, table or folder builder. Build the item as usual and save it there, then click
 * Save template: the design is read and handed to the template page, the item built here is removed, and you are back on that page.
 * (Workflows have their own Save template button in the workflow builder's header.)
 */
const TemplateDraftBar = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const draft = useTemplateStudioStore((s) => s.draft)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [busy, setBusy] = useState(false)

  if (
    !draft ||
    // Tables, folders, forms and workflows have their own Save template button; agents are built where they are created.
    draft.module !== 'agents' ||
    pathname.startsWith('/staff')
  )
    return null

  const back = () => navigate(editorLocation(draft) as never)

  const save = async () => {
    setBusy(true)
    try {
      const items = await listDesignItems(draft.module)
      const fresh = items.filter((i) => !(draft.before ?? []).includes(i.id))
      const built = fresh.at(-1)
      if (!built) {
        showToast({
          message: t`Save what you built first, then click Save template.`,
          variant: 'error',
        })
        return
      }
      const json = await readDesignJson(draft.module, built.id)
      useTemplateStudioStore.getState().setPending({ json, sourceId: built.id })
      // Only a lone new item is removed: with two new ones we cannot tell which is ours.
      if (fresh.length === 1)
        await deleteDesignItem(draft.module, built.id).catch(() => undefined)
      void back()
    } catch {
      showToast({
        message: t`Could not read the design. Try again.`,
        variant: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='ml-3 flex items-center gap-2 rounded-lg border border-primary-6 bg-primary-2 py-1 pr-1 pl-3'>
      <span className='max-w-48 truncate text-13 font-medium text-primary-11'>
        {t`Making template: ${draft.form.title}`}
      </span>
      <Button
        color='gray'
        label={t`Back`}
        size='sm'
        variant='ghost'
        onClick={() => void back()}
      />
      <Button
        icon='lucide:layout-template'
        label={t`Save template`}
        loading={busy}
        size='sm'
        onClick={() => void save()}
      />
    </div>
  )
}

export default TemplateDraftBar
