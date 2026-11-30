import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { ProfileAnswers } from '@/api/v6/profileAnswers'

/** A folder name to suggest: `value` is what the builder gets (English, like the other chips). */
export type FolderNameSuggestion = { label: MessageDescriptor; value: string }
/** A full folder idea: `prompt` goes to the AI as if the user typed it. */
export type FolderPromptSuggestion = {
  label: MessageDescriptor
  prompt: string
}

type Rule = {
  match: RegExp
  names: FolderNameSuggestion[]
  prompt?: FolderPromptSuggestion
}

const name = (
  label: MessageDescriptor,
  value: string,
): FolderNameSuggestion => ({ label, value })

// Matched against the sign-up answer (a listed option or the text typed for "Other"). First match wins.
const DEPARTMENT_RULES: Rule[] = [
  {
    match: /financ|account|tax|audit|treasury/i,
    names: [
      name(msg`Accounts Payable`, 'Accounts Payable'),
      name(msg`Accounts Receivable`, 'Accounts Receivable'),
      name(msg`Expense Claims`, 'Expense Claims'),
      name(msg`Tax & Audit`, 'Tax & Audit'),
    ],
    prompt: {
      label: msg`Vendor invoices folder`,
      prompt:
        'Create an Accounts Payable folder for vendor invoices, purchase orders and payment approvals',
    },
  },
  {
    match: /human|\bhr\b|people|talent|payroll/i,
    names: [
      name(msg`Employee Records`, 'Employee Records'),
      name(msg`Payslips`, 'Payslips'),
      name(msg`Recruitment`, 'Recruitment'),
      name(msg`Leave & Attendance`, 'Leave & Attendance'),
    ],
    prompt: {
      label: msg`Employee files folder`,
      prompt:
        'Create an HR folder for employee records, offer letters, payslips and ID documents',
    },
  },
  {
    match: /sales|marketing/i,
    names: [
      name(msg`Customer Contracts`, 'Customer Contracts'),
      name(msg`Quotations`, 'Quotations'),
      name(msg`Sales Orders`, 'Sales Orders'),
      name(msg`Marketing Assets`, 'Marketing Assets'),
    ],
    prompt: {
      label: msg`Customer deals folder`,
      prompt:
        'Create a Sales folder for customer quotations, contracts and sales orders',
    },
  },
  {
    match: /operation|procure|purchas/i,
    names: [
      name(msg`Purchase Orders`, 'Purchase Orders'),
      name(msg`Vendor Documents`, 'Vendor Documents'),
      name(msg`Delivery Notes`, 'Delivery Notes'),
    ],
    prompt: {
      label: msg`Purchase orders folder`,
      prompt:
        'Create an Operations folder for purchase orders, vendor documents and delivery notes',
    },
  },
  {
    match: /customer|support|service/i,
    names: [
      name(msg`Customer Complaints`, 'Customer Complaints'),
      name(msg`Service Requests`, 'Service Requests'),
      name(msg`Customer Records`, 'Customer Records'),
    ],
    prompt: {
      label: msg`Customer complaints folder`,
      prompt:
        'Create a Customer Support folder for complaints, service requests and resolution notes',
    },
  },
  {
    match: /\bit\b|technolog|software|engineering/i,
    names: [
      name(msg`IT Assets`, 'IT Assets'),
      name(msg`Software Licences`, 'Software Licences'),
      name(msg`Vendor Contracts`, 'Vendor Contracts'),
    ],
    prompt: {
      label: msg`IT assets folder`,
      prompt:
        'Create an IT folder for hardware assets, software licences and vendor contracts',
    },
  },
  {
    match: /product|design|r&d|research/i,
    names: [
      name(msg`Product Specifications`, 'Product Specifications'),
      name(msg`Design Documents`, 'Design Documents'),
      name(msg`Test Reports`, 'Test Reports'),
    ],
  },
  {
    match: /health|medical|clinic|hospital|pharma/i,
    names: [
      name(msg`Patient Records`, 'Patient Records'),
      name(msg`Consent Forms`, 'Consent Forms'),
      name(msg`Insurance Claims`, 'Insurance Claims'),
    ],
    prompt: {
      label: msg`Patient records folder`,
      prompt:
        'Create a Patient Records folder for registration forms, consent forms and lab reports',
    },
  },
  {
    match: /educat|training|learning|school|academ/i,
    names: [
      name(msg`Student Records`, 'Student Records'),
      name(msg`Training Certificates`, 'Training Certificates'),
      name(msg`Course Materials`, 'Course Materials'),
    ],
  },
  {
    match: /manufactur|production|plant|quality/i,
    names: [
      name(msg`Work Orders`, 'Work Orders'),
      name(msg`Quality Certificates`, 'Quality Certificates'),
      name(msg`Bill of Materials`, 'Bill of Materials'),
    ],
  },
  {
    match: /legal|complian|contract/i,
    names: [
      name(msg`Legal Contracts`, 'Legal Contracts'),
      name(msg`Compliance Policies`, 'Compliance Policies'),
      name(msg`Litigation Files`, 'Litigation Files'),
    ],
    prompt: {
      label: msg`Legal contracts folder`,
      prompt:
        'Create a Legal folder for contracts, NDAs and compliance documents',
    },
  },
]

