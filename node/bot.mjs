import http from "node:http";
import https from "node:https";
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const env = process.env;
const dry = env.DRY_RUN === "1";
const path = env.STATE_PATH || "./bot-state.json";
const api = (env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const symbols = ["BTC-USD", "ETH-USD", "SOL-USD"];
const start = Date.parse("2026-12-28T21:54Z");
const late = Date.parse("2027-01-02T00:00Z");
const deadline = Date.parse("2027-01-04T19:54Z");
const end = Date.parse("2027-01-04T21:54Z");
const now = Date.now();
const time = new Date(now).toISOString();
const day = time.slice(0, 10);
const actions = [];
const report = { time, equity: null, dayReturn: null, positions: {}, targets: {}, actions };
let state;

function save() {
  if (dry) return;
  writeFileSync(path + ".tmp", JSON.stringify(state) + "\n", { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

function load() {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!Number.isSafeInteger(data.counter) || data.counter < 0 ||
        !Number.isSafeInteger(data.sent) || data.sent < 0) throw Error("Invalid state");
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return { counter: 0, sent: 0 };
    throw error;
  }
}

function request(url, venue, order) {
  const headers = { "User-Agent": "Mozilla/5.0 LintangCryptoDesk/1.0" };
  if (venue) headers.Authorization = "Bearer " + env.CT_API_KEY;
  if (order) headers["Content-Type"] = "application/json";
  const transport = url.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      agent: false, method: order ? "POST" : "GET", headers,
      signal: AbortSignal.timeout(8000)
    }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(Object.assign(Error("HTTP " + res.statusCode), { terminal: true }));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve(body));
    });
    req.on("error", reject);
    req.end(order ? JSON.stringify(order) : undefined);
  });
}

async function query(url, venue = true, order) {
  for (let attempt = 0; ; attempt++) {
    if (order && (Date.now() > end || (order.side === "buy" && Date.now() >= deadline))) {
      throw Error("Order cutoff");
    }
    let body;
    try {
      body = await request(url, venue, order);
    } catch (error) {
      if (error.terminal) throw error;
      if (attempt === 5) throw Error("Network failure");
      await sleep(250 * 2 ** attempt);
      continue;
    }
    if (order) return;
    try { return JSON.parse(body); } catch { throw Error("Invalid JSON"); }
  }
}

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;

async function signal(symbol) {
  const data = await query("https://query1.finance.yahoo.com/v8/finance/chart/" +
    symbol + "?interval=1d&range=3mo", false);
  const chart = data.chart.result[0];
  const closes = chart.indicators.quote[0].close
    .filter(p => Number.isFinite(p) && p > 0);
  if (closes.length < 31) throw Error("Missing close");
  const prices = closes.slice(-30);
  const returns = closes.slice(-21).slice(1)
    .map((p, i) => Math.log(p / closes[closes.length - 21 + i]));
  const avg = mean(returns);
  const vol = Math.sqrt(365 * returns.reduce((s, r) => s + (r - avg) ** 2, 0) / 19);
  if (!(vol > 0 && Number.isFinite(vol))) throw Error("Invalid volatility");
  return { up: mean(prices.slice(-10)) > mean(prices), vol };
}

async function weights() {
  const signals = {};
  await Promise.all(symbols.map(async symbol => {
    try { signals[symbol] = await signal(symbol); }
    catch { actions.push("hold:feed:" + symbol); }
  }));
  const eligible = symbols.filter(s => signals[s]?.up && !state.stopped.includes(s));
  const sum = eligible.reduce((total, s) => total + 1 / signals[s].vol, 0);
  const btc = signals["BTC-USD"];
  const gross = btc ? Math.min(0.35, 0.08 / btc.vol) : null;
  for (const s of symbols) {
    report.targets[s] = state.stopped.includes(s) || signals[s]?.up === false ? 0 :
      !signals[s] || !btc ? null : Math.min(0.15, gross / signals[s].vol / sum);
  }
  return gross;
}

function positive(value) {
  const n = Number(value);
  if (!(n > 0 && Number.isFinite(n))) throw Error("Invalid account or position data");
  return n;
}

// Keep exact venue units for full exits and round partial sales down.
function units(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) throw Error("Invalid quantity");
  const fraction = match[2] || "";
  const scale = Math.max(12, fraction.length - Number(match[3] || 0));
  const count = BigInt(match[1] + fraction) * 10n ** BigInt(scale - fraction.length + Number(match[3] || 0));
  return { count, scale };
}

function decimal(count, scale) {
  const digits = count.toString().padStart(scale + 1, "0");
  return (digits.slice(0, -scale) + "." + digits.slice(-scale)).replace(/0+$/, "").replace(/\.$/, "");
}

