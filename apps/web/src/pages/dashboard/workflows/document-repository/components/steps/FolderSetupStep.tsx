import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProfileAnswers } from '@/api/v6/profileAnswers'
import { getRepositorys } from '@/api/v6/folder/folder'
import { getMyProfileAnswers } from '@/api/v6/profileAnswers'
import Button from '@/components/base/button/Button'
import Divider from '@/components/base/Divider'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import {
  StepFooter,
  StepLayout,
} from '@/pages/dashboard/workflows/accounts-payable/components/setup/components/steps/components/StepLayout'
import {
  DEFAULT_FOLDER_PROMPTS,
  profileSummary,
  suggestFolders,
} from '@/pages/settings/helpers/folderSuggestions'
import { generateFolderConfig } from '@/services/ai/folderConfig'
import cn from '@/utils/cn'
import { fixSuggestedFields } from '../../helpers/fileNameField'
import useDmsSetupStore from '../../stores/useDmsSetupStore'

const VISIBLE_TEMPLATE_COUNT = 4
const NO_NAMES: string[] = []

const commonFolderSuggestions = [
  {
    label: 'Accounts payable',
    prompt:
      'Create an Accounts Payable folder for invoices, purchase orders, and vendor bills',
  },
  {
    label: 'Accounts receivable',
    prompt:
      'Create an Accounts Receivable folder for customer invoices, receipts, and payment records',
  },
  {
    label: 'HR documents',
    prompt:
      'Create an HR folder for employee records, payslips, and HR documents',
  },
  {
    label: 'Vendor contracts',
    prompt:
      'Create a folder to store signed vendor contracts with renewal dates and contract values',
  },
  {
    label: 'Legal contracts',
    prompt:
      'Create a Legal folder for contracts, agreements, and compliance documents',
  },
]

