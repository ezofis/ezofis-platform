import { Combobox, useCombobox } from '@mantine/core'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import ComboboxOption from '@/components/base/inputs/select/ComboboxOption'
import ComboboxSearch from '@/components/base/inputs/select/ComboboxSearch'
import { PROFILE_QUESTION } from '@/constants/profileQuestions'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import onBoardingStore from '../stores/onBoardingStore'
import './setupFlow.css'

type Q = {
  label: string
  options: string[]
  question: string
}

// `question` is the key the answers have always been saved under, so the API payload is unchanged.
const QUESTIONS: Q[] = [
  {
    label: 'Role',
    options: [
      'Manager',
      'Supervisor',
      'Team Lead',
      'Executive',
      'Coordinator',
      'Specialist',
      'Consultant',
      'Director',
      'Administrator',
    ],
    question: PROFILE_QUESTION.role,
  },
  {
    label: 'Department',
    options: [
      'Human Resources',
      'Finance & Accounting',
      'Sales & Marketing',
      'Operations',
      'Customer Support',
      'IT & Technology',
      'Product Development',
      'Healthcare',
      'Education & Training',
      'Manufacturing',
      'Legal & Compliance',
    ],
    question: PROFILE_QUESTION.department,
  },
  {
    label: 'Company size',
    options: [
      'Solo Professional (1)',
      'Small Team (2-10)',
      'Growing Business (11-50)',
      'Mid-Size Company (51-200)',
      'Large Organization (201-1,000)',
      'Enterprise (1,000+)',
    ],
    question: PROFILE_QUESTION.companySize,
  },
  {
    label: 'Industry',
    options: [
      'Banking, Finance & Insurance (BFSI)',
      'Healthcare & Life Sciences',
      'Legal & Compliance',
      'Government & Public Sector',
      'Manufacturing, Logistics & Supply Chain',
      'Real Estate & Construction',
      'Professional Services & Consulting',
      'Education & Academia',
      'Energy, Utilities & Resources',
      'Retail & E-commerce',
      'Technology & IT Services',
    ],
    question: PROFILE_QUESTION.industry,
  },
]

/** Role, department, company size and industry, asked on the Complete setup page. Answers go to the onboarding store. */
/** Short words for the sentence; the saved answer keeps its full name. */
const SHORT: Record<string, string> = {
  'Enterprise (1,000+)': '1,000+ people',
  'Growing Business (11-50)': '11-50 people',
  'Large Organization (201-1,000)': '201-1,000 people',
  'Mid-Size Company (51-200)': '51-200 people',
  'Small Team (2-10)': '2-10 people',
  'Solo Professional (1)': '1 person',
}

/**
 * Role, department, company size and industry as one sentence with inline dropdowns (the sign-up design):
 * "I'm a [role] in [department] at a [size] company in [industry]." Answers go to the onboarding store.
 */
/** Id of the row that saves what the user typed (a value outside the list). */
const NEW_PREFIX = '__new__:'
const MAX_CUSTOM = 60

