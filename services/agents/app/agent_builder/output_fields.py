"""The editable fields of an agent's output (the "Output fields" editor).

A field is a plain value (text, number, whole number, yes/no) at the top of the output or inside one of its groups (``details.project_name``).
Lists, groups and fixed choices are not edited here and are never touched. A field that routing, the ticket headline or a check uses is
locked: it cannot be removed or change type, so a save can never leave one of them pointing at nothing.
"""
from __future__ import annotations

import copy
import re
from typing import Any

TYPES = ("string", "number", "integer", "boolean")
NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
FIELDS_MAX = 60
DESCRIPTION_MAX = 500


def _type_of(prop: Any) -> str | None:
    """The plain type of an editable property, else None."""
    if not isinstance(prop, dict) or "enum" in prop or "const" in prop:
        return None
    t = prop.get("type")
    names = [x for x in (t if isinstance(t, list) else [t]) if x != "null"]
    return names[0] if len(names) == 1 and names[0] in TYPES else None


def _containers(schema: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """{group name ("" is the top): the schema object that holds the group's fields}."""
    out = {"": schema} if isinstance(schema.get("properties"), dict) else {}
    for name, prop in (schema.get("properties") or {}).items():
        if isinstance(prop, dict) and prop.get("type") == "object" and isinstance(prop.get("properties"), dict):
            out[name] = prop
    return out


def _new_group(schema: dict[str, Any], groups: dict[str, dict[str, Any]], group: str) -> dict[str, Any] | None:
    """A new fields table: an object of the output, shown on a request as its own section. None when the name is taken."""
    top = schema.get("properties")
    if not isinstance(top, dict) or group in top:
        return None
    title = group.replace("_", " ").capitalize()
    node: dict[str, Any] = {"type": "object", "additionalProperties": False, "required": [], "properties": {},
                            "x-display": {"section": title, "order": 1, "label": title, "layout": "kv"}}
    top[group] = groups[group] = node
    if isinstance(schema.get("required"), list):
        schema["required"].append(group)
    return node


def _in_order(node: dict[str, Any]) -> list[tuple[str, Any]]:
    """The group's properties in the order the person gave them (``x-order``), others after, as stored."""
    order = {name: i for i, name in enumerate(node.get("x-order") or [])}
    return sorted(node["properties"].items(), key=lambda kv: order.get(kv[0], len(order)))


def _keep_order(schema: dict[str, Any], before: list[str], wanted: list[str]) -> None:
    for group, node in _containers(schema).items():
        names = [p.rpartition(".")[2] for p in wanted if p.rpartition(".")[0] == group and p.rpartition(".")[2] in node["properties"]]
        old = [p.rpartition(".")[2] for p in before if p.rpartition(".")[0] == group and p.rpartition(".")[2] in names]
        if names != old:
            node["x-order"] = names


def _lock(definition: dict[str, Any], path: str) -> str | None:
    """Why the field is locked, else None."""
    routing = (definition.get("output") or {}).get("routing") or {}
    if routing.get("field") == path:
        return "the routing uses it"
    for key, value in (definition.get("display") or {}).items():
        if key.endswith("_field") and value == path:
            return "the headline of a request shows it"
    word = re.compile(rf"(?<![\w.]){re.escape(path)}(?![\w])")
    for check in definition.get("validators") or []:
        if check.get("applies_to") == path or any(word.search(str(check.get(k) or "")) for k in ("when", "expect")):
            return f"the check {check.get('name') or check.get('id')} uses it"
    return None


def fields_view(definition: dict[str, Any]) -> list[dict[str, Any]]:
    schema = (definition.get("output") or {}).get("json_schema") or {}
    out = []
    for group, node in _containers(schema).items():
        for name, prop in _in_order(node):
            kind = _type_of(prop)
            if kind:
                path = f"{group}.{name}" if group else name
                out.append({"path": path, "type": kind, "description": prop.get("description") or "", "locked": _lock(definition, path)})
    return out


def _reword(text: str, old: str, new: str) -> str:
    return re.sub(rf"(?<![\w.])(output\.)?{re.escape(old)}(?!\w)", lambda m: (m.group(1) or "") + new, text)


def _reword_cel(text: str, old: str, new: str) -> str:
    """``_reword`` outside quoted text only."""
    parts = re.split(r"""('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")""", text)
    return "".join(part if i % 2 else _reword(part, old, new) for i, part in enumerate(parts))


def _reword_refs(node: Any, old: str, new: str) -> Any:
    """The structured form of a builder check: whole ``output.<path>`` references only."""
    if isinstance(node, dict):
        return {k: _reword_refs(v, old, new) for k, v in node.items()}
    if isinstance(node, list):
        return [_reword_refs(v, old, new) for v in node]
    return f"output.{new}" if node == f"output.{old}" else node


def _rename_one(definition: dict[str, Any], old: str, new: str) -> None:
    schema = definition["output"]["json_schema"]
    group, _, name = old.rpartition(".")
    new_name = new.rpartition(".")[2]
    node = _containers(schema)[group]
    node["properties"] = {new_name if k == name else k: v for k, v in node["properties"].items()}
    if isinstance(node.get("required"), list):
        node["required"] = [new_name if r == name else r for r in node["required"]]
    if node.get("x-order"):
        node["x-order"] = [new_name if r == name else r for r in node["x-order"]]
    routing = definition["output"].get("routing") or {}
    if routing.get("field") == old:
        routing["field"] = new
    display = definition.get("display") or {}
    for key, value in display.items():
        if key.endswith("_field") and value == old:
            display[key] = new
    for check in definition.get("validators") or []:
        for key in ("applies_to", "when", "expect"):
            if isinstance(check.get(key), str):
                check[key] = _reword_cel(check[key], old, new)
        if isinstance(check.get("message"), str) and ("." in old or "_" in old):
            check["message"] = _reword(check["message"], old, new)
        if check.get("builder"):
            check["builder"] = _reword_refs(check["builder"], old, new)
    # Prose is only rewritten for names that cannot be ordinary words ("details.due_date", "spec_doc_id").
    if "." in old or "_" in old:
        if isinstance(definition.get("instructions"), str):
            definition["instructions"] = _reword(definition["instructions"], old, new)
        for item in [*(definition.get("skills") or []), *(definition.get("rules") or [])]:
            if isinstance(item.get("body"), str):
                item["body"] = _reword(item["body"], old, new)


def apply_renames(definition: dict[str, Any], value: Any) -> tuple[dict[str, Any], Any, list[tuple[str, str]]]:
    """Fields sent with ``from`` (their current name) are renamed first, with the routing, headline, checks and text that name them.
    -> (the renamed definition, the value without ``from``, issues)."""
    wanted = value.get("fields") if isinstance(value, dict) else None
    if not isinstance(wanted, list) or not any(isinstance(i, dict) and "from" in i for i in wanted):
        return definition, value, []
    out = copy.deepcopy(definition)
    cleaned, issues = [], []
    for i, item in enumerate(wanted):
        if not isinstance(item, dict) or "from" not in item:
            cleaned.append(item)
            continue
        old, new = item["from"], item.get("path")
        cleaned.append({k: v for k, v in item.items() if k != "from"})
        if old == new:
            continue
        at = f"output.fields[{i}]"
        current = {f["path"] for f in fields_view(out)}
        if not isinstance(old, str) or old not in current:
            issues.append((at, f"there is no field {old!r} to rename"))
            continue
        group, _, name = (new if isinstance(new, str) else "").rpartition(".")
        if group != old.rpartition(".")[0] or not NAME_RE.match(name):
            issues.append((at, "a new name stays in its group and is up to 40 small letters, digits or '_', starting with a letter"))
        elif name in _containers(out["output"]["json_schema"])[group]["properties"]:
            issues.append((at, f"{new} already exists"))
        else:
            _rename_one(out, old, new)
    return out, {**value, "fields": cleaned}, issues


def apply_fields(definition: dict[str, Any], value: Any) -> tuple[dict[str, Any] | None, list[tuple[str, str]]]:
    """(the new output JSON schema, issues). ``value`` is ``{fields: [{path, type, description?}]}``: the whole list of editable fields."""
    wanted = value.get("fields") if isinstance(value, dict) and set(value) == {"fields"} else None
    if not isinstance(wanted, list):
        return None, [("output", "the value must be {fields: [...]}")]
    if len(wanted) > FIELDS_MAX:
        return None, [("output.fields", f"at most {FIELDS_MAX} fields")]
    schema = copy.deepcopy((definition.get("output") or {}).get("json_schema") or {})
    groups = _containers(schema)
    current = {f["path"]: f for f in fields_view(definition)}
    issues: list[tuple[str, str]] = []
    seen: set[str] = set()
    for i, item in enumerate(wanted):
        at = f"output.fields[{i}]"
        if not isinstance(item, dict) or not isinstance(item.get("path"), str):
            issues.append((at, "each field needs a name"))
            continue
        path, kind, text = item["path"], item.get("type"), item.get("description") or ""
        group, _, name = path.rpartition(".")
        node = groups.get(group)
        if node is None and NAME_RE.match(group) and NAME_RE.match(name):
            node = _new_group(schema, groups, group)
        if path in seen:
            issues.append((at, f"{path} is listed twice"))
        elif kind not in TYPES:
            issues.append((at, f"the type of {path} must be one of: {', '.join(TYPES)}"))
        elif not isinstance(text, str) or len(text) > DESCRIPTION_MAX:
            issues.append((at, f"the description of {path} is at most {DESCRIPTION_MAX} characters"))
        elif node is None:
            issues.append((at, f"there is already something else called {group!r} in this output" if NAME_RE.match(group)
                           else "a table name is up to 40 small letters, digits or '_', starting with a letter"))
        elif path not in current and not NAME_RE.match(name):
            issues.append((at, "a field name is up to 40 small letters, digits or '_', starting with a letter"))
        elif path not in current and name in node["properties"]:
            issues.append((at, f"{path} already exists and cannot be edited here"))
        else:
            seen.add(path)
            old = current.get(path)
            if old is None:
                prop: dict[str, Any] = {"type": [kind, "null"]}
                node["properties"][name] = prop
                if isinstance(node.get("required"), list):
                    node["required"].append(name)
            else:
                prop = node["properties"][name]
                if old["type"] != kind:
                    if old["locked"]:
                        issues.append((at, f"{path} cannot change type: {old['locked']}"))
                        continue
                    prop["type"] = [kind, "null"] if isinstance(prop.get("type"), list) else kind
                    for key in ("format", "pattern", "minLength", "maxLength", "minimum", "maximum"):
                        prop.pop(key, None)
            if text.strip():
                prop["description"] = text.strip()
            else:
                prop.pop("description", None)
    listed = {item.get("path") for item in wanted if isinstance(item, dict)}
    for path, field in current.items():
        if path in listed:
            continue
        if field["locked"]:
            issues.append(("output.fields", f"{path} cannot be removed: {field['locked']}"))
            continue
        group, _, name = path.rpartition(".")
        node = groups[group]
        node["properties"].pop(name, None)
        if isinstance(node.get("required"), list):
            node["required"] = [r for r in node["required"] if r != name]
        if group and not node["properties"] and not _lock(definition, group):  # a table with no field left goes away
            schema["properties"].pop(group, None)
            if isinstance(schema.get("required"), list):
                schema["required"] = [r for r in schema["required"] if r != group]
    if issues:
        return None, issues
    _keep_order(schema, list(current), [item["path"] for item in wanted])
    return schema, []
