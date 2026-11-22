"""P4-6b web-service tools, offline: definition rules, the platform deny-list and DNS pinning, redirects, caps, redaction, mapping, the run record
and sentences, the real transport against an httpx mock transport. No test touches the network (fake transport, fake resolver, fake secrets)."""
import copy
import ipaddress
import json

import httpx
import pytest
from pydantic import ValidationError

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.definition.connectors import HttpTool, host_allowed, host_problem
from app.agent_builder.runner import tool_turn
from app.agent_builder.step_sentences import narrate
from app.agent_builder.tools import ToolContext, registry_for
from app.agent_builder.tools.http import HttpRequest, HttpResponse, HttpxTransport, build_target, call_http, render_json
from app.agent_builder.tools.netguard import NetworkRefused, blocked_reason, check_destination, parse_deny
from app.agent_builder.tools.services import HttpPolicy, Redactor, unprotect
from tests.agent_builder.net_support import PUBLIC, CANARY, FakeResolver, FakeSecrets, FakeTransport, json_response, make_services, timeout
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit

FX = {
    "name": "exchange_rate", "label": "exchange-rate service", "description": "Get the exchange rate from one currency to another.",
    "inputs": [{"name": "base", "type": "string", "description": "Currency to convert from"}, {"name": "quote", "type": "string"}],
    "method": "GET", "url": "https://api.rates.example.com/v1/latest/{{base}}?to={{quote}}", "allowed_hosts": ["api.rates.example.com"],
    "auth": {"type": "bearer", "secret": {"connector": "Rates API", "field": "apiKey"}},
    "result": [{"name": "rate", "type": "number", "path": "rates.value"}],
}


def tool(**over) -> HttpTool:
    return HttpTool.model_validate({**copy.deepcopy(FX), **over})


ARGS = {"base": "USD", "quote": "EUR"}


# ------------------------------------------------------------------------------------------------------------------------ definition
def test_definition_accepts_a_web_service_tool_and_is_additive():
    base = definition()
    assert "http_tools" not in definition_from_dict(base).to_dict()  # an agent without them keeps its stored form (and content hash)
    d = definition_from_dict(definition(http_tools=[FX]))
    assert d.http_tools[0].name == "exchange_rate" and d.to_dict()["http_tools"][0]["timeout_s"] == 10.0
    assert definition_from_dict({**definition(), "http_tools": []}).http_tools is None


@pytest.mark.parametrize("host", ["10.0.0.1", "127.0.0.1", "2130706433", "0x7f.0.0.1", "0x7f000001.example.com.0", "[::1]", "::1", "169.254.169.254", "localhost",
                                  "metadata.google.internal", "db.internal", "printer.local", "intranet", "api.rates.example.com:443", "https://api.example.com",
                                  "api.example.com/path", "user@api.example.com", "*", "*.com", "a*.example.com", "", "ex ample.com", "xn--.com", "-bad.example.com"])
def test_hosts_that_can_never_be_allowed(host):
    assert host_problem(host, wildcard=True), host
    with pytest.raises(ValidationError):
        tool(allowed_hosts=[host], url="https://api.rates.example.com/x")


def test_wildcard_and_exact_hosts():
    assert host_problem("*.example.org", wildcard=True) is None and host_problem("api.example.org") is None
    assert host_allowed("a.example.org", ["*.example.org"]) and not host_allowed("example.org", ["*.example.org"]) and not host_allowed("evilexample.org", ["*.example.org"])
    assert not host_allowed("api.example.org.evil.net", ["api.example.org"])


@pytest.mark.parametrize("url,why", [
    ("https://{{base}}.rates.example.com/x", "written out"),
    ("https://api.rates.example.com:{{base}}/x", "written out"),
    ("https://user:pw@api.rates.example.com/x", "user name"),
    ("https://evil.example.net/x", "not in allowed_hosts"),
    ("https://10.0.0.5/x", "IP address"),
    ("ftp://api.rates.example.com/x", "must start with https"),
    ("https://api.rates.example.com:9999/x", "port"),
    ("https://api.rates.example.com/{{secret}}", "not one of the tool's inputs"),
])
def test_url_rules(url, why):
    with pytest.raises(ValidationError) as e:
        tool(url=url)
    assert why in str(e.value)


