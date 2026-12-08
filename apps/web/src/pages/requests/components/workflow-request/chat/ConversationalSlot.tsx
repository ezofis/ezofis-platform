import type { ComponentProps } from 'react'
import ConversationalFill from './ConversationalFill'

/** The form alone, or next to the chat when its layout is Conversational. */
export default function ConversationalSlot({
  enabled,
  ...props
}: ComponentProps<typeof ConversationalFill> & { enabled: boolean }) {
  return enabled ? <ConversationalFill {...props} /> : <>{props.children}</>
}
