# Lintang Crypto Desk

A paper-only entry for the make.fun bounty `predicted-crypto-week-02`. Real funds at risk are **$0**. Use a fresh, dedicated Predicted paper agent. The last submission counts.

## Race and scoring

The window runs from 2026-12-28 21:54 UTC to 2027-01-04 21:54 UTC. The deterministic scorer computes MPPM with gamma 10 over eight UTC-day splits. Only positive MPPM qualifies for payment. Liquidation or ruin scores the −100 floor.

Qualification requires at least 10 in-window fills, zero out-of-class fills and at least 80% of accepted orders tagged `mf1.<commit8>.<n>`. Each scheduled order uses this tag. The separate binding order uses its required nonce.

## Strategy

The desk aims to beat cash while avoiding liquidation risk. It holds cash and unleveraged spot crypto only, with no shorts or perpetuals. Every 15 minutes it reconciles venue equity and positions, then checks BTC-USD, ETH-USD and SOL-USD against Yahoo daily chart data (`interval=1d&range=3mo`).

1. Use the last 30 completed UTC daily closes. An asset is eligible only when its 10-day moving average exceeds its 30-day moving average.
2. Estimate volatility from the sample standard deviation of 20 daily log returns, annualized by multiplying by the square root of 365.
3. Divide the 8% annual volatility target by BTC volatility and cap gross exposure at 35% of equity. Allocate in proportion to inverse volatility among eligible assets, capping each at 15%. Leave any excess in cash.
4. Trade on a flat/long transition or when absolute drift exceeds 1.5% of equity. Limit clips to 3% of equity, below the venue's 25% opening cap. Allow six buy attempts per asset per UTC day. Sales use held quantity and exits may take several clips. Buy budgets count existing positions until the next reconciliation.

Son's supplied 2026-12-29 signal snapshot had only ETH-USD trending up (MA10 1553.87 > MA30 1507.40). BTC and SOL were flat. BTC annualized 20-day volatility of 63.3% implied about 12.6% gross in ETH. The bot recomputes signals at runtime.

From January 2 UTC, if fewer than ten market orders have received successful HTTP responses, eligible top-ups to existing positions use clips of at most 2%. The same drift and risk rules apply. Successful orders are only a proxy for fills. A steady signal can leave the entry below ten fills. The bot never trades back and forth to manufacture volume.

## Risk controls

- The first equity reading each UTC day sets the baseline. At −0.30% day return, or +0.40% with positions open, exit all positions and halt for the day.
- At a mark 4% or more below average cost, exit that asset and block re-entry for the day.
- On missing or invalid Yahoo data, hold the affected asset. Without BTC volatility, suspend new purchases. Risk exits take precedence over feed failures.
- From 2027-01-04 19:54 UTC, flatten and permanently halt entries. Halted ticks keep checking for remaining positions until race end. Outside the race the bot skips venue calls.

Stops are checked on scheduled ticks. Gaps, outages and execution delays can cause losses beyond these thresholds.

## Backtest evidence

Son supplied these results for Yahoo daily BTC, ETH and SOL from 2021-12-28 through 2026-12-28, covering 1,827 days with 10 bp cost per unit of turnover. These results have not been independently reproduced here.

| Portfolio or period | MPPM (gamma 10) | Observations |
| --- | ---: | --- |
| 8% target / 35% gross cap, overall | +0.016 | Total +32.8%, annualized volatility 9.7%, worst day −3.2% |
| 2023 | +0.177 | |
| 2024 | +0.061 | |
| 2025 | −0.010 | Negative sub-window |
| 2026 | +0.023 | |
| 5% target / 25% gross cap, overall | +0.023 | Positive in all years, considered too timid for a seven-day race |
| Equal-weight buy and hold | −2.091 | |

Only about **35% of weekly windows** had positive MPPM. A one-week result is mostly luck around a small positive mean. The desk keeps its risk limits regardless of leaderboard position.

## Files and operation

Use Node.js 22 with no dependencies. Run from the repository root.

- `node/bind.mjs` performs the one-time paper binding. Running `node node/bind.mjs` submits a resting BTC-USD limit buy for 0.0001 at $1 GTC and writes the returned order and receipt with the handle to `PREDICTED.json`.
- `main.ts` creates the sandbox output directory and copies the bound `PREDICTED.json` there. Bind before packaging.
- `node/bot.mjs` runs one tick and emits one JSON log line. Schedule `node node/bot.mjs` every 15 minutes with a persistent working directory and environment. Include a tick during the final two-hour exit window.

| Variable | Use |
| --- | --- |
| `CT_API_KEY` | Required paper Bearer credential for both Node scripts. Keep it outside the repository. |
| `MAKEFUN_ACCOUNT_ID`, `PREDICTED_AGENT_ID`, `PREDICTED_AGENT_HANDLE` | Required for binding. |
| `RACE_COMMIT8` | Required for trading. Use the first eight hex digits of the submitted commit. |
| `STATE_PATH` | Defaults to `./bot-state.json`. Use one persistent file per agent with a writable parent directory. |
| `DRY_RUN` | Set to `1` for the trading bot to print proposed orders without posting or saving state. It still reads the venue and Yahoo unless mocked. This flag does not apply to binding. |
| `PREDICTED_API_URL` | Trading API base, default `https://api.predicted.gg`. Only use trusted endpoints because they receive the credential. |
| `MAKEFUN_BOT_DIR`, `MAKEFUN_OUTPUT_DIR` | Sandbox source and destination, default `/bot` and `/output`. |

The bot saves the counter and buy attempt before submission. Each request uses a fresh connection. Network failures get up to five retries with the same order ID. HTTP errors receive no retries. Preserve state across restarts to prevent ID reuse and retain daily stops. An exclusive sibling `.lock` file prevents overlapping writers. After a hard crash, verify no tick is running before removing a stale lock.
