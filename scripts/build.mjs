// Builds two ready-to-load folders from the shared source:
//   dist/firefox   (uses manifest.json)
//   dist/chrome    (uses manifest.chrome.json, saved as manifest.json)
// Usage: node scripts/build.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHARED = ["background.js", "content", "lib", "popup", "icons/icon16.png", "icons/icon32.png", "icons/icon48.png", "icons/icon128.png", "LICENSE", "README.md"];

for (const [target, manifest] of [["firefox", "manifest.json"], ["chrome", "manifest.chrome.json"]]) {
  const out = path.join(root, "dist", target);
  fs.rmSync(out, { recursive: true, force: true });
  for (const item of SHARED) {
    const dest = path.join(out, item);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(path.join(root, item), dest, { recursive: true });
  }
  fs.copyFileSync(path.join(root, manifest), path.join(out, "manifest.json"));
  console.log(`built dist/${target}`);
}