def test_only_declared_inputs_and_safe_headers_and_shapes():
    for headers in ({"Authorization": "x"}, {"Cookie": "a=b"}, {"Host": "evil"}, {"X-Forwarded-For": "1.1.1.1"}, {"X-A": "a\r\nB: c"}, {"bad name": "x"}):
        with pytest.raises(ValidationError):
            tool(headers=headers)
    with pytest.raises(ValidationError, match="not one of the tool's inputs"):
        tool(headers={"X-Id": "{{nope}}"})
    with pytest.raises(ValidationError, match="no body"):
        tool(body={"a": "{{base}}"})
    with pytest.raises(ValidationError, match="not one of the tool's inputs"):
        tool(method="POST", body={"a": "{{nope}}"})
    with pytest.raises(ValidationError, match="bearer secret has no name"):
        tool(auth={"type": "bearer", "name": "X", "secret": {"connector": "c", "field": "f"}})
    with pytest.raises(ValidationError, match="cannot carry a secret"):
        tool(auth={"type": "header", "name": "Cookie", "secret": {"connector": "c", "field": "f"}})
    with pytest.raises(ValidationError):
        tool(allowed_hosts=[])
    with pytest.raises(ValidationError):
        tool(timeout_s=60)
    with pytest.raises(ValidationError):
        tool(max_response_bytes=10**9)
    with pytest.raises(ValidationError):
        tool(result=[{"name": "r", "path": "a..b"}])
    with pytest.raises(ValidationError):
        tool(name="submit_output")
    with pytest.raises(ValidationError):  # a secret VALUE has no place in the definition: unknown keys are refused
        tool(auth={"type": "bearer", "secret": {"connector": "c", "field": "f", "value": "sk-live"}})
    with pytest.raises(ValidationError):
        tool(script="print(1)")


def test_definition_cross_checks_names_and_required_tools():
    with pytest.raises(Exception, match="built-in tool"):
        definition_from_dict(definition(tools=["submit_output", "lookup_many"], http_tools=[{**FX, "name": "lookup_many"}], resources=[{"name": "t", "kind": "table"}]))
    d = definition_from_dict(definition(http_tools=[FX], required_tools=["exchange_rate"]))
    assert d.required_tools == ["exchange_rate"]
    with pytest.raises(Exception, match="switched off"):
        definition_from_dict(definition(http_tools=[{**FX, "enabled": False}], required_tools=["exchange_rate"]))


# ----------------------------------------------------------------------------------------------------------------------- templates
def test_only_declared_inputs_are_substituted_and_encoded():
    t = tool()
    tg = build_target(t, {"base": "a/b?x=1#f", "quote": "E&R"})
    assert tg.path_query == "/v1/latest/a%2Fb%3Fx%3D1%23f?to=E%26R" and tg.host == "api.rates.example.com" and tg.port == 443
    for bad in ("..", "."):
        with pytest.raises(Exception, match="somewhere else"):
            build_target(t, {"base": bad, "quote": "x"})
    assert build_target(t, {"base": "USD", "quote": 5}).path_query.endswith("to=5")
    assert render_json({"n": "{{a}}", "s": "x {{a}}", "l": ["{{a}}"]}, {"a": 3}) == {"n": 3, "s": "x 3", "l": [3]}


# -------------------------------------------------------------------------------------------------------------------------- the call
async def test_a_call_goes_to_the_checked_address_with_the_secret_placed_and_hidden():
    tr, rs, sec = FakeTransport(), FakeResolver(), FakeSecrets()
    svc = make_services(tr, rs, sec)
    call = await call_http(tool(), ARGS, svc)
    assert call.ok and call.result == {"rate": 0.92} and call.status == 200
    r = tr.requests[0]
    assert (r.method, r.scheme, r.host, r.port, r.ip, r.path_query) == ("GET", "https", "api.rates.example.com", 443, PUBLIC, "/v1/latest/USD?to=EUR")
    assert r.headers["Authorization"] == f"Bearer {CANARY}" and r.headers["Accept"] == "application/json" and r.timeout_s <= 10.0 and r.max_bytes == 100_000
    blob = json.dumps(call.trace()) + json.dumps(call.result)
    assert CANARY not in blob and "to=EUR" not in blob  # the trace carries host and path, never the query


