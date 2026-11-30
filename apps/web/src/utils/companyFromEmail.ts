// Personal mailbox providers: their domain says nothing about the company.
const PERSONAL_EMAIL_DOMAINS = new Set([
  'aol.com',
  'gmail.com',
  'gmx.com',
  'gmx.net',
  'googlemail.com',
  'hey.com',
  'hotmail.com',
  'icloud.com',
  'live.com',
  'mac.com',
  'mail.com',
  'me.com',
  'msn.com',
  'outlook.com',
  'pm.me',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'rediffmail.com',
  'tutanota.com',
  'yahoo.com',
  'yandex.com',
  'ymail.com',
  'zoho.com',
  'zohomail.com',
])

// Personal providers that also use country domains (yahoo.co.in, hotmail.fr, …).
const PERSONAL_EMAIL_NAMES = new Set([
  'gmail',
  'googlemail',
  'hotmail',
  'live',
  'outlook',
  'rediffmail',
  'yahoo',
  'ymail',
])

// Second-level parts of country domains, e.g. acme.co.uk, acme.com.au.
const GENERIC_SECOND_LEVEL = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'gov',
  'net',
  'org',
])

/**
 * Guesses a company name from a work email (`name@ezofis.com` → `Ezofis`).
 * Returns '' for personal mailboxes such as Gmail or Outlook.
 */
export const companyFromEmail = (email?: null | string): string => {
  const domain = email?.split('@')[1]?.trim().toLowerCase()
  if (!domain || PERSONAL_EMAIL_DOMAINS.has(domain)) return ''

  const parts = domain.split('.').filter(Boolean)
  if (parts.length < 2) return ''
  parts.pop() // top-level domain
  if (parts.length > 1 && GENERIC_SECOND_LEVEL.has(parts[parts.length - 1])) {
    parts.pop()
  }
  const name = parts[parts.length - 1]
  if (!name || PERSONAL_EMAIL_NAMES.has(name)) return ''

  return name
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}
