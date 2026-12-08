import { useCallback, useEffect, useRef, useState } from 'react'
import {
  agentTryApi,
  toTryError,
  type TryError,
  type TryInput,
  type TryTarget,
} from '@/api/v6/agentTry'
import { endsSession, type TryTurn } from './tryItModel'

export const POLL_MS = 3000
const MAX_READ_FAILURES = 5

/**
 * One try session on one agent. Run starts a session (turn 1); a follow-up
 * adds a turn to it. A slow turn answers `running` and is read until it ends. The session is ended on the server when the person
 * clears it, leaves the tab, or opens another agent.
 */
export const useTrySession = (slug: string) => {
  const [turns, setTurns] = useState<TryTurn[]>([])
  const [error, setError] = useState<null | TryError>(null)
  const [pending, setPending] = useState(false)
  const [working, setWorking] = useState(false)
  // What the run in progress has done so far, and when it was sent.
  const [progress, setProgress] = useState<{
    startedAt: string
    steps: string[]
  }>({ startedAt: '', steps: [] })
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

  /** Reads a running turn until it ends. Null when the person cleared or left. */
  const waitFor = useCallback(
    async (id: string) => {
      let failures = 0
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (!alive.current || session.current !== id) return null
        try {
          const next = await agentTryApi.read(slug, id)
          if (!alive.current || session.current !== id) return null
          if (next.status !== 'running') return next
          setProgress((prev) => ({ ...prev, steps: next.steps }))
          failures = 0
        } catch (e) {
          if (!alive.current || session.current !== id) return null
          // One lost reply must not lose a run that takes minutes.
          failures += 1
          if (
            endsSession(toTryError(e).code) ||
            failures >= MAX_READ_FAILURES
          ) {
            throw e
          }
        }
      }
    },
    [slug],
  )

  const send = useCallback(
    async (
      input: TryInput,
      opts: { files?: File[]; followUp?: boolean; target?: TryTarget },
    ) => {
      setPending(true)
      setError(null)
      setProgress({ startedAt: new Date().toISOString(), steps: [] })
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
        let answer = followUp
          ? await agentTryApi.turn(slug, session.current as string, full)
          : await agentTryApi.start(slug, full, opts.target ?? 'draft')
        if (!alive.current) {
          // Left the tab while the run was on its way: end what it opened.
          void agentTryApi.end(slug, answer.session)
          return null
        }
        session.current = answer.session
        if (answer.status === 'running') {
          setWorking(true)
          const finished = await waitFor(answer.session)
          if (!finished) return null
          answer = finished
        }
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
        if (alive.current) {
          setPending(false)
          setWorking(false)
        }
      }
    },
    [endCurrent, slug, waitFor],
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
    progress,
    send,
    turns,
    working,
    hasSession: () => Boolean(session.current),
    sessionId: () => session.current,
  }
}

export default useTrySession
