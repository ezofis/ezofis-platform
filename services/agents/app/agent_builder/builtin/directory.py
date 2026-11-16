"""Directory-form built-in definitions.

A built-in agent can be one YAML file (``ftl-qualify.yaml``) or a directory, so that later work packages each own their own files and
never edit the same one::

    ftl-quote/
      agent.yaml               everything except the parts below (name, kind, model, tools, inputs, resources, routing, display, on_failure)
      instructions.md          the instructions text
      output.schema.json       the output JSON Schema (copied to contracts/agent-builder/quote/; a test keeps the two equal)
      skills/<name>.md         one skill; front matter: name (default: file name), mode, description, enabled
      rules/<name>.md          one rule, same front matter (mode: always | on_demand | example)
      validators/<group>.yaml  a ``validators:`` list; one file per group; files load in name order

Files are read in name order, so the order in the assembled definition is stable. A duplicate skill, rule or validator id is an error.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml

_FRONT = "---"


class DirectoryDefinitionError(ValueError):
    pass


def _split_front_matter(text: str, where: str) -> tuple[dict[str, Any], str]:
    if not text.startswith(_FRONT):
        return {}, text.strip()
    end = text.find("\n" + _FRONT, len(_FRONT))
    if end < 0:
        raise DirectoryDefinitionError(f"{where}: front matter is not closed with '---'")
    meta = yaml.safe_load(text[len(_FRONT):end]) or {}
    if not isinstance(meta, dict):
        raise DirectoryDefinitionError(f"{where}: front matter must be a mapping")
    return meta, text[end + len(_FRONT) + 1:].strip()


def _named_markdown(folder: Path, kind: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        meta, body = _split_front_matter(path.read_text(encoding="utf-8"), f"{kind}/{path.name}")
        item = {"name": path.stem, **meta, "body": body}
        if item["name"] in seen:
            raise DirectoryDefinitionError(f"{kind}/{path.name}: duplicate {kind} name {item['name']!r}")
        seen.add(item["name"])
        out.append(item)
    return out


def load_directory_dict(directory: Path) -> dict[str, Any]:
    """Assemble the definition dict (not yet validated; ``load_definition`` does that) from a directory."""
    agent_file = directory / "agent.yaml"
    if not agent_file.is_file():
        raise DirectoryDefinitionError(f"{directory.name}: agent.yaml is missing")
    data = yaml.safe_load(agent_file.read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict):
        raise DirectoryDefinitionError(f"{directory.name}/agent.yaml must be a mapping")
    owned = {"instructions", "skills", "rules", "validators"} & set(data)
    if owned:
        raise DirectoryDefinitionError(f"agent.yaml must not define {sorted(owned)}: they come from their own files")
    data["instructions"] = (directory / "instructions.md").read_text(encoding="utf-8").strip()
    data["skills"] = _named_markdown(directory / "skills", "skills")
    data["rules"] = _named_markdown(directory / "rules", "rules")
    schema_file = directory / "output.schema.json"
    if schema_file.is_file():
        output = dict(data.get("output") or {})
        output["json_schema"] = json.loads(schema_file.read_text(encoding="utf-8"))
        data["output"] = output
    validators: list[dict[str, Any]] = []
    seen: set[str] = set()
    for path in sorted((directory / "validators").glob("*.yaml")):
        part = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        for v in part.get("validators", []):
            if v.get("id") in seen:
                raise DirectoryDefinitionError(f"validators/{path.name}: duplicate validator id {v.get('id')!r}")
            seen.add(v.get("id"))
            validators.append(v)
    data["validators"] = validators
    return data
