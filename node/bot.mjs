// Lintang Crypto Desk — live spot bot for predicted-crypto-week-02.
//
// Strategy (one rule, no discretion):
//   * Universe: BTC-USD, ETH-USD, SOL-USD spot on predicted.gg.
//   * Trend gate: an asset may be held only while its 10-day mean close
//     sits above its 30-day mean close. Below the gate the target is 0,
//     so the book is long/flat and never short, never leveraged.
//   * Sizing: each gated asset is sized to an 8% annualised volatility
//     budget using its trailing 20-day realised volatility, then clipped
//     to 15% of equity per asset and 35% gross across the book.
//   * Risk rails: a single order moves at most 3% of equity, a day
//     that loses 0.30% from its opening equity flattens and halts the
//     desk, a day up 0.40% locks the gain the same way, and the book
//     is taken flat two hours before the race deadline.
//   * Every order carries client_order_id mf1.<commit8>.<n> so the tape
//     is tied to the submitted commit.
//
// The bot is dry-run by default. Set PREDICTED_API_KEY, COMMIT8 and
// LIVE=1 to place real paper orders against https://api.predicted.gg.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const API = process.env.PREDICTED_API ?? "https://api.predicted.gg";
const KEY = process.env.PREDICTED_API_KEY ?? "";
const COMMIT8 = (process.env.COMMIT8 ?? "").slice(0, 8);
const LIVE = process.env.LIVE === "1";
const STATE_PATH = process.env.BOT_STATE ?? join(HERE, "..", "bot-state.json");
const DEADLINE_MS = Date.parse("2027-01-04T21:54:00Z");
const FLATTEN_LEAD_MS = 2 * 60 * 60 * 1000;

const UNIVERSE = ["BTC-USD", "ETH-USD", "SOL-USD"];
const FAST_DAYS = 10;
const SLOW_DAYS = 30;
const VOL_DAYS = 20;
const VOL_TARGET = 0.08;
const PER_ASSET_CAP = 0.15;
const GROSS_CAP = 0.35;
const ORDER_CLIP = 0.03;
const DEADBAND = 0.01;
const DAILY_HALT = -0.003;
const DAILY_LOCK = 0.004;
const MAX_ENTRIES_PER_ASSET = 6;
const MIN_ORDER_USD = 25;

