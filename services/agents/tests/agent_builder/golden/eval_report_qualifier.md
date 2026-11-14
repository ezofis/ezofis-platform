# Evaluation report: toy

|  |  |
|---|---|
| mode | candidate |
| agent / version | toy / 1 |
| case set | synthetic |
| split | dev |
| repeats | 2 |
| generated | 2026-01-01T00:00:00Z |

## Summary

### qualifier (4 runs over 3 cases)

| metric | value | n |
|---|---|---|
| critical pass rate | 75.0% | 4 |
| decision matches label | 75.0% | 4 |
| hard reversals (qualify vs disqualify) | 25.0% | 4 |
| needs review | 0.0% | 4 |
| runner failures | 0.0% | 4 |

## Cost and latency

|  |  |
|---|---|
| runs | 4 |
| tokens in / out / total | 4,000 / 400 / 4,400 |
| mean tokens per run | 1100 |
| latency ms (mean / p50 / p95) | 2000 / 2000 / 2001 |

## By tag

### qualifier

| tag | runs | critical | decision matches label | hard reversals (qualify vs disqualify) | needs review |
|---|---|---|---|---|---|
| disqualify | 1 | 100.0% | 100.0% | 0.0% | 0.0% |
| eml | 2 | 100.0% | 100.0% | 0.0% | 0.0% |
| pdf | 2 | 50.0% | 50.0% | 50.0% | 0.0% |
| qualify | 3 | 66.7% | 66.7% | 33.3% | 0.0% |

## Run-to-run variation (noise floor)

### qualifier

|  |  |
|---|---|
| cases with repeats | 1 |
| runs in those cases | 2 |
| cases with more than one decision | 0.0% |
| decision pairwise agreement | 100.0% |
| decision modal share | 100.0% |
| matched items pairwise F1 | 100.0% |

## Failure classes

| class | runs |
|---|---|
| hard_reversal | 1 |

## Failing cases (1)

### c (qualifier; tags: qualify, pdf)
- runs: 1, failed critical: 1, critical pass rate 0.0%, statuses {'succeeded': 1}
- decisions over runs: {'disqualify': 1}
- failure classes: hard_reversal x1
- run 0: decision: expected `qualify`, got `disqualify`

## All cases

| case | kind | runs | critical | statuses | failure classes |
|---|---|---|---|---|---|
| a | qualifier | 2 | 100.0% | {'succeeded': 2} | - |
| b | qualifier | 1 | 100.0% | {'succeeded': 1} | - |
| c | qualifier | 1 | 0.0% | {'succeeded': 1} | hard_reversal |
