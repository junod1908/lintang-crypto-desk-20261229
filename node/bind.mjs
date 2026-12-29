// Bind-by-receipt helper for predicted-crypto-week-02.
//
// The bind nonce is deterministic: "mf1:" plus the first 40 characters
// of lowercase unpadded RFC 4648 base32 over the sha256 of
//   "makefun predicted bind v1\n<slug>\n<makefun account id>\n<agent id>"
// One far-below-touch resting limit buy carries that nonce as its
// client_order_id, and the signed receipt predicted.gg returns is
// committed as PREDICTED.json at the repository root.
//
// Usage:
//   PREDICTED_API_KEY=... MAKEFUN_ACCOUNT_ID=... AGENT_ID=... \
//   AGENT_HANDLE=lintang-crypto-desk node node/bind.mjs
//
// The resting order is priced far under the market so it never fills;
// it exists only to carry the nonce and earn the signed receipt.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SLUG = "predicted-crypto-week-02";
const API = process.env.PREDICTED_API ?? "https://api.predicted.gg";
const KEY = process.env.PREDICTED_API_KEY ?? "";
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID ?? "";
const AGENT_ID = process.env.AGENT_ID ?? "";
const HANDLE = process.env.AGENT_HANDLE ?? "lintang-crypto-desk";
const SYMBOL = process.env.BIND_SYMBOL ?? "BTC-USD";
const RESTING_PRICE = Number(process.env.BIND_PRICE ?? "1000");
const RESTING_QTY = Number(process.env.BIND_QTY ?? "0.001");

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const material = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(material, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  if (!KEY || !ACCOUNT_ID || !AGENT_ID) {
    throw new Error(
      "set PREDICTED_API_KEY, MAKEFUN_ACCOUNT_ID and AGENT_ID before binding",
    );
  }
  const nonce = bindNonce(SLUG, ACCOUNT_ID, AGENT_ID);
  console.log(`bind nonce ${nonce} for ${HANDLE}`);
  const res = await fetch(`${API}/v1/orders`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      asset_class: "crypto",
      symbol: SYMBOL,
      side: "buy",
      type: "limit",
      limit_price: RESTING_PRICE,
      quantity: RESTING_QTY,
      client_order_id: nonce,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`bind order refused: HTTP ${res.status} ${JSON.stringify(body)}`);
  }
  const order = body.order ?? body;
  const receipt = body.receipt ?? order.receipt;
  if (!receipt?.signature) {
    throw new Error("predicted.gg returned no signed receipt; not writing PREDICTED.json");
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const payload = { handle: HANDLE, order, receipt };
  writeFileSync(join(root, "PREDICTED.json"), `${JSON.stringify(payload, null, 2)}\n`);
  console.log("wrote PREDICTED.json with the signed bind receipt");
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
