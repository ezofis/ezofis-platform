/** How many names to try ("Accounts Payable", "Accounts Payable 2", … "Accounts Payable 20") before giving up. */
export const MAX_NAME_TRIES = 20

/** The name to try on attempt `n` (1-based): the base name first, then "<base> 2", "<base> 3", … */
export const nameForAttempt = (base: string, n: number) =>
  n <= 1 ? base : `${base} ${n}`

/**
 * Creates something whose name must be unique in the workspace (folder, form, workflow). The API checks the name in
 * the database and refuses a taken one (`nameTaken`); then the next name is tried, so a user who already has an
 * "Accounts Payable" folder gets "Accounts Payable 2". Returns the last response and the name it was made with.
 */
export const createWithFreeName = async <R extends { nameTaken?: boolean }>(
  base: string,
  create: (name: string) => Promise<R>,
): Promise<{ name: string; res: R }> => {
  let name = base
  let res = await create(name)
  for (let n = 2; res.nameTaken && n <= MAX_NAME_TRIES; n += 1) {
    name = nameForAttempt(base, n)
    res = await create(name)
  }
  return { name, res }
}

/** A copy of a form or workflow payload with `settings.general.name` set (where the API reads the name). */
export const withGeneralName = <T>(payload: T, name: string): T => {
  const p = payload as { settings?: { general?: Record<string, unknown> } }
  return {
    ...p,
    settings: {
      ...p.settings,
      general: { ...p.settings?.general, name },
    },
  } as T
}
