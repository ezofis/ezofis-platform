"""ApStore.fetch_form_controls: the API's table name dbo."wFormControl" is a last fallback behind ap_form_controls_api_table.

Off (the default) = exactly the old behaviour: the old queries only, the new one is never sent. On = the new query runs only when
the old ones find nothing. No database: a fake that knows which table names exist. Invented form ids and field names."""
import asyncio

from app.ap_skills.store import ApStore

FORM = "a1b2c3d4-0000-0000-0000-000000000001"
API_ROWS = [
    {"name": "PO Number", "column_name": "PO Number", "json_id": "j_po"},
    {"name": "Description", "column_name": "", "json_id": "j_desc"},
]
OLD_ROWS = [{"name": "Invoice No", "column_name": "Invoice_No", "json_id": "j_inv"}]


class UndefinedTable(Exception):
    pass


class FakeDb:
    """``old_table``: the old unquoted names exist (some databases); otherwise only dbo."wFormControl" exists."""

    def __init__(self, *, old_table: bool):
        self.old_table = old_table
        self.sql: list[str] = []

    async def fetch(self, sql, *args):
        self.sql.append(sql)
        assert sql.lstrip().upper().startswith("SELECT"), sql
        assert args == (FORM,)
        if 'dbo."wFormControl"' in sql:
            return API_ROWS
        if "wformcontrol" in sql:
            if not self.old_table:
                raise UndefinedTable('relation "wformcontrol" does not exist')
            return OLD_ROWS
        raise AssertionError(sql)


def controls(db, flag):
    store = ApStore(db)
    store.form_controls_api_table = flag
    return asyncio.run(store.fetch_form_controls(tenant_id="t", form_id=FORM))


def test_off_keeps_the_old_behaviour_and_never_sends_the_new_query():
    db = FakeDb(old_table=False)
    assert controls(db, False) == []  # as today on a tenant without the old table
    assert len(db.sql) == 2 and not any('"wFormControl"' in s for s in db.sql)


def test_off_where_the_old_table_exists_is_unchanged():
    db = FakeDb(old_table=True)
    assert controls(db, False) == OLD_ROWS


def test_on_reads_the_api_table_when_the_old_queries_find_nothing():
    db = FakeDb(old_table=False)
    assert controls(db, True) == API_ROWS
    assert len(db.sql) == 3 and 'dbo."wFormControl"' in db.sql[-1]


def test_on_never_replaces_a_working_old_query():
    db = FakeDb(old_table=True)
    assert controls(db, True) == OLD_ROWS
    assert len(db.sql) == 1  # the old query answered: the new one is not sent


def test_default_follows_the_setting_which_is_off(monkeypatch):
    monkeypatch.delenv("AP_FORM_CONTROLS_API_TABLE", raising=False)
    from app.config import Settings

    assert Settings().ap_form_controls_api_table is False
    db = FakeDb(old_table=False)
    store = ApStore(db)
    assert asyncio.run(store.fetch_form_controls(tenant_id="t", form_id=FORM)) == []
    assert not any('"wFormControl"' in s for s in db.sql)


def test_setting_can_be_switched_on_by_environment(monkeypatch):
    monkeypatch.setenv("AP_FORM_CONTROLS_API_TABLE", "true")
    from app.config import Settings

    assert Settings().ap_form_controls_api_table is True
