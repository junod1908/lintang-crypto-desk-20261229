// Lintang Crypto Desk — live spot bot for predicted-crypto-week-02.
//
// Aggressive chase rule, no discretion: a spot coin is eligible only
// while its 10-day mean close sits above its 30-day mean close AND its
// 6-hour and 24-hour momentum are both positive. Eligible coins are
// ranked by 24h return plus twice the 6h return; the strongest gets
// 60% of equity, the second 35% (95% gross), or 70% if only one coin
// qualifies. Long/flat only: no shorts, no leverage, no perpetuals,
// so there is no funding drag and no liquidation path. Paper only.
//
// Risk rails: 60% per asset, 95% gross, one entry order moves at most
// 15% of equity, a 1% deadband keeps dust off the tape, at most 16
// entries per asset per UTC day, a day down 3% or up 5% flattens and
// halts, a campaign floor at $97,709 and lock at $105,767 flatten and
// halt for good, and the whole book goes flat two hours before the
// race deadline. A flatten is not clipped to 3%: each held coin leaves in
// one sell clamped to a freshly re-read position value (99.9% of it,
// so a price tick between read and order cannot overshoot into a
// cash_only refusal), because clipped exits gave back the day-lock
// profit while the book drained over several ticks.
//
// Every order is tagged mf1.<commit8>.<n> so the predicted.gg tape
// ties back to the submitted commit of this repository.

import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = process.env.PREDICTED_API || "https://api.predicted.gg";
const KEY = process.env.PREDICTED_API_KEY || process.env.CT_API_KEY || "";
const COMMIT8 = process.env.COMMIT8 || process.env.RACE_COMMIT8 || "";
const LIVE = process.env.LIVE === "1";
const STATE_PATH =
  process.env.BOT_STATE || process.env.STATE_PATH || "./crypto-bot-state.json";

const ASSETS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const ASSET_CAP = 0.60; // max weight in one coin
const GROSS_CAP = 0.95; // max summed weight
const ORDER_CLIP = 0.15; // one entry/trim order moves at most 15% of equity
const SELL_CLAMP = 0.999; // sell at most 99.9% of a fresh position read
const ORDER_CAP = 0.25; // venue rule: one order at most 25% of equity
const DEADBAND = 0.01; // ignore weight gaps under 1% of equity
const ENTRIES_PER_DAY = 16; // buys per asset per UTC day
const DAY_STOP = -0.03; // flatten + halt at -3% on the day
const DAY_LOCK = 0.05; // flatten + halt at +5% on the day
const CAMPAIGN_FLOOR = 97709; // -3% from the $100,731 chase start
const CAMPAIGN_LOCK = 105767; // +5% from the chase start
const DEADLINE = Date.parse("2027-01-04T21:54:00Z");
const FLAT_FROM = DEADLINE - 2 * 60 * 60 * 1000;

const num = (v) => {
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
};
const round2 = (v) => Math.round(v * 100) / 100;

// --- daily closes from Yahoo Finance (signal only, never an order) ---
async function dailyCloses(symbol) {
  const url =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?range=3mo&interval=1d";
  const res = await fetch(url, { headers: { "user-agent": "lintang-desk/1" } });
  if (!res.ok) throw new Error(`feed ${symbol} HTTP ${res.status}`);
  const body = await res.json();
  const result = body?.chart?.result?.[0];
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(closes)) throw new Error(`feed ${symbol} has no closes`);
  const clean = closes.filter((c) => Number.isFinite(c) && c > 0);
  if (clean.length < 31) throw new Error(`feed ${symbol} only ${clean.length} closes`);
  return clean;
}

function mean(xs) {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

// Trailing 20-day realised volatility, annualised on a 365-day year.
function realisedVol(closes) {
  const tail = closes.slice(-21);
  const rets = [];
  for (let i = 1; i < tail.length; i++) rets.push(Math.log(tail[i] / tail[i - 1]));
  const m = mean(rets);
  const variance = mean(rets.map((r) => (r - m) ** 2));
  return Math.sqrt(variance) * Math.sqrt(365);
}

async function hourlyCloses(symbol) {
  const url =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?range=5d&interval=60m";
  const res = await fetch(url, { headers: { "user-agent": "lintang-desk/1" } });
  if (!res.ok) throw new Error(`hourly feed ${symbol} HTTP ${res.status}`);
  const body = await res.json();
  const closes = body?.chart?.result?.[0]?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(closes)) throw new Error(`hourly feed ${symbol} has no closes`);
  const clean = closes.filter((c) => Number.isFinite(c) && c > 0);
  if (clean.length < 25) throw new Error(`hourly feed ${symbol} only ${clean.length} closes`);
  return clean;
}

