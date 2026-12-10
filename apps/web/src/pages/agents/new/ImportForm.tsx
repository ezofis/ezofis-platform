import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type DragEvent, useRef, useState } from 'react'
import {
  checkAgentImport,
  importAgent,
  type ImportCheckResult,
  lifecycleErrorText,
} from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Card from '@/components/base/Card'
import Icon from '@/components/base/icon/Icon'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import useGoToDraft from './useGoToDraft'
import { widthOf } from './widthOf'

interface Props {
  viewOnly?: boolean
}

const ACCEPT = '.yaml,.yml,.json'
const isDefinitionFile = (f: File) => /\.(ya?ml|json)$/i.test(f.name)

/** "Import a definition": a file or pasted YAML/JSON, checked before anything is created. */
const ImportForm = ({ viewOnly }: Props) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const goToDraft = useGoToDraft()
  const fileInput = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [dragging, setDragging] = useState(false)
  const [result, setResult] = useState<ImportCheckResult | null>(null)
  const [error, setError] = useState('')

  const onText = (v: string) => {
    setText(v)
    setResult(null)
  }
  const check = useMutation({
    mutationFn: () => checkAgentImport(text),
    onError: (e) =>
      setError(
        lifecycleErrorText(
          e,
          t`We could not check the definition. Nothing was changed.`,
        ),
      ),
    onMutate: () => setError(''),
    onSuccess: setResult,
  })
  const create = useMutation({
    mutationFn: () => importAgent(text),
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
        message: t`Draft created from the definition.`,
        variant: 'success',
      })
      goToDraft(r.slug)
    },
  })

  const onFile = async (file?: File) => {
    if (!file) return
    if (!isDefinitionFile(file)) {
      setError(t`Choose a .yaml, .yml or .json file.`)
      return
    }
    setError('')
    setFileName(file.name)
    onText(await file.text())
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    void onFile(e.dataTransfer.files?.[0])
  }
  const clearFile = () => {
    setFileName('')
    onText('')
    if (fileInput.current) fileInput.current.value = ''
  }

  return (
    <div
      className={cn(
        'animate-in fade-in slide-in-from-bottom-2 w-full duration-300',
        widthOf('import'),
      )}
    >
      <Card title={t`Definition`}>
        <div className='space-y-4'>
          <div
            aria-label={t`Choose a definition file`}
            role='button'
            tabIndex={0}
            className={cn(
              'group flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-5 text-center transition-all duration-300 outline-none focus-visible:ring-2 focus-visible:ring-primary-6',
              dragging
                ? 'scale-[1.01] border-primary-9 bg-primary-2'
                : 'border-violet-4 bg-gray-1 hover:border-primary-7 hover:bg-primary-1',
            )}
            onClick={() => fileInput.current?.click()}
            onDragLeave={() => setDragging(false)}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDrop={onDrop}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileInput.current?.click()
              }
            }}
          >
            <div className='flex size-11 items-center justify-center rounded-lg bg-primary-3 text-primary-11 shadow-xs'>
              <Icon className='size-5' name='lucide:file-up' />
            </div>
            <div>
              <p className='text-15 font-medium text-gray-12'>
                {t`Drop your file here, or`}{' '}
                <span className='text-primary-9'>{t`browse`}</span>
              </p>
              <p className='mt-1 text-12 text-gray-10'>
                {t`A .yaml, .yml or .json definition exported from an agent`}
              </p>
            </div>
            <input
              accept={ACCEPT}
              className='hidden'
              ref={fileInput}
              type='file'
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </div>

          {fileName && (
            <div className='animate-in fade-in flex items-center gap-2 rounded-md border border-gray-3 bg-surface px-3 py-2 duration-200'>
              <Icon className='size-4 text-gray-11' name='lucide:file-code' />
              <span className='min-w-0 flex-1 truncate text-13 text-gray-13'>
                {fileName}
              </span>
              <IconButton
                ariaLabel={t`Remove the file`}
                color='gray'
                icon='lucide:x'
                size='sm'
                title={t`Remove the file`}
                variant='ghost'
                onClick={clearFile}
              />
            </div>
          )}

          <InputTextarea
            classNames={{ input: 'font-mono text-12' }}
            description={t`Paste the definition, or check what the file contains.`}
            label={t`Definition (YAML or JSON)`}
            maxRows={18}
            minRows={10}
            placeholder={'name: Supplier onboarding check\npurpose: …'}
            value={text}
            autosize
            onChange={onText}
          />

          {error && <Alert text={error} variant='red' />}

          {result && (
            <div className='animate-in fade-in slide-in-from-top-1 space-y-2 duration-200'>
              <Alert
                variant={result.ok ? 'green' : 'red'}
                text={
                  result.ok
                    ? result.summary || t`Looks good.`
                    : t`This definition has problems.`
                }
              />
              {(result.errors.length > 0 || result.warnings.length > 0) && (
                <ul className='space-y-1 rounded-md border border-gray-3 bg-surface p-3'>
                  {result.errors.map((m) => (
                    <li
                      className='flex gap-2 text-12 text-gray-12'
                      key={`e-${m}`}
                    >
                      <Icon
                        className='mt-0.5 size-3.5 shrink-0 text-red-9'
                        name='lucide:circle-x'
                      />
                      {m}
                    </li>
                  ))}
                  {result.warnings.map((m) => (
                    <li
                      className='flex gap-2 text-12 text-gray-12'
                      key={`w-${m}`}
                    >
                      <Icon
                        className='mt-0.5 size-3.5 shrink-0 text-orange-9'
                        name='lucide:triangle-alert'
                      />
                      {m}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className='flex flex-wrap items-center justify-end gap-2 border-t border-gray-3 pt-4'>
            <Button
              color='gray'
              label={t`Cancel`}
              variant='outline'
              onClick={() => navigate({ to: '/agents/new' })}
            />
            {result?.ok ? (
              <Button
                data-view-only={viewOnly || undefined}
                disabled={viewOnly}
                icon='lucide:plus'
                label={t`Create draft`}
                loading={create.isPending}
                onClick={() => create.mutate()}
              />
            ) : (
              <Button
                disabled={!text.trim()}
                icon='lucide:shield-check'
                label={t`Check definition`}
                loading={check.isPending}
                onClick={() => check.mutate()}
              />
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}

ImportForm.displayName = 'ImportForm'
export default ImportForm
