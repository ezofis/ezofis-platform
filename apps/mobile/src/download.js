// Saving a file the person downloads from the app. A plain <a download> link does nothing inside the Android and
// iOS app web views, so each platform has its own way:
//  • Android app (Capacitor): native plugin EzofisFiles (android/.../EzofisFilesPlugin.java) → Downloads/EZOFIS,
//    then "Open" in the toast opens it in another app.
//  • iOS app (Capacitor): @capacitor/filesystem writes it to the app's cache, then @capacitor/share opens the share
//    sheet (Save to Files, AirDrop, Mail…), the usual way to save on iPhone.
//  • Test APK shell: prompt('ezofis:save', 'name\nmime\nbase64') → Downloads/EZOFIS (Android 10 and later).
//  • Browser: an <a download> link.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { t } from './i18n.js';

const EzofisFiles = registerPlugin('EzofisFiles');
const isNative = () => Capacitor.isNativePlatform();
const isShell = () => !isNative() && location.protocol === 'file:' && /Android/i.test(navigator.userAgent);

export const safeFileName = (n) => String(n || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'file';

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Which way this device saves files: 'android' | 'ios' | 'shell' | 'browser'. */
export function saveMode() {
  if (isNative()) return Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';
  return isShell() ? 'shell' : 'browser';
}

/**
 * Saves a Blob under `name`. Resolves { ok, message, open? } for a toast; never throws.
 * `open` (Android app only) opens the saved file in another app.
 */
export async function saveFile(blob, name) {
  const fileName = safeFileName(name);
  const mime = blob.type || 'application/octet-stream';
  const mode = saveMode();
  try {
    if (mode === 'android') {
      const r = await EzofisFiles.save({ name: fileName, mime, data: await toBase64(blob) });
      return { ok: true, message: r.where === 'downloads' ? t('Saved to Downloads › EZOFIS.') : t('Saved on this phone.'), open: () => EzofisFiles.open({ uri: r.uri, mime }).catch(() => {}) };
    }
    if (mode === 'ios') {
      const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
      const w = await Filesystem.writeFile({ path: fileName, data: await toBase64(blob), directory: Directory.Cache });
      try { await Share.share({ title: fileName, files: [w.uri] }); } catch (e) { /* the share sheet was closed */ }
      return { ok: true, message: '' };
    }
    if (mode === 'shell') {
      const r = window.prompt('ezofis:save', `${fileName}\n${mime}\n${await toBase64(blob)}`);
      if (r === 'saved') return { ok: true, message: t('Saved to Downloads › EZOFIS.') };
      if (r === 'old') return { ok: false, message: t('Saving files needs Android 10 or later in this test app.') };
      return { ok: false, message: t("Couldn't save the file. Try again.") };
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return { ok: true, message: t('Downloading {name}.', { name: fileName }) };
  } catch (e) {
    return { ok: false, message: t("Couldn't save the file. Try again.") };
  }
}

/**
 * Shares a Blob through the phone's share sheet. Resolves { ok, message } (message empty when nothing to say).
 * Android and iOS apps: @capacitor/share with the file written to the app's cache (Android reads it through the
 * app's FileProvider, cache-path in res/xml/file_paths.xml). Browser: the Web Share API when it can share files.
 */
// true when the phone can hand a file to other apps (the native share sheet, or Web Share with files)
export function canShareFiles() {
  try { return isNative() || !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'x.txt', { type: 'text/plain' })] })); } catch (e) { return false; }
}

export async function shareFile(blob, name) {
  const fileName = safeFileName(name);
  try {
    if (isNative()) {
      const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
      const w = await Filesystem.writeFile({ path: fileName, data: await toBase64(blob), directory: Directory.Cache });
      try { await Share.share({ title: fileName, files: [w.uri] }); } catch (e) { /* the share sheet was closed */ }
      return { ok: true, message: '' };
    }
    const f = new File([blob], fileName, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: fileName }); } catch (e) { /* closed */ }
      return { ok: true, message: '' };
    }
    return { ok: false, message: t("Sharing isn't available here. Download the file to share it.") };
  } catch (e) {
    return { ok: false, message: t("Couldn't share the file. Try again.") };
  }
}
