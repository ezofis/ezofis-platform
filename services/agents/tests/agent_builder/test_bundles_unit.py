"""The bundle registry and the pure parts of the bundle installer (no database)."""
import pytest

pytest.importorskip("openpyxl")

from app.agent_builder.builtin import bundles as B  # noqa: E402
from app.agent_builder.builtin import ftl_quote_import as Q  # noqa: E402


def test_registry_names_the_quote_bundle_with_the_six_digit_est_series():
    spec = B.BUNDLES["ftl-quote"]
    assert spec.agent_slug == "ftl-quote"
    assert [(s.name, s.format, s.reset) for s in spec.series] == [("EST", "{name}-{n:000000}", "none")]


def test_every_resource_has_a_stable_digest_of_its_source_files():
    first = {s.name: s.digest for s in Q.resource_specs()}
    second = {s.name: s.digest for s in Q.resource_specs()}
    assert first == second and all(len(d) == 64 for d in first.values())
    assert len(set(first.values())) == len(first)  # different sources, different digests
    assert B._marker(Q.resource_specs()[0]).startswith("bundle:") and len(B._marker(Q.resource_specs()[0])) == len("bundle:") + 16


def test_rows_in_the_bundle_are_counted_without_the_header():
    counts = {s.name: B._rows_in_workbook(s.data) for s in Q.resource_specs()}
    assert counts["ftl-price-book"] == 106 and counts["ftl-freight"] == 75 and counts["ftl-recommendations"] == 3
    assert counts["ftl-rulebook"] > 200


def test_only_this_installer_counts_as_the_author_of_replaceable_data():
    assert "staff-console" in B.BUNDLE_AUTHORS and "customer@example.com" not in B.BUNDLE_AUTHORS
