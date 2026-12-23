/*
 * Screenshots pages of the running web app in a real browser and reports errors.
 *   PLAYWRIGHT_FROM=/some/project/package.json node scripts/shot.mjs <out.png> <path> [width] [height] [full|no]
 * Playwright is not a dependency. PLAYWRIGHT_FROM names any project that has it.
 */
import { createRequire } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium } = require("@playwright/test");
const [, , out, path = "/", width = "1440", height = "900", full = "no"] = process.argv;
const base = process.env.BASE ?? "http://localhost:3410";
const phone = +width < 600;
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
const page = await browser.newPage({ viewport: { width: +width, height: +height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
await page.goto(base + path, { waitUntil: "load", timeout: 60_000 });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out, fullPage: full === "full" });
const size = await page.evaluate(() => ({ height: document.documentElement.scrollHeight, sideways: document.documentElement.scrollWidth - innerWidth, font: document.fonts.check('16px "Inter"') }));
console.log(JSON.stringify({ path, ...size, errors }));
await browser.close();