const FolderSetupStep = () => {
  const { i18n } = useLingui()
  const [showAllTemplates, setShowAllTemplates] = useState(false)
  // Role, department and industry from sign-up; null until loaded, {} when they were skipped.
  const [profile, setProfile] = useState<null | ProfileAnswers>(null)
  const prefilled = useRef(false)

  const prompt = useDmsSetupStore((state) => state.prompt)
  const folderName = useDmsSetupStore((state) => state.folderName)
  const description = useDmsSetupStore((state) => state.description)
  const isGenerating = useDmsSetupStore((state) => state.isGenerating)
  const setPrompt = useDmsSetupStore((state) => state.setPrompt)
  const setFolderName = useDmsSetupStore((state) => state.setFolderName)
  const setDescription = useDmsSetupStore((state) => state.setDescription)
  const setFields = useDmsSetupStore((state) => state.setFields)
  const setIsGenerating = useDmsSetupStore((state) => state.setIsGenerating)
  const setStep = useDmsSetupStore((state) => state.setStep)

  const canGenerate = Boolean(prompt.trim()) && !isGenerating
  // Say a name is taken here, not after the last setup step.
  const { data: takenNames = NO_NAMES, isFetched: areNamesLoaded } = useQuery({
    queryKey: ['dms-setup', 'folder-names'],
    staleTime: 0,
    queryFn: async () => {
      const res = await getRepositorys()
      const list: Array<{ name?: string }> = Array.isArray(res.data)
        ? res.data
        : []
      return list.map((repo) => String(repo.name ?? '').toLowerCase())
    },
  })
  const isNameTaken = takenNames.includes(folderName.trim().toLowerCase())
  const canContinue = Boolean(folderName.trim()) && !isNameTaken
  const showGeneratedDetails = Boolean(folderName.trim() || description.trim())

  useEffect(() => {
    let cancelled = false
    void getMyProfileAnswers().then((answers) => {
      if (!cancelled) setProfile(answers)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Ideas that come from the user's own answers (not the general fall-back ones) go first.
  const personal = useMemo(() => {
    const general = new Set(DEFAULT_FOLDER_PROMPTS.map((p) => p.prompt))
    return suggestFolders(profile ?? {})
      .prompts.filter((p) => !general.has(p.prompt))
      .map((p) => ({ label: i18n._(p.label), prompt: p.prompt }))
  }, [i18n, profile])
  const summary = profile ? profileSummary(profile) : ''
  const templates = useMemo(() => {
    const taken = new Set(personal.map((p) => p.prompt))
    // A suggestion named like an existing folder could only end in "name already exists".
    return [
      ...personal,
      ...commonFolderSuggestions.filter((c) => !taken.has(c.prompt)),
    ].filter((s) => !takenNames.includes(s.label.toLowerCase()))
  }, [personal, takenNames])
  const visibleTemplates = showAllTemplates
    ? templates
    : templates.slice(0, VISIBLE_TEMPLATE_COUNT)
  const hasMoreTemplates = templates.length > VISIBLE_TEMPLATE_COUNT

  const applyGeneratedFields = (
    fields: Awaited<ReturnType<typeof generateFolderConfig>>['fields'],
  ) => {
    const generatedFields = fixSuggestedFields(fields).map((field, index) => ({
      ...field,
      id: `${field.fieldName}-${index}`,
      level: 0,
      orderId: index + 1,
    }))
    const folderFields = generatedFields.filter(
      (field) => field.includeInFolderStructure,
    )
    const metadataFields = generatedFields.filter(
      (field) => !field.includeInFolderStructure,
    )
    let folderLevel = 0
    setFields(
      [...folderFields, ...metadataFields].map((field, index) => {
        if (field.includeInFolderStructure) {
          folderLevel += 1
          return { ...field, level: folderLevel, orderId: index + 1 }
        }
        return { ...field, level: 0, orderId: index + 1 }
      }),
    )
  }

  const handleGenerate = async (overridePrompt?: string, silent = false) => {
    const trimmed = (overridePrompt ?? prompt).trim()
    if (!trimmed) {
      if (silent) return
      showToast({
        message: 'Describe your folder first so we can generate a setup.',
        variant: 'error',
      })
      return
    }

    if (overridePrompt !== undefined) {
      setPrompt(trimmed)
    }

    setIsGenerating(true)
    try {
      const suggestion = await generateFolderConfig(trimmed)
      setFolderName(suggestion.folderName)
      setDescription(suggestion.description)
      applyGeneratedFields(suggestion.fields)
    } catch (error: any) {
      // The automatic first suggestion stays quiet when it fails: the prompt is there to send again.
      if (!silent) {
        showToast({
          message:
            error?.message ?? 'Could not generate folder setup. Try again.',
          variant: 'error',
        })
      }
    } finally {
      setIsGenerating(false)
    }
  }

  // Once, when the answers are loaded and the user has not started typing: pick the most relevant idea and set the
  // folder up from it, so they only check it and continue.
  useEffect(() => {
    if (prefilled.current || !profile || !personal.length) return
    if (!areNamesLoaded) return
    prefilled.current = true
    if (prompt.trim() || folderName.trim()) return
    // Never pick an idea named like a folder that already exists.
    const first = personal.find(
      (p) => !takenNames.includes(p.label.toLowerCase()),
    )
    if (first) void handleGenerate(first.prompt, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, personal, areNamesLoaded])

  const handleSuggestionClick = (
    suggestion: (typeof commonFolderSuggestions)[number],
  ) => {
    if (isGenerating) return
    void handleGenerate(suggestion.prompt)
  }

  return (
    <StepLayout
      description="Describe what you'll store here — we'll suggest a name and fields to match."
      title='What is this folder for?'
      footer={
        <StepFooter align='end'>
          <Button
            disabled={!canContinue}
            label='Continue'
            suffixIcon='lucide:arrow-right'
            onClick={() => setStep(1)}
          />
        </StepFooter>
      }
    >
      <div className='flex flex-col gap-3'>
        <div className='flex flex-wrap items-center gap-2'>
          {visibleTemplates.map((suggestion) => (
            <button
              disabled={isGenerating}
              key={suggestion.label}
              type='button'
              className={cn(
                'inline-flex items-center rounded-full border px-3.5 py-1.5 text-12 font-semibold transition hover:border-primary-9 hover:bg-primary-3 hover:text-primary-9 disabled:opacity-50',
                prompt === suggestion.prompt
                  ? 'border-primary-9 bg-primary-3 text-primary-9'
                  : 'border-primary-4 bg-primary-2 text-primary-11',
              )}
              onClick={() => handleSuggestionClick(suggestion)}
            >
              {suggestion.label}
            </button>
          ))}
          {hasMoreTemplates && !showAllTemplates ? (
            <button
              className='inline-flex items-center rounded-full border border-gray-4 bg-gray-1 px-3.5 py-1.5 text-12 font-semibold text-gray-11 transition hover:border-gray-6 hover:bg-gray-2 disabled:opacity-50'
              disabled={isGenerating}
              type='button'
              onClick={() => setShowAllTemplates(true)}
            >
              + more
            </button>
          ) : null}
        </div>

        <div className='flex flex-col gap-1.5'>
          <div className='relative rounded-lg border border-gray-4 bg-surface transition focus-within:border-primary-7'>
            <textarea
              className='min-h-[88px] w-full resize-none rounded-lg bg-transparent py-3 pr-12 pl-3.5 text-13 text-gray-13 outline-none placeholder:text-gray-8 disabled:opacity-60'
              disabled={isGenerating}
              placeholder='e.g. Stores signed vendor contracts by vendor and renewal date'
              rows={3}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  if (canGenerate) void handleGenerate()
                }
              }}
            />
            <div className='absolute right-2 bottom-2'>
              <button
                disabled={!canGenerate}
                type='button'
                aria-label={
                  isGenerating ? 'Generating setup' : 'Generate setup'
                }
                className={cn(
                  'flex size-8 items-center justify-center rounded-full text-white transition',
                  canGenerate
                    ? 'bg-primary-9 hover:bg-primary-10'
                    : 'bg-gray-6 opacity-50',
                )}
                onClick={() => {
                  void handleGenerate()
                }}
              >
                <Icon
                  className={cn('size-3.5', isGenerating && 'animate-spin')}
                  name={isGenerating ? 'lucide:loader-2' : 'lucide:send'}
                />
              </button>
            </div>
          </div>
          <p className='text-12/4 text-gray-10'>
            {personal.length && summary
              ? `The first suggestion is picked for ${summary}. Check it, change it if you like, then continue.`
              : 'The more detail you give, the better we can suggest your folder structure.'}
          </p>
        </div>
      </div>

      {showGeneratedDetails ? (
        <>
          <Divider />
          <div className='flex flex-col gap-5'>
            <InputText
              label='Folder name'
              placeholder='e.g. Vendor contracts 2026'
              value={folderName}
              required
              error={
                isNameTaken
                  ? 'A folder with this name already exists. Choose another name.'
                  : undefined
              }
              onChange={setFolderName}
            />
            <InputTextarea
              label='Description'
              minRows={3}
              placeholder='Describe the purpose of this folder...'
              value={description}
              onChange={setDescription}
            />
          </div>
        </>
      ) : null}
    </StepLayout>
  )
}

FolderSetupStep.displayName = 'FolderSetupStep'
export default FolderSetupStep
