"""Frozen dev/holdout split: hash, tamper detection, override in load_cases, holdout files not opened by freeze."""
import json
import os

import pytest

from app.agent_builder.evaluation import split as sp
from app.agent_builder.evaluation.cases import CaseError, load_cases


def _manifest(n=9):
    q = []
    for i in range(1, n + 1):
        kind = i % 3
        q.append({"case_id": f"c{i:02d}", "estimate_pdfs": 0 if kind == 0 else 1, "needs_ocr": 1 if kind == 1 else 0, "parsed_estimates": 0 if kind == 1 else 1})
    return {"quote": q, "qualifier": []}


def _cases_dir(tmp_path, n=9):
    (tmp_path / "quote").mkdir()
    (tmp_path / "manifest.json").write_text(json.dumps(_manifest(n)))
    for i in range(1, n + 1):
        (tmp_path / "quote" / f"c{i:02d}.json").write_text(json.dumps({"case_id": f"c{i:02d}", "inputs": {}, "expected_accepted": {"estimates": []}}))
    return str(tmp_path)


def test_freeze_is_deterministic_and_stratified(tmp_path):
    d = _cases_dir(tmp_path)
    a, b = sp.freeze(d), sp.freeze(d)
    assert a == b and a["sha256"] == sp.split_hash(a)
    strata = {}
    for cid, v in a["cases"].items():
        strata.setdefault(v["stratum"], set()).add(v["split"])
    assert any(len(x) == 2 for x in strata.values())
    assert sum(1 for v in a["cases"].values() if v["split"] == "holdout") == 3


def test_freeze_does_not_open_holdout_files(tmp_path):
    d = _cases_dir(tmp_path)
    doc = sp.freeze(d)
    for cid, v in doc["cases"].items():
        if v["split"] == "holdout":
            (tmp_path / "quote" / f"{cid}.json").write_text("NOT JSON: must never be parsed")
    sp.add_dev_label_hashes(doc, d)
    assert set(doc["dev_label_hashes"]) == {c for c, v in doc["cases"].items() if v["split"] == "dev"}
    assert sp.verify(doc, d) == []


def test_tamper_is_detected(tmp_path):
    d = _cases_dir(tmp_path)
    doc = sp.freeze(d)
    path = tmp_path / "split.json"
    path.write_text(json.dumps(doc))
    sp.load_split(str(path))
    cid = next(c for c, v in doc["cases"].items() if v["split"] == "holdout")
    doc["cases"][cid]["split"] = "dev"
    path.write_text(json.dumps(doc))
    with pytest.raises(sp.SplitError, match="hash mismatch"):
        sp.load_split(str(path))


def test_load_cases_applies_the_frozen_split_over_the_record(tmp_path):
    d = _cases_dir(tmp_path)
    doc = sp.freeze(d)
    (tmp_path / "split.json").write_text(json.dumps(doc))
    hold = {c for c, v in doc["cases"].items() if v["split"] == "holdout"}
    assert {c.case_id for c in load_cases(d, kinds=["quote"], split="holdout")} == hold
    assert not hold & {c.case_id for c in load_cases(d, kinds=["quote"], split="dev")}


def test_load_cases_refuses_a_tampered_split(tmp_path):
    d = _cases_dir(tmp_path)
    doc = sp.freeze(d)
    doc["seed"] = 1
    (tmp_path / "split.json").write_text(json.dumps(doc))
    with pytest.raises(CaseError, match="hash mismatch"):
        load_cases(d)


def test_dev_label_change_is_reported(tmp_path):
    d = _cases_dir(tmp_path)
    doc = sp.add_dev_label_hashes(sp.freeze(d), d)
    cid = next(iter(doc["dev_label_hashes"]))
    p = tmp_path / "quote" / f"{cid}.json"
    rec = json.loads(p.read_text())
    rec["expected_accepted"] = {"estimates": [{"estimate_number": "EST-1", "lines": []}]}
    p.write_text(json.dumps(rec))
    assert any("dev label changed" in x for x in sp.verify(doc, d))


def test_committed_split_file_is_intact():
    here = os.path.join(os.path.dirname(sp.__file__), "benchmarks", "ftl-quote", "split.json")
    doc = sp.load_split(here)
    counts = [sum(1 for v in doc["cases"].values() if v["split"] == s) for s in ("dev", "holdout")]
    assert counts == [14, 7] and len(doc["dev_label_hashes"]) == 14


def test_excluded_cases_are_outside_the_hash_and_the_scored_counts():
    here = os.path.join(os.path.dirname(sp.__file__), "benchmarks", "ftl-quote", "split.json")
    doc = sp.load_split(here)
    assert doc["sha256"] == "169127abcda622074d4d8667b12be37fcab6ff7ac8ef88a49ccc004d1f45363f"  # the frozen assignment did not change
    assert set(sp.excluded(doc)) == {"ftl-quote-018", "ftl-quote-021"}
    assert len(sp.scored_ids(doc, "dev")) == 12 and len(sp.scored_ids(doc, "holdout")) == 7
    doc2 = dict(doc, excluded={})
    assert sp.split_hash(doc2) == doc["sha256"]
