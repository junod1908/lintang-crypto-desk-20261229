import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const source = process.env.MAKEFUN_BOT_DIR || "/bot";
const output = process.env.MAKEFUN_OUTPUT_DIR || "/output";
await mkdir(output, { recursive: true });
await copyFile(join(source, "PREDICTED.json"), join(output, "PREDICTED.json"));
