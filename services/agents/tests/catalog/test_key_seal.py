"""Catalog model keys at rest: sealed values round-trip, plain-text values still work, nothing leaks, rows are bound."""
import base64

import pytest

from app.agent_builder.byo.crypto import SecretBox
from app.catalog import key_seal

KEY = base64.b64encode(bytes(range(32))).decode()
OTHER = base64.b64encode(bytes(range(1, 33))).decode()
SECRET = "sk-test-0123456789abcdef"


def box(spec: str = f"v1:{KEY}") -> SecretBox:
    from app.agent_builder.byo.crypto import parse_master_keys

    keys = parse_master_keys(spec)
    return SecretBox(keys, list(keys)[-1])


def test_seal_then_open_round_trips_and_hides_the_key():
    stored = key_seal.seal(SECRET, "row-1", box())
    assert stored.startswith(key_seal.PREFIX)
    assert SECRET not in stored
    assert key_seal.open_key(stored, "row-1", box()) == SECRET


def test_plain_text_keys_still_work_and_empty_stays_empty():
    assert key_seal.open_key(SECRET, "row-1", box()) == SECRET
    assert key_seal.seal("", "row-1", box()) == ""
    assert key_seal.open_key("", "row-1", box()) == ""


def test_an_already_sealed_value_is_not_sealed_twice():
    stored = key_seal.seal(SECRET, "row-1", box())
    assert key_seal.seal(stored, "row-1", box()) == stored


def test_a_value_copied_to_another_row_does_not_open():
    stored = key_seal.seal(SECRET, "row-1", box())
    assert key_seal.open_key(stored, "row-2", box()) == ""


def test_a_wrong_master_key_gives_empty_not_an_error():
    stored = key_seal.seal(SECRET, "row-1", box())
    assert key_seal.open_key(stored, "row-1", box(f"v1:{OTHER}")) == ""


def test_an_old_master_key_still_opens_after_a_new_one_is_added():
    stored = key_seal.seal(SECRET, "row-1", box())
    rotated = box(f"v1:{KEY},v2:{OTHER}")
    assert rotated.active_kid == "v2"
    assert key_seal.open_key(stored, "row-1", rotated) == SECRET


def test_without_a_master_key_nothing_is_sealed(monkeypatch):
    monkeypatch.setattr(key_seal, "_box", lambda: None)
    assert key_seal.can_seal() is False
    assert key_seal.seal(SECRET, "row-1") == SECRET


def test_last4_hint_is_only_for_long_keys():
    stored = key_seal.seal(SECRET, "row-1", box())
    assert key_seal.last4(SECRET, "row-1") == SECRET[-4:]
    assert key_seal.last4("short", "row-1") is None
    assert stored.startswith(key_seal.PREFIX)
