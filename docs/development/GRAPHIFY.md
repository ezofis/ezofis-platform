# Graphify: code map for Claude Code

[Graphify](https://github.com/safishamsi/graphify) (Apache-2.0) builds a **knowledge graph of our source code**:
which function calls which, who imports a file, where a name is defined. Claude Code can then answer
"who calls X?" in a few seconds with a short answer, instead of grepping and reading many files.

How we use it in this repo:

- **Source code only.** Code is parsed locally with tree-sitter. Nothing is sent to any API, and no key is needed.
  `.graphifyignore` also skips docs, images and generated files.
- **Claude uses it for lookups by itself.** A rule in `CLAUDE.md` tells Claude to run `graphify def / callers /
  outline / importers / tests` before grep when it needs to find code, so you can keep typing tasks in plain
  English ("fix this issue", "check this log"). There are no hooks and nothing is blocked: if your graph is
  missing, Claude just searches as usual. The `/graphify` skill itself stays manual.
- **Each developer builds their own graph.** `graphify-out/` is in `.gitignore`, so your graph matches your
  branch and nobody gets merge conflicts on it.
- Do **not** use Graphify Cloud or the hosted MCP (`api.graphify.com`). They would send our code outside.

## Quick start: what you need to do

**Already done for you (comes with `git pull` on `main`):** the `/graphify` skill, the rule in `CLAUDE.md`,
`.graphifyignore` and the `.gitignore` entry. Nothing to configure.

**Once per machine (~5 min):**

1. Install the tool: see [One-time setup](#one-time-setup) below (`uv` + `uv tool install graphifyy --python 3.12`).
2. Check it: open a new terminal and run `graphify --version`.

**Once per checkout (~3 min):** in the repo root, build your graph:

```bash
cd ezofis-platform                  # the repo root, NOT its parent folder
git switch main
git pull
graphify extract . --code-only
```

Each git worktree is its own checkout, so it needs its own build. Running it in a parent folder maps every
copy of the code and gives useless, duplicated answers.

**Every day (~1 min):** after `git pull`, refresh it: `graphify update .`

**Then just work as usual.** Start Claude Code in the repo root and type your tasks in plain English. Claude
uses the graph by itself. You don't need to type `/graphify`.

**Check it works:** `graphify callers PortalService.GetAsync` should print `PortalsController.cs:51`.

| Problem | Fix |
|---|---|
| `graphify` is "not recognized" | Open a new terminal. Still failing → rerun `uv tool install graphifyy --python 3.12 --force` |
| `uv trampoline failed to canonicalize script path` | Same: rerun the install with `--force` in your normal terminal |
| Claude doesn't use the graph | Is `graphify-out/graph.json` in the repo root? Is the Claude session opened in the repo root? |
| Answers miss new code | Run `graphify update .` |
| Long "rg found … graph-miss" list after an answer | Normal for common names like `GetAsync`: the lines above it are the real answer. Use `Class.Method` |
| Message about Graphify Pro / 25k limit | Advert only. The local tool has no limit; ignore it |

## One-time setup

Needs Python **3.11.5 – 3.14**. The easiest way is `uv`, which brings its own Python and leaves yours alone.

Windows (PowerShell):

```powershell
winget install astral-sh.uv
# open a new terminal, then:
uv tool install graphifyy --python 3.12
winget install BurntSushi.ripgrep.MSVC   # optional: lets `graphify callers` double-check its answer
```

macOS:

```bash
brew install uv ripgrep
uv tool install graphifyy --python 3.12
```

Check it: `graphify --version`.

If `graphify` is "not recognized" right after install, open a new terminal (uv adds its folder to PATH).

The skill itself is already in the repo (`.claude/skills/graphify/`). Do **not** run `graphify install`:
it would add hooks and always-on rules to `CLAUDE.md` and `.claude/settings.json`.

## Build and refresh the graph

From the repo root:

```bash
graphify extract . --code-only     # first time: ~3 min, writes graphify-out/
graphify cluster-only .            # optional: GRAPH_REPORT.md + graph.html
graphify update .                  # after git pull or bigger changes: ~1 min
```

Optional safety switch: set `GRAPHIFY_BACKEND=none` first (PowerShell: `$env:GRAPHIFY_BACKEND = "none"`).
That makes sure no AI model is used, even by mistake. `--code-only` and `update` don't use one anyway.

## Use it in Claude Code

Just give your task as usual, for example "Portal page shows another company's data, please fix" or paste an
error log. When Claude needs to find code, it uses the graph first (see the rule in `CLAUDE.md`). Keep the graph
fresh with `graphify update .` after `git pull`, or Claude will miss new code.

You can also ask directly with `/graphify` and a question:

- `/graphify who calls _with_supplier_verdict`
- `/graphify where is PortalService.GetAsync defined`
- `/graphify outline services/agents/app/ap_skills/po_match.py`

You can run the same lookups yourself in a terminal:

| Command | Answers |
|---|---|
| `graphify def NAME` | where NAME is defined |
| `graphify callers NAME [--depth 2]` | who calls it (and their callers) |
| `graphify callees NAME` | what it calls |
| `graphify importers FILE` | who imports a file |
| `graphify outline FILE` | functions and classes in a file |
| `graphify tests NAME` | tests that touch it |

If a name is used in many places (for example `GetAsync`), Graphify lists them. Ask again as `Class.Method`.

**Good at:** exact "where / who calls / what is in this file" lookups across C#, TypeScript and Python.
**Weak at:** broad questions like `graphify query "how does AP supplier checking work"`. Use normal search and
the docs for those.

## Real-life examples

The task texts below are examples, not real bugs. The graph outputs are real outputs from our repo.

### Example 1: a plain-English bug report

You type, as usual:

> Portal page shows another company's data, need to fix this issue.

What Claude does:

| Step | Without the graph | With the graph |
|---|---|---|
| 1. Find the area | grep "portal" → hundreds of lines | one short search finds `PortalService.GetAsync` |
| 2. Who uses it? | grep `GetAsync(` → 137 lines from many classes, then open files to check | `graphify callers PortalService.GetAsync` → 2 lines |
| 3. Read code | whole controller + service files | only `PortalsController.Get()` and `PortalService.GetAsync` |
| 4. Fix and test | — same — | — same — |

The real graph answer for step 2:

```text
services/api/src/Api/Controllers/PortalsController.cs:51  PortalsController.Get()
services/api/tests/Api.Tests/PortalServiceTests.cs:121  PortalServiceTests.Changes_need_the_current_etag_and_stay_inside_the_organization()
```

So Claude knows there is **one** endpoint to fix and **one** test to extend, before it has read any code.

### Example 2: "check this log"

You paste an error and ask:

> Check this log, why is it failing?
> `System.NullReferenceException ... at SaaSApp.Api.Services.Portals.PortalService.GetAsync(...)`

The stack trace already names the method, so Claude skips searching: `graphify def PortalService.GetAsync`
→ goes straight to the method, then `graphify callers` to see which request path got there.
**Tip:** always paste the stack trace, not only the message. The method names in it are what makes this fast.

### Example 3: "is it safe to change this?"

> I want to change how supplier names are compared in the AP agent. What could break?

Claude runs `graphify callers _with_supplier_verdict --depth 2` and gets, in a few lines:

```text
services/agents/app/ap_skills/po_match.py:249  run()
  services/agents/app/ap_skills/runner.py:104  ap_skills/runner.py
  services/agents/tests/test_ap_po_auto_master.py:128  test_sandbox_missing_po_is_added_and_matched()
  services/agents/tests/test_ap_text_compare.py:129  test_one_llm_call_matches_a_run_together_supplier_and_pairs_lines()
  ...
```

That is the full list of code paths and tests to check. Claude then runs only those tests, not the whole suite.

### Example 4: "explain this big file"

> What does po_match.py do? Just the main parts.

`graphify outline services/agents/app/ap_skills/po_match.py` lists every function with its line (`run()` at 81,
`_with_supplier_verdict()` at 365, `build_po_row()` at 548, ...). Claude reads only the 2–3 functions that
matter instead of the whole file (~5,600 tokens).

### Example 5: before moving or renaming a file

> I want to move the axios client file into a new folder. Which files need updating?

`graphify importers apps/web/src/api/axios.ts` lists every file that imports it (about 100, each with its line,
e.g. `apps/web/src/api/auth.ts:6`), so nothing is missed.

### Example 6: a new developer

> I'm new. Where is the code for portals, and which tests cover it?

Claude uses `graphify def`, `callers` and `tests` to show the controller, service and tests with file:line links.
That's a quick, accurate first map. For the big picture, also read `docs/architecture/ARCHITECTURE.md`.

### How much it saves

Measured on our repo (tokens estimated as characters ÷ 4; "normal" = grep plus opening the files found):

| Task | With graph | Normal way |
|---|---|---|
| Who calls `_with_supplier_verdict` (2 levels) | ~430 | ~76,000 |
| Who calls `PortalService.GetAsync` | ~60 | ~19,000 |
| What is in `po_match.py` | ~200 | ~5,600 |
| Where is `_supplier_validation` defined | ~40 | ~750 |

Claude often reads only parts of files, so real savings are smaller, but still large for "where / who calls"
questions. Fewer tokens also means faster answers and less "context full" in long sessions.

## Habits that get the most out of it

1. **Refresh after pulling:** `git pull` then `graphify update .` (~1 min). An old graph misses new code.
2. **Describe the problem in your own words.** You don't need to know function names; Claude finds them.
3. **Paste full stack traces** with logs; the method names in them make lookups instant.
4. **Name the class when you know it:** "PortalService.GetAsync" is better than "GetAsync".
5. **One task per session.** Start a new session for a new task so old context isn't carried along.
6. **Broad "how does X work" questions** still need normal search or the docs; the graph is for exact lookups.
7. **Run lookups yourself** in a terminal (`graphify callers X`): it costs zero Claude tokens.

## Remove it

```bash
uv tool uninstall graphifyy
```

Then delete your local `graphify-out/` folder.
