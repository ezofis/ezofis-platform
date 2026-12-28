import { AnimatePresence } from 'motion/react'
import SkeletonCard from '@/components/common/skeletons/SkeletonCard'
import authUserStore from '@/stores/authUserStore'
import Overview from './components/Overview'
import Steps from './components/setup/components/Steps'
import setupStore from './stores/useSetupStore'

const AccountsPayable = () => {
  const isSetupStarted = setupStore((state) => state.isSetupStarted)
  const isApSetUpCompleted = setupStore((state) => state.isApSetUpCompleted)
  // "Set up" is only known once the session arrives (slow on some loads). Until then the session saved on the last
  // visit says what to expect: set up → loading, not "No Data Available".
  const savedConfiguration = authUserStore((s) => s.session?.configuration)
  const waitingForSetupState =
    !isApSetUpCompleted &&
    savedConfiguration !== undefined &&
    savedConfiguration !== null &&
    String(savedConfiguration) !== '0'

  return (
    <AnimatePresence mode='wait'>
      {isSetupStarted ? (
        <Steps key='steps' />
      ) : waitingForSetupState ? (
        <div
          className='flex flex-col gap-4 pt-3 pr-[max(0px,calc(1rem-var(--scrollbar-width,0px)))] pl-4'
          key='loading'
        >
          <SkeletonCard height='h-20' />
          <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3'>
            <SkeletonCard height='h-28' />
            <SkeletonCard height='h-28' />
            <SkeletonCard height='h-28' />
          </div>
          <SkeletonCard height='h-64' />
        </div>
      ) : !isApSetUpCompleted ? (
        <Overview key='overview' />
      ) : null}
    </AnimatePresence>
  )
}

AccountsPayable.displayName = 'AccountsPayable'
export default AccountsPayable
