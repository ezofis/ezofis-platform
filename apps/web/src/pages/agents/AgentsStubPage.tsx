import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import Title from '@/components/base/Title'

/** Placeholder for screens built in later slices (detail tabs, settings). */
const AgentsStubPage = ({ title }: { title: string }) => {
  const { t } = useLingui()
  return (
    <div className='space-y-3 p-6'>
      <Title
        description={t`This screen is coming soon.`}
        level={1}
        title={title}
      />
      <Link className='text-13 text-primary-11' to='/agents'>
        ← {t`Back to agents`}
      </Link>
    </div>
  )
}

export default AgentsStubPage
