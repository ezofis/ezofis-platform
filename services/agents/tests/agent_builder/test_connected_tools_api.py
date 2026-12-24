"""Draft routes of connected-system tools (QuickBooks: find a purchase order), offline: in-memory repository, a fake list of connections and a fake
records lookup. Nothing reaches QuickBooks or a model. All data is invented."""
import json

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.definition.schema import content_hash  # noqa: E402
from tests.agent_builder.net_support import FakeResolver, FakeSecrets, make_services  # noqa: E402
from tests.agent_builder.runner_support import definition  # noqa: E402
from tests.agent_builder.test_p4_connector_tools_api import BASE, H, TENANT, api, etag  # noqa: E402, F401 - api is the fixture

CONN = "0e0e0e0e-1111-2222-3333-444444444444"
SAP = "5a5a5a5a-1111-2222-3333-444444444444"
QB = {"name": "quickbooks_pos", "label": "QuickBooks purchase orders", "system": "QUICKBOOKS", "action": "find_purchase_order", "master": "po_master",
      "connection_id": CONN}
PO = {"PO Number": "1001", "Supplier": "Hicks Hardware", "Vendor Code": "41", "PO Amount": 105.0, "Currency": "USD", "PO Status": "Open",
      "Ship To Address": "1 Main St", "PO Line Item": [{"Line": 1, "Quantity": 1}, {"Line": 2, "Quantity": 1}]}


class Connections(FakeSecrets):
    """The tenant's connections: one QuickBooks (signed in) and one SAP. ``list_connections`` filters by system, like the real store."""

    def __init__(self, broken=False):
        super().__init__()
        self.broken = broken
        self.rows = [{"id": CONN, "name": "QuickBooks sandbox", "system": "QUICKBOOKS", "connected": True},
                     {"id": SAP, "name": "SAP", "system": "SAP_XSUAA", "connected": True}]

    async def list_connections(self, providers, limit=100):
        if self.broken:
            raise RuntimeError("db down")
        return [r for r in self.rows if r["system"] in providers]


class Lookup:
    def __init__(self, answer=None, boom=False):
        self.calls, self.answer, self.boom = [], answer, boom

    async def __call__(self, **kw):
        self.calls.append(kw)
        if self.boom:
            raise RuntimeError("connect to 10.0.0.5:443 failed")
        if self.answer is not None:
            return self.answer
        found = kw["value"] == "1001"
        return {"entity": kw["entity"], "found": found, "count": int(found), "records": [PO] if found else []}


@pytest.fixture
def qb(api):
    """The toy agent with a PO master, and services that list the fake connections and look records up through ``Lookup``."""
    doc = definition_from_dict(definition(tools=["submit_output", "find_record"], records=[{"name": "po_master", "form": "PO Master"}])).to_dict()
    api.repo.head = {**api.repo.head, "definition": doc, "content_hash": content_hash(doc)}
    api.connections, api.lookup = Connections(), Lookup()
    api.app_.state.agent_builder_tool_services_factory = lambda request, r: make_services(
        api.app_.state.transport, FakeResolver(), api.connections, connector_records=api.lookup, tenant_id=TENANT)
    return api


def put(api, tool, name="quickbooks_pos", **kw):
    return api.put(f"{BASE}/tools/connected/{name}", json={"tool": tool, "etag": etag(api), **kw}, headers=H)


def test_the_registry_offers_the_systems_the_connections_and_the_masters(qb):
    v = qb.get(BASE + "/tools", headers=H).json()
    assert v["connected"] == []
    ed = v["editor"]
    actions = [
        {"action": "find_purchase_order", "label": "Find purchase order", "entity": "purchase_order", "key_fields": ["PO Number"],
         "masters": ["po_master"]},
        {"action": "find_vendor", "label": "Find vendor", "entity": "vendor", "key_fields": ["Vendor Name", "Vendor Code"],
         "masters": ["vendor_master"]}]
    assert ed["systems"] == [{"code": "QUICKBOOKS", "name": "QuickBooks", "actions": actions},
                             {"code": "XERO", "name": "Xero", "actions": actions}]
    assert ed["connections"] == [{"id": CONN, "name": "QuickBooks sandbox", "system": "QUICKBOOKS", "connected": True}]  # QuickBooks only
    assert ed["masters"] == [{"name": "po_master", "description": ""}] and ed["limits"]["connector_tools"] == 5
    assert "connected" not in {o["kind"] for o in v["other_kinds"]}  # the button comes with the web form


