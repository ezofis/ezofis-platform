// OpenRouter's browser sign-in (OAuth with PKCE). It needs no app registration and returns an ordinary API key,
// which is then saved like a typed one. https://openrouter.ai/docs/guides/overview/auth/oauth

const CHANNEL = 'ezofis-openrouter-auth'
const API = 'https://openrouter.ai/api/v1'

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const randomText = () => base64Url(crypto.getRandomValues(new Uint8Array(32)))

/** OpenRouter's public model list, to pick a model instead of typing its name. */
export async function listOpenRouterModels(): Promise<string[]> {
  const response = await fetch(`${API}/models`)
  if (!response.ok) throw new Error('models-failed')
  const { data } = (await response.json()) as { data: { id: string }[] }
  return data.map((m) => m.id).sort()
}

/**
 * Opens OpenRouter's sign-in window and resolves with the new key. Call it straight from a click, or the browser blocks
 * the window. Resolves with null when the user closes the window.
 */
export async function signInWithOpenRouter(): Promise<null | string> {
  const popup = window.open('', 'openrouter-sign-in', 'width=520,height=720')
  if (!popup) throw new Error('popup-blocked')

  const verifier = randomText()
  const state = randomText()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  )
  const url = new URL('https://openrouter.ai/auth')
  url.searchParams.set(
    'callback_url',
    `${window.location.origin}/openrouter-callback.html`,
  )
  url.searchParams.set('code_challenge', base64Url(new Uint8Array(digest)))
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  url.searchParams.set('key_label', 'EZOFIS')

  // The callback page answers on a same-origin channel; window.opener can be cut off by the other site.
  const channel = new BroadcastChannel(CHANNEL)
  let closedCheck: number | undefined
  const code = await new Promise<null | string>((resolve) => {
    channel.onmessage = (event) => {
      if (event.data?.state === state) resolve(event.data.code ?? null)
    }
    closedCheck = window.setInterval(() => {
      if (popup.closed) resolve(null)
    }, 1000)
    popup.location.href = url.toString()
  })
  window.clearInterval(closedCheck)
  channel.close()
  popup.close()
  if (!code) return null

  const response = await fetch(`${API}/auth/keys`, {
    body: JSON.stringify({
      code,
      code_challenge_method: 'S256',
      code_verifier: verifier,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  const key = response.ok ? (await response.json()).key : null
  if (!key) throw new Error('exchange-failed')
  return key
}