async function send(symbol, side, size) {
  if (Date.now() > end || (side === "buy" && Date.now() >= deadline)) return false;
  if (!Number.isSafeInteger(++state.counter)) throw Error("Counter exhausted");
  const order = {
    client_order_id: "mf1." + env.RACE_COMMIT8 + "." + state.counter,
    asset_class: "crypto", symbol, side, type: "market", ...size, time_in_force: "gtc"
  };
  if (side === "buy") state.entries[symbol] = (state.entries[symbol] || 0) + 1;
  save();
  if (dry) {
    actions.push(order);
    return true;
  }
  try {
    await query(api + "/v1/orders", true, order);
  } catch (error) {
    actions.push([symbol, order.client_order_id, error.message]);
    process.exitCode = 1;
    return false;
  }
  state.sent++;
  save();
  actions.push([side, symbol, size.qty || size.notional, order.client_order_id]);
  return true;
}

async function sell(symbol, position, dollars, exit) {
  const { count, scale } = units(position.qty);
  const limit = Math.min(dollars, report.equity * 0.03);
  const cash = units(limit);
  const price = units(position.mark);
  const clip = limit >= position.value ? count :
    cash.count * 10n ** BigInt(scale + price.scale) / (price.count * 10n ** BigInt(cash.scale));
  let remaining = count;
  while (remaining > 0n && clip > 0n) {
    const amount = clip < remaining ? clip : remaining;
    if (!await send(symbol, "sell", { qty: decimal(amount, scale) })) break;
    remaining -= amount;
    if (!exit) break;
  }
}

async function tick() {
  state = load();
  const account = await query(api + "/v1/account");
  const positions = await query(api + "/v1/positions");
  const equity = report.equity = positive(account.equity);
  const held = {};
  let exposure = 0;
  for (const p of positions.items) {
    if (Number(p.qty) === 0) continue;
    if (p.asset_class !== "crypto" || !symbols.includes(p.symbol) || held[p.symbol]) {
      throw Error("Unexpected position on dedicated agent");
    }
    const mark = positive(p.mark_price);
    const value = positive(p.qty) * mark;
    held[p.symbol] = { qty: p.qty, mark, value, cost: positive(p.avg_cost) };
    report.positions[p.symbol] = p.qty;
    exposure += value;
  }
  if (state.day !== day) {
    Object.assign(state, { day, opening: equity, halted: false, entries: {}, stopped: [] });
  }
  const opening = positive(state.opening);
  report.dayReturn = Number((equity / opening - 1).toFixed(8));
  if (now >= deadline) state.finished = true;
  if (equity * 1000 <= opening * 997 || (exposure > 0 && equity * 1000 >= opening * 1004)) state.halted = true;
  for (const [s, p] of Object.entries(held)) {
    if (p.mark <= p.cost * 0.96 && !state.stopped.includes(s)) state.stopped.push(s);
  }
  save();
  const halt = state.finished || state.halted;
  if (halt) actions.push(state.finished ? "final halt" : "daily halt");
  for (const s of symbols) {
    if (halt || state.stopped.includes(s)) {
      report.targets[s] = 0;
      if (held[s]) await sell(s, held[s], held[s].value, true);
    }
  }
  if (halt) return;

  const gross = await weights();
  // Keep the pre-trade exposure in the budget until sales are reconciled.
  let budget = gross == null ? 0 : gross * equity - exposure;
  for (const s of symbols) {
    const target = report.targets[s];
    if (target == null || state.stopped.includes(s)) continue;
    const value = held[s]?.value || 0;
    const drift = target * equity - value;
    if (Math.abs(drift) <= equity * 0.015 && (target > 0) === (value > 0)) continue;
    if (drift < 0) {
      await sell(s, held[s], -drift, target === 0);
    } else if (drift > 0 && (state.entries[s] || 0) < 6) {
      const small = now >= late && state.sent < 10 && value > 0;
      const cents = Math.floor(Math.min(drift, budget, equity * (small ? 0.02 : 0.03)) * 100);
      if (cents < 1) continue;
      budget -= cents / 100;
      await send(s, "buy", { notional: (cents / 100).toFixed(2) });
    }
  }
}

let locked = false;
try {
  if (now < start || now > end) actions.push("outside race");
  else {
    if (!env.CT_API_KEY || !/^[a-f0-9]{8}$/i.test(env.RACE_COMMIT8 || "")) {
      throw Error("Require CT_API_KEY and eight hex digits in RACE_COMMIT8");
    }
    if (!dry) {
      writeFileSync(path + ".lock", String(process.pid), { flag: "wx" });
      locked = true;
    }
    await tick();
  }
} catch (error) {
  actions.push(error.code || error.message);
  process.exitCode = 1;
} finally {
  if (locked) unlinkSync(path + ".lock");
  console.log(JSON.stringify(report));
}
