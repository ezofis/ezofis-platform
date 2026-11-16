# App languages and translations

The mobile app can be used in **English, Arabic (العربية), Hindi (हिन्दी) and French (Français)**. The user picks one in **Settings → Language**. The phone keeps the choice; with no choice saved, the app follows the phone's language, falling back to English.

## How it works
- `src/i18n.js` defines `t('English text')`, which returns the text in the chosen language. The English text itself is the key, so a text with no translation simply shows in English.
- Translations live in `src/locales/ar.js`, `hi.js` and `fr.js`: one line per text, `"English": "translation"`.
- Placeholders such as `{n}`, `{name}` and `{wf}` are filled in by the app. Keep them exactly as written, and move them wherever the sentence needs them.
- **Arabic** sets `<html dir="rtl">`. The layout mirrors, the side menu comes in from the right, the swipe to open it is mirrored, and arrows turn round (see the "languages" block at the end of `src/styles.css`). Emails and numbers stay left to right.
- Arabic and Hindi use the phone's own fonts, because the app's font (Poppins) has no Arabic or Devanagari letters.
- **Not translated, by design:** anything that comes from EZOFIS as entered, such as workflow, form, field, folder and file names, action button labels, notification titles and server messages.

## What is translated so far
Side menu, top bars and navigation rail; Assistant; Dashboard; Notifications; Settings; Welcome, Welcome back, sign-in, 2FA and passcode; sign-in error messages.

Still in English: Inbox and request detail, New request, Folders, upload, file viewer and the AI chat. These follow in separate PRs.

## Reviewing the drafts (please)
The Arabic, Hindi and French texts were **drafted by Claude (AI)** and need checking by native speakers before a store release. For each language:
1. Open the app, choose the language in Settings, and go through the screens above. For Arabic, also check the right-to-left layout.
2. Correct the text in `src/locales/<code>.js`. Don't change the English keys on the left.
3. Points to check in particular:
   - Arabic plural forms: the app uses separate sentences for 1 and for more than 1 (for example `{n} request …` and `{n} requests …`), and Arabic may need more nuance for 2 and for 3–10.
   - The tone of the greetings.
   - Hindi words for "workflow", "inbox" and "dashboard": keep the English loanwords, or use Hindi terms?

## Adding a text
1. In the screen, write `t('Exact English text')`, or `t('Hello, {name}', { name })` for a text with a placeholder.
2. Add the same English text with its translation to all three locale files.
3. Run `tests/e2e/test_flow29.py`, which checks switching languages, Arabic right to left, and no sideways scroll at 320 px.
