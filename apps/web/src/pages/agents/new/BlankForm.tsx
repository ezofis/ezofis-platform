import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  type AgentAccepts,
  createAgent,
  lifecycleErrorText,
} from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import ChoiceCards, { type Choice } from './ChoiceCards'
import useGoToDraft from './useGoToDraft'
import { widthOf } from './widthOf'

type Kind = 'chat' | 'request'

interface Props {
  viewOnly?: boolean
}

/** "From blank": name, purpose, the kind of agent and what it reads. */
const BlankForm = ({ viewOnly }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const goToDraft = useGoToDraft()
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [kind, setKind] = useState<Kind>('request')
  const [accepts, setAccepts] = useState<AgentAccepts>('form')
  const [error, setError] = useState('')

  const kinds = useMemo<Array<Choice<Kind>>>(
    () => [
      {
        description: t`Runs as a workflow step: it reads the request and gives back a result the workflow uses.`,
        icon: 'lucide:file-check-2',
        id: 'request',
        label: t`Works on a request`,
      },
      {
        description: t`It chats briefly with the person and fills the form. It reads their messages and files.`,
        icon: 'lucide:messages-square',
        id: 'chat',
        label: t`Chat agent (fills a form)`,
      },
    ],
    [t],
  )
  const inputs = useMemo<Array<Choice<AgentAccepts>>>(
    () => [
      {
        description: t`The fields of the request form.`,
        icon: 'lucide:text-cursor-input',
        id: 'form',
        label: t`Form details`,
      },
      {
        description: t`Files attached to the request.`,
        icon: 'lucide:paperclip',
        id: 'documents',
        label: t`Attached documents`,
      },
      {
        description: t`The form fields and the attached files.`,
        icon: 'lucide:layers',
        id: 'both',
        label: t`Both`,
      },
    ],
    [t],
  )

  const create = useMutation({
    mutationFn: () =>
      createAgent({
        accepts,
        kind: kind === 'chat' ? 'chat' : undefined,
        name: name.trim(),
        purpose: purpose.trim(),
      }),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not create the agent. Nothing was changed.`,
        ),
      ),
    onMutate: () => setError(''),
    onSuccess: (r) => {
      showToast({
        message: t`Draft created. Describe what it should do.`,
        variant: 'success',
      })
      goToDraft(r.slug)
    },
  })
  const canSubmit = Boolean(name.trim()) && !viewOnly && !create.isPending
  const submit = () => {
    if (canSubmit) create.mutate()
  }

  return (
    <div
      className={cn(
        'animate-in fade-in slide-in-from-bottom-2 w-full duration-300',
        widthOf('blank'),
      )}
    >
      <Card title={t`Agent details`}>
        <div className='space-y-5'>
          <section className='space-y-4'>
            <InputText
              label={t`Name`}
              placeholder={t`For example: Supplier onboarding check`}
              value={name}
              autoFocus
              required
              onChange={setName}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
            <InputTextarea
              description={t`Describe the job in a sentence or two. You can write the details later.`}
              label={t`What should it do?`}
              minRows={3}
              placeholder={t`For example: Checks a new supplier's documents and says what is missing.`}
              value={purpose}
              autosize
              optional
              onChange={setPurpose}
            />
          </section>

          <ChoiceCards
            columns={2}
            heading={t`What kind of agent?`}
            options={kinds}
            value={kind}
            onChange={setKind}
          />

          {kind === 'request' ? (
            <div className='animate-in fade-in duration-200'>
              <ChoiceCards
                columns={3}
                heading={t`What does it receive?`}
                options={inputs}
                value={accepts}
                onChange={setAccepts}
              />
            </div>
          ) : (
            <Alert
              text={t`A chat agent reads the person's messages and the files they share, so there is nothing more to choose here.`}
              variant='primary'
            />
          )}

          {error && <Alert text={error} variant='red' />}

          <div className='flex flex-wrap items-center justify-end gap-2 border-t border-gray-3 pt-4'>
            <Button
              color='gray'
              label={t`Cancel`}
              variant='outline'
              onClick={() => navigate({ to: '/agents/new' })}
            />
            <Button
              data-view-only={viewOnly || undefined}
              disabled={!name.trim() || viewOnly}
              icon='lucide:plus'
              label={t`Create draft`}
              loading={create.isPending}
              onClick={submit}
            />
          </div>
        </div>
      </Card>
    </div>
  )
}

BlankForm.displayName = 'BlankForm'
export default BlankForm
