import { useCallback, useEffect, useRef, useState } from 'react'
import {
  agentTryApi,
  toTryError,
  type TryError,
  type TryInput,
  type TryTarget,
} from '@/api/v6/agentTry'
import { endsSession, type TryTurn } from './tryItModel'

/**
 * One try session on one agent. Run starts a session (turn 1); a follow-up
 * adds a turn to it. The session is ended on the server when the person
 * clears it, leaves the tab, or opens another agent.
 */
export const useTrySession = (slug: string) => {
  const [turns, setTurns] = useState<TryTurn[]>([])
  const [error, setError] = useState<null | TryError>(null)
  const [pending, setPending] = useState(false)
  const session = useRef<null | string>(null)
  const alive = useRef(true)

  const endCurrent = useCallback(() => {
    const id = session.current
    session.current = null
    if (id) void agentTryApi.end(slug, id)
  }, [slug])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      endCurrent()
    }
  }, [endCurrent])

  const send = useCallback(
    async (
      input: TryInput,
      opts: { files?: File[]; followUp?: boolean; target?: TryTarget },
    ) => {
      setPending(true)
      setError(null)
      try {
        const uploaded = opts.files?.length
          ? await agentTryApi.uploadFiles(opts.files)
          : []
        const full: TryInput = {
          ...input,
          files: [...(input.files ?? []), ...uploaded],
        }
        const followUp = Boolean(opts.followUp && session.current)
        if (!followUp) endCurrent()
        const answer = followUp
          ? await agentTryApi.turn(slug, session.current as string, full)
          : await agentTryApi.start(slug, full, opts.target ?? 'draft')
        if (!alive.current) {
          // Left the tab while the run was on its way: end what it opened.
          void agentTryApi.end(slug, answer.session)
          return null
        }
        session.current = answer.session
        const turn: TryTurn = {
          answer,
          fileNames: (full.files ?? []).map((f) => f.name),
          input: full,
        }
        setTurns((prev) => (followUp ? [...prev, turn] : [turn]))
        return answer
      } catch (e) {
        const err = toTryError(e)
        if (!alive.current) return null
        if (endsSession(err.code)) session.current = null
        setError(err)
        return null
      } finally {
        if (alive.current) setPending(false)
      }
    },
    [endCurrent, slug],
  )

  const clear = useCallback(() => {
    endCurrent()
    setTurns([])
    setError(null)
  }, [endCurrent])

  return {
    clear,
    error,
    pending,
    send,
    turns,
    hasSession: () => Boolean(session.current),
    sessionId: () => session.current,
  }
}

export default useTrySession
