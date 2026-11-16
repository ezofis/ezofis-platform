"""LEAK TEST: the text an agent reads must never contain the benchmark mails or their answers.

Everything a builtin definition hands to a model is checked: instructions, skills, rules (worked examples), output-schema descriptions and
display hints, validator messages. Customer and site names, the parity-target totals and the answer's line set are listed here as small tokens
(test expectations may keep numbers; agent text may not). FTL's own written rules (rule ids, the rule book, the overrides, the default adaptor
rule) are legitimate and not checked here."""
import re

import pytest

from app.agent_builder.builtin import BUILTIN_DIR, builtin_definition, builtin_path

# customer and site names of the benchmark (tokens only; lower case, matched on word boundaries)
BENCHMARK_NAMES = ["lorne", "sudbury", "concord", "nevin", "julie house", "hurontario", "bloor", "telegram mews", "wonderland", "monfort", "bannermount",
                   "coventry", "battleford", "guelph road", "capital renewal"]
# the parity target's totals and the estimate numbers (any thousands separator)
BENCHMARK_NUMBERS = ["9463.80", "8375.04", "1088.76", "11196", "9908.32", "1288.08", "1732.6", "1533.28", "10893"]
ESTIMATE_IDS = re.compile(r"\b(EST|SO)-26\d{4}\b|\bEST-9\d{5}\b")
# the answer's line set: its distinctive combination of codes (any three of them in one text is the answer)
# (the generic FTL codes of the tool, restriction line and detector are in FTL's own rules and legitimate; the DISTINCTIVE ones are the operator,
# adaptor and clutch variants of the answer)
ANSWER_CODES = ["SGV2_DOOR_OP_1S42_L", "SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "SGV2_CLUTCH_G.M.D._L"]
ANSWER_PRICES = ["4955.28", "264.32", "1161.94", "698.50", "1295.00", "1797.60"]


def definition_texts(name):
    """(label, text) for every piece of text of a built-in definition, whichever form it is stored in."""
    d = builtin_definition(name)
    out = [("instructions", d.instructions), ("description", d.description or "")]
    out += [(f"skill:{s.name}", f"{s.description}\n{s.body}") for s in d.skills]
    out += [(f"rule:{r.name}", f"{r.description}\n{r.body}") for r in d.rules]
    out += [(f"validator:{v.id}", f"{v.message}\n{v.expect}\n{v.when or ''}") for v in d.validators]

    def walk(node, path):
        if isinstance(node, dict):
            for k, v in node.items():
                if k in ("description", "title") and isinstance(v, str):
                    out.append((f"schema:{path}.{k}", v))
                elif k == "x-display" and isinstance(v, dict):
                    out.append((f"schema:{path}.x-display", " ".join(str(x) for x in v.values() if isinstance(x, str))))
                else:
                    walk(v, f"{path}.{k}")
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, f"{path}[{i}]")

    walk(d.output.json_schema or {}, "output")
    return out


def all_files_of(name):
    """Raw file text as well (comments in YAML / markdown that the loader drops)."""
    p = builtin_path(name)
    files = sorted(f for f in p.rglob("*") if f.is_file() and f.suffix in (".md", ".yaml", ".json")) if p.is_dir() else [p]
    return [(str(f.relative_to(BUILTIN_DIR)), f.read_text(encoding="utf-8")) for f in files]


def normalise(text):
    return text.lower().replace(",", "")


AGENTS = ["ftl-quote", "ftl-qualify", "document-preparation"]


@pytest.mark.parametrize("agent", AGENTS)
def test_no_benchmark_name_total_estimate_id_or_answer_in_what_the_agent_reads(agent):
    texts = definition_texts(agent) + all_files_of(agent)
    problems = []
    for label, text in texts:
        low = normalise(text)
        for name in BENCHMARK_NAMES:
            if re.search(r"\b" + re.escape(name) + r"\b", low):
                problems.append(f"{label}: benchmark name {name!r}")
        for num in BENCHMARK_NUMBERS:
            if num in low.replace("$", ""):
                problems.append(f"{label}: benchmark figure {num}")
        if ESTIMATE_IDS.search(text):
            problems.append(f"{label}: an issued estimate / order number")
        codes = [c for c in ANSWER_CODES if c in text]
        prices = [p for p in ANSWER_PRICES if p in low]
        if len(codes) >= 3 or (len(codes) >= 2 and len(prices) >= 2) or len(prices) >= 3:
            problems.append(f"{label}: the answer's line set ({codes}, {prices})")
    assert problems == []


def test_the_worked_examples_of_the_quote_agent_are_synthetic():
    d = builtin_definition("ftl-quote")
    examples = [r for r in d.rules if r.mode == "example"]
    assert len(examples) >= 5
    for r in examples:
        assert not re.search(r"\$\s?(?!0\.00)\d[\d,]*\.\d\d", r.body), f"{r.name}: dollar amounts in a worked example (use 'the price-book price')"


def test_the_benchmark_answer_only_lives_under_tests():
    """The parity arithmetic (expectations) is allowed in tests; make sure the test file that holds it is where it should be."""
    from pathlib import Path

    here = Path(__file__).resolve().parent
    assert (here / "test_ftl_quote_parity_example.py").is_file()
    repo = Path(__file__).resolve().parents[4]
    for root in (repo / "services/agents/app", repo / "contracts"):
        for f in root.rglob("*"):
            if f.is_file() and f.suffix in (".md", ".yaml", ".json", ".py") and "ftl_quote_assets" not in f.parts and f.name != "test_builtin_text_has_no_benchmark_leak.py":
                t = f.read_text(encoding="utf-8", errors="ignore")
                assert "9,463.80" not in t and "9463.80" not in t, f
