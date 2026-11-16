"""Case loading for the evaluation runner.

A *cases directory* (made by :mod:`~app.agent_builder.evaluation.harvest`, kept outside the repository) holds
``qualifier/*.json`` and ``quote/*.json`` (the subfolder is the case ``kind``); ``manifest.json`` is ignored. A case record::

    {"case_id": "...", "set": "...", "split": "dev|holdout", "tags": [...],
     "inputs": {"files": [...paths...], "text": null},
     "expected_accepted": {...}, "expected_raw": [...], "provenance": {...}}

``split`` defaults to ``dev`` when absent, so an unsplit case set can never open the sealed holdout by accident.
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from .split import SPLIT_FILE, SplitError, assignment as split_assignment, load_split

KINDS = ("qualifier", "quote")
SPLITS = ("dev", "holdout")


class CaseError(ValueError):
    pass


@dataclass
class EvalCase:
    case_id: str
    kind: str
    inputs: dict[str, Any] = field(default_factory=dict)
    expected_accepted: Optional[dict[str, Any]] = None
    expected_raw: Optional[list[dict[str, Any]]] = None
    tags: list[str] = field(default_factory=list)
    split: str = "dev"
    set_name: str = ""
    provenance: dict[str, Any] = field(default_factory=dict)

    @property
    def raw_runs(self) -> list[dict[str, Any]]:
        """Recorded raw outputs of the old agent, oldest first: ``[{'result': {...}, 'decision': ..}]``."""
        raw = self.expected_raw
        if isinstance(raw, dict):  # the design doc's one-object form {"qualifier_result": ..., "quote_result": ...}
            key = "qualifier_result" if self.kind == "qualifier" else "quote_result"
            return [{"result": raw[key]}] if raw.get(key) else []
        return [r for r in (raw or []) if isinstance(r, dict)]

    @property
    def accepted_decision(self) -> Optional[str]:
        a = self.expected_accepted or {}
        return a.get("decision") or a.get("qualify") or None

    def content_hash(self) -> str:
        blob = json.dumps({"kind": self.kind, "inputs": self.inputs, "accepted": self.expected_accepted}, sort_keys=True, default=str)
        return hashlib.sha256(blob.encode()).hexdigest()[:16]

    def to_record(self) -> dict[str, Any]:
        return {"case_id": self.case_id, "kind": self.kind, "inputs": self.inputs, "expected_accepted": self.expected_accepted,
                "expected_raw": self.expected_raw, "tags": self.tags, "split": self.split, "set": self.set_name, "provenance": self.provenance}


def case_from_record(rec: dict[str, Any], kind: str) -> EvalCase:
    if kind not in KINDS:
        raise CaseError(f"unknown case kind {kind!r} (expected one of {KINDS})")
    cid = rec.get("case_id")
    if not cid or not isinstance(cid, str):
        raise CaseError("case record has no case_id")
    split = rec.get("split") or "dev"
    if split not in SPLITS:
        raise CaseError(f"case {cid}: split must be one of {SPLITS}, not {split!r}")
    tags = rec.get("tags") or []
    if not isinstance(tags, list):
        raise CaseError(f"case {cid}: tags must be a list")
    inputs = rec.get("inputs") if rec.get("inputs") is not None else {}
    if not isinstance(inputs, dict):
        raise CaseError(f"case {cid}: inputs must be an object")
    return EvalCase(case_id=cid, kind=kind, inputs=inputs, expected_accepted=rec.get("expected_accepted") or None,
                    expected_raw=rec.get("expected_raw") or None, tags=[str(t) for t in tags], split=split,
                    set_name=str(rec.get("set") or ""), provenance=rec.get("provenance") or {})


def load_cases(directory: str, *, kinds: Optional[Iterable[str]] = None, split: Optional[str] = None,
               tags: Optional[Iterable[str]] = None, case_ids: Optional[Iterable[str]] = None, limit: Optional[int] = None) -> list[EvalCase]:
    """Load, filter and order (by case id) the cases of a directory. Raises :class:`CaseError` for a missing directory or a
    malformed case, naming the file."""
    if not os.path.isdir(directory):
        raise CaseError(f"cases directory not found: {directory}")
    wanted_kinds = tuple(kinds) if kinds else KINDS
    frozen = None
    if os.path.isfile(os.path.join(directory, SPLIT_FILE)):  # a frozen, hashed split wins over the split in the case records
        try:
            frozen = split_assignment(load_split(os.path.join(directory, SPLIT_FILE)))
        except SplitError as exc:
            raise CaseError(str(exc)) from None
    want_tags, want_ids = set(tags or []), set(case_ids or [])
    out: list[EvalCase] = []
    seen: set[str] = set()
    for kind in wanted_kinds:
        for path in sorted(glob.glob(os.path.join(directory, kind, "*.json"))):
            try:
                with open(path, encoding="utf-8") as fh:
                    case = case_from_record(json.load(fh), kind)
            except (OSError, json.JSONDecodeError) as exc:
                raise CaseError(f"{path}: {exc}") from None
            except CaseError as exc:
                raise CaseError(f"{path}: {exc}") from None
            if case.case_id in seen:
                raise CaseError(f"{path}: duplicate case_id {case.case_id!r}")
            seen.add(case.case_id)
            if frozen and case.case_id in frozen:
                case.split = frozen[case.case_id]
            if split and case.split != split:
                continue
            if want_tags and not want_tags & set(case.tags):
                continue
            if want_ids and case.case_id not in want_ids:
                continue
            out.append(case)
    out.sort(key=lambda c: (c.kind, c.case_id))
    return out[:limit] if limit else out