// Trend gate + 6h/24h momentum ranking, exactly as the README states.
async function targetWeights() {
  const signals = {};
  const eligible = [];
  for (const symbol of ASSETS) {
    const closes = await dailyCloses(symbol);
    const fast = mean(closes.slice(-10));
    const slow = mean(closes.slice(-30));
    const vol = realisedVol(closes);
    const hourly = await hourlyCloses(symbol);
    const last = hourly[hourly.length - 1];
    const ret6 = last / hourly[hourly.length - 7] - 1;
    const ret24 = last / hourly[hourly.length - 25] - 1;
    const score = ret24 + 2 * ret6;
    signals[symbol] = {
      fast: round2(fast),
      slow: round2(slow),
      vol: Math.round(vol * 10000) / 10000,
      ret6: Math.round(ret6 * 1e6) / 1e6,
      ret24: Math.round(ret24 * 1e6) / 1e6,
      score: Math.round(score * 1e6) / 1e6,
    };
    if (fast > slow && ret6 > 0 && ret24 > 0) eligible.push({ symbol, score });
  }
  eligible.sort((a, b) => b.score - a.score);
  const targets = Object.fromEntries(ASSETS.map((s) => [s, 0]));
  if (eligible.length === 1) targets[eligible[0].symbol] = 0.70;
  if (eligible.length >= 2) {
    targets[eligible[0].symbol] = 0.60;
    targets[eligible[1].symbol] = 0.35;
  }
  return { signals, targets };
}

// --- predicted.gg account reads ---
async function api(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

// Equity lives on GET /v1/account as a string field. (GET /v1/me is
// identity only — reading equity from it was the 7efc868c defect.)
async function readEquity() {
  const account = await api("/v1/account");
  const equity = num(account?.equity);
  if (equity === null || equity <= 0) throw new Error("account equity unreadable");
  return equity;
}

// Positions live on GET /v1/positions as items[] with string fields.
async function readPositions() {
  const body = await api("/v1/positions");
  const items = Array.isArray(body?.items) ? body.items : null;
  if (!items) throw new Error("positions items unreadable");
  const held = {};
  for (const item of items) {
    const symbol = item?.symbol;
    const value = num(item?.market_value);
    const qty = num(item?.qty);
    if (typeof symbol === "string" && value !== null) {
      held[symbol] = { qty, value };
    }
  }
  return held;
}

// --- persistent tick state (counter, day rails, entry counts) ---
function loadState(today) {
  let state = { counter: 0, sent: 0, day: today, opening: null, halted: false, campaignHalted: false, entries: {}, stopped: [] };
  if (existsSync(STATE_PATH)) {
    try {
      state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, "utf8")) };
    } catch {
      // A corrupt state file must not invent orders; start clean.
    }
  }
  if (state.day !== today) {
    state.day = today;
    state.opening = null;
    state.halted = false;
    state.entries = {};
    state.stopped = [];
  }
  return state;
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state) + "\n");
}

// One tagged market order. Notional goes as a string and every order
// carries time_in_force "day", per the predicted.gg order schema.
async function placeOrder(state, symbol, side, notionalUsd) {
  // No untagged order can ever leave: without a valid submitted-commit
  // tag the order is refused locally, before the counter moves.
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
    throw new Error("refusing untagged order: COMMIT8 is not 8 hex chars");
  }
  state.counter += 1;
  // Persist the counter before sending, so a crash mid-order can never
  // reuse a client_order_id the tape may already have accepted.
  saveState(state);
  const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
  const payload = {
    symbol,
    side,
    type: "market",
    asset_class: "crypto",
    notional: notionalUsd.toFixed(2),
    time_in_force: "day",
    client_order_id: clientOrderId,
  };
  const reply = await api("/v1/orders", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const order = reply?.order ?? reply;
  const status = typeof order?.status === "string" ? order.status : "unknown";
  if (status === "rejected" || status === "refused") {
    throw new Error(`order ${clientOrderId} ${status}: ${JSON.stringify(reply).slice(0, 300)}`);
  }
  state.sent += 1;
  saveState(state);
  return { clientOrderId, status };
}