/** A word in the sentence that opens the app's own select list (same rows and radio marks as InputSelect). */
const InlineSelect = ({
  label,
  options,
  placeholder,
  searchable = false,
  value,
  onChange,
}: {
  label: string
  options: string[]
  placeholder: string
  searchable?: boolean
  value: string
  onChange: (value: string) => void
}) => {
  const [search, setSearch] = useState('')
  const store = useCombobox({
    onDropdownClose: () => {
      setSearch('')
      store.resetSelectedOption()
    },
    onDropdownOpen: () => {
      if (searchable) store.focusSearchInput()
    },
  })
  const typed = search.trim().slice(0, MAX_CUSTOM)
  const query = typed.toLowerCase()
  const shown = query
    ? options.filter((o) => (SHORT[o] ?? o).toLowerCase().includes(query))
    : options
  // Typing something that is not in the list offers it as a new answer (first row, so Enter saves it).
  const canCreate =
    searchable &&
    typed !== '' &&
    !options.some((o) => (SHORT[o] ?? o).toLowerCase() === query)
  return (
    <Combobox
      position='bottom-start'
      store={store}
      transitionProps={{ transition: 'pop' }}
      width={240}
      zIndex={10050}
      withinPortal
      onOptionSubmit={(v) => {
        onChange(v.startsWith(NEW_PREFIX) ? v.slice(NEW_PREFIX.length) : v)
        store.closeDropdown()
      }}
    >
      <Combobox.Target>
        <button
          aria-label={label}
          className={cn('sf-ml', !value && 'empty')}
          type='button'
          onClick={() => store.toggleDropdown()}
        >
          {value ? (SHORT[value] ?? value) : placeholder}
          <Icon className='sf-ml-chev' name='lucide:chevron-down' />
        </button>
      </Combobox.Target>
      <Combobox.Dropdown className='border border-gray-3 bg-surface-raised p-0 shadow-md'>
        {searchable && (
          <ComboboxSearch
            placeholder={`Search or type your ${label.toLowerCase()}`}
            search={search}
            onSearch={(s) => {
              setSearch(s)
              store.selectFirstOption()
            }}
          />
        )}
        <Combobox.Options className='max-h-[min(15rem,35vh)] overflow-y-auto p-1'>
          {canCreate && (
            <Combobox.Option
              className='mb-1 flex min-h-9 cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-13 font-medium text-primary-9 transition-colors hover:bg-primary-4 data-[combobox-selected]:bg-primary-4'
              value={`${NEW_PREFIX}${typed}`}
            >
              <Icon className='size-4 shrink-0' name='lucide:plus' />
              <span className='min-w-0 truncate'>
                Create &quot;{typed}&quot;
              </span>
            </Combobox.Option>
          )}
          {shown.map((o) => (
            <ComboboxOption
              id={o}
              isSelected={value === o}
              key={o}
              name={SHORT[o] ?? o}
            />
          ))}
          {shown.length === 0 && !canCreate && (
            <Combobox.Empty className='px-3 py-2 text-13/5 text-gray-9'>
              No matches
            </Combobox.Empty>
          )}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  )
}

const ProfileQuestions = () => {
  const answers = onBoardingStore((s) => s.answers)
  const setAnswer = onBoardingStore((s) => s.setAnswer)
  // The company typed on the Complete setup page fills its blank in the sentence (Back changes it).
  const company = String(
    authUserStore((s) => s.signUpUserData.organisation) ?? '',
  ).trim()

  const rows = QUESTIONS.map((q) => {
    const saved = String(answers[q.question] ?? '')
    // A typed answer is saved as its own text and shows in the sentence like a listed one.
    // (An old saved "Other" counts as not answered.)
    const selected = saved === 'Other' ? '' : saved
    return { q, selected }
  })
  const [role, dept, size, industry] = rows
  const filled = rows.filter((r) => r.selected).length

  const pick = (r: (typeof rows)[number], word: string, searchable = false) => (
    <InlineSelect
      label={r.q.label}
      options={r.q.options}
      placeholder={word}
      searchable={searchable}
      value={r.selected}
      onChange={(v) => setAnswer(r.q.question, v)}
    />
  )

  return (
    <div className='space-y-4'>
      <div className='sf-ml-card'>
        <p className='sf-ml-line'>
          I&apos;m a {pick(role, 'role', true)} in{' '}
          {pick(dept, 'department', true)}
        </p>
        {company ? (
          <>
            <p className='sf-ml-line'>
              at <span className='sf-ml sf-ml-fixed'>{company}</span>, a{' '}
              {pick(size, 'size')} company
            </p>
            <p className='sf-ml-line'>in {pick(industry, 'industry', true)}.</p>
          </>
        ) : (
          <p className='sf-ml-line'>
            at a {pick(size, 'size')} company in{' '}
            {pick(industry, 'industry', true)}.
          </p>
        )}
        <div className='sf-ml-done'>
          {filled === 4 ? (
            <>
              <Icon className='size-3' name='lucide:check' />
              Great, that&apos;s all we need.
            </>
          ) : filled ? (
            `${filled} of 4 filled · the rest is optional`
          ) : (
            'Optional · helps us show the right templates first'
          )}
        </div>
      </div>
    </div>
  )
}

ProfileQuestions.displayName = 'ProfileQuestions'
export default ProfileQuestions