const INDUSTRY_RULES: Rule[] = [
  {
    match: /bank|financ|insur|bfsi/i,
    names: [
      name(msg`KYC Documents`, 'KYC Documents'),
      name(msg`Loan Applications`, 'Loan Applications'),
      name(msg`Insurance Claims`, 'Insurance Claims'),
    ],
    prompt: {
      label: msg`Customer KYC folder`,
      prompt:
        'Create a KYC folder for customer identity proofs, address proofs and account opening forms',
    },
  },
  {
    match: /health|life science|medical|pharma/i,
    names: [
      name(msg`Patient Records`, 'Patient Records'),
      name(msg`Lab Reports`, 'Lab Reports'),
      name(msg`Consent Forms`, 'Consent Forms'),
    ],
    prompt: {
      label: msg`Patient records folder`,
      prompt:
        'Create a Patient Records folder for registration forms, consent forms and lab reports',
    },
  },
  {
    match: /legal|law/i,
    names: [
      name(msg`Case Files`, 'Case Files'),
      name(msg`Legal Contracts`, 'Legal Contracts'),
      name(msg`Court Filings`, 'Court Filings'),
    ],
    prompt: {
      label: msg`Client case files folder`,
      prompt:
        'Create a Case Files folder for client matters, evidence and court filings',
    },
  },
  {
    match: /government|public/i,
    names: [
      name(msg`Citizen Applications`, 'Citizen Applications'),
      name(msg`Tenders`, 'Tenders'),
      name(msg`Permits & Licences`, 'Permits & Licences'),
    ],
    prompt: {
      label: msg`Citizen applications folder`,
      prompt:
        'Create a Citizen Applications folder for application forms, supporting documents and approvals',
    },
  },
  {
    match: /manufactur|logistic|supply chain/i,
    names: [
      name(msg`Purchase Orders`, 'Purchase Orders'),
      name(msg`Shipping Documents`, 'Shipping Documents'),
      name(msg`Quality Certificates`, 'Quality Certificates'),
    ],
    prompt: {
      label: msg`Shipping documents folder`,
      prompt:
        'Create a Shipping Documents folder for bills of lading, packing lists and delivery notes',
    },
  },
  {
    match: /real estate|construction|property/i,
    names: [
      name(msg`Property Documents`, 'Property Documents'),
      name(msg`Lease Agreements`, 'Lease Agreements'),
      name(msg`Project Drawings`, 'Project Drawings'),
    ],
    prompt: {
      label: msg`Lease agreements folder`,
      prompt:
        'Create a Lease Agreements folder for tenant leases, renewals and property documents',
    },
  },
  {
    match: /professional|consult/i,
    names: [
      name(msg`Client Engagements`, 'Client Engagements'),
      name(msg`Proposals`, 'Proposals'),
      name(msg`Statements of Work`, 'Statements of Work'),
    ],
    prompt: {
      label: msg`Client engagements folder`,
      prompt:
        'Create a Client Engagements folder for proposals, statements of work and signed contracts',
    },
  },
  {
    match: /educat|academ/i,
    names: [
      name(msg`Student Records`, 'Student Records'),
      name(msg`Admissions`, 'Admissions'),
      name(msg`Exam Results`, 'Exam Results'),
    ],
    prompt: {
      label: msg`Admissions folder`,
      prompt:
        'Create an Admissions folder for application forms, transcripts and ID documents',
    },
  },
  {
    match: /energy|utilit|resource|oil|mining/i,
    names: [
      name(msg`Asset Maintenance`, 'Asset Maintenance'),
      name(msg`Safety Permits`, 'Safety Permits'),
      name(msg`Inspection Reports`, 'Inspection Reports'),
    ],
    prompt: {
      label: msg`Inspection reports folder`,
      prompt:
        'Create an Inspection Reports folder for site inspections, safety permits and maintenance logs',
    },
  },
  {
    match: /retail|e-?commerce|shop/i,
    names: [
      name(msg`Supplier Invoices`, 'Supplier Invoices'),
      name(msg`Returns & Refunds`, 'Returns & Refunds'),
      name(msg`Product Catalog`, 'Product Catalog'),
    ],
    prompt: {
      label: msg`Supplier invoices folder`,
      prompt:
        'Create a Supplier Invoices folder for supplier bills, credit notes and payment records',
    },
  },
  {
    match: /technolog|\bit\b|software|saas/i,
    names: [
      name(msg`Client Contracts`, 'Client Contracts'),
      name(msg`Software Licences`, 'Software Licences'),
      name(msg`Project Documentation`, 'Project Documentation'),
    ],
    prompt: {
      label: msg`Client contracts folder`,
      prompt:
        'Create a Client Contracts folder for master agreements, statements of work and NDAs',
    },
  },
]