@pytest.mark.parametrize("kind,name,check", [("header", "X-Api-Key", lambda r: r.headers["X-Api-Key"] == CANARY), ("query", "key", lambda r: r.path_query.endswith(f"&key={CANARY}"))])
async def test_other_secret_placements(kind, name, check):
    tr = FakeTransport()
    call = await call_http(tool(auth={"type": kind, "name": name, "secret": {"connector": "Rates API", "field": "apiKey"}}), ARGS, make_services(tr))
    assert call.ok and check(tr.requests[0])
    assert CANARY not in json.dumps(call.trace())


async def test_post_body_and_headers_use_only_declared_inputs():
    t = tool(method="POST", url="https://api.rates.example.com/convert", headers={"X-Ref": "ref-{{base}}"}, body={"from": "{{base}}", "amount": "{{amount}}"},
             inputs=[{"name": "base"}, {"name": "amount", "type": "number"}])
    tr = FakeTransport()
    call = await call_http(t, {"base": "USD", "amount": 12.5}, make_services(tr))
    assert call.ok
    r = tr.requests[0]
    assert json.loads(r.body) == {"from": "USD", "amount": 12.5} and r.headers["X-Ref"] == "ref-USD" and r.headers["Content-Type"] == "application/json"
    bad = await call_http(t, {"base": "US\r\nX-Evil: 1", "amount": 1}, make_services(FakeTransport()))
    assert not bad.ok and "header" in bad.error  # a value that would add a header is refused


@pytest.mark.parametrize("answer", ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.5.5", "172.31.255.255", "169.254.169.254", "169.254.170.2", "100.64.0.1", "0.0.0.0",
                                    "198.18.0.1", "224.0.0.1", "240.0.0.1", "192.0.2.5", "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1", "::ffff:127.0.0.1",
                                    "::ffff:10.0.0.1", "::ffff:169.254.169.254", "2002:7f00:1::", "2002:0a00:0001::", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "fd00:ec2::254",
                                    "2001:0:4136:e378:8000:63bf:3fff:fdd2"])
async def test_platform_deny_list_refuses_every_non_public_address(answer):
    tr = FakeTransport()
    call = await call_http(tool(), ARGS, make_services(tr, FakeResolver(default=[answer])))
    assert not call.ok and "refused" in call.error and tr.requests == []
    assert answer not in call.error  # the message names the kind of address, not the internal address itself


async def test_one_bad_address_among_good_ones_refuses_the_call_and_unresolvable_names_fail_closed():
    tr = FakeTransport()
    assert not (await call_http(tool(), ARGS, make_services(tr, FakeResolver(default=[PUBLIC, "10.0.0.9"])))).ok
    assert not (await call_http(tool(), ARGS, make_services(tr, FakeResolver(default=[])))).ok
    assert not (await call_http(tool(), ARGS, make_services(tr, FakeResolver({"api.rates.example.com": OSError("nope")})))).ok
    assert not (await call_http(tool(), ARGS, make_services(tr, FakeResolver(default=["not-an-address"])))).ok
    assert tr.requests == []


async def test_dns_rebinding_the_connection_uses_the_address_that_was_checked():
    # the first answer is public, any later answer would be the metadata address: only the first is ever used, and exactly one lookup is made
    rs = FakeResolver({"api.rates.example.com": [[PUBLIC], ["169.254.169.254"]]})
    tr = FakeTransport()
    call = await call_http(tool(), ARGS, make_services(tr, rs))
    assert call.ok and rs.calls == ["api.rates.example.com"] and tr.requests[0].ip == PUBLIC


async def test_platform_deny_list_has_operator_additions():
    tr = FakeTransport()
    call = await call_http(tool(), ARGS, make_services(tr, policy=HttpPolicy(deny_extra="*.rates.example.com")))
    assert not call.ok and "deny-list" in call.error
    call = await call_http(tool(), ARGS, make_services(tr, FakeResolver(default=["93.184.216.35"]), policy=HttpPolicy(deny_extra="93.184.216.0/24")))
    assert not call.ok and tr.requests == []


async def test_https_only_unless_the_administrator_allowed_http_and_the_deny_list_still_applies():
    t = tool(url="http://api.rates.example.com/v1/x", auth=None)
    tr = FakeTransport()
    assert "only https" in (await call_http(t, ARGS, make_services(tr))).error and tr.requests == []
    ok = await call_http(t, ARGS, make_services(tr, policy=HttpPolicy(allow_insecure_http=True)))
    assert ok.ok and tr.requests[0].scheme == "http" and tr.requests[0].port == 80
    still = await call_http(t, ARGS, make_services(FakeTransport(), FakeResolver(default=["10.0.0.1"]), policy=HttpPolicy(allow_insecure_http=True)))
    assert not still.ok and "refused" in still.error