def test_save_checks_the_tool_the_master_and_the_connection_and_stores_nothing_when_wrong(qb):
    for tool, says in [({**QB, "system": "ORACLE"}, "system must be one of"),
                       ({**QB, "action": "create_bill"}, "QuickBooks supplies only"),
                       ({**QB, "master": "vendor_master"}, "can only fill po_master"),
                       ({**QB, "connection_id": SAP}, "no QuickBooks connection with this id"),
                       ({**QB, "connection_id": "1d1d1d1d-1111-2222-3333-444444444444"}, "no QuickBooks connection with this id")]:
        r = put(qb, tool)
        assert r.status_code == 422 and says in json.dumps(r.json()), (tool, r.text)
    assert qb.repo.saved == []
    qb.connections.broken = True
    r = put(qb, QB)
    assert r.status_code == 422 and "could not be read" in json.dumps(r.json())
    assert qb.repo.saved == []


VENDOR = {"Vendor Name": "Hicks Hardware", "Vendor Code": "41", "Tax ID": "XXXXXX1234", "Address": "42 Main St, Middlefield", "Status": "Active",
          "Phone": "(650) 555-0100"}
QB_VENDOR = {"name": "quickbooks_vendor_master", "system": "QUICKBOOKS", "action": "find_vendor", "master": "vendor_master", "connection_id": CONN}


@pytest.fixture
def qb2(api):
    """The agent has a PO master and a vendor master; the fake lookup knows PO 1001 and the vendor Hicks Hardware."""
    doc = definition_from_dict(definition(tools=["submit_output", "find_record"], records=[
        {"name": "po_master", "form": "PO Master"}, {"name": "vendor_master", "form": "Vendor Master"}])).to_dict()
    api.repo.head = {**api.repo.head, "definition": doc, "content_hash": content_hash(doc)}
    api.connections, api.calls = Connections(), []

    async def lookup(**kw):
        api.calls.append(kw)
        found = (kw["entity"], kw["value"]) in {("vendor", "Hicks Hardware"), ("purchase_order", "1001")}
        record = VENDOR if kw["entity"] == "vendor" else PO
        return {"entity": kw["entity"], "found": found, "count": int(found), "records": [record] if found else []}

    api.app_.state.agent_builder_tool_services_factory = lambda request, r: make_services(
        api.app_.state.transport, FakeResolver(), api.connections, connector_records=lookup, tenant_id=TENANT)
    return api


def test_each_action_fills_only_its_own_master(qb2):
    """"Find purchase order" fills only the PO master and "Find vendor" only the vendor master."""
    r = put(qb2, {**QB, "master": "vendor_master"})
    assert r.status_code == 422 and "can only fill po_master" in json.dumps(r.json()), r.text
    r = put(qb2, {**QB_VENDOR, "master": "po_master"}, name="quickbooks_vendor_master")
    assert r.status_code == 422 and "can only fill vendor_master" in json.dumps(r.json()), r.text
    assert qb2.repo.saved == []


def test_one_connection_fills_the_po_master_and_the_vendor_master(qb2):
    assert put(qb2, QB).status_code == 200
    assert put(qb2, QB_VENDOR, name="quickbooks_vendor_master").status_code == 200
    stored = definition_from_dict(qb2.repo.head["definition"]).connector_tools
    assert [(t.name, t.master, t.connection_id) for t in stored] == [
        ("quickbooks_pos", "po_master", CONN), ("quickbooks_vendor_master", "vendor_master", CONN)]


def test_the_tester_looks_one_vendor_up_by_name(qb2):
    r = qb2.post(BASE + "/tools/connected/test", json={"tool": QB_VENDOR, "value": "Hicks Hardware"}, headers=H).json()
    assert r["ok"] is True and r["found"] is True and r["explanation"] == ["Asked QuickBooks for Vendor Name Hicks Hardware: found it"]
    assert r["record"] == {"Vendor Name": "Hicks Hardware", "Vendor Code": "41", "Tax ID": "XXXXXX1234", "Address": "42 Main St, Middlefield",
                           "Status": "Active"}
    assert qb2.calls[-1]["entity"] == "vendor" and qb2.calls[-1]["key_field"] == "Vendor Name"
    r = qb2.post(BASE + "/tools/connected/test", json={"tool": QB_VENDOR, "value": "Nobody Ltd"}, headers=H).json()
    assert r["ok"] is True and r["found"] is False


def test_save_rename_and_delete(qb):
    r = put(qb, QB, required=True)
    assert r.status_code == 200, r.text
    stored = definition_from_dict(qb.repo.head["definition"])
    assert stored.connector_tools[0].connection_id == CONN and stored.required_tools == []  # not a function of the model: never required
    assert qb.repo.saved == [("connector_tools", "Added connected-system tool quickbooks_pos")]
    assert [t["name"] for t in qb.get(BASE + "/tools", headers=H).json()["connected"]] == ["quickbooks_pos"]
    r = put(qb, {**QB, "name": "qb_pos"})
    assert r.status_code == 200 and [t.name for t in definition_from_dict(qb.repo.head["definition"]).connector_tools] == ["qb_pos"]
    assert qb.delete(BASE + "/tools/connected/nope", params={"etag": etag(qb)}, headers=H).status_code == 404
    r = qb.delete(BASE + "/tools/connected/qb_pos", params={"etag": etag(qb)}, headers=H)
    assert r.status_code == 200 and definition_from_dict(qb.repo.head["definition"]).connector_tools is None


