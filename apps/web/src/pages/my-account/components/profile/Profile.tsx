import ProfileInformation from './components/ProfileInformation'
import ProfilePicture from './components/ProfilePicture'

type ProfileProps = {
  dob: string | null
  fullName: string
  onDobChange: (value: string | null) => void
  onFullNameChange: (value: string) => void
}

const Profile = ({
  dob,
  fullName,
  onDobChange,
  onFullNameChange,
}: ProfileProps) => (
  <>
    <ProfilePicture />
    <ProfileInformation
      dob={dob}
      fullName={fullName}
      onDobChange={onDobChange}
      onFullNameChange={onFullNameChange}
    />
  </>
)

Profile.displayName = 'Profile'
export default Profile
