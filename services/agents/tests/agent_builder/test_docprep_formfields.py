"""PDF form fields in the prepared document: captions, columns, selected / not selected, unfilled, and the answers placed in the page
text so every consumer sees them (the blank template alone hides them). Synthetic forms only (docprep_support.survey_form_pdf)."""
import base64
import json

import pytest

pytest.importorskip("pymupdf")

from app.agent_builder.definition import load_definition_file  # noqa: E402
from app.agent_builder.docprep import formfields as ff  # noqa: E402
from app.agent_builder.docprep import textlayer as tl  # noqa: E402
from app.agent_builder.runner.prompt import document_text  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402


def prepared(pdf=None):
    files = [{"name": "survey.pdf", "content_b64": base64.b64encode(pdf or S.survey_form_pdf()).decode()}]
    return tl.prepare_files(files, cache=tl.PrepCache())["documents"]["file"]


def by_label(doc, label, **where):
    return [f for f in doc["form_fields"] if f["label"] == label and all(f.get(k) == v for k, v in where.items())]


def test_every_widget_is_listed_with_its_printed_caption_not_its_cryptic_name():
    d = prepared()
    assert d["status"] == "ok"
    assert all(f["label"] for f in d["form_fields"])
    assert not any(f["label"].startswith("TextField") or f["label"].startswith("Form[") for f in d["form_fields"])
    assert by_label(d, "1 Contact")[0]["value"] == "Pat Example"
    assert by_label(d, "1 Contact")[1]["value"] == "pat@example.com"


def test_grid_cells_carry_their_column_header_and_empty_cells_are_marked_unfilled():
    d = prepared()
    clutch = {f["group"]: f for f in by_label(d, "8 Clutch interface")}
    assert set(clutch) == {"Config #1", "Config #2", "Config #3"}
    assert (clutch["Config #1"]["state"], clutch["Config #1"]["value"]) == ("filled", "GAL/ECI")
    assert clutch["Config #2"]["state"] == "empty" and clutch["Config #2"]["value"] == ""  # the blank-looking choice value is not an answer
    assert (clutch["Config #3"]["state"], clutch["Config #3"]["value"]) == ("filled", "MAC")
    qty = {f["group"]: f["value"] for f in by_label(d, "5a Operator quantity") if f["state"] == "filled"}
    assert qty == {"Config #1": "1", "Config #3": "2"}


def test_checkbox_and_radio_states_are_explicit_selected_or_not_selected():
    d = prepared()
    mount = {f["option"]: f["state"] for f in by_label(d, "9 Operator mounting")}
    assert mount == {"Standard brackets": "not_selected", "Custom": "selected"}
    hand = {f["option"]: f["state"] for f in by_label(d, "10 Door hand")}
    assert hand == {"Left": "selected", "Right": "not_selected", "Center": "not_selected"}
    assert {f["type"] for f in by_label(d, "10 Door hand")} == {"radio"} and {f["type"] for f in by_label(d, "9 Operator mounting")} == {"checkbox"}


def test_a_read_only_box_is_a_caption_not_an_answer():
    d = prepared()
    assert not [f for f in d["form_fields"] if f["value"] == "11 Door protection"]
    assert by_label(d, "11 Door protection")[0]["value"] == "Vision 3D"


def test_the_answers_are_appended_to_the_page_text_the_agents_read():
    d = prepared()
    text = document_text(d)
    block = text.split("[Form fields on this page")[1]
    for line in ("- 8 Clutch interface [Config #1] = GAL/ECI", "- 8 Clutch interface [Config #3] = MAC", "- 9 Operator mounting: Custom (selected)",
                 "- 10 Door hand: Left (selected)", "- 11 Door protection = Vision 3D", "Not selected: 9 Operator mounting: Standard brackets; 10 Door hand: Right, Center",
                 "Not filled: 2 Company;"):
        assert line in block, line
    assert "Config #2]" in block.split("Not filled:")[1]
    assert "Form[0]" not in block and "TextField1" not in block  # no cryptic names reach the agent


def test_a_form_without_answers_still_lists_what_is_unfilled_and_a_plain_pdf_has_no_block():
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Blank order form. Please complete every field of this form before returning it.", fontsize=10)
    page.insert_text((72, 110), "Name", fontsize=10)
    w = pymupdf.Widget()
    w.field_name, w.field_type, w.rect = "f1", pymupdf.PDF_WIDGET_TYPE_TEXT, pymupdf.Rect(150, 98, 300, 114)
    page.add_widget(w)
    d = prepared(doc.tobytes())
    assert [(f["label"], f["state"]) for f in d["form_fields"]] == [("Name", "empty")]
    assert "Not filled: Name" in document_text(d)
    assert "[Form fields" not in document_text(prepared(S.text_pdf()))


def test_filled_and_total_counts_in_the_summary():
    d = prepared()
    s = tl.summarize({"documents": {"file": d}})[0]
    answered = [f for f in d["form_fields"] if ff.is_answered(f)]
    assert s["form_fields"] == len(answered) and s["form_fields_total"] == len(d["form_fields"]) > len(answered)


async def test_read_form_fields_tool_returns_answers_selected_boxes_and_the_unfilled_list():
    d = load_definition_file(S.__file__.replace("tests/agent_builder/docprep_support.py", "app/agent_builder/builtin/document-preparation.yaml"))
    files = [{"name": "survey.pdf", "content_b64": base64.b64encode(S.survey_form_pdf()).decode()}]
    ctx = ToolContext(repo=None, agent_id="a", definition=d, inputs={"files": files})
    out = json.loads(json.dumps((await registry_for(d.tools).execute("read_form_fields", json.dumps({"doc_id": "file"}), ctx)).content))
    answers = {(f["label"], f["group"], f["state"]): f["option"] or f["value"] for f in out["form_fields"]}
    assert answers[("8 Clutch interface", "Config #1", "filled")] == "GAL/ECI"
    assert answers[("9 Operator mounting", None, "selected")] == "Custom" and answers[("10 Door hand", None, "selected")] == "Left"
    assert {"page": 1, "label": "9 Operator mounting", "columns": []} in out["not_selected"]
    assert {"page": 1, "label": "8 Clutch interface", "columns": ["Config #2"]} in out["unfilled"]
    assert out["answered"] == len(out["form_fields"]) and out["total_fields"] > out["answered"]
    assert all("Form[0]" not in (f["label"] or "") for f in out["form_fields"])


def test_a_filled_form_is_a_readable_document():
    """The form block is part of the page text, so a form with answers is readable (status ok), not a document that needs OCR."""
    d = prepared()
    assert d["status"] == "ok" and d["text_chars"] > 200
