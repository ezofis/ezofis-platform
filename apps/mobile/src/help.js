// EZOFIS help and documentation (docs.ezofis.com, the same site the web app's Help links open). It opens in the
// phone's browser: Capacitor hands window.open with _blank to the system browser.
export const HELP_URL = 'https://docs.ezofis.com/';
export function openHelp() {
  try { window.open(HELP_URL, '_blank', 'noopener'); return true; } catch (e) { return false; }
}
