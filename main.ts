// Lintang Crypto Desk sandbox entrypoint.
// The make.fun sandbox runs this file twice with no network. Its only
// scored job is to hand the bind receipt to the grader byte for byte:
// copy PREDICTED.json from the mounted repository to /output.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const candidates = ["/bot/PREDICTED.json", join(here, "PREDICTED.json")];
const source = candidates.find((path) => existsSync(path));
if (!source) {
  throw new Error("PREDICTED.json not found next to main.ts or at /bot");
}
const outDir = existsSync("/output") ? "/output" : join(here, "output");
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`copied bind receipt from ${source} to ${outDir}/PREDICTED.json`);
