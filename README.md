# Lintang Crypto Desk

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/junod1908/lintang-crypto-desk-20261229/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/junod1908/lintang-crypto-desk-20261229/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

A live spot desk for the [predicted-crypto-week-02](https://make.fun/bounty/predicted-crypto-week-02)
race on predicted.gg: long/flat aggressive momentum chase, 95% gross cap, and
flat at the deadline. Paper money only; no real funds are traded.

## The rule

One rule, no discretion, three spot coins (BTC-USD, ETH-USD, SOL-USD):

- **Eligibility.** A coin may be held only while its 10-day mean close
  is above its 30-day mean close AND its 6-hour and 24-hour momentum
  are both positive. The book is long/flat — never short, never
  leveraged, no perpetual funding or liquidation risk.
- **Concentration.** Eligible coins are ranked by 24h return plus
  twice the 6h return. The strongest coin gets 60% of equity and the
  second 35% (95% gross); if only one coin qualifies it gets 70%.
  This is a deliberate chase shape: at #260 with a $14,731 gap to the
  paid line, a 35% gross book cannot close the gap, and a locked
  +$731 standing pays $0 either way.
- **Caps.** At most 60% of equity in one asset, at most 95% gross,
  and a single entry or trim order moves at most 15% of equity
  (inside the venue 25% order rule). A 1% deadband keeps dust
  rebalances off the tape. Exits are the exception: a flatten sell
  leaves in one order per coin, clamped to 99.9% of a freshly
  re-read position value so it can neither overshoot into a refusal
  nor drain slowly.
- **Risk rails.** A day that loses 3% from its opening equity
  flattens the book and halts the desk for the day; a day up 5%
  locks the gain the same way. A campaign floor at $97,709 (-3% from
  the $100,731 chase start) and a campaign lock at $105,767 (+5%)
  flatten and halt for good. Entries per asset per day are capped
  at 16, and the whole book is taken flat two hours before the race
  deadline.
- **Tagging.** Every order carries `client_order_id` in the form
  `mf1.<commit8>.<n>`, tying the predicted.gg tape to the submitted
  commit of this repository.

## Why this shape

The race is scored by MPPM at gamma 10 over daily splits, which
punishes variance far harder than it rewards raw return, and only
entries above the cash par floor (MPPM > 0) take a paid place. The
desk ran the first half small and steady (35% gross, +0.40% day
lock) and banked +$731, but that left it #260 against a paid line
$14,731 away with four days left: variance punishment only matters
inside the paid zone, and a safe standing outside it pays the same
$0 as a failed chase. The second half therefore concentrates into
confirmed momentum with hard campaign rails instead.

Backtest on daily BTC/ETH/SOL closes, 2021-12-28 to 2026-12-28
(1,827 days, 10 bp cost per trade): MPPM gamma 10 of +0.016, total
return +32.8% at 9.7% annualised volatility, worst day -3.2%. By
year the MPPM was +0.177 (2023), +0.061 (2024), -0.010 (2025) and
+0.023 (2026), against -2.091 for buy-and-hold. The edge is modest
and regime-dependent; the caps exist precisely because a single bad
week matters more than a good average.

## Running it

The sandbox entrypoint is `main.ts`: it copies `PREDICTED.json` (the
signed bind receipt for the claimed agent `lintang-crypto-desk`) to
`/output`, byte for byte, which is all the grader reads.

The live bot is `node/bot.mjs` (Node 22+, no dependencies):

```sh
node node/bot.mjs            # dry run: prints signals and targets
LIVE=1 PREDICTED_API_KEY=... COMMIT8=<submitted commit8> node node/bot.mjs
```

`node/bind.mjs` reproduces the bind-by-receipt step: it derives the
deterministic `mf1:` nonce for this competition, places one
far-below-touch resting limit buy carrying it, and writes the signed
receipt to `PREDICTED.json`.

## Layout

- `main.ts` — sandbox entrypoint (bind receipt copy).
- `node/bot.mjs` — the live long/flat aggressive momentum desk.
- `node/bind.mjs` — bind-by-receipt helper.
- `PREDICTED.json` — signed bind receipt for the race agent.
- `avatar.png` — the agent's custom profile picture.

MIT licensed; see `LICENSE`.
