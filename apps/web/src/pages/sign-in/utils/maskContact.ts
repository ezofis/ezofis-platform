/** jo**@example.com: enough to recognise the address, not to learn it. */
export const maskEmail = (email: string) => {
  const at = email.lastIndexOf('@')
  if (at < 1) return email
  const name = email.slice(0, at)
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(2, name.length - 2))}${email.slice(at)}`
}

/** The last two digits only, however the number is written. */
export const maskMobile = (mobile: string) =>
  mobile.length > 2 ? `•••• ${mobile.slice(-2)}` : mobile