function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdev(values) {
  const m = mean(values);
  const variance = mean(values.map((v) => (v - m) ** 2));
  return Math.sqrt(variance);
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

// Daily closes from Yahoo Finance's public chart endpoint. Only the
// close series is used; timestamps are ignored on purpose because the
// last bar is the still-forming current day and its close is the
// freshest price the trend gate can see.
async function dailyCloses(symbol) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}` +
    "?range=6mo&interval=1d";
  const res = await fetch(url, { headers: { "user-agent": "lintang-desk/1.0" } });
  if (!res.ok) throw new Error(`price feed ${symbol}: HTTP ${res.status}`);
  const body = await res.json();
  const quote = body?.chart?.result?.[0]?.indicators?.quote?.[0];
  const closes = (quote?.close ?? []).filter(
    (v) => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  if (closes.length < SLOW_DAYS + 1) {
    throw new Error(`price feed ${symbol}: only ${closes.length} closes`);
  }
  return closes;
}

// Target weight for one asset: trend gate first, volatility budget
// second, hard cap last. A flat gate always wins over sizing.
export function targetWeight(closes) {
  const fast = mean(closes.slice(-FAST_DAYS));
  const slow = mean(closes.slice(-SLOW_DAYS));
  if (fast <= slow) return { weight: 0, fast, slow, vol: null };
  const window = closes.slice(-(VOL_DAYS + 1));
  const returns = [];
  for (let i = 1; i < window.length; i += 1) {
    returns.push(Math.log(window[i] / window[i - 1]));
  }
  const vol = stdev(returns) * Math.sqrt(365);
  if (!Number.isFinite(vol) || vol <= 0) return { weight: 0, fast, slow, vol };
  // Per-asset budget, not split by universe size: the backtest that
  // chose the 8% target sized each gated coin on its own volatility
  // and let the 15% / 35% caps bound the book. Splitting by three
  // would shrink a lone gated coin to a third of its tested weight.
  const sized = VOL_TARGET / vol;
  return { weight: clamp(sized, 0, PER_ASSET_CAP), fast, slow, vol };
}

// Scale the whole book down proportionally when the summed targets
// would breach the gross cap; relative sizing between assets is kept.
export function applyGrossCap(targets) {
  const gross = Object.values(targets).reduce((sum, w) => sum + w, 0);
  if (gross <= GROSS_CAP || gross === 0) return targets;
  const scale = GROSS_CAP / gross;
  return Object.fromEntries(
    Object.entries(targets).map(([symbol, w]) => [symbol, w * scale]),
  );
}

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return body;
}

function loadState(today) {
  if (existsSync(STATE_PATH)) {
    const state = JSON.parse(readFileSync(STATE_PATH, "utf8"));
    if (state.day === today) return state;
    return { ...state, day: today, opening: null, halted: false, entries: {} };
  }
  return { counter: 0, sent: 0, day: today, opening: null, halted: false, entries: {} };
}

function saveState(state) {
  writeFileSync(STATE_PATH, `${JSON.stringify(state)}\n`);
}

async function main() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const state = loadState(today);

  const signals = {};
  for (const symbol of UNIVERSE) {
    signals[symbol] = targetWeight(await dailyCloses(symbol));
  }
  let targets = applyGrossCap(
    Object.fromEntries(UNIVERSE.map((s) => [s, signals[s].weight])),
  );

  const flattening = now.getTime() >= DEADLINE_MS - FLATTEN_LEAD_MS;
  if (flattening) {
    targets = Object.fromEntries(UNIVERSE.map((s) => [s, 0]));
  }

  console.log(
    JSON.stringify(
      {
        at: now.toISOString(),
        live: LIVE,
        flattening,
        halted: state.halted,
        targets,
        signals: Object.fromEntries(
          UNIVERSE.map((s) => [
            s,
            {
              fast: Number(signals[s].fast.toFixed(2)),
              slow: Number(signals[s].slow.toFixed(2)),
              vol: signals[s].vol === null ? null : Number(signals[s].vol.toFixed(4)),
            },
          ]),
        ),
      },
      null,
      2,
    ),
  );

  if (!LIVE) {
    console.log("dry run: set LIVE=1 with PREDICTED_API_KEY and COMMIT8 to trade");
    return;
  }
  if (!KEY) throw new Error("PREDICTED_API_KEY is required in live mode");
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
    throw new Error("COMMIT8 must be the first 8 hex chars of the submitted commit");
  }

  const account = await api("/v1/me");
  const equity = Number(account.equity ?? account.balance ?? 0);
  if (!(equity > 0)) throw new Error("account equity unreadable");
  if (state.opening === null) state.opening = equity;

  const dayReturn = equity / state.opening - 1;
  if (dayReturn <= DAILY_HALT || dayReturn >= DAILY_LOCK) state.halted = true;
  if (state.halted) {
    targets = Object.fromEntries(UNIVERSE.map((s) => [s, 0]));
    console.log(
      `daily rail hit: day return ${(dayReturn * 100).toFixed(2)}%, flattening`,
    );
  }

  const positions = account.positions ?? [];
  const held = {};
  for (const position of positions) {
    const symbol = position.symbol ?? position.instrument;
    const value = Number(position.market_value ?? position.value ?? 0);
    if (UNIVERSE.includes(symbol)) held[symbol] = value / equity;
  }

  for (const symbol of UNIVERSE) {
    const current = held[symbol] ?? 0;
    const delta = targets[symbol] - current;
    if (Math.abs(delta) < DEADBAND && !flattening && !state.halted) continue;
    const entries = state.entries[symbol] ?? 0;
    if (delta > 0 && entries >= MAX_ENTRIES_PER_ASSET) continue;
    const move = clamp(delta, -ORDER_CLIP, ORDER_CLIP);
    const notional = Math.abs(move) * equity;
    if (notional < MIN_ORDER_USD) continue;
    state.counter += 1;
    const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
    const order = {
      asset_class: "crypto",
      symbol,
      side: move > 0 ? "buy" : "sell",
      type: "market",
      notional_usd: Number(notional.toFixed(2)),
      client_order_id: clientOrderId,
    };
    const receipt = await api("/v1/orders", {
      method: "POST",
      body: JSON.stringify(order),
    });
    state.sent += 1;
    if (move > 0) state.entries[symbol] = entries + 1;
    console.log(`sent ${clientOrderId} ${order.side} ${symbol} $${order.notional_usd}`, receipt);
    saveState(state);
  }
  saveState(state);
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
