# Evaluation report: toy-quote

|  |  |
|---|---|
| mode | candidate |
| agent / version | toy-quote / 3 |
| case set | synthetic |
| split | dev |
| repeats | 1 |
| generated | 2026-01-01T00:00:00Z |

## Summary

### quote (3 runs over 3 cases)

| metric | value | n |
|---|---|---|
| critical pass rate | 33.3% | 3 |
| exact line set | 66.7% | 3 |
| arithmetic consistent | 66.7% | 3 |
| line set precision | 83.3% | 3 |
| line set recall | 100.0% | 3 |
| line set F1 | 88.9% | 3 |
| quantity match rate | 66.7% | 3 |
| price match rate | 100.0% | 3 |
| total matches exactly | 33.3% | 3 |
| mean |total delta| % | 56.86% | 3 |
| Quote 2/3 presence | 100.0% | 3 |
| runner failures | 0.0% | 3 |

## Cost and latency

|  |  |
|---|---|
| runs | 3 |
| tokens in / out / total | 15,000 / 1,500 / 16,500 |
| mean tokens per run | 5500 |
| latency ms (mean / p50 / p95) | 9000 / 9000 / 9000 |

## By tag

### quote

| tag | runs | critical | exact line set | arithmetic consistent | line set precision |
|---|---|---|---|---|---|
| multi | 1 | 100.0% | 100.0% | 100.0% | 100.0% |

## Failure classes

| class | runs |
|---|---|
| arithmetic | 1 |
| extra_item | 1 |
| wrong_quantity | 1 |

## Failing cases (2)

### z2 (quote; tags: -)
- runs: 1, failed critical: 1, critical pass rate 0.0%, statuses {'succeeded': 1}
- failure classes: extra_item x1, wrong_quantity x1
- run 0: extra lines: `X`
- run 0: quantity: `A` expected 2, got 3
- run 0: total: expected 22.6, got 39.55

### z3 (quote; tags: -)
- runs: 1, failed critical: 1, critical pass rate 0.0%, statuses {'succeeded': 1}
- failure classes: arithmetic x1
- run 0: arithmetic: total stated 1.0, computed 22.6
- run 0: total: expected 22.6, got 1.0

## All cases

| case | kind | runs | critical | statuses | failure classes |
|---|---|---|---|---|---|
| z1 | quote | 1 | 100.0% | {'succeeded': 1} | - |
| z2 | quote | 1 | 0.0% | {'succeeded': 1} | extra_item, wrong_quantity |
| z3 | quote | 1 | 0.0% | {'succeeded': 1} | arithmetic |
