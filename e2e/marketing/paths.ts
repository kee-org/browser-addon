import { resolve } from "path";
import { fileURLToPath } from "url";

// Repository root (this file lives in e2e/marketing/).
export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// Gitignored output of the marketing capture. Raw captures of the add-on go to raw/addon/ and are
// composed into store images by kee-marketing (see kee-marketing/MARKETING_SCREENSHOTS_PLAN_ADDON.md, section D).
export const MARKETING_OUT_DIR = resolve(REPO_ROOT, "marketing-out");
export const RAW_ADDON_DIR = resolve(MARKETING_OUT_DIR, "raw", "addon");

// The shared demo vault (one source for both products). Read at run time, never copied.
export const DEMO_DATA_PATH = process.env.KEE_MARKETING_DEMO
    ? resolve(process.env.KEE_MARKETING_DEMO)
    : resolve(REPO_ROOT, "..", "kee-marketing", "demo_data.json");

// Gitignored scratch space for the marketing run's TLS material and profiles.
export const MARKETING_STAGE_DIR = resolve(REPO_ROOT, ".testing-web-ext-marketing");
export const MARKETING_CERT_DIR = resolve(MARKETING_STAGE_DIR, "certs");
