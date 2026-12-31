export type PromptAgentExampleId =
  'contract' | 'email_reply' | 'invoice' | 'purchase_order'

/**
 * Prompts to start from. The JSON in them is the answer format: its names are used as they are, without asking AI.
 * They are the prompt's own text, so they are not translated.
 */
export const PROMPT_AGENT_EXAMPLES: Record<
  PromptAgentExampleId,
  { needsEmail?: boolean; prompt: string }
> = {
  contract: {
    prompt: `Read the contract and summarise it for a manager who has not read it.

Rules:
- summary: 3 to 5 short sentences in simple words.
- parties: every company or person that signs the contract.
- auto_renewal: true only when the contract says it renews by itself.
- key_risks: penalties, long notice periods, unlimited liability and other terms to check.

Answer with JSON in this format:
{
  "title": "text",
  "parties": [{ "name": "text", "role": "text" }],
  "start_date": "YYYY-MM-DD",
  "end_date": "YYYY-MM-DD",
  "contract_value": 0,
  "currency": "text",
  "notice_period": "text",
  "auto_renewal": false,
  "key_risks": [{ "risk": "text" }],
  "summary": "text"
}`,
  },
  email_reply: {
    needsEmail: true,
    prompt: `Write a reply to the email.

Rules:
- Be polite, clear and short: 120 words at most.
- Answer in the language of the email.
- Use only facts from the email, the form fields and the document. If something is missing, ask for it.
- Do not promise a price, a date or a decision that is not given.
- End with "Kind regards" and no name.

Answer with the text of the reply only, without a subject line.`,
  },
  invoice: {
    prompt: `Read the invoice and find these fields.

Rules:
- Copy names and numbers exactly as they are written.
- Write amounts as numbers, without a currency sign or thousands separator.
- invoice_date is the date of the invoice, not the due date or the order date.
- line_items: one row for each item. Leave out subtotal, tax and total rows.

Answer with JSON in this format:
{
  "supplier_name": "text",
  "invoice_number": "text",
  "invoice_date": "YYYY-MM-DD",
  "due_date": "YYYY-MM-DD",
  "po_number": "text",
  "currency": "text",
  "subtotal": 0,
  "tax": 0,
  "total": 0,
  "line_items": [
    { "description": "text", "quantity": 0, "unit_price": 0, "amount": 0 }
  ]
}`,
  },
  purchase_order: {
    prompt: `Read the purchase order and find these fields.

Rules:
- Copy names and numbers exactly as they are written.
- Write amounts as numbers, without a currency sign or thousands separator.
- buyer_name is the company that orders, supplier_name the company that delivers.
- line_items: one row for each ordered item. Leave out subtotal, tax and total rows.

Answer with JSON in this format:
{
  "po_number": "text",
  "po_date": "YYYY-MM-DD",
  "buyer_name": "text",
  "supplier_name": "text",
  "delivery_date": "YYYY-MM-DD",
  "delivery_address": "text",
  "payment_terms": "text",
  "currency": "text",
  "total": 0,
  "line_items": [
    { "item_code": "text", "description": "text", "quantity": 0, "unit_price": 0, "amount": 0 }
  ]
}`,
  },
}
