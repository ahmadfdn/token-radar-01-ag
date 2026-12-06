# token-radar-01-ag

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ahmadfdn/token-radar-01-ag/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ahmadfdn/token-radar-01-ag/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Peer-calibrated pre-token valuation radar and 100% offline Obsidian Ledger 4-view workbench (Board, Protocol detail + live browser Huber/Ridge refit, Farm & compare + Compare-3 + allocator, and Live peers benchmark) for [make.fun's token-radar-01 bounty](https://make.fun/bounty/token-radar-01). Accounts for all 758 protocols in the sealed DefiLlama snapshot (88 clean DeFi peers, 40 non-DeFi peers, 288 live no-mcap, 164 excluded, 178 ranked with 40/40 watchlist coverage), fits a Huber IRLS (`delta=0.75`) + Ridge (`lambda=12`) size-curve model on dual held-out LOO (`x2.93` median miss, `x4.28` MAE vs starter `x5.41`) and walk-forward (`x2.57` median miss, `x4.07` MAE) validation, reports leverage-scaled 80%/90% prediction intervals (`88.6%` LOO / `88.1%` WF 90% coverage) plus 200-draw epistemic bootstrap rank ranges, estimates 1-year launch odds across all 758 protocols (`0.7614` LOO AUC / `0.7599` WF AUC, `0.198` LOO / `0.2005` WF Brier) from an isotonic survivor curve + 6-term logistic hazard, and outputs costed $/hr farm verdicts (`16 FARM / 67 WATCH / 17 WAIT / 78 SKIP`) with per-step cost/duration plans.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=h4pe603x&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
