import ChangePassword from './components/ChangePassword'
import TwoFactorAuthentication from './components/TwoFactorAuthentication'

const Security = () => (
  <>
    <ChangePassword />
    <TwoFactorAuthentication />
  </>
)

Security.displayName = 'Security'
export default Security