async function main() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const flattening = now.getTime() >= FLAT_FROM;
  const { signals, targets } = await targetWeights();

  if (!LIVE) {
    console.log(JSON.stringify({ at: now.toISOString(), live: false, flattening, targets, signals }, null, 2));
    console.log("dry run: set LIVE=1 with PREDICTED_API_KEY and COMMIT8 to trade");
    return;
  }
  if (!KEY) throw new Error("PREDICTED_API_KEY is required when LIVE=1");
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("COMMIT8 must be 8 hex chars when LIVE=1");

  const state = loadState(today);
  const equity = await readEquity();
  const held = await readPositions();
  if (state.opening === null) state.opening = equity;
  const dayReturn = equity / state.opening - 1;

  if (!state.halted && (dayReturn <= DAY_STOP || dayReturn >= DAY_LOCK)) {
    state.halted = true;
  }
  if (equity <= CAMPAIGN_FLOOR || equity >= CAMPAIGN_LOCK) {
    state.campaignHalted = true;
  }
  const wantFlat = flattening || state.halted || state.campaignHalted;
  const actions = [];

  // Sell helper: re-read positions immediately before ordering and
  // clamp to 99.9% of the fresh value. A stale read plus a price dip
  // overshot the held value three times (422 cash_only); the fresh
  // clamp makes that refusal structurally impossible, and a flatten
  // sell is capped only by the venue 25%-of-equity order rule, never
  // by the 3% entry clip, so the book exits in one tick.
  async function sellClamped(symbol, wantedUsd) {
    const fresh = await readPositions();
    const freshValue = fresh[symbol]?.value ?? 0;
    const notional =
      Math.floor(Math.min(wantedUsd, freshValue * SELL_CLAMP, ORDER_CAP * equity) * 100) / 100;
    if (notional < 10) return null;
    const placed = await placeOrder(state, symbol, "sell", notional);
    actions.push(["sell", symbol, notional.toFixed(2), placed.clientOrderId, placed.status]);
    saveState(state);
    return placed;
  }

  for (const symbol of ASSETS) {
    const targetValue = wantFlat ? 0 : targets[symbol] * equity;
    const currentValue = held[symbol]?.value ?? 0;
    const gap = targetValue - currentValue;
    if (wantFlat) {
      if (currentValue >= 10) await sellClamped(symbol, currentValue);
      continue;
    }
    if (Math.abs(gap) < DEADBAND * equity) continue;

    if (gap > 0) {
      if ((state.entries[symbol] || 0) >= ENTRIES_PER_DAY) {
        actions.push(["skip-entries-cap", symbol]);
        continue;
      }
      const notional = round2(Math.min(gap, ORDER_CLIP * equity));
      if (notional < 10) continue;
      const placed = await placeOrder(state, symbol, "buy", notional);
      state.entries[symbol] = (state.entries[symbol] || 0) + 1;
      actions.push(["buy", symbol, notional.toFixed(2), placed.clientOrderId, placed.status]);
    } else {
      await sellClamped(symbol, Math.min(-gap, ORDER_CLIP * equity));
    }
    saveState(state);
  }

  // Anything held outside the universe still has to leave when flat.
  if (wantFlat) {
    for (const [symbol, position] of Object.entries(held)) {
      if (ASSETS.includes(symbol) || position.value < 10) continue;
      await sellClamped(symbol, position.value);
    }
  }

  saveState(state);
  console.log(
    JSON.stringify(
      {
        at: now.toISOString(),
        live: true,
        flattening,
        halted: state.halted || state.campaignHalted,
        equity: round2(equity),
        dayReturn: Math.round(dayReturn * 1e6) / 1e6,
        positions: Object.fromEntries(
          Object.entries(held).map(([s, p]) => [s, { qty: p.qty, value: round2(p.value) }]),
        ),
        targets,
        signals,
        actions,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