def test_a_tool_without_a_connection_can_be_saved_but_not_tested(qb):
    tool = {k: v for k, v in QB.items() if k != "connection_id"}
    assert put(qb, tool).status_code == 200
    r = qb.post(BASE + "/tools/connected/test", json={"tool": tool, "value": "1001"}, headers=H).json()
    assert r["valid"] is False and "choose the QuickBooks connection" in r["error"] and qb.lookup.calls == []


def test_the_tester_validates_then_looks_one_po_up_read_only(qb):
    r = qb.post(BASE + "/tools/connected/test", json={"tool": {**QB, "connection_id": SAP}}, headers=H).json()
    assert r["valid"] is False and "no QuickBooks connection" in r["error"]
    r = qb.post(BASE + "/tools/connected/test", json={"tool": QB}, headers=H).json()
    assert r == {"valid": True, "ran": False, "issues": []} and qb.lookup.calls == []
    r = qb.post(BASE + "/tools/connected/test", json={"tool": QB, "value": " 1001 "}, headers=H).json()
    assert r["ok"] is True and r["found"] is True and r["explanation"] == ["Asked QuickBooks for PO Number 1001: found it"]
    assert r["record"] == {"PO Number": "1001", "Supplier": "Hicks Hardware", "Vendor Code": "41", "PO Amount": 105.0, "Currency": "USD",
                           "PO Status": "Open", "lines": 2}
    assert qb.lookup.calls == [{"tenant_id": TENANT, "connector_id": CONN, "entity": "purchase_order", "key_field": "PO Number", "value": "1001", "limit": 1}]
    r = qb.post(BASE + "/tools/connected/test", json={"tool": QB, "value": "9999"}, headers=H).json()
    assert r["ok"] is True and r["found"] is False and r["record"] is None
    assert qb.repo.saved == []  # testing stores nothing


@pytest.mark.parametrize("lookup, says", [
    (Lookup(answer={"error": "QuickBooks realmId is missing. Disconnect and re-authorize the connector."}), "re-authorize"),
    (Lookup(boom=True), "QuickBooks did not answer"),
    (Lookup(answer=["not", "a", "dict"]), "QuickBooks did not answer"),
])
def test_a_connection_that_does_not_answer_gives_a_plain_reason(qb, lookup, says):
    qb.lookup = lookup
    r = qb.post(BASE + "/tools/connected/test", json={"tool": QB, "value": "1001"}, headers=H)
    assert r.status_code == 200 and r.json()["ok"] is False and says in r.json()["error"] and "10.0.0.5" not in r.text


def test_reading_and_testing_need_edit(qb):
    viewer = {**H, "X-Actor-Role": "viewer"}
    assert qb.post(BASE + "/tools/connected/test", json={"tool": QB, "value": "1001"}, headers=viewer).status_code == 403
    assert qb.put(f"{BASE}/tools/connected/quickbooks_pos", json={"tool": QB, "etag": etag(qb)}, headers=viewer).status_code == 403
    assert qb.lookup.calls == [] and qb.repo.saved == []


async def test_the_store_lists_only_connections_of_the_asked_systems_without_any_secret():
    from app.agent_builder.tools.services import ConnectorSecretStore

    class Pool:
        def __init__(self, fail=False):
            self.fail, self.args = fail, None

        async def fetch(self, sql, *args):
            if self.fail:
                raise RuntimeError("password=hunter2 in the driver message")
            self.args = (sql, args)
            return [{"Id": CONN, "Name": "QuickBooks sandbox", "ProviderCode": "quickbooks", "OAuthStatus": "Connected"},
                    {"Id": SAP, "Name": "Old QuickBooks", "ProviderCode": "QUICKBOOKS", "OAuthStatus": "Pending"}]

    pool = Pool()
    rows = await ConnectorSecretStore(pool, []).list_connections(["quickbooks"])
    assert rows == [{"id": CONN, "name": "QuickBooks sandbox", "system": "QUICKBOOKS", "connected": True},
                    {"id": SAP, "name": "Old QuickBooks", "system": "QUICKBOOKS", "connected": False}]
    sql, args = pool.args
    assert args[0] == ["QUICKBOOKS"] and '"IsDeleted" = false' in sql and "ConfigJson" not in sql and "Token" not in sql
    assert await ConnectorSecretStore(Pool(fail=True), []).list_connections(["QUICKBOOKS"]) == []
