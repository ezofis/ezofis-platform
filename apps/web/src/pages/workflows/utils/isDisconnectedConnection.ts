/** A connection someone disconnected: still in the API's list, but it can't read mail until a new sign-in. */
export const isDisconnectedConnection = (item: unknown) => {
  const connection = item as null | {
    oAuthStatus?: null | string
    oauthStatus?: null | string
  }
  const status = connection?.oAuthStatus ?? connection?.oauthStatus ?? ''
  return status.toLowerCase() === 'revoked'
}
