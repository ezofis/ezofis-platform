"""The receipt rules stay short enough for a 4k-context model, and still say what they must.

No real model is called: a fake LLM records the messages it was sent.
"""
import json

import pytest
from app.agent_skills.loader import get_skill
from app.ocr_skills.extract_fields import run as extract_fields_skill

RECEIPT_TEXT = (
    "THE BOTTOM LINE\n22 Front St W\nTORONTO ON\nTable 12  Server: Sam\n"
    "SUBTOTAL 30.87\nHST 4.01\nTOTAL 34.88\nTIP 5.00\nAuth code 123456\nCUSTOMER COPY\n"
)
RECEIPT_PARAMETERS = [
    "Merchant,SHORT_TEXT",
    "Bill No,SHORT_TEXT",
    "Date,DATE",
    "Total,NUMBER",
    "Tips,NUMBER",
    "HST,NUMBER",
    "Category,SHORT_TEXT",
    "Expense For,SHORT_TEXT",
    "Currency Type,SHORT_TEXT",
]
# About 4 characters per token: 10,000 characters is roughly 2,500 tokens (measured 2,433 with
# tiktoken cl100k when this was written). Before the rules were shortened it was about 17,000.
MAX_RECEIPT_REQUEST_CHARS = 10_000


class _RecordingLLM:
    def __init__(self):
        self.messages = None

    async def chat_completion(self, messages, **_kwargs):
        self.messages = messages
        return {
            "content": json.dumps({"ocrResult": []}),
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        }


async def _receipt_messages():
    llm = _RecordingLLM()
    await extract_fields_skill(
        llm=llm,
        instruction="Normalize DATE fields to YYYY-MM-DD.",
        ocr_text=RECEIPT_TEXT,
        parameters=RECEIPT_PARAMETERS,
        tableparameters=[],
        page_label="1",
    )
    return llm.messages


def _receipt_rules_text() -> str:
    return "\n".join(r.body for r in get_skill("ocr").rules if r.path.stem.startswith("receipt-"))


@pytest.mark.asyncio
async def test_receipt_request_fits_a_small_context():
    messages = await _receipt_messages()

    assert "Rule: Receipt" in messages[0]["content"]
    assert sum(len(m["content"]) for m in messages) < MAX_RECEIPT_REQUEST_CHARS


def test_receipt_rules_no_longer_repeat_the_receipt_only_sentence():
    # The code only sends receipt-* rules for receipts (rules.select_rules).
    assert "Apply this rule only when the document is a receipt" not in _receipt_rules_text()


@pytest.mark.parametrize(
    "line",
    [
        "Travel: 407, Gas, Mileage, Other Transportation, Parking, Presto, Uber",
        "Donation: Sponsorships",
        "Entertainment: Associate Events, Baseball, Basketball, Golf, Hockey, Staff Events",
        "Membership: Club Membership, Legal memberships",
        "Marketing: Ad promotions, Client functions, Events, Legal Conferences, Potential Client",
        "Vehicle expenses: Auto Membership, Car Insurance, Car Maintenance, Car Wash, License, Rentals, Tickets",
        "Meals: Associate Meals, Client Meals, Partner Meals, Staff Meals",
        "Other: Equipment",
        "Partners Retreat: Accomodation, Airfare, Golf, Meals, Other, Transportation",
    ],
)
def test_allowed_category_list_is_unchanged(line):
    assert line in _receipt_rules_text()


@pytest.mark.parametrize(
    "phrase",
    [
        "Meals → Staff Meals",  # Expense For default
        "THE BOTTOM LINE",  # Merchant is the name, not the address
        "Global Payments",  # Merchant is never the processor
        '"30006"',  # Bill No is not the terminal number
        "Total = Total_Amount - Tips",
        "Total 100.00, Tips 15.00",  # card slip: Total is the AMOUNT line
        "Tips 8.65",  # garbled tip = TOTAL - AMOUNT
        "13 / 113",  # HST included in the total
        "Presto",  # no HST for Presto
        "always 20YY",
        "CAD",
    ],
)
def test_receipt_rules_keep_their_behaviour(phrase):
    assert phrase in _receipt_rules_text()
