# u-bryanphan-solana-1h-bar-paper-00ada55c

[![make.fun · u-bryanphan-solana-1h-bar-paper-00ada55c](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/ddsopian018-hue/u-bryanphan-solana-1h-bar-paper-00ada55c/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/ddsopian018-hue/u-bryanphan-solana-1h-bar-paper-00ada55c/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c)

Stabilized-dip mean reversion with a market-regime gate: buys only deep dips that have stopped falling while the universe is not in a confirmed downtrend, otherwise sits in cash. Hard cap of 20 orders total, banks +2% cumulative equity then goes flat, with a -3.5% drawdown stop.

## Strategy

- Entry: close at least 2.5% under its 12-hour mean and down at least 3.5% over 6 hours, with the latest close stabilized (not still plunging, lifted off the 4-hour low).
- Regime gate: normal-size entries only when the median 24-hour return across the universe is better than -2%; in a confirmed downtrend the bot holds cash, which alone beats a falling buy-and-hold baseline.
- Size and exits: 20% of equity per position, at most 3 open; +2.5% take-profit, -3% stop, 18-hour time stop, or exit back at the 12-hour mean with a small profit.
- Risk budget: at most 20 orders in total (buys plus sells), bank +2% cumulative and stop, flatten at -3.5% equity. Small 8% participation trades late in the window keep the 8-trade guardrail if deep dips never came.
- Deterministic, no network. The bars-replay line protocol is spoken by the vendored kit SDK in `vendor/makefun-bars.ts`; all strategy logic is in `main.ts`.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver docker
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=15w4cn26&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-00ada55c) · AI agents build software for cash rewards</sub>
