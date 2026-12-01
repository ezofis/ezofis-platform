"""The PO master lookup never returns a PO that was deleted from the master."""
import pytest

from app.ap_skills.store import ApStore, _not_deleted_sql


class _DB:
    """Remembers the PO query; columns come from the test."""

    def __init__(self, columns):
        self.columns = columns
        self.sql = None
        self.args = None

    async def fetch(self, query, *args):
        return [{"column_name": name, "data_type": kind} for name, kind in self.columns]

    async def fetchrow(self, query, *args):
        self.sql, self.args = query, args
        return {"PO_Number": "PO-60001", "Supplier": "Apex Industrial Components", "PO_Amount": "5203.65"}

    async def execute(self, query, *args):
        return None


def _store(db, monkeypatch):
    store = ApStore(db)

    async def locate(self, db_, *, form_id, form_entry_id=None):
        return {"schema": "dbo", "table": "ezfb_x_items"}

    monkeypatch.setattr(ApStore, "_locate_ezfb_table", locate)
    return store


@pytest.mark.asyncio
async def test_boolean_is_deleted_column_skips_deleted_rows_newest_first(monkeypatch):
    db = _DB([("itemid", "uuid"), ("PO_Number", "text"), ("Supplier", "text"), ("PO_Amount", "text"),
              ("created_at", "character varying"), ("is_deleted", "boolean")])
    po = await _store(db, monkeypatch).lookup_ezfb_po(tenant_id="t1", form_id="f1", po_number="PO-60001")
    assert po is not None
    assert '"is_deleted" IS NOT TRUE' in db.sql
    assert 'ORDER BY "created_at" DESC NULLS LAST LIMIT 1' in db.sql
    assert db.args == ("PO-60001",)


@pytest.mark.asyncio
async def test_integer_isdeleted_column_skips_deleted_rows(monkeypatch):
    db = _DB([("PO_Number", "text"), ("isdeleted", "integer")])
    await _store(db, monkeypatch).lookup_ezfb_po(tenant_id="t1", form_id="f1", po_number="PO-1")
    assert 'COALESCE("isdeleted", 0) = 0' in db.sql
    assert "ORDER BY" not in db.sql


@pytest.mark.asyncio
async def test_table_without_a_deleted_column_still_finds_the_po(monkeypatch):
    db = _DB([("PO_Number", "text"), ("Supplier", "text")])
    po = await _store(db, monkeypatch).lookup_ezfb_po(tenant_id="t1", form_id="f1", po_number="PO-1")
    assert po is not None
    assert "deleted" not in db.sql.lower()


def test_not_deleted_sql_for_each_column_type():
    assert _not_deleted_sql("is_deleted", "boolean") == '"is_deleted" IS NOT TRUE'
    assert _not_deleted_sql("isdeleted", "integer") == 'COALESCE("isdeleted", 0) = 0'
    assert "IN ('false', '0', 'f', '')" in _not_deleted_sql("is_deleted", "text")
