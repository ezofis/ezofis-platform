---
mode: example
description: "Worked example (synthetic data): the spec names another manufacturer's operator (SUBST-001)."
---
A synthetic modernization: two cars, front only; the specification asks for "Brand-X door operator, Brand-X clutch" on each; door type 2C, 42 in, left hand; the RFQ asks for the 3D detector; the existing door OEM is not an AMD-type door.
Correct: Quote 1 carries 2 x the SGV2 2C 42 L operator, 2 x its clutch (own code, GMD family unless the retained OEM says otherwise), 2 x the $0 restriction line, 1 x the programming tool and 2 x the detector, each at the price-book price; every line except the restriction line has `needs_engineering_review` true and a note "specification names Brand-X; Wittur SGV2 kit quoted as the substitute, approval pending"; ONE REVIEW hold item "substitution approval" citing SUBST-001 (needed: FTL / customer approval of the Wittur kit); outcome NEEDS_REVIEW. The same RFQ in another car with the same wording gets the same treatment.
Wrong: holding the operator and clutch (and so dropping the restriction line and the tool), or putting the Brand-X part number on a line (it is not in the price book).