def redirect(to: str, status: int = 302) -> HttpResponse:
    return HttpResponse(status, {"location": to}, b"")


async def test_redirects_stay_on_the_allow_list_and_never_carry_the_credentials_elsewhere():
    t = tool(allowed_hosts=["api.rates.example.com", "cdn.rates.example.com"])
    # to another allowed host: followed, re-resolved, no Authorization sent
    tr = FakeTransport([redirect("https://cdn.rates.example.com/v2/x"), json_response({"rates": {"value": 1.5}})])
    rs = FakeResolver()
    call = await call_http(t, ARGS, make_services(tr, rs))
    assert call.ok and call.result == {"rate": 1.5} and call.redirects == 1 and rs.calls == ["api.rates.example.com", "cdn.rates.example.com"]
    assert "Authorization" in tr.requests[0].headers and "Authorization" not in tr.requests[1].headers and tr.requests[1].host == "cdn.rates.example.com"
    # off the allow-list, to an address, to http, to an internal name: refused, the second request is never made
    for loc in ("https://evil.example.net/x", "https://10.0.0.1/x", "http://api.rates.example.com/x", "https://localhost/x", "https://api.rates.example.com.evil.net/x"):
        tr = FakeTransport([redirect(loc), json_response({"rates": {"value": 9}})])
        c = await call_http(t, ARGS, make_services(tr))
        assert not c.ok and len(tr.requests) == 1, loc
    # a redirect to an allowed name that now resolves privately is refused after the DNS re-check
    tr = FakeTransport([redirect("https://cdn.rates.example.com/x"), json_response({})])
    c = await call_http(t, ARGS, make_services(tr, FakeResolver({"cdn.rates.example.com": ["10.0.0.7"]})))
    assert not c.ok and len(tr.requests) == 1 and "refused" in c.error
    # too many
    tr = FakeTransport(lambda r: redirect("https://api.rates.example.com/loop"))
    c = await call_http(t, ARGS, make_services(tr))
    assert not c.ok and "too many" in c.error and len(tr.requests) == 4


async def test_caps_time_size_status_json_and_calls():
    svc = lambda reply, **kw: make_services(FakeTransport(reply), **kw)  # noqa: E731
    assert "larger than" in (await call_http(tool(), ARGS, svc(HttpResponse(200, {}, b"x" * 10, truncated=True)))).error
    assert "did not answer within 10 seconds" in (await call_http(tool(), ARGS, svc(timeout()))).error
    assert "status 503" in (await call_http(tool(), ARGS, svc(json_response({"error": "down"}, 503)))).error
    assert "did not answer with JSON" in (await call_http(tool(), ARGS, svc(HttpResponse(200, {}, b"<html>")))).error
    # connection-level failures: only the class of the error is said (a library message can contain the address with the secret in it)
    c = await call_http(tool(), ARGS, svc(ConnectionError(f"failed https://x/?key={CANARY}")))
    assert not c.ok and CANARY not in c.error and "ConnectionError" in c.error
    # the call count cap per tool, per run
    s = make_services(FakeTransport())
    t = tool(max_calls=2)
    assert [(await call_http(t, ARGS, s)).ok for _ in range(3)] == [True, True, False]
    assert "limit is reached" in (await call_http(t, ARGS, s)).error
    # and the total over all web-service tools of a run
    s = make_services(FakeTransport(), policy=HttpPolicy(total_calls=2))
    assert [(await call_http(tool(name=f"t{i}"), ARGS, s)).ok for i in range(3)] == [True, True, False]


