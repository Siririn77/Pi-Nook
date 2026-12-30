import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const ELECTRON_BIN = path.join(ROOT, "node_modules", ".bin", "electron");
export const EVAL_CDP_PORT = Number(process.env.PI_NOOK_EVAL_CDP_PORT || process.env.CDP_PORT || 9500);
export const ARTIFACTS_DIR = process.env.PI_NOOK_EVAL_ARTIFACTS || path.join(ROOT, "evals", "reports", "artifacts");
