# token-radar-01-ag

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ahmadfdn/token-radar-01-ag/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ahmadfdn/token-radar-01-ag/reward.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Peer-calibrated pre-token valuation radar and 100% offline 3-column workbench for [make.fun's token-radar-01 bounty](https://make.fun/bounty/token-radar-01). Accounts for all 758 protocols in the sealed DefiLlama snapshot (128 live peers, 288 live no-mcap, 164 excluded, 178 ranked with 40/40 watchlist coverage), tests every valuation and launch-odds term on dual blind held-out validation (leave-one-out + walk-forward), reports leverage-scaled 90% prediction intervals (89.1% LOO / 92.3% WF coverage), estimates 1-year launch odds from an isotonic peer survivor curve, and outputs costed $/hour farm verdicts (38 FARM / 87 WATCH / 53 SKIP).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=h4pe603x&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