async def test_result_mapping_and_types():
    t = tool(result=[{"name": "rate", "type": "number", "path": "rates.value"}, {"name": "code", "type": "string", "path": "items.0.code"},
                     {"name": "n", "type": "integer", "path": "count", "required": False}])
    ok = await call_http(t, ARGS, make_services(FakeTransport(json_response({"rates": {"value": "0.92"}, "items": [{"code": 7}]}))))
    assert ok.ok and ok.result == {"rate": 0.92, "code": "7"}  # numeric text is a number; a number is text where text is asked
    missing = await call_http(t, ARGS, make_services(FakeTransport(json_response({"rates": {}}))))
    assert not missing.ok and "no 'rates.value'" in missing.error
    assert "whole number" in (await call_http(t, ARGS, make_services(FakeTransport(json_response({"rates": {"value": 1}, "items": [{"code": "a"}], "count": 2.5}))))).error
    assert "should be a number" in (await call_http(t, ARGS, make_services(FakeTransport(json_response({"rates": {"value": "abc"}, "items": [{"code": "a"}]}))))).error
    assert "should be a number" in (await call_http(t, ARGS, make_services(FakeTransport(json_response({"rates": {"value": True}, "items": [{"code": "a"}]}))))).error


async def test_the_secret_is_redacted_everywhere_even_when_the_service_echoes_it():
    echo = json_response({"rates": {"value": 1}, "echo": f"Bearer {CANARY}"})
    t = tool(result=[{"name": "rate", "type": "number", "path": "rates.value"}, {"name": "echo", "type": "string", "path": "echo"}])
    c = await call_http(t, ARGS, make_services(FakeTransport(echo)))
    assert c.ok and CANARY not in json.dumps(c.result) and "[hidden]" in c.result["echo"]
    # an error body that repeats the secret, plain or url-encoded
    odd = "ab/cd+ef=gh"  # a secret that needs URL-encoding
    for body in (odd, "ab%2Fcd%2Bef%3Dgh"):
        e = await call_http(tool(), ARGS, make_services(FakeTransport(HttpResponse(401, {}, f"bad key {body}".encode())), secrets=FakeSecrets({("Rates API", "apiKey"): odd})))
        assert not e.ok and "cd" not in e.error and "status 401" in e.error
    r = Redactor()
    r.add(CANARY)
    r.add("ab")  # too short to track
    assert r.text({"a": [f"x {CANARY} y"], "b": 3}) == {"a": ["x [hidden] y"], "b": 3} and r.text("ab") == "ab"


async def test_a_missing_secret_is_a_plain_error_without_values():
    c = await call_http(tool(), ARGS, make_services(FakeTransport(), secrets=FakeSecrets({})))
    assert not c.ok and "cannot be used" in c.error and "Rates API" in c.error
    s = make_services(FakeTransport())
    s.secrets = None
    assert not (await call_http(tool(), ARGS, s)).ok
    s2 = make_services(FakeTransport())
    s2.transport = None
    assert "not available" in (await call_http(tool(), ARGS, s2)).error


# ------------------------------------------------------------------------------------------------------------ netguard unit
def test_blocked_reason_public_vs_private():
    for ok in ("93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"):
        assert blocked_reason(ipaddress.ip_address(ok)) is None, ok
    for bad in ("127.0.0.1", "169.254.169.254", "10.0.0.1", "::1", "fe80::1", "::ffff:10.0.0.1"):
        assert blocked_reason(ipaddress.ip_address(bad)), bad
    assert parse_deny("a.example.org, *.b.example.org,203.0.113.0/24,junk/99") == (("a.example.org", "*.b.example.org", "junk/99"), (ipaddress.ip_network("203.0.113.0/24"),))


async def test_check_destination_refuses_address_literals():
    for lit in ("127.0.0.1", "[::1]", "8.8.8.8"):
        with pytest.raises(NetworkRefused):
            await check_destination(lit, 443, FakeResolver())


def test_unprotect_reads_the_api_format_and_plain_text():
    import base64
    import os

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key, old = os.urandom(32), os.urandom(32)
    nonce = os.urandom(12)
    ct = AESGCM(old).encrypt(nonce, b"secret-value", None)  # ciphertext || tag
    stored = "enc:v1:" + base64.b64encode(nonce + ct[-16:] + ct[:-16]).decode()  # the API's layout: nonce | tag | ciphertext
    assert unprotect(stored, [key, old]) == "secret-value" and unprotect("plain", [key]) == "plain" and unprotect(None, []) is None
    from app.agent_builder.tools.services import SecretUnavailable

    with pytest.raises(SecretUnavailable):
        unprotect(stored, [key])
    with pytest.raises(SecretUnavailable):
        unprotect("enc:v1:@@@", [key])


