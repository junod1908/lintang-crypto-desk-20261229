import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

function base32(bytes) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, buffer = 0, result = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(buffer << (5 - bits)) & 31];
  return result;
}

const key = required("CT_API_KEY");
const account = required("MAKEFUN_ACCOUNT_ID");
const agent = required("PREDICTED_AGENT_ID");
const handle = required("PREDICTED_AGENT_HANDLE");
const message = ["makefun predicted bind v1", "predicted-crypto-week-02", account, agent].join("\n");
const nonce = "mf1:" + base32(createHash("sha256").update(message).digest()).slice(0, 40);

const response = await fetch("https://api.predicted.gg/v1/orders", {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
  headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
  body: JSON.stringify({
    client_order_id: nonce, asset_class: "crypto", symbol: "BTC-USD",
    side: "buy", type: "limit", qty: "0.0001", limit_price: "1", time_in_force: "gtc"
  })
});
if (!response.ok) throw new Error("Binding failed with HTTP " + response.status);
const { order, receipt } = await response.json();
if (order == null || receipt == null) throw new Error("Missing binding order or receipt");
await writeFile(new URL("../PREDICTED.json", import.meta.url),
  JSON.stringify({ handle, order, receipt }, null, 2) + "\n");
