"""Built-in agent definitions shipped as data (YAML next to this file)."""
from pathlib import Path

BUILTIN_DIR = Path(__file__).resolve().parent


def builtin_path(name: str) -> Path:
    """Path of a built-in definition, e.g. ``builtin_path("document-preparation")``."""
    return BUILTIN_DIR / f"{name}.yaml"
