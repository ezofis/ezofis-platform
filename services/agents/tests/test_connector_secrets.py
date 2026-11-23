"""connector_secrets reads the enc:v1: values the API writes (AES-256-GCM, nonce|tag|ciphertext). Keys are made at run time."""
import base64
import os

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.tools import connector_secrets as cs


def _key() -> bytes:
    return os.urandom(32)


def _protect(plain: str, key: bytes) -> str:
    """The same layout the API's ConnectorSecretProtector writes: nonce[12] | tag[16] | ciphertext."""
    nonce = os.urandom(12)
    sealed = AESGCM(key).encrypt(nonce, plain.encode(), None)  # ciphertext || tag
    cipher, tag = sealed[:-16], sealed[-16:]
    return cs.ENC_PREFIX + base64.b64encode(nonce + tag + cipher).decode()


def test_round_trip_and_plain_values_pass_through():
    key = _key()
    value = "pw-" + os.urandom(6).hex()
    assert cs.unprotect(_protect(value, key), [key]) == value
    assert cs.unprotect(value, [key]) == value
    assert cs.unprotect(None, [key]) is None
    assert cs.unprotect(5, [key]) == 5


def test_previous_key_still_reads_old_values():
    old, new = _key(), _key()
    stored = _protect("x" * 12, old)
    assert cs.unprotect(stored, [new, old]) == "x" * 12


def test_missing_or_wrong_key_raises_without_leaking():
    stored = _protect("secret-value", _key())
    with pytest.raises(cs.ConnectorSecretError) as missing:
        cs.unprotect(stored, [])
    with pytest.raises(cs.ConnectorSecretError) as wrong:
        cs.unprotect(stored, [_key()])
    assert "secret-value" not in str(missing.value) + str(wrong.value)
    assert stored not in str(missing.value) + str(wrong.value)


def test_env_key_and_tree(monkeypatch):
    key, previous = _key(), _key()
    monkeypatch.setenv("CONNECTOR_SECRETS_KEY", base64.b64encode(key).decode() + "," + base64.b64encode(previous).decode())
    tree = {"host": "h.example.com", "password": _protect("p" * 10, previous), "live": [{"bearerToken": _protect("t" * 10, key)}]}
    out = cs.unprotect_tree(tree)
    assert out == {"host": "h.example.com", "password": "p" * 10, "live": [{"bearerToken": "t" * 10}]}


def test_bad_key_entries_are_skipped():
    good = _key()
    assert cs.parse_keys("not base64!!," + base64.b64encode(b"short").decode() + "," + base64.b64encode(good).decode()) == [good]
