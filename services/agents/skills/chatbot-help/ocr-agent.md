---
title: OCR agent (read text and fields from documents)
keywords: ocr, scan, extract text, read document, extract fields, tables, scanned pdf, image, ramco ocr
---
The OCR agent reads text from scanned PDFs and images and turns it into structured data.

What it does:
- Extracts the text of the document.
- Extracts the fields you ask for (for example invoice number, date, total). When no fields are given, it picks the important ones itself.
- Extracts tables, such as invoice line items.
- Normalises dates where it can.

Where it is used: other agents rely on it. The AP agent, summaries, classification and document matching all start from the OCR text.

A Ramco variant turns invoice OCR text into the invoice format your Ramco integration expects.

Tip: clear, straight scans give the best results. Very faint or handwritten pages may miss fields.
