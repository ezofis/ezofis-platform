import { useState, type ReactNode } from 'react'

import { storageKey } from '../host'
import { Icon, Logo, type IconName } from '../ui/icons'
import { Sheet } from '../ui/Sheet'

// The first-run tour: a few short steps the first time someone signs in on this computer, each pointing at the
// header tab it explains. Skip at any time; the Account sheet shows it again.

export interface TourStep<T extends string = string> {
  title: string
  text: ReactNode
  /** The icon in the step's badge; the EZOFIS logo when left out. */
  icon?: IconName
  /** The header tab this step is about: it is highlighted and opened while the step shows. */
  tab?: T
}

const doneKey = () => storageKey('tourDone')

/** True until the tour was finished or skipped on this computer (per add-in). */
export function tourPending(): boolean {
  try {
    return window.localStorage.getItem(doneKey()) !== '1'
  } catch {
    return false
  }
}

export function markTourDone(): void {
  try {
    window.localStorage.setItem(doneKey(), '1')
  } catch {
    // Storage blocked: the tour shows again next time, which is harmless.
  }
}

interface Props<T extends string> {
  steps: TourStep<T>[]
  /** The step changed: open its tab (if it has one). */
  onStep: (step: TourStep<T>) => void
  onClose: () => void
}

export function Tour<T extends string>({ steps, onStep, onClose }: Props<T>) {
  const [i, setI] = useState(0)
  const step = steps[i]!
  const last = i === steps.length - 1

  function go(n: number) {
    setI(n)
    onStep(steps[n]!)
  }

  function finish() {
    markTourDone()
    onClose()
  }

  return (
    <Sheet
      title={
        <span className="tour-count">
          {i + 1} of {steps.length}
        </span>
      }
      onClose={finish}
      footer={
        <>
          {i === 0 ? (
            <button className="btn full" onClick={finish}>
              Skip
            </button>
          ) : (
            <button className="btn full" onClick={() => go(i - 1)}>
              Back
            </button>
          )}
          <button className="btn pri full" onClick={last ? finish : () => go(i + 1)}>
            {last ? 'Get started' : 'Next'}
          </button>
        </>
      }
    >
      <div className="tour" aria-live="polite">
        <span className="tour-ic">{step.icon ? <Icon name={step.icon} size={26} /> : <Logo />}</span>
        <h3>{step.title}</h3>
        <div className="tour-text">{step.text}</div>
        <div className="tour-dots" aria-hidden="true">
          {steps.map((s, n) => (
            <i key={s.title} className={n === i ? 'on' : ''} />
          ))}
        </div>
      </div>
    </Sheet>
  )
}
