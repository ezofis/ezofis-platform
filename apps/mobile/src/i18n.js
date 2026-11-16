// App languages: English (default), Arabic (right to left), Hindi and French.
//
// t('Inbox') returns the text in the chosen language, or the English text when there's no translation yet, so
// untranslated screens keep working. The English text is the key, like gettext: write it exactly as it shows in
// English. {name} placeholders are filled from the second argument: t('Good morning, {name}', { name }).
// Only the app's own text is translated. Workflow, form, folder and file names come from EZOFIS as entered.
//
// Translations live in src/locales/<code>.js. They were drafted for review by native speakers; see
// docs/translations.md for how to check and add them.
import { useSyncExternalStore } from 'react';
import ar from './locales/ar.js';
import hi from './locales/hi.js';
import fr from './locales/fr.js';

export const LANGUAGES = [
  { code: 'en', name: 'English', english: 'English' },
  { code: 'ar', name: 'العربية', english: 'Arabic', dir: 'rtl' },
  { code: 'hi', name: 'हिन्दी', english: 'Hindi' },
  { code: 'fr', name: 'Français', english: 'French' },
];
const DICTS = { ar, hi, fr };
const KEY = 'ezofis.lang';
const codes = LANGUAGES.map((l) => l.code);

function deviceLanguage() {
  try {
    const list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]) || [];
    for (const l of list) { const c = String(l || '').slice(0, 2).toLowerCase(); if (codes.includes(c)) return c; }
  } catch (e) { /* no navigator */ }
  return 'en';
}
function initial() {
  try {
    const q = new URLSearchParams(window.location.search).get('lang'); // tests and previews: ?lang=ar
    if (codes.includes(q)) return q;
    const saved = localStorage.getItem(KEY);
    if (codes.includes(saved)) return saved;
  } catch (e) { /* storage unavailable */ }
  return deviceLanguage();
}

let current = initial();
const listeners = new Set();

export const langInfo = (code = current) => LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];
export const getLang = () => current;
export const isRtl = () => langInfo().dir === 'rtl';

// <html lang dir>: the browser then lays the app out right to left for Arabic (see the RTL rules in styles.css).
export function applyLang() {
  if (typeof document === 'undefined') return;
  const el = document.documentElement;
  el.lang = current;
  el.dir = langInfo().dir || 'ltr';
}

export function setLang(code) {
  if (!codes.includes(code) || code === current) return;
  current = code;
  try { localStorage.setItem(KEY, code); } catch (e) { /* storage unavailable */ }
  applyLang();
  listeners.forEach((f) => f());
}

export function t(text, vars) {
  const dict = DICTS[current];
  let s = (dict && dict[text]) || text;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  return s;
}

const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };
// Re-renders the calling component when the language changes. The app shell uses it, so every screen updates.
export function useLang() { return useSyncExternalStore(subscribe, getLang, getLang); }

// Numbers and dates in the chosen language's format (Arabic keeps Western digits, as EZOFIS data is entered).
export const locale = () => ({ en: 'en-GB', ar: 'ar-u-nu-latn', hi: 'hi-IN', fr: 'fr-FR' }[current] || 'en-GB');