const ROLE_RULES: Rule[] = [
  {
    match: /executive|director|ceo|cfo|founder|owner/i,
    names: [name(msg`Board Reports`, 'Board Reports')],
  },
  {
    match: /manager|supervisor|lead|head/i,
    names: [name(msg`Approvals & Sign-offs`, 'Approvals & Sign-offs')],
  },
  { match: /admin/i, names: [name(msg`Company Policies`, 'Company Policies')] },
]

/** Shown when the user gave no answers, or none matched. */
export const DEFAULT_FOLDER_NAMES: FolderNameSuggestion[] = [
  name(msg`Accounts Payable`, 'Accounts Payable'),
  name(msg`Accounts Receivable`, 'Accounts Receivable'),
  name(msg`HR Documents`, 'HR Documents'),
  name(msg`Legal Contracts`, 'Legal Contracts'),
]

export const DEFAULT_FOLDER_PROMPTS: FolderPromptSuggestion[] = [
  {
    label: msg`HR payslips folder`,
    prompt: 'Create an HR folder for payslips and employee documents',
  },
  {
    label: msg`Legal contracts folder`,
    prompt: 'Create a Legal folder for contracts and compliance documents',
  },
  {
    label: msg`Accounts payable folder`,
    prompt:
      'Create an Accounts Payable folder for invoices, POs, and vendor bills',
  },
]

const MAX_NAMES = 6
const MIN_NAMES = 4
const MAX_PROMPTS = 3

const findRule = (rules: Rule[], answer?: string) =>
  answer ? rules.find((r) => r.match.test(answer)) : undefined

export type FolderSuggestions = {
  names: FolderNameSuggestion[]
  /** True when at least one suggestion came from the user's role, department or industry. */
  personalised: boolean
  prompts: FolderPromptSuggestion[]
}

/**
 * Folder names and full folder ideas for the AI Folder Builder, based on the sign-up answers:
 * department and industry first (taking turns), then one for the role, then general ones to fill up.
 */
export const suggestFolders = (profile: ProfileAnswers): FolderSuggestions => {
  const dept = findRule(DEPARTMENT_RULES, profile.department)
  const industry = findRule(INDUSTRY_RULES, profile.industry)
  const role = findRule(ROLE_RULES, profile.role)

  const names: FolderNameSuggestion[] = []
  const add = (n?: FolderNameSuggestion) => {
    if (!n || names.length >= MAX_NAMES) return
    if (names.some((x) => x.value === n.value)) return
    names.push(n)
  }
  const longest = Math.max(dept?.names.length ?? 0, industry?.names.length ?? 0)
  // At least one round, so a role-only match still gets its suggestion.
  for (let i = 0; i < Math.max(longest, 1); i += 1) {
    add(dept?.names[i])
    add(industry?.names[i])
    if (i === 0) add(role?.names[0])
  }
  const personalised = names.length > 0
  for (const n of DEFAULT_FOLDER_NAMES) {
    if (names.length >= MIN_NAMES) break
    add(n)
  }

  const prompts: FolderPromptSuggestion[] = []
  for (const p of [dept?.prompt, industry?.prompt, ...DEFAULT_FOLDER_PROMPTS]) {
    if (!p || prompts.length >= MAX_PROMPTS) continue
    if (prompts.some((x) => x.prompt === p.prompt)) continue
    prompts.push(p)
  }

  return { names, personalised, prompts }
}

/** Department and industry joined for the greeting ("Finance & Accounting · Retail & E-commerce"), or ''. */
export const profileSummary = (profile: ProfileAnswers) =>
  [profile.department, profile.industry].filter(Boolean).join(' · ')
