/** Shared by the Billing details forms (before and after payment). */

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** India GSTIN, e.g. 29ABCDE1234F1Z5 (the API checks it again). */
export const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

/** Bill-to countries (ISO codes; names come from the browser in the user's language). */
export const COUNTRY_CODES = [
  'IN',
  'AE',
  'AU',
  'BH',
  'BD',
  'CA',
  'DE',
  'EG',
  'FR',
  'GB',
  'HK',
  'ID',
  'IE',
  'IT',
  'JP',
  'KE',
  'KW',
  'LK',
  'MY',
  'NG',
  'NL',
  'NP',
  'NZ',
  'OM',
  'PH',
  'QA',
  'SA',
  'SG',
  'TH',
  'US',
  'VN',
  'ZA',
]
