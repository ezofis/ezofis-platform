"""Built-in agent definitions shipped as data: a YAML file next to this one, or a directory (see ``directory.py``)."""
from pathlib import Path

BUILTIN_DIR = Path(__file__).resolve().parent


def builtin_path(name: str) -> Path:
    """Path of a built-in definition, e.g. ``builtin_path("document-preparation")``. A directory-form agent returns its directory."""
    directory = BUILTIN_DIR / name
    if (directory / "agent.yaml").is_file():
        return directory
    return BUILTIN_DIR / f"{name}.yaml"


def builtin_definition_dict(name: str) -> dict:
    """The definition of a built-in agent as a plain dict, whichever form it is stored in."""
    path = builtin_path(name)
    if path.is_dir():
        from app.agent_builder.builtin.directory import load_directory_dict

        return load_directory_dict(path)
    from app.agent_builder.definition.loader import parse_document

    return parse_document(path.read_text(encoding="utf-8"), "yaml")


def builtin_definition(name: str):
    """The validated ``AgentDefinition`` of a built-in agent."""
    from app.agent_builder.definition.loader import definition_from_dict

    return definition_from_dict(builtin_definition_dict(name))


def builtin_definition_text(name: str) -> str:
    """The definition as YAML text, ready for ``import_definition`` (what the import recipes pass for a file-form agent)."""
    from app.agent_builder.definition.loader import dump_definition

    return dump_definition(builtin_definition_dict(name), "yaml")
