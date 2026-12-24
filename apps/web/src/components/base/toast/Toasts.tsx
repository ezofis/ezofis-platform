import { Notifications as Base } from '@mantine/notifications'

const Toasts = () => {
  return (
    <Base
      // Above dialogs (Modal is 30000), so a message raised from inside one is not hidden behind it.
      zIndex={40000}
      classNames={{
        notification:
          'items-start border border-gray-3 bg-surface-raised shadow-md before:w-1',
      }}
    />
  )
}

Toasts.displayName = 'Toasts'
export default Toasts
