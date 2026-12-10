"""A summary reply with unescaped quotes inside a value still gives the summary, facts and confidence (no LLM)."""
import json

from app.agents.summary_agent import _unwrap_summary_result
from app.summary_skills.lock import escape_stray_quotes, loads_json_object, parse_summary_json_content

BROKEN = (
    '{ "confidence_score": 78.0, "document_type": "RFQ Package Email", "document_title": "RFQ for 12 Main St", '
    '"document_language": "English", "document_summary": "An email forwarding an RFQ package for 12 Main St.", '
    '"key_facts_extracted": [ "The email is from Sam Lee to Ana with the subject "12 Main St."", '
    '"The supplier requests a "quote" for the survey.", "The form lists 1 door operator." ] }'
)


def test_valid_json_is_unchanged():
    good = json.dumps({"a": 'say "hi"', "b": [1, "x"]})
    assert escape_stray_quotes(good) == good


def test_broken_reply_parses():
    data = loads_json_object(BROKEN)
    assert isinstance(data, dict)
    assert data["confidence_score"] == 78.0
    assert data["key_facts_extracted"][0].endswith('the subject "12 Main St."')
    assert len(data["key_facts_extracted"]) == 3


def test_parse_summary_json_content_splits_fields():
    payload = parse_summary_json_content(BROKEN, ocr_text="text")
    assert payload["confidence_score"] == 78.0
    assert payload["document_summary"].startswith("An email forwarding")
    assert len(payload["key_facts_extracted"]) == 3


def test_whole_json_stuffed_in_summary_is_unpacked():
    body = {"document_summary": BROKEN, "key_facts_extracted": [], "confidence_score": 0, "ocr_text": "text"}
    fixed = _unwrap_summary_result(body)
    assert fixed["confidence_score"] == 78.0
    assert fixed["document_summary"].startswith("An email forwarding")
    assert len(fixed["key_facts_extracted"]) == 3
