# Comparison: new vs old

## qualifier

Runs: old 4, new 4.

| metric | old | new | delta |
|---|---|---|---|
| critical pass rate | 25.0% | 75.0% | +50.0 pts better |
| decision matches label | 25.0% | 75.0% | +50.0 pts better |
| hard reversals (qualify vs disqualify) | 50.0% | 25.0% | -25.0 pts better |
| needs review | 25.0% | 0.0% | -25.0 pts better |
| runner failures | 0.0% | 0.0% | +0.0 pts |

### By tag (critical pass rate)

| tag | old | new | delta |
|---|---|---|---|
| disqualify | 0.0% (1) | 100.0% (1) | +100.0 pts |
| eml | 50.0% (2) | 100.0% (2) | +50.0 pts |
| pdf | 0.0% (2) | 50.0% (2) | +50.0 pts |
| qualify | 33.3% (3) | 66.7% (3) | +33.3 pts |

Cases: 2 improved, 0 regressed, 1 unchanged.

Improved: a (50.0% -> 100.0%), b (0.0% -> 100.0%)

## Failure classes

| class | old | new |
|---|---|---|
| hard_reversal | 2 | 1 |
| review_outcome | 1 | 0 |

## Cost

|  | old | new | ratio |
|---|---|---|---|
| mean tokens per run | 1100 | 1100 | 1.0 |
| mean latency ms | 2000 | 2000 | 1.0 |
