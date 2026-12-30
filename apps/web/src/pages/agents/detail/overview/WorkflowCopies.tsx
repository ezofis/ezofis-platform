import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { agentCopiesApi } from '@/api/v6/agentCopies'
import { workflowsApiV6 } from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import { looksLikeCopySlug } from '@/pages/workflows/utils/agentCopyModel'
import { overviewHeading, overviewSection, overviewText } from './sectionStyle'

/**
 * On a shared agent: the workflows that changed it for themselves (an own copy, made on the step's Setup tab with "This workflow only").
 * Copies are not in the Agents list, so this is where a person finds and opens them. Hidden when there are none, and on a copy itself.
 */
export default function WorkflowCopies({ slug }: { slug: string }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const isCopy = looksLikeCopySlug(slug)
  const copies = useQuery({
    enabled: Boolean(slug) && !isCopy,
    queryKey: ['agent-builder', 'copies-of', slug],
    retry: false,
    staleTime: 30_000,
    queryFn: () => agentCopiesApi.list(slug),
  })
  const rows = copies.data ?? []
  const names = useQuery({
    enabled: rows.length > 0,
    queryKey: ['agent-copies-workflow-names'],
    staleTime: 60_000,
    queryFn: async () =>
      new Map(
        ((await workflowsApiV6.getWorkflows()).data?.items ?? []).map((w) => [
          String(w.id),
          w.name,
        ]),
      ),
  })
  if (isCopy || rows.length === 0) return null

  return (
    <section className={overviewSection} data-testid='agent-workflow-copies'>
      <h3 className={overviewHeading}>{t`Customised in these workflows`}</h3>
      <p className={overviewText}>
        {t`These workflows have their own version of this agent. Changes here do not reach them until they update.`}
      </p>
      <ul className='space-y-1.5'>
        {rows.map((c) => {
          const based = c.basedOnVersion
          const latest = c.sharedLiveVersion
          return (
            <li
              className='flex flex-wrap items-center justify-between gap-2 text-12 text-gray-11'
              key={c.copySlug}
            >
              <span>
                <span className='font-medium text-gray-13'>
                  {names.data?.get(c.workflowId) || t`A workflow`}
                </span>
                {' · '}
                {t`own version, based on v${based}`}
                {c.updateAvailable && latest ? (
                  <span className='text-orange-11'>
                    {' · '}
                    {t`update available (v${latest})`}
                  </span>
                ) : null}
              </span>
              <Button
                data-testid='agent-workflow-copy-open'
                label={t`Open`}
                size='xs'
                suffixIcon='lucide:arrow-right'
                variant='outline'
                onClick={() =>
                  void navigate({
                    params: { slug: c.copySlug },
                    to: '/agents/$slug',
                  })
                }
              />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
