// Portal top bar color chosen in Portal Configuration → Branding.

export const isPortalHeaderColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

// Dark bars get light text and vice versa (WCAG relative luminance)
export const isDarkHeaderColor = (hex: string) => {
  const channel = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance < 0.4
}
