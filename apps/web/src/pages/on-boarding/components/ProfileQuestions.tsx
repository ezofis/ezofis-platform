import { Combobox, useCombobox } from '@mantine/core'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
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
  otherLabel?: string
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
      'Other',
    ],
    otherLabel: 'Please specify your role',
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
      'Other',
    ],
    otherLabel: 'Please specify your department',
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
      'Other',
    ],
    otherLabel: 'Please specify your industry',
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
  const query = search.trim().toLowerCase()
  const shown = query
    ? options.filter((o) => (SHORT[o] ?? o).toLowerCase().includes(query))
    : options
  return (
    <Combobox
      position='bottom-start'
      store={store}
      transitionProps={{ transition: 'pop' }}
      width={240}
      zIndex={10050}
      withinPortal
      onOptionSubmit={(v) => {
        onChange(v)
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
            placeholder={`Search ${label.toLowerCase()}`}
            search={search}
            onSearch={(s) => {
              setSearch(s)
              store.selectFirstOption()
            }}
          />
        )}
        <Combobox.Options className='max-h-60 overflow-y-auto p-1'>
          {shown.map((o) => (
            <ComboboxOption
              id={o}
              isSelected={value === o}
              key={o}
              name={SHORT[o] ?? o}
            />
          ))}
          {shown.length === 0 && (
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
    const predefined = q.options.includes(saved) && saved !== 'Other'
    // "Other" stays selected while its text is typed, because the saved answer is then the text itself.
    const isOther = q.otherLabel
      ? saved === 'Other' || (saved !== '' && !predefined)
      : false
    const selected = isOther ? 'Other' : predefined ? saved : ''
    return { isOther, q, saved, selected }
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
      {rows
        .filter((r) => r.isOther)
        .map(({ q, saved }) => (
          <InputText
            key={q.question}
            label={q.otherLabel}
            value={saved === 'Other' ? '' : saved}
            onChange={(v) => setAnswer(q.question, v.trim() ? v : 'Other')}
          />
        ))}
    </div>
  )
}

ProfileQuestions.displayName = 'ProfileQuestions'
export default ProfileQuestions
