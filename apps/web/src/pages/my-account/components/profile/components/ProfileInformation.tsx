import { useLingui } from '@lingui/react/macro'
import InputDate from '@/components/base/inputs/InputDate'
import InputText from '@/components/base/inputs/InputText'
import authUserStore from '@/stores/authUserStore'

type ProfileInformationProps = {
  dob: string | null
  fullName: string
  onDobChange: (value: string | null) => void
  onFullNameChange: (value: string) => void
}

const ProfileInformation = ({
  dob,
  fullName,
  onDobChange,
  onFullNameChange,
}: ProfileInformationProps) => {
  const { t } = useLingui()
  const email = authUserStore((state) => state.session?.email) || ''

  return (
    <div className='flex flex-col gap-6 md:gap-7'>
      <InputText label={t`Email`} value={email} disabled onChange={() => {}} />
      <InputText
        label={t`Full Name`}
        placeholder={t`Enter your full name`}
        value={fullName}
        onChange={onFullNameChange}
      />
      <InputDate label={t`Date of Birth`} value={dob} onChange={onDobChange} />
    </div>
  )
}

ProfileInformation.displayName = 'ProfileInformation'
export default ProfileInformation
