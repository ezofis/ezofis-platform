# Graphify: code map for Claude Code

[Graphify](https://github.com/safishamsi/graphify) (Apache-2.0) builds a **knowledge graph of our source code**:
which function calls which, who imports a file, where a name is defined. Claude Code can then answer
"who calls X?" in a few seconds with a short answer, instead of grepping and reading many files.

How we use it in this repo:

- **Source code only.** Code is parsed locally with tree-sitter. Nothing is sent to any API, and no key is needed.
  `.graphifyignore` also skips docs, images and generated files.
- **Manual only.** Claude uses the graph only when you type `/graphify …`. There are no hooks and no always-on rules.
- **Each developer builds their own graph.** `graphify-out/` is in `.gitignore`, so your graph matches your
  branch and nobody gets merge conflicts on it.
- Do **not** use Graphify Cloud or the hosted MCP (`api.graphify.com`). They would send our code outside.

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

**Windows note:** if `uv tool install` fails with `Missing expected target directory for Python minor version link`,
point it at the Python uv already downloaded:

```powershell
uv tool install graphifyy --python "$env:APPDATA\uv\python\cpython-3.12.16-windows-x86_64-none\python.exe"
```

(Use the folder name you see under `%APPDATA%\uv\python`.)

The skill itself is already in the repo (`.claude/skills/graphify/`). Do **not** run `graphify install`:
it would add hooks and always-on rules to `CLAUDE.md` and `.claude/settings.json`.

## Build and refresh the graph

From the repo root:

```bash
graphify extract . --code-only     # first time: ~3 min, writes graphify-out/
graphify cluster-only .            # optional: GRAPH_REPORT.md + graph.html
graphify update .                  # after git pull or bigger changes: ~1 min
```

On Windows set `$env:GRAPHIFY_BACKEND = "none"` first. That makes sure no AI model is used, even by mistake.

## Use it in Claude Code

Type `/graphify` with a question, for example:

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

## Remove it

```bash
uv tool uninstall graphifyy
```

Then delete your local `graphify-out/` folder.
