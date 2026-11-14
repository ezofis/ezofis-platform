// One sign-out for the whole app (side menu and Settings): stop push and the background check for this session,
// end the sign-in on the server (refresh token), forget the session and the passcode, and go back to the start screen.
import { useNavigate } from 'react-router-dom';
import { useStore } from './store.jsx';
import { loadSession, clearSession, revokeRefreshToken } from './api.js';
import { pushUnregister } from './push.js';
import { bgSession } from './background.js';

export function useSignOut() {
  const nav = useNavigate();
  const { syncSession } = useStore();
  return () => {
    pushUnregister(loadSession());
    revokeRefreshToken();
    clearSession();
    bgSession(null);
    syncSession();
    try { localStorage.removeItem('ezofis.pin'); } catch (e) { /* storage unavailable */ }
    nav('/welcome', { replace: true });
  };
}
