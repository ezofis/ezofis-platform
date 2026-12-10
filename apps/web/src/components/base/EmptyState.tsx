import Button from '@/components/base/button/Button'
import IconIllustrated from '@/components/base/icon/IconIllustrated'
import cn from '@/utils/cn'
import Title from './Title'

interface Props {
  description: string
  icon: string
  title: string
  className?: string
  /** Shows the actions disabled because the trial ended (view only); hovering them says why. */
  primaryActionDisabled?: boolean
  primaryActionIcon?: string
  primaryActionLabel?: string
  secondaryActionDisabled?: boolean
  secondaryActionLabel?: string
  onPrimaryAction?: () => void
  onSecondaryAction?: () => void
}

const EmptyState = ({
  className,
  description,
  icon,
  primaryActionDisabled,
  primaryActionIcon,
  primaryActionLabel,
  secondaryActionDisabled,
  secondaryActionLabel,
  title,
  onPrimaryAction,
  onSecondaryAction,
}: Props) => {
  return (
    <div className={cn('max-w-xl', className)}>
      <IconIllustrated icon={icon} />

      <Title
        className='mt-6 text-center'
        description={description}
        level={3}
        title={title}
      />

      {(primaryActionLabel || secondaryActionLabel) && (
        <div className='mt-6 flex justify-center gap-3'>
          {secondaryActionLabel && (
            <Button
              color='gray'
              data-view-only={secondaryActionDisabled || undefined}
              disabled={secondaryActionDisabled}
              label={secondaryActionLabel}
              variant='outline'
              onClick={onSecondaryAction}
            />
          )}

          {primaryActionLabel && (
            <Button
              data-view-only={primaryActionDisabled || undefined}
              disabled={primaryActionDisabled}
              icon={primaryActionIcon}
              label={primaryActionLabel}
              onClick={onPrimaryAction}
            />
          )}
        </div>
      )}
    </div>
  )
}

EmptyState.displayName = 'EmptyState'
export default EmptyState
