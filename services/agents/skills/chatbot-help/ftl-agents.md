---
title: FTL RFQ qualifier and quote estimator
keywords: ftl, rfq, qualifier, qualify, quote, estimate, sales estimate, elevator parts, wittur, pricelist
---
These two agents are built for FTL Distribution's elevator-parts requests for quotation (RFQs).

RFQ qualifier:
- Decides whether an incoming RFQ is qualify, disqualify or needs review, within FTL's 24-business-hour target.
- Uses the Wittur pricelist as its only reference.
- Writes a short AI Insight line on the inbox ticket and prepares the internal notification.

Quote estimator:
- Runs on RFQs that are already qualified.
- Picks catalogue items, works out quantities from the specification, prices them against the pricelist, and builds the line-item sales estimate.
