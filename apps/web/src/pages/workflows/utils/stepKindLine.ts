import type { StepKind } from './stepIssues'

/**
 * The line under a step's name on the canvas: its type. When the name already says it ("Start" / Start,
 * "Email" / Email), the other wording is shown instead.
 */
export function stepKindLine(
  name: string,
  kind: StepKind,
  labels: Record<StepKind, string>,
  otherLabels: Record<StepKind, string>,
) {
  const words = (text: string) => ` ${text.trim().toLowerCase()} `
  return words(name).includes(words(labels[kind]))
    ? otherLabels[kind]
    : labels[kind]
}
