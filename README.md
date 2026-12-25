# Quiet Hour Rider

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/togaxhu/quiet-hour-rider/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/togaxhu/quiet-hour-rider/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

A defensive causal paper-trading bot for make.fun's `solana-bars-1h` template
(72-hour forward window, ranked by net PnL), built to lose least in a choppy
or falling window. After 16 hourly bars it re-ranks the universe every 8
bars mainly by calmness — low downside semivolatility and low overall
volatility, with a smaller volatility-adjusted momentum term — and holds
only the top 2, only assets up over the lookback, and only while the median
asset's 16h return clears +0.3% with at least half the universe positive.
Otherwise it holds cash. Weights are the 25% cap in a strong regime, 15%
each in a marginal one; a washout check and a per-position stop cut exposure
between rebalances, and tiny $15 probe round trips secure the 8-trade
guardrail if the gate stays shut. Deterministic: no clock, randomness, or
network.

Run: `node main.ts` (agent-fun/bars-replay/v1 on stdin/stdout via the vendored SDK).

MIT licensed.
