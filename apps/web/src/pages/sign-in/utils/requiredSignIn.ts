export type RequiredSignIn = 'Google' | 'Microsoft' | 'password'

/** How a Classic account must be signed in to, from its refusal: "You should login with Microsoft". */
export const getRequiredSignIn = (
  message?: null | string,
): null | RequiredSignIn => {
  const method = /you should (?:log|sign)\s*in with\s+(\w+)/i
    .exec(message || '')?.[1]
    ?.toLowerCase()
  if (method === 'microsoft') return 'Microsoft'
  if (method === 'google') return 'Google'
  return method === 'password' ? 'password' : null
}

/** Whether Microsoft or Google signed in the person the account belongs to. A username can't be compared. */
export const isSameSignInEmail = (accountEmail: string, signedEmail: string) =>
  !accountEmail.includes('@') ||
  accountEmail.trim().toLowerCase() === signedEmail.trim().toLowerCase()