# -------------------------------------------------------------------------------------------------- the real transport (httpx mock)
async def test_httpx_transport_pins_the_address_and_caps_the_body():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"], seen["host"], seen["sni"] = str(request.url), request.headers["host"], request.extensions.get("sni_hostname")
        return httpx.Response(200, content=b"x" * 5000, headers={"content-type": "application/json"})

    tr = HttpxTransport(httpx.MockTransport(handler))
    resp = await tr.send(HttpRequest("GET", "https", "api.rates.example.com", 443, "93.184.216.34", "/v1/x?a=1", {"Accept": "application/json"}, None, 5.0, 1000))
    assert seen["url"] == "https://93.184.216.34/v1/x?a=1" and seen["host"] == "api.rates.example.com" and seen["sni"] == "api.rates.example.com"
    assert resp.status == 200 and resp.truncated and len(resp.body) == 1000
    v6 = await tr.send(HttpRequest("GET", "https", "api.rates.example.com", 8443, "2606:4700::1", "/", {}, None, 5.0, 10_000))
    assert seen["url"] == "https://[2606:4700::1]:8443/" and seen["host"] == "api.rates.example.com:8443" and not v6.truncated


# ------------------------------------------------------------------------------------------------------- inside a run (scripted model)
async def test_a_run_calls_the_tool_hides_the_secret_and_reads_in_plain_language():
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(http_tools=[FX], required_tools=["exchange_rate"]))
    tr = FakeTransport()
    runner, fake = make_runner(repo, [submit(GOOD), tool_turn(("exchange_rate", ARGS)), submit(GOOD)], transport=tr, dns_resolver=FakeResolver(), secret_store=FakeSecrets())
    env = await runner.run_version(vid, {"ticket": {"subject": "x"}})
    assert env["status"] == "succeeded" and len(tr.requests) == 1 and tr.requests[0].headers["Authorization"] == f"Bearer {CANARY}"
    # the model saw the result, never the secret; the stored record never has it either
    assert any("0.92" in m["content"] for r in fake.requests for m in r.messages if m["role"] == "tool")
    assert CANARY not in json.dumps(fake.requests[-1].messages) and CANARY not in json.dumps(repo.steps) and CANARY not in json.dumps(env)
    steps = next(iter(repo.steps.values()))
    call = next(s for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == "exchange_rate")
    assert call["request"]["tool_kind"] == "http" and call["request"]["tool_label"] == "exchange-rate service"
    event = next(s for s in steps if (s["request"] or {}).get("event") == "http_tool")
    assert event["response"]["host"] == "api.rates.example.com" and event["response"]["status"] == 200 and "query" not in json.dumps(event)
    assert "Called the exchange-rate service" in [r["text"] for r in narrate(steps)]
    # the first submit was refused until the required tool had been called
    assert any(s["response"].get("gate") == "required_tools" for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == "submit_output")


async def test_a_failed_call_reads_plainly_and_the_run_continues():
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(http_tools=[FX]))
    runner, fake = make_runner(repo, [tool_turn(("exchange_rate", ARGS)), submit(GOOD)], transport=FakeTransport(json_response({}, 500)), dns_resolver=FakeResolver(),
                               secret_store=FakeSecrets())
    env = await runner.run_version(vid, {"ticket": {"subject": "x"}})
    assert env["status"] == "succeeded"
    steps = next(iter(repo.steps.values()))
    texts = [r["text"] for r in narrate(steps)]
    assert any(t.startswith("Called the exchange-rate service (did not work: exchange-rate service could not give an answer: the service answered with status 500") for t in texts)


async def test_undeclared_arguments_are_refused_before_any_call():
    reg = registry_for(["submit_output"], None, [tool()], None)
    svc = make_services(FakeTransport())
    ctx = ToolContext(repo=None, agent_id="a", definition=definition_from_dict(definition()), services=svc)
    res = await reg.execute("exchange_rate", json.dumps({**ARGS, "url": "https://169.254.169.254/"}), ctx)
    assert not res.ok and "invalid arguments" in res.error and svc.transport.requests == []
    res = await reg.execute("exchange_rate", json.dumps({"base": "USD"}), ctx)
    assert not res.ok and svc.transport.requests == []
    res = await reg.execute("exchange_rate", json.dumps(ARGS), ToolContext(repo=None, agent_id="a", definition=definition_from_dict(definition())))
    assert not res.ok and "not available" in res.error
