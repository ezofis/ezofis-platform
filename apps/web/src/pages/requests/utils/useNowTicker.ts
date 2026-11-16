import { useSyncExternalStore } from 'react'

// One shared 1-second clock for every live time on screen (request cards, SLA countdowns), instead
// of one interval per card. It runs only while something is subscribed.
const listeners = new Set<() => void>()
let now = Date.now()
let timer: null | ReturnType<typeof setInterval> = null

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  if (!timer) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      for (const l of listeners) l()
    }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

const noopSubscribe = () => () => {}

/** The current time, updated every second while `active`. */
const useNowTicker = (active = true) =>
  useSyncExternalStore(
    active ? subscribe : noopSubscribe,
    () => (active ? now : 0),
    () => 0,
  ) || Date.now()

export default useNowTicker
