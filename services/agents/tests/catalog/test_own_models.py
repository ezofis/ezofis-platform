"""Our own models: staff changes sit on top of private_models.json; with no changes nothing differs."""
from types import SimpleNamespace

import pytest

from app.llm import private_models


@pytest.fixture(autouse=True)
def clean():
    private_models.set_db_rows([])
    yield
    private_models.set_db_rows([])


def test_without_staff_changes_the_registry_is_the_file():
    assert private_models.registry() == private_models.file_registry()
    assert private_models.file_registry()


def test_a_switched_off_model_leaves_the_registry_but_not_the_file():
    key = next(iter(private_models.file_registry()))
    private_models.set_db_rows([{"entry_key": key, "enabled": False, "custom": False}])
    assert key not in private_models.registry()
    assert key in private_models.file_registry()


def test_a_model_staff_added_joins_the_registry():
    private_models.set_db_rows([{"entry_key": "private/new-box", "model": "qwen3.5-9b", "api_base": "https://box.example.net/v1", "enabled": True, "custom": True, "api_key": "k", "has_key": True}])
    assert private_models.registry()["private/new-box"]["model"] == "qwen3.5-9b"


def test_a_saved_key_wins_over_the_setting():
    key = next(iter(private_models.file_registry()))
    entry = private_models.file_registry()[key]
    settings = SimpleNamespace(**{str(entry.get("api_key_setting")): "from-env"})
    assert private_models.resolve({"key": key}, settings)["api_key"] == "from-env"
    private_models.set_db_rows([{"entry_key": key, "enabled": True, "custom": False, "api_key": "from-db", "has_key": True}])
    assert private_models.resolve({"key": key}, settings)["api_key"] == "from-db"


def test_a_switched_off_model_cannot_be_resolved():
    key = next(iter(private_models.file_registry()))
    private_models.set_db_rows([{"entry_key": key, "enabled": False, "custom": False}])
    assert private_models.resolve({"key": key}, SimpleNamespace()) is None
