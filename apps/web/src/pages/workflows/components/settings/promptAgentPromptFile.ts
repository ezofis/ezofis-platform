/** Read in the browser; every other type is read by the server (Word, PDF, images with OCR). */
export const PLAIN_TEXT = /\.(txt|md|markdown|mdc|json|csv|xml|ya?ml|prompt)$/i
export const ACCEPT =
  '.txt,.md,.markdown,.json,.csv,.xml,.yaml,.yml,.docx,.pdf,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp'

export const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback
