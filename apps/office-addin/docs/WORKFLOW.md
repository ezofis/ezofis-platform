# How we work on the Office add-ins (Outlook and Word)

The aim is simple: every change is small, checked by a machine, tested by a person, and easy to undo. `main` is
always in a state you could hand to a tester.

```
 idea / bug
    │
    ▼
 branch ──► commits ──► pull request ──► CI green + review ──► merge to main
                                                                  │
                                    GitHub publishes office-addin.zip (testing-latest)
                                                                  │
                                         test on dev.ezofis.com: docs/<host>/TESTING.md
                                                                  │
                                 all rows pass ──► tag v0.x.0 ──► integrate into ezofis-platform
```

## 1. One change, one branch

Never commit straight to `main`. Start each change from the latest `main`:

```bash
git checkout main
git pull
git checkout -b fix/save-email-folder-empty
```

Branch names say what kind of change it is: `feat/…` (new behaviour), `fix/…` (bug), `chore/…` (tooling, docs),
`test/…` (tests only). Keep a branch to one topic; two unrelated fixes are two branches.

## 2. Small commits with messages that explain why

A commit message is a note to the person who reads it in a year (often you). First line: what changed, in under
72 characters. Body: why, and anything surprising.

```
Save email: keep folder values when the repository changes

Changing the repository reloaded the form and dropped the folder the user
had already picked. Values for fields with the same name are now kept.
```

Commit when one step works, not at the end of the day. Run `npm run check` before you push.

## 3. Pull request, even when you work alone

Push the branch and open a pull request into `main`. The template asks the right questions: what and why, how you
checked it, changelog, screenshots.

```bash
git push -u origin fix/save-email-folder-empty
```

- **CI** (`ci.yml`) runs type-check, tests and build. Don't merge red.
- **Read your own diff** on GitHub before merging. You will catch something most times.
- **Merge with "Squash and merge"** when the branch has untidy commits; the PR title becomes the commit.
- Delete the branch after merging.

## 4. Tests are part of the change

- Logic (API calls, parsing, checks) gets a unit test next to it: `src/app/api/save.ts` → `save.test.ts`.
- A bug fix starts with a test that fails because of the bug, then the fix makes it pass. The bug can't come back
  unnoticed.
- `npm test -- --watch` keeps tests running while you edit.
- UI and Office behaviour are covered by `docs/outlook/TESTING.md` and `docs/word/TESTING.md`: add a row when you add something to test by hand.

## 5. The testing package

Every merge to `main` makes GitHub publish a fresh **office-addin.zip** (workflow `release.yml`). The link never changes:

**https://github.com/MoHamed-BiLaL-ez/V6-Office-Plugin/releases/download/testing-latest/office-addin.zip**

The release page ("Testing build v0.1.0 (abc1234)") lists the commits it contains, so a tester always knows what
they are testing. Report problems with **Issues → New issue → Test failure**: it asks for the build, the
add-in, `TESTING.md` row, Office app and version, steps and console errors.

If you work from a git clone instead, `git pull` gives you the same code.

## 6. Versions and the changelog

- `package.json` `version` and the `<Version>` in all three manifests move together (a test checks this). Outlook
  uses the manifest version to notice updates.
- Every pull request adds a line under **Unreleased** in `CHANGELOG.md`.
- Version numbers: `0.MINOR.PATCH` until the first customer release. New feature → MINOR (0.2.0); fixes only → PATCH
  (0.1.1).

## 7. Sign-off and integration into ezofis-platform

Integration only happens for a version that passed the **full** test checklist (`docs/outlook/TESTING.md`, and `docs/word/TESTING.md` once Word is in) on `dev.ezofis.com`:

1. Run every row of the checklists on the latest testing build; fix failures (steps 1–5) until all pass.
2. Fill in the **Release sign-off** at the end of each checklist and commit it.
3. Bump the version (`package.json` + every manifest), move "Unreleased" to that version in `CHANGELOG.md`,
   merge, then tag:
   ```bash
   git checkout main && git pull
   git tag v0.2.0
   git push origin v0.2.0
   ```
   GitHub publishes a permanent release `v0.2.0` with `office-addin-v0.2.0.zip`.
4. Integrate that tag into `ezofis-platform` as described in the README ("Moving back into ezofis-platform"), as a
   pull request your TL reviews.

## Troubleshooting after an update

- **`Missing script: "check"`, or old test output (e.g. "Vitest v3")**: you are in an old folder, or its packages
  are out of date. Work in one folder only (the clone of this repository), and after every `git pull` or new zip run
  `npm install` (or `npm ci` for an exact clean install from `package-lock.json`).
- **"N vulnerabilities" after `npm install`**: check you are in the right folder with the latest `package.json`. Never
  run `npm audit fix --force`; it can install breaking versions. Report it instead.
- **Port 3100 already in use**: another `npm run dev` is still running; stop it with Ctrl+C.
- **The panel shows an old version**: reload it (right-click → Reload); after a manifest change, remove the add-in
  and add `manifest/outlook.dev.xml` again.

## Habits that pay off

- **Read the error first.** The console and the API's `{ "error": "…" }` message usually say exactly what is wrong.
- **Reproduce before fixing.** If you can't make it fail on purpose, you can't prove you fixed it.
- **Change one thing at a time** when debugging, and undo what didn't help.
- **Leave the code clearer than you found it**: a good name or one comment saying *why* beats a long explanation later.
- **Never test against production.** This add-in refuses `cloud.ezofis.com` in dev builds on purpose.
- **Ask early.** Ten minutes of explaining a problem to someone (or to Claude) often solves an afternoon of guessing.
