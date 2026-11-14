"""Load, validate and serialise agent definitions (YAML or JSON).

``load_definition`` raises ``DefinitionError`` whose message lists every problem
with its path, e.g. ``skills[1].mode: Input should be 'always' or 'on_demand'``.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Union

import yaml
from pydantic import ValidationError

from app.agent_builder.definition.schema import AgentDefinition

Format = Literal["yaml", "json"]
EXAMPLES_DIR = Path(__file__).resolve().parent / "examples"


@dataclass(frozen=True)
class DefinitionIssue:
    path: str
    message: str

    def __str__(self) -> str:
        return f"{self.path}: {self.message}" if self.path else self.message


class DefinitionError(ValueError):
    def __init__(self, issues: list[DefinitionIssue]):
        self.issues = issues
        super().__init__("Invalid agent definition:\n" + "\n".join(f"  - {i}" for i in issues))


class _UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that rejects duplicate mapping keys (PyYAML keeps the last one silently)."""


def _construct_mapping(loader: _UniqueKeyLoader, node: yaml.MappingNode, deep: bool = False) -> dict:
    seen: set = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=True)
        if key in seen:
            raise yaml.constructor.ConstructorError(
                None, None, f"duplicate key {key!r}", key_node.start_mark
            )
        seen.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep)


_UniqueKeyLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping)


def _issues_from_validation_error(exc: ValidationError) -> list[DefinitionIssue]:
    issues = []
    for err in exc.errors():
        path = ""
        for part in err["loc"]:
            path += f"[{part}]" if isinstance(part, int) else (f".{part}" if path else str(part))
        msg = err["msg"].removeprefix("Value error, ")
        issues.append(DefinitionIssue(path, msg))
    return issues


def parse_document(text: str, fmt: Format | None = None) -> dict[str, Any]:
    """Parse YAML or JSON text to a dict. ``fmt=None`` auto-detects (JSON is valid YAML)."""
    try:
        if fmt == "json" or (fmt is None and text.lstrip().startswith("{")):
            data = json.loads(text)
        else:
            data = yaml.load(text, Loader=_UniqueKeyLoader)  # noqa: S506 - safe subclass
    except (json.JSONDecodeError, yaml.YAMLError) as exc:
        mark = getattr(exc, "problem_mark", None)
        where = f" (line {mark.line + 1}, column {mark.column + 1})" if mark else ""
        problem = getattr(exc, "problem", None) or str(exc)
        raise DefinitionError([DefinitionIssue("", f"not valid {fmt.upper() if fmt else 'YAML/JSON'}{where}: {problem}")]) from exc
    if not isinstance(data, dict):
        raise DefinitionError([DefinitionIssue("", "the document must be a mapping (key: value) at the top level")])
    return data


def definition_from_dict(data: dict[str, Any]) -> AgentDefinition:
    try:
        return AgentDefinition.model_validate(data)
    except ValidationError as exc:
        raise DefinitionError(_issues_from_validation_error(exc)) from exc


def load_definition(source: Union[str, dict[str, Any]], fmt: Format | None = None) -> AgentDefinition:
    data = source if isinstance(source, dict) else parse_document(source, fmt)
    return definition_from_dict(data)


def load_definition_file(path: Union[str, Path]) -> AgentDefinition:
    p = Path(path)
    fmt: Format = "json" if p.suffix.lower() == ".json" else "yaml"
    return load_definition(p.read_text(encoding="utf-8"), fmt)


def _str_presenter(dumper: yaml.SafeDumper, data: str) -> yaml.ScalarNode:
    # Block style only for text YAML can round-trip in literal style. Literal
    # style cannot carry trailing spaces or non-printable characters.
    if "\n" in data and data == data.rstrip(" ") and all(
        (line == line.rstrip()) for line in data.split("\n")
    ) and "\t" not in data and "\r" not in data:
        return dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|")
    return dumper.represent_scalar("tag:yaml.org,2002:str", data)


class _Dumper(yaml.SafeDumper):
    pass


_Dumper.add_representer(str, _str_presenter)


def dump_definition(definition: Union[AgentDefinition, dict[str, Any]], fmt: Format = "yaml") -> str:
    data = definition.to_dict() if isinstance(definition, AgentDefinition) else definition
    if fmt == "json":
        return json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    return yaml.dump(data, Dumper=_Dumper, sort_keys=False, allow_unicode=True, width=100, default_flow_style=False)


def load_example(name: str) -> AgentDefinition:
    return load_definition_file(EXAMPLES_DIR / f"{name}.yaml")
