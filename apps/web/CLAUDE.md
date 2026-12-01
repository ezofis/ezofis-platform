# apps/web — notes for Claude

Kept short on purpose. Full architecture notes (routing groups, stores, API clients, auth, code style detail): `docs/claude-reference.md`. Read it only when needed.

React 19 + TS SPA, Vite, Mantine 8 + Tailwind 4, TanStack Router/Query, Zustand, Lingui. `@` = `src/`. Also shipped via Capacitor (`android/`, `ios/`).

## Commands (npm: the committed lockfile is `package-lock.json`)
```bash
npm run dev            # :3000
npm run build          # lingui extract + compile, vite build, tsc
npm test               # vitest; single file: npx vitest run path/to/file.test.ts
npm run type-check     # tsc -b
npm run lint           # eslint --fix (sorts imports/keys/props: don't hand-order)
npm run format         # prettier (sorts Tailwind classes)
npm run extract && npm run compile   # after adding strings
```

## Where things go
- `src/routes/**`: thin, only `createFileRoute` + render a page. UI/logic goes in `src/pages/<feature>/`. `_app/` = signed-in shell (guards in `_app/route.tsx`), `_auth/`, `embed/`, `stories/`.
- Mobile split: routes using `<AdaptiveScreen mobile web>` have a parallel screen in `src/pages/mobile/**`. Update both.
- New back-end calls: `src/api/v6/*` + `apiRouter.ts` via `axiosV6`. `_axios`/`axiosCrypto` are legacy V5.
- State: Zustand. Session in `src/stores/authUserStore.ts` (`resetAuthState()` is the only logout path); feature stores sit next to the feature.
- UI: `src/components/base` (check `src/routes/stories/*` for usage), shared widgets in `src/components/common`.

## Rules
- Use `components/base`, not raw Mantine/HTML. Strings via Lingui (`t`, `<Trans>`), ESLint enforces it.
- Tailwind classes use project tokens (`bg-surface-*`, `text-accent-*`): no raw hex or inline styles. Interactive parts need hover, active and entrance states. AI features use `<AiBrandIcon />` (`@/components/common/AiBrandIcon`), never a generic sparkle.
- `.agent/rules/code-style-guide.md` prefers inline expansion over modals/drawers/popovers (toasts are the only floating UI). Existing code still uses `Modal`/`Drawer`/`Popover`; follow the surrounding code where it's unclear.
- **Request actions** (Approve, Reject, Submit, Forward, …): `validateBeforeAction` in `src/pages/requests/components/request/Request.tsx`. Always **form settings first** (required fields via `getMissingMandatoryFieldsList`, skipping fields hidden/locked for this user), **then stage settings** in order: checklist → `documentRequired` → `userSignature` → `documentSign` (not for Reject/Forward/Return/Cancel) → stage `mandatoryFields`. Stop at the first failure, one toast. New actions or checks go through it, same order.
- Field display: form settings + rules give the default, then the stage applies on top. A field the stage lists explicitly under Editable Fields = Custom (`getStageEditableFieldIds`, `src/pages/requests/utils/stageFormAccess.ts`) is editable even if the form locks it; "All fields" never overrides the form. Calculated and request-number source fields stay locked.
- Tests: Vitest, `*.test.ts(x)` next to the code.
