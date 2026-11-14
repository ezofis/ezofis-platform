"""Encryption of tenant BYO keys: round trip, wrong/missing master key, binding, rotation, no leaks. No database."""
import base64
import os

import pytest

from app.agent_builder.byo.crypto import SecretBox, SecretDecryptError, SecretKeyUnavailable, last4, parse_master_keys
from tests.agent_builder.byo_support import PLAIN_KEY, b64key, make_box

T, R = "tenant-a", "00000000-0000-0000-0000-000000000001"


def test_round_trip_and_ciphertext_is_not_plaintext_and_random():
    box = make_box()
    blob, kid = box.seal(PLAIN_KEY, tenant_id=T, row_id=R)
    assert kid == "v1" and PLAIN_KEY.encode() not in blob and len(blob) == 12 + len(PLAIN_KEY) + 16
    assert box.open(blob, kid, tenant_id=T, row_id=R) == PLAIN_KEY
    assert box.seal(PLAIN_KEY, tenant_id=T, row_id=R)[0] != blob  # fresh nonce every time


def test_wrong_master_key_fails_closed():
    blob, kid = make_box("v1").seal(PLAIN_KEY, tenant_id=T, row_id=R)
    with pytest.raises(SecretDecryptError) as ei:
        make_box("v1").open(blob, kid, tenant_id=T, row_id=R)  # a different random v1
    assert PLAIN_KEY not in str(ei.value)


def test_missing_or_unknown_master_key_fails_closed():
    empty = SecretBox()
    assert not empty.available
    with pytest.raises(SecretKeyUnavailable):
        empty.seal("x" * 20, tenant_id=T, row_id=R)
    blob, _ = make_box("v1").seal(PLAIN_KEY, tenant_id=T, row_id=R)
    with pytest.raises(SecretKeyUnavailable):
        empty.open(blob, "v1", tenant_id=T, row_id=R)
    with pytest.raises(SecretKeyUnavailable):
        make_box("v2").open(blob, "v1", tenant_id=T, row_id=R)  # sealing key id not configured any more


def test_bound_to_tenant_and_row_and_tamper_detected():
    box = make_box()
    blob, kid = box.seal(PLAIN_KEY, tenant_id=T, row_id=R)
    with pytest.raises(SecretDecryptError):
        box.open(blob, kid, tenant_id="tenant-b", row_id=R)
    with pytest.raises(SecretDecryptError):
        box.open(blob, kid, tenant_id=T, row_id="00000000-0000-0000-0000-000000000002")
    flipped = bytearray(blob)
    flipped[15] ^= 1
    with pytest.raises(SecretDecryptError):
        box.open(bytes(flipped), kid, tenant_id=T, row_id=R)
    with pytest.raises(SecretDecryptError):
        box.open(b"short", kid, tenant_id=T, row_id=R)


def test_rotation_old_rows_open_new_rows_use_active_key():
    keys = {"v1": os.urandom(32), "v2": os.urandom(32)}
    old = SecretBox({"v1": keys["v1"]}, "v1")
    blob, kid = old.seal(PLAIN_KEY, tenant_id=T, row_id=R)
    rotated = SecretBox(keys, "v2")
    assert rotated.open(blob, kid, tenant_id=T, row_id=R) == PLAIN_KEY  # old row still readable
    assert rotated.seal("another-key-123456", tenant_id=T, row_id=R)[1] == "v2"


def test_parse_master_keys_and_settings():
    a, b = b64key(), b64key()
    assert list(parse_master_keys(f"v1:{a}, v2:{b}")) == ["v1", "v2"]
    assert parse_master_keys("") == {} and parse_master_keys(None) == {}
    for bad in ("v1", "v1:", f"v1:{a},v1:{b}", "v1:not base64!!", "v1:" + base64.b64encode(b"short").decode()):
        with pytest.raises(SecretKeyUnavailable):
            parse_master_keys(bad)

    class S:  # settings stand-in
        byo_model_master_keys = f"v1:{a},v2:{b}"
        byo_model_active_key_id = None

    box = SecretBox.from_settings(S)
    assert box.active_kid == "v2"  # default: last listed
    S.byo_model_active_key_id = "v1"
    assert SecretBox.from_settings(S).active_kid == "v1"
    S.byo_model_active_key_id = "v9"
    with pytest.raises(SecretKeyUnavailable):
        SecretBox.from_settings(S)
    S.byo_model_master_keys = None
    S.byo_model_active_key_id = None
    assert not SecretBox.from_settings(S).available


def test_error_messages_and_repr_never_contain_key_material():
    a = b64key()
    err = None
    try:
        parse_master_keys(f"v1:{a}x")
    except SecretKeyUnavailable as exc:
        err = str(exc)
    assert err and a not in err
    box = SecretBox.from_settings(type("S", (), {"byo_model_master_keys": f"v1:{a}", "byo_model_active_key_id": None}))
    assert a not in repr(box) and a not in str(box)


def test_last4_hint_only_for_long_keys():
    assert last4(PLAIN_KEY) == PLAIN_KEY[-4:]
    assert last4("short-key") == ""
