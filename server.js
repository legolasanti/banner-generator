"use strict";

/* =========================================================================
 * ABC design — Express + Puppeteer backend
 *
 * Generates ad banners in 4 fixed sizes (ReadPeak 308×380, Desktop 580×500,
 * Mobile 320×400, Nyhetsgrid 190×190) from one uploaded photo + a few text
 * fields. Every generation renders and saves all four; the caller then picks
 * which combination to download (the original 3, the 190×190 alone, or all
 * 4 zipped together) without re-rendering. Keeps the last 30 packages in
 * history/ and stores editable settings in settings.json. No database —
 * flat files only.
 *
 * Two output kinds come off the same render:
 *   • "image" — PNG/JPEG, supersampled then resampled down and squeezed to a
 *     per-file byte budget (see lib/image.js).
 *   • "html"  — a Campaign Manager 360 HTML5 creative ZIP per format, with the
 *     headline kept as live text (see lib/html5.js).
 * ========================================================================= */

const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const { pathToFileURL } = require("url");

// Optional .env next to this file (OPENROUTER_API_KEY, GOOGLE_API_KEY, AUTH …).
// Never committed; see .env.example.
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(__dirname, ".env"));
  } catch (err) {
    if (err && err.code !== "ENOENT") console.warn("[env] kunne ikke lese .env: " + err.message);
  }
}

const express = require("express");
const multer = require("multer");
const archiver = require("archiver");
const puppeteer = require("puppeteer");

const imageTools = require("./lib/image");
const html5 = require("./lib/html5");
const safeFetch = require("./lib/safe-fetch");
const { createWallpaperService } = require("./lib/wallpaper");
const wallpaperDeliver = require("./lib/wallpaper/deliver");
const { createBulkImages } = require("./lib/bulk/images");
const { createBulkJobs } = require("./lib/bulk/jobs");
const bulkDeliver = require("./lib/bulk/deliver");
const bulkHistory = require("./lib/bulk/history");
// "Spar 50 % på hotell.png" → "spar-50-pa-hotell". Shared with the browser
// (public/bulk/names.js), so Bulk can show each row's final filename before
// the run.
const { sanitizeFilename } = require("./public/bulk/names.js");
const bulkLinks = require("./lib/bulk/links");
const { registerBulkRoutes } = require("./lib/bulk/routes");
const { createNative } = require("./lib/native");
const { createLive } = require("./lib/live");
const { createPuff } = require("./lib/puff");
const { createNtStor } = require("./lib/ntstor");
const { createAuth } = require("./lib/auth");
const { createVideoTools, PACKAGE_MAX_BYTES } = require("./lib/video");
// WARNING: the author credit is sealed. Removing or changing it (or this
// line) shuts the whole program down — see lib/credit.js.
const credit = require("./lib/credit");

// --------------------------------------------------------------------------
// Paths & constants
// --------------------------------------------------------------------------
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const ASSETS_DIR = path.join(PUBLIC_DIR, "assets");
const TEMPLATES_DIR = path.join(ROOT, "templates");
const UPLOADS_DIR = path.join(ROOT, "uploads");
const HISTORY_DIR = path.join(ROOT, "history");
// Kept OUTSIDE HISTORY_DIR so the static /history mount cannot serve the index.
const HISTORY_JSON = path.join(ROOT, "history.json");
const SETTINGS_JSON = path.join(ROOT, "settings.json");
const FONTS_DIR = path.join(ASSETS_DIR, "fonts");
const BANNER_CSS = path.join(ASSETS_DIR, "banner.css");
// Wallpaper editor uploads, stored content-addressed (<sha256>.<ext>) so the
// same image uploaded twice is one file, and a design can refer to it by id.
const WP_ASSET_DIR = path.join(UPLOADS_DIR, "wallpaper");
// Subset fonts fetched from Google Fonts, so a re-export works offline.
const WP_FONT_DIR = path.join(UPLOADS_DIR, "wallpaper-fonts");
const WP_MAX_ASSET_BYTES = 25 * 1024 * 1024;
// Banner video: the masters made from uploads (content-addressed, see
// lib/video.js) and, below it, where multer drops an upload while it is read.
const VIDEO_DIR = path.join(UPLOADS_DIR, "video");
const VIDEO_INCOMING_DIR = path.join(VIDEO_DIR, "incoming");
// Phones film at 50–100 MB a minute; only the first 30 seconds are used, but
// the whole file has to arrive before ffmpeg can say how long it is.
const MAX_VIDEO_UPLOAD_BYTES = 500 * 1024 * 1024;
// The ceiling for an HTML5 package with video: Google Ad Manager's 1 MB (see
// lib/video.js). Campaign Manager 360 takes far more, so it fits both.
const VIDEO_PACKAGE_MAX_BYTES = PACKAGE_MAX_BYTES;
// Room left for the ZIP's own headers when the video is sized to the budget.
const VIDEO_PACKAGE_MARGIN_BYTES = 6 * 1024;
// A master nobody has touched for this long is removed; history keeps the
// finished packages, so nothing that was delivered goes with it.
const VIDEO_KEEP_DAYS = 21;
// Bulk photos: a render master and a preview per photo, content-addressed.
const BULK_DIR = path.join(UPLOADS_DIR, "bulk");
// Native Premium: projects, settings, brand kits and the library (JSON), kept
// apart from uploads so a backup of data/ is a backup of all the work.
const DATA_DIR = path.join(ROOT, "data");
// Optional replacement for the Norsk Tipping mark in the 18+ badge. When none
// of these exist, banner.js draws its built-in inline SVG. Only types Campaign
// Manager 360 accepts inside a creative ZIP — a WEBP mark would be copied into
// every HTML5 package and get the whole creative rejected.
const AGE_ICON_EXTS = ["svg", "png", "jpg"];
const ageIconPath = (ext) => path.join(ASSETS_DIR, "age-icon." + ext);

const PORT = process.env.PORT || 4050;
const MAX_HISTORY = 30;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
// Headroom below the per-file budget for the HTML5 photo, so index.html and
// the two fonts (~25 KB) still fit inside the same limit as the image export.
const HTML_PHOTO_RESERVE_BYTES = 40 * 1024;

// What this tool can produce — three products, each with its own formats and
// download packages. Shared verbatim with the browser (public/assets/app.js
// loads the same file), so the format list can never drift between the two.
const formats = require("./public/assets/formats.js");
const fileTags = require("./public/assets/filetags.js");

// The abc shopping mark used by the Houseads header. Travels inside every
// house HTML5 package under this name, so the markup rewrite and the ZIP agree.
const ABC_LOGO = path.join(ASSETS_DIR, "abc-shopping.png");
const ABC_LOGO_ASSET = "abc-shopping.png";
// The video's name inside an HTML5 package.
const VIDEO_ASSET = "video.mp4";

/** Resolve the product id from a request, falling back to Norsk Tipping. */
function productId(value) {
  return formats.PRODUCTS[value] ? value : formats.DEFAULT_PRODUCT;
}

/** Specs of a product, optionally narrowed to one named download set. */
function specsForSet(product, set) {
  return formats.specsFor(productId(product), set);
}

/** The set id a request asked for, or the product's default. */
function setIdFor(product, value) {
  const cfg = formats.getProduct(productId(product));
  return cfg.sets.some((s) => s.id === value) ? value : cfg.defaultSet;
}

// Every distinct format label in the build. Labels are the size's identity —
// the ReadPeak 308×380 is the same placement whether it is sold to Norsk
// Tipping or to a florist, so both share one entry.
const KNOWN_FORMAT_LABELS = Array.from(
  new Set(formats.ORDER.flatMap((id) => formats.getProduct(id).specs.map((spec) => spec.label)))
);

/**
 * The byte ceiling for one format: its own limit when it has one, otherwise the
 * global default. 0 means no ceiling.
 *
 * @returns {number} bytes
 */
function budgetFor(settings, spec) {
  const limits = (settings.export && settings.export.formatLimits) || {};
  const kb = Object.prototype.hasOwnProperty.call(limits, spec.label)
    ? limits[spec.label]
    : settings.export.maxFileSizeKb;
  return kb > 0 ? kb * 1024 : 0;
}

// Formats whose headline can be auto-sized, i.e. that carry an autoFit rule.
const AUTOFIT_LABELS = formats.ORDER.flatMap((id) =>
  formats.getProduct(id).specs.filter((spec) => spec.autoFit).map((spec) => spec.label)
);

const DEFAULT_SETTINGS = {
  gamePresets: [
    { id: "vikinglotto", label: "Vikinglotto", vinnersjanse: "Vinnersjanse 1.premie 1:61 mill. per rekke" },
    { id: "eurojackpot", label: "Eurojackpot", vinnersjanse: "Vinnersjanse 1.premie 1:140 mill. per rekke" },
    { id: "lotto", label: "Lotto", vinnersjanse: "Vinnersjanse 1.premie 1:5,4 mill. per rekke" },
    { id: "sport", label: "Sport (ingen vinnersjanse)", vinnersjanse: "" },
  ],
  staticBadges: {
    annonseText: "Annonse",
    ageBadgeText: "18+ | Hjelpelinjen.no",
  },
  export: {
    jpegQuality: 92,
    includeTimestampInFilename: false,
    // Preferred download format. The byte budget below can still override it:
    // a banner that will not fit as PNG is written as JPEG rather than shipped
    // over the limit. "auto" simply says "whatever is smallest that fits".
    format: "png", // "png" | "jpeg" | "auto"
    // Per-file ceiling in KB. 200 is the ad-server limit these banners are
    // traded under; 0 turns the budget off entirely. This is the DEFAULT — a
    // format with its own limit in formatLimits below overrides it.
    maxFileSizeKb: 200,
    // Per-format ceilings, keyed by the format's label ("desktop-580x500",
    // "house-980x300", …). A 190×190 thumbnail and a 980×300 toppbanner are
    // not traded under the same weight limit, so one global number is a
    // fiction: it is either too tight for the big formats or meaningless for
    // the small ones. A missing key means "use maxFileSizeKb"; 0 means "no
    // limit for this format".
    formatLimits: {},
    // Render at ~2× and resample down with Lanczos-3 instead of rasterising
    // straight at final size. Costs a little time, removes the softness in the
    // photo. Requires sharp; ignored when it is unavailable.
    superSample: true,
  },
  // Text-size rules for auto-sized headlines (Bulk, and Houseads with "Auto"),
  // keyed by format label: { "house-320x400": { tiers: [[26, 1.2], …] } }.
  // Empty means every format uses the measured default in formats.js.
  autoFit: {},
};

// Landing pages for the HTML5 export. Kept deliberately strict: the value ends
// up inside a <script> in a file we hand to an ad server.
function normalizeClickUrl(raw) {
  const value = String(raw == null ? "" : raw).trim();
  if (!value) return { ok: false, error: "Mangler klikk-lenke (landingsside-URL)" };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "Klikk-lenken er ikke en gyldig URL" };
  }
  if (!/^https?:$/.test(url.protocol)) {
    return { ok: false, error: "Klikk-lenken må starte med http:// eller https://" };
  }
  return { ok: true, url: url.href };
}

// --------------------------------------------------------------------------
// Small utilities
// --------------------------------------------------------------------------
function ensureDirsSync() {
  for (const dir of [PUBLIC_DIR, ASSETS_DIR, TEMPLATES_DIR, UPLOADS_DIR, HISTORY_DIR, WP_ASSET_DIR, BULK_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}


function clampNumber(value, min, max, fallback) {
  let n = Number(value);
  if (!isFinite(n)) n = fallback;
  return Math.max(min, Math.min(max, n));
}

function fileStamp(date) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}`
  );
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

// The 18+ badge draws its Norsk Tipping mark as an inline SVG (see banner.js),
// so nothing has to exist on disk. This only finds a replacement someone
// uploaded under Innstillinger, which both previews and renders then use.
async function findAgeIcon() {
  for (const ext of AGE_ICON_EXTS) {
    const abs = ageIconPath(ext);
    if (await pathExists(abs)) return { abs, ext, rel: "assets/age-icon." + ext };
  }
  return null;
}

// Atomic JSON write: write a temp file in the same directory then rename over
// the target (rename is atomic on one filesystem). Prevents a crash mid-write
// from leaving a truncated, unreadable file.
async function writeJsonAtomic(target, data) {
  const tmp = target + "." + process.pid + "." + Date.now() + ".tmp";
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  try {
    await fsp.rename(tmp, target);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Single shared promise chain that serializes every read-modify-write of
// history.json, so concurrent generate/delete requests can never clobber each
// other's update (lost-update race).
let _historyLock = Promise.resolve();
function withHistoryLock(task) {
  const run = _historyLock.then(task, task);
  _historyLock = run.then(
    () => {},
    () => {}
  );
  return run;
}

// --------------------------------------------------------------------------
// Settings persistence
// --------------------------------------------------------------------------
function slugify(s) {
  return (
    sanitizeFilename(s).replace(/-/g, "") ||
    "preset" + Math.random().toString(36).slice(2, 7)
  );
}

function normalizeSettings(raw) {
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.gamePresets)) {
      const seen = new Set();
      out.gamePresets = raw.gamePresets
        .filter((g) => g && typeof g === "object")
        .map((g) => {
          let id = String(g.id || slugify(g.label || "")).trim() || slugify(g.label || "");
          while (seen.has(id)) id = id + "-" + Math.random().toString(36).slice(2, 5);
          seen.add(id);
          return {
            id,
            label: String(g.label || "").trim() || "Uten navn",
            vinnersjanse: String(g.vinnersjanse || ""),
          };
        });
      if (out.gamePresets.length === 0) {
        out.gamePresets = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.gamePresets));
      }
    }
    if (raw.staticBadges && typeof raw.staticBadges === "object") {
      out.staticBadges.annonseText =
        String(raw.staticBadges.annonseText || DEFAULT_SETTINGS.staticBadges.annonseText).slice(0, 40);
      out.staticBadges.ageBadgeText =
        String(raw.staticBadges.ageBadgeText || DEFAULT_SETTINGS.staticBadges.ageBadgeText).slice(0, 60);
    }
    if (raw.export && typeof raw.export === "object") {
      out.export.jpegQuality = Math.round(clampNumber(raw.export.jpegQuality, 70, 100, 92));
      out.export.includeTimestampInFilename = !!raw.export.includeTimestampInFilename;
      out.export.format = ["jpeg", "auto", "png"].includes(raw.export.format) ? raw.export.format : "png";
      // 0 = off; otherwise clamp to something an ad server would plausibly ask
      // for. Absent (older settings.json) falls back to the 200 KB default.
      out.export.maxFileSizeKb =
        raw.export.maxFileSizeKb === 0 || raw.export.maxFileSizeKb === "0"
          ? 0
          : Math.round(clampNumber(raw.export.maxFileSizeKb, 10, 5000, DEFAULT_SETTINGS.export.maxFileSizeKb));
      out.export.superSample =
        raw.export.superSample === undefined ? true : !!raw.export.superSample;
      // Only formats this build actually has, so a stale settings.json cannot
      // grow keys forever. Same 0 = off / 10–5000 rule as the global value;
      // anything else drops the key, which means "use the default".
      out.export.formatLimits = {};
      if (raw.export.formatLimits && typeof raw.export.formatLimits === "object") {
        for (const label of KNOWN_FORMAT_LABELS) {
          const value = raw.export.formatLimits[label];
          if (value === "" || value === null || value === undefined) continue;
          if (value === 0 || value === "0") {
            out.export.formatLimits[label] = 0;
            continue;
          }
          const kb = Number(value);
          if (isFinite(kb)) out.export.formatLimits[label] = Math.round(clampNumber(kb, 10, 5000, 200));
        }
      }
    }
  }
  if (raw && raw.autoFit && typeof raw.autoFit === "object") out.autoFit = normalizeAutoFit(raw.autoFit);
  return out;
}

/**
 * Only formats that have an auto-fit rule, only sane tiers: a character count
 * of 1–500 and a size between the floor and 200 %. A format whose override
 * ends up empty is dropped, which means "back to the measured default".
 */
function normalizeAutoFit(raw) {
  const out = {};
  for (const label of AUTOFIT_LABELS) {
    const rule = raw[label];
    if (!rule || typeof rule !== "object") continue;
    const min = clampNumber(rule.min, 0.5, 1, 0.7);
    const max = clampNumber(rule.max, 1, 2, 1.2);
    const seen = new Set();
    const tiers = (Array.isArray(rule.tiers) ? rule.tiers : [])
      .map((t) => [Math.round(Number(Array.isArray(t) ? t[0] : NaN)), Number(Array.isArray(t) ? t[1] : NaN)])
      .filter(([n, sc]) => isFinite(n) && n >= 1 && n <= 500 && isFinite(sc))
      .map(([n, sc]) => [n, Math.round(clampNumber(sc, min, max, 1) * 100) / 100])
      .sort((a, b) => a[0] - b[0])
      .filter(([n]) => (seen.has(n) ? false : (seen.add(n), true)))
      .slice(0, 12);
    if (tiers.length) out[label] = { min, max, tiers };
  }
  return out;
}

async function loadSettings() {
  try {
    const txt = await fsp.readFile(SETTINGS_JSON, "utf8");
    return normalizeSettings(JSON.parse(txt));
  } catch {
    const def = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    await saveSettings(def).catch(() => {});
    return def;
  }
}

async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  await writeJsonAtomic(SETTINGS_JSON, normalized);
  return normalized;
}

// --------------------------------------------------------------------------
// History persistence
// --------------------------------------------------------------------------
async function loadHistory() {
  try {
    const txt = await fsp.readFile(HISTORY_JSON, "utf8");
    const arr = JSON.parse(txt);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function writeHistory(arr) {
  await writeJsonAtomic(HISTORY_JSON, arr);
}

async function trimHistory(arr) {
  if (arr.length <= MAX_HISTORY) return arr;
  const keep = arr.slice(0, MAX_HISTORY);
  const drop = arr.slice(MAX_HISTORY);
  for (const entry of drop) {
    const dir = path.join(HISTORY_DIR, entry.id);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return keep;
}

// --------------------------------------------------------------------------
// Puppeteer: single shared browser + serialized generation queue
// --------------------------------------------------------------------------
const LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--hide-scrollbars",
  // NOTE: deliberately NOT using --font-render-hinting=none. Disabling hinting
  // makes text softer; keeping default hinting renders crisp, Canva-like text
  // even at 1× resolution.
  "--force-color-profile=srgb",
];

// Build an ordered list of launch strategies. The bundled Chromium that ships
// with a pinned Puppeteer can lag new OS releases (e.g. it fails to launch on
// very recent macOS), so we prefer an explicit binary / the installed Chrome
// first, and keep bundled Chromium as a fallback (ideal on Linux servers).
function launchCandidates() {
  const base = { headless: "new", args: LAUNCH_ARGS };
  const list = [];
  const envPath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (envPath) {
    list.push({ desc: "env PUPPETEER_EXECUTABLE_PATH", opts: { ...base, executablePath: envPath } });
    return list;
  }
  if (process.platform === "darwin") {
    const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (fs.existsSync(macChrome)) {
      list.push({ desc: "system Google Chrome (macOS)", opts: { ...base, executablePath: macChrome } });
    }
  }
  list.push({ desc: "bundled Chromium", opts: { ...base } });
  list.push({ desc: "installed Chrome (channel)", opts: { ...base, channel: "chrome" } });
  return list;
}

let _browser = null;
let _launching = null;

async function launchFirstWorking() {
  const candidates = launchCandidates();
  let lastErr;
  for (const c of candidates) {
    try {
      const b = await puppeteer.launch(c.opts);
      console.log("[puppeteer] launched via " + c.desc);
      return b;
    } catch (err) {
      lastErr = err;
      console.warn("[puppeteer] " + c.desc + " failed: " + (err.message || err).split("\n")[0]);
    }
  }
  throw lastErr || new Error("Ingen Chrome/Chromium kunne startes");
}

async function getBrowser() {
  if (_browser && _browser.isConnected()) return _browser;
  if (!_launching) {
    _launching = launchFirstWorking()
      .then((b) => {
        _browser = b;
        b.on("disconnected", () => {
          console.warn("[puppeteer] browser disconnected — will relaunch on next use");
          _browser = null;
        });
        console.log("[puppeteer] browser ready (pid " + (b.process() ? b.process().pid : "?") + ")");
        return b;
      })
      .finally(() => {
        _launching = null;
      });
  }
  return _launching;
}

/**
 * Render one banner format and return the finished file — plus, when the HTML5
 * export asked for it, the markup that produced it.
 *
 * Supersampling is the quality fix: Chrome rasterises a big source photo
 * straight into a small banner box with a cheap filter, and that is where the
 * softness came from. Rendering at roughly 2× and resampling down with
 * Lanczos-3 (lib/image.js) keeps the detail. Text is unaffected either way —
 * it is drawn from vectors at whatever resolution we render at.
 *
 * @returns {Promise<{image: {buffer:Buffer,ext:string,mime:string,bytes:number,note:string},
 *                    markup: string|null, width: number, height: number,
 *                    fit: {requested:number,scale:number,fits:boolean}|null}>}
 */
async function renderSpec(spec, data, browser, opts) {
  const o = opts || {};
  const scale = clampNumber(o.scale, 1, 2, 1);
  const outWidth = Math.round(spec.width * scale);
  const outHeight = Math.round(spec.height * scale);
  const canProcess = imageTools.isAvailable();
  const superSample = !!o.superSample && canProcess;
  // Cap at 3×: beyond that the screenshot gets big and slow for no visible gain.
  const dpr = superSample ? Math.min(3, scale * 2) : scale;
  const wantJpegShot = !canProcess && o.format === "jpeg";

  const page = await browser.newPage();
  try {
    // deviceScaleFactor > 1 renders at higher resolution; the screenshot pixel
    // size becomes logical size × dpr.
    await page.setViewport({ width: spec.width, height: spec.height, deviceScaleFactor: dpr });
    // Inject data BEFORE any script in the template runs. `__type` is what
    // tells the one generic template which format it is rendering.
    await page.evaluateOnNewDocument(
      (d) => {
        window.__DATA__ = d;
      },
      { ...data, __type: spec.type }
    );
    const fileUrl = pathToFileURL(path.join(TEMPLATES_DIR, spec.file)).href;
    await page.goto(fileUrl, { waitUntil: "load", timeout: 20000 });
    await page.waitForFunction("window.__BANNER_READY__ === true", { timeout: 12000 });
    const { renderError, fit } = await page.evaluate(() => ({
      renderError: window.__BANNER_ERROR__ || null,
      fit: window.__FIT__ || null,
    }));
    if (renderError) throw new Error("Template (" + spec.key + ") render error: " + renderError);
    // settle paint
    await new Promise((r) => setTimeout(r, 250));

    const shot = {
      // With sharp present we always capture lossless and encode once, at the
      // end, from the best possible source. Without it, Chrome's own encoder
      // has to produce the final file directly.
      type: wantJpegShot ? "jpeg" : "png",
      clip: { x: 0, y: 0, width: spec.width, height: spec.height },
      captureBeyondViewport: false,
    };
    if (wantJpegShot) shot.quality = Math.round(clampNumber(o.jpegQuality, 70, 100, 92));

    const raw = await page.screenshot(shot);
    const resampled = await imageTools.downscale(raw, outWidth, outHeight);
    const image = await imageTools.encodeToBudget(resampled, {
      format: o.format,
      maxBytes: o.maxBytes,
      jpegQuality: o.jpegQuality,
    });

    // The HTML5 creative reuses the exact DOM that was just screenshotted, with
    // the inlined data: URLs swapped for the filenames that go in the ZIP. Done
    // in-page rather than by string surgery so the rewrite can never mangle a
    // base64 payload.
    let markup = null;
    if (o.assetNames) {
      markup = await page.evaluate((names) => {
        const root = document.getElementById("banner-root");
        if (!root) return null;
        const photo = root.querySelector(".bn__img");
        if (photo) photo.setAttribute("src", names.photo);
        const icon = root.querySelector("img.bn__age-icon");
        if (icon && names.icon) icon.setAttribute("src", names.icon);
        const logo = root.querySelector(".bn__house-logo");
        if (logo && names.logo) logo.setAttribute("src", names.logo);
        // The video is not part of the screenshot (the still is), so it is
        // added here, over the still. The shipped video is already cut to this
        // format's frame, so it needs none of the photo's framing style.
        if (photo && names.video && window.renderBanner && window.renderBanner.videoTag) {
          photo.insertAdjacentHTML("afterend", window.renderBanner.videoTag(names.video, ""));
        }
        return root.outerHTML;
      }, o.assetNames);
    }

    return { image, markup, width: outWidth, height: outHeight, fit };
  } finally {
    await page.close().catch(() => {});
  }
}

async function generateAll(specs, data, opts) {
  // One retry for the whole batch if the browser died mid-render.
  let lastErr;
  // Formats are independent pages, so a caller with many of them (a bulk run)
  // can render a few at once. The single builder keeps 1: it is fast enough,
  // and it leaves the machine free for whoever is using it.
  const concurrency = Math.max(1, Math.min(4, Math.round(Number(opts.concurrency) || 1)));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const browser = await getBrowser();
      const out = {};
      const queue = specs.slice();
      const worker = async () => {
        while (queue.length) {
          const spec = queue.shift();
          // The byte ceiling belongs to the format, not to the batch: see
          // budgetFor(). opts.maxBytes stays as the fallback for callers that
          // do not care (none today, but it keeps renderSpec self-contained).
          const maxBytes = opts.budgetFor ? opts.budgetFor(spec) : opts.maxBytes;
          out[spec.key] = await renderSpec(spec, data, browser, { ...opts, maxBytes });
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, specs.length) }, worker));
      return out;
    } catch (err) {
      lastErr = err;
      console.warn("[generate] attempt " + (attempt + 1) + " failed: " + err.message);
      if (_browser) {
        await _browser.close().catch(() => {});
        _browser = null;
      }
    }
  }
  throw lastErr;
}

// Simple FIFO queue so only one generation runs at a time (avoids Puppeteer
// contention). Each task is chained onto the previous regardless of outcome.
let _queue = Promise.resolve();
function enqueue(task) {
  const run = _queue.then(task, task);
  _queue = run.then(
    () => {},
    () => {}
  );
  return run;
}

// The Wallpaper editor's export service shares the browser and the render
// queue with the banner builder, so the two can never fight over Chrome.
const videoTools = createVideoTools({ dir: VIDEO_DIR });
// One ffmpeg job at a time for uploads: a 4K phone clip keeps every core busy
// for a while, and two at once would only make both slower.
let _videoQueue = Promise.resolve();
function enqueueVideo(task) {
  const run = _videoQueue.then(task, task);
  _videoQueue = run.then(() => {}, () => {});
  return run;
}

const wallpaper = createWallpaperService({
  getBrowser,
  enqueue,
  imageTools,
  html5,
  assetDir: WP_ASSET_DIR,
  fontCacheDir: WP_FONT_DIR,
});

// --------------------------------------------------------------------------
// HTML5 (Campaign Manager 360) packaging
// --------------------------------------------------------------------------
/**
 * The woff2 faces one product needs. Shipping all of them would put Noto Serif
 * inside every Norsk Tipping package (and Arimo inside every house one) — ~26 KB
 * of dead weight against a 200 KB per-creative budget.
 */
async function loadFontFiles(prefix) {
  const names = await fsp.readdir(FONTS_DIR).catch(() => []);
  return Promise.all(
    names
      .filter((name) => name.endsWith(".woff2") && (!prefix || name.startsWith(prefix)))
      .map(async (name) => ({ name, buffer: await fsp.readFile(path.join(FONTS_DIR, name)) }))
  );
}

/**
 * Build one Campaign Manager 360 HTML5 ZIP per format under history/<id>/html/.
 *
 * The byte budget applies to the finished ZIP, not to one file inside it, so
 * the photo only gets the budget minus what the fonts and markup already cost.
 * If the package still overshoots (an unusually detailed photo), the photo
 * budget is tightened by the overshoot and the package is rebuilt once.
 *
 * @returns {Promise<Object<string,string>>} spec key → path relative to the entry folder
 */
async function buildHtmlPackages(params) {
  const {
    specs,
    product,
    folderAbs,
    fileBase,
    rendered,
    // The format's part of each package name; Norsk Tipping's carries the
    // creative code. Defaults to the format label.
    fileStemFor = (spec) => spec.label,
    photoBuffer,
    zoom,
    clickUrl,
    ageIcon,
    budgetFor: budgetForSpec,
    photoName,
    title,
    report,
    // { id, x, y, zoom } when a video plays over the photo.
    video = null,
  } = params;

  const cfg = formats.getProduct(product);
  const css = await fsp.readFile(BANNER_CSS, "utf8");
  const fonts = await loadFontFiles(cfg.fontPrefix);
  const icon = ageIcon ? { name: "age-icon." + ageIcon.ext, buffer: await fsp.readFile(ageIcon.abs) } : null;
  // The house formats carry the abc shopping mark as artwork, so it travels in
  // the ZIP the same way the 18+ mark does for Norsk Tipping.
  const logo =
    product === "houseads" && (await pathExists(ABC_LOGO))
      ? { name: ABC_LOGO_ASSET, buffer: await fsp.readFile(ABC_LOGO) }
      : null;
  const extras = [icon, logo].filter(Boolean);
  const fixedBytes =
    fonts.reduce((sum, font) => sum + font.buffer.length, 0) +
    extras.reduce((sum, file) => sum + file.buffer.length, 0) +
    8 * 1024;
  const overhead = Math.max(HTML_PHOTO_RESERVE_BYTES, fixedBytes);

  const htmlDir = path.join(folderAbs, "html");
  await fsp.mkdir(htmlDir, { recursive: true });

  // First the photo of every format is fitted to the banner budget, as without
  // video. The video comes on top: no video fits a 200 KB budget, and
  // squeezing the still to make room would only ruin the frame people see
  // first — so the budget is held against the rest of the package.
  const parts = {};
  for (const spec of specs) {
    const result = rendered[spec.key];
    if (!result.markup) throw new Error("Mangler markup for " + spec.key + " – kunne ikke bygge HTML5-pakken");
    const maxBytes = budgetForSpec(spec);
    const base = { spec, markup: result.markup, css, fonts, extras, clickUrl, title };
    let photoBudget = maxBytes ? Math.max(50 * 1024, maxBytes - overhead) : 0;
    let photo = null;
    let zip = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      photo = await imageTools.preparePhoto(photoBuffer, spec.media, { zoom, maxBytes: photoBudget });
      zip = await html5.buildCreativeZip({ ...base, photo: { name: photoName, buffer: photo.buffer } });
      if (!maxBytes || zip.length <= maxBytes) break;
      photoBudget = Math.max(40 * 1024, photoBudget - (zip.length - maxBytes) - 4 * 1024);
    }
    parts[spec.key] = { base: { ...base, photo: { name: photoName, buffer: photo.buffer } }, zip, maxBytes };
  }

  // Then each format's video gets what is left of Ad Manager's 1 MB — zipped
  // and unzipped — and is encoded to fit it. ffmpeg runs the formats side by
  // side.
  if (video) {
    await Promise.all(
      specs.map(async (spec) => {
        const part = parts[spec.key];
        const rest = Math.max(part.zip.length, html5.extractedBytes(part.base));
        const room = VIDEO_PACKAGE_MAX_BYTES - rest - VIDEO_PACKAGE_MARGIN_BYTES;
        const buffer = await videoTools.encodeForBox(video.id, spec.media, video, { maxBytes: room });
        const withVideo = { ...part.base, video: { name: VIDEO_ASSET, buffer } };
        part.videoBytes = buffer.length;
        part.zip = await html5.buildCreativeZip(withVideo);
        const total = Math.max(part.zip.length, html5.extractedBytes(withVideo));
        if (total > VIDEO_PACKAGE_MAX_BYTES) {
          throw new Error(
            `HTML5-pakken for ${spec.name} ble ${Math.round(total / 1024)} KB – over grensen på 1 MB i ` +
              "Google Ad Manager. Bruk en kortere video."
          );
        }
      })
    );
  }

  const out = {};
  for (const spec of specs) {
    const { zip, maxBytes, videoBytes = 0 } = parts[spec.key];

    const zipName = html5.creativeZipName(fileBase, fileStemFor(spec));
    await fsp.writeFile(path.join(htmlDir, zipName), zip);
    out[spec.key] = "html/" + zipName;

    const row = report && report.find((entry) => entry.key === spec.key);
    if (row) {
      row.htmlFile = zipName;
      row.htmlBytes = zip.length;
      if (videoBytes) {
        // Judged against Ad Manager's 1 MB, not the banner budget, and the
        // note says what the size is made of.
        row.htmlLimitBytes = VIDEO_PACKAGE_MAX_BYTES;
        row.htmlNote =
          "med video (" +
          Math.round(videoBytes / 1024) +
          " KB)" +
          (maxBytes && zip.length > maxBytes
            ? " – over " + Math.round(maxBytes / 1024) + " KB, men under 1 MB-grensen i Google Ad Manager"
            : "");
      } else if (maxBytes && zip.length > maxBytes) {
        // An HTML5 creative has a floor the image export does not: two woff2
        // faces plus the markup are ~40 KB before the photo is even in. A very
        // small per-format limit is simply unreachable here, and saying so beats
        // handing over a package that quietly misses the ad server's limit.
        row.htmlNote =
          "over " +
          Math.round(maxBytes / 1024) +
          " KB – skriftene og markupen alene veier ~" +
          Math.round(overhead / 1024) +
          " KB, så pakken kan ikke bli mindre";
      }
    }
  }
  return out;
}

/**
 * Stream an HTML5 download.
 *
 * One format goes out as the CM360 ZIP itself — that file IS the creative you
 * upload. Several formats cannot be merged into one CM360 creative, so they
 * travel inside an outer ZIP as separate ready-to-upload packages, alongside
 * the backup images CM360 asks for and a short Norwegian read-me.
 */
async function sendHtmlDownload(res, ctx) {
  const { folderAbs, fileBase, setSpecs, htmlFiles, files, clickUrl, hasVideo } = ctx;
  const available = setSpecs.filter((spec) => htmlFiles && htmlFiles[spec.key]);
  if (!available.length) {
    return res.status(404).json({ error: "Denne oppføringen har ingen HTML5-pakker" });
  }

  if (available.length === 1) {
    const rel = htmlFiles[available[0].key];
    const abs = path.join(folderAbs, rel);
    if (!(await pathExists(abs))) return res.status(404).json({ error: "HTML5-pakken finnes ikke lenger" });
    return res.download(abs, path.basename(rel));
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${fileBase}-html.zip"`);

  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("warning", (e) => console.warn("[archiver:html] " + e.message));
  archive.on("error", (e) => {
    console.error("[archiver:html] " + e.message);
    if (!res.headersSent) res.status(500).json({ error: "Kunne ikke lage ZIP" });
    else res.destroy();
  });
  archive.pipe(res);

  const listed = [];
  for (const spec of available) {
    const rel = htmlFiles[spec.key];
    const abs = path.join(folderAbs, rel);
    if (!(await pathExists(abs))) continue;
    // store: the nested ZIPs and the JPEG backups are already compressed.
    archive.file(abs, { name: path.basename(rel), store: true });
    listed.push({ zipName: path.basename(rel), width: spec.width, height: spec.height });

    const backup = files && files[spec.key];
    if (backup && (await pathExists(path.join(folderAbs, backup)))) {
      archive.file(path.join(folderAbs, backup), { name: "reservebilder/" + backup, store: true });
    }
  }
  archive.append(Buffer.from(html5.READ_ME(fileBase, clickUrl || "", listed, { video: !!hasVideo }), "utf8"), {
    name: "LES-MEG.txt",
  });
  await archive.finalize();
}

// --------------------------------------------------------------------------
// Express app
// --------------------------------------------------------------------------
const app = express();

// Behind a reverse proxy (TRUST_PROXY=1, or a hop count / subnet), so req.ip
// and req.secure reflect the real client — the login rate limit and the
// Secure cookie flag depend on it.
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set("trust proxy", /^\d+$/.test(tp) ? Number(tp) : tp === "true" ? true : tp);
}

// The UI and its API are same-origin, so no CORS is needed — and none is sent,
// so another website open in the same browser cannot read the API. The one
// exception: Native Premium files, which published pages (served in a CSP
// sandbox, i.e. an opaque origin) load as fonts and must be allowed to.
app.use((req, res, next) => {
  if (req.path.startsWith("/np-assets/") || req.path.startsWith("/native/runtime/")) {
    res.header("Access-Control-Allow-Origin", "*");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// The UI is served from the same origin it calls, so a state-changing request
// carrying a FOREIGN Origin is not this app — it is some other page open in the
// operator's browser reaching localhost. Block those: they could otherwise
// rewrite settings, swap the 18+ badge mark or delete history. Requests with no
// Origin at all (curl, scripts) are left alone; a browser always sends one on a
// cross-origin write.
const READ_ONLY_METHODS = ["GET", "HEAD", "OPTIONS"];
app.use((req, res, next) => {
  if (READ_ONLY_METHODS.includes(req.method)) return next();
  // Votes from published pages (sandboxed, Origin "null"); they can only
  // count a vote on a poll that exists in a published page.
  if (req.path.startsWith("/n-api/vote/")) return next();
  const origin = req.get("origin");
  if (!origin) return next();
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return res.status(403).json({ error: "Ugyldig Origin" });
  }
  if (originHost !== req.get("host")) {
    return res.status(403).json({ error: "Forespørselen kom fra et annet nettsted og ble blokkert" });
  }
  next();
});

// Logins (off unless AUTH=on in .env). Before every route and static file, so
// nothing but the public review/published paths is reachable without one.
const auth = createAuth({ dataDir: DATA_DIR });
app.use(auth.middleware());
auth.routes(app);

// A wallpaper design travels as JSON (images are uploaded separately and
// referred to by id), but hundreds of elements with icon geometry can pass the
// 1 MB the rest of the API allows. Parsed first, so the global parser below
// sees an already-read body and leaves it alone.
app.use("/api/wallpaper", express.json({ limit: "8mb" }));
// A pasted sheet or a 300-row run can pass 1 MB too.
app.use("/api/bulk", express.json({ limit: "6mb" }));
// NT Live: a few hundred match rows plus a fallback photo as a data URL.
app.use("/api/live", express.json({ limit: "16mb" }));
// Native Premium registers its own parsers (projects can be several MB).
const native = createNative({
  dataDir: path.join(DATA_DIR, "native"),
  uploadsDir: UPLOADS_DIR,
  fontCacheDir: WP_FONT_DIR,
  getSharp: imageTools.getSharp,
  safeFetch,
});
native.register(app);
app.use(express.json({ limit: "1mb" }));

// Every page of the tool carries the author credit (lib/credit.js), so the
// .html files are served through it rather than by express.static.
credit.install(app, { publicDir: PUBLIC_DIR });

// Static: app frontend + history (read-only, for thumbnails / re-download)
app.use(express.static(PUBLIC_DIR));
app.use("/history", express.static(HISTORY_DIR));
// Uploaded wallpaper images. Names are content hashes, so they never change
// and can be cached forever. nosniff: the bytes were checked on the way in and
// must be served as exactly that type.
app.use(
  "/wp-assets",
  express.static(WP_ASSET_DIR, {
    index: false,
    dotfiles: "deny",
    immutable: true,
    maxAge: "365d",
    fallthrough: false,
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  })
);

// Bulk photos (render masters and previews). Content-hashed names, but NOT
// cached forever like the wallpaper assets: they are scratch, cleared after
// a few weeks unused, and a browser holding an immutable copy would keep
// showing a photo the server can no longer render.
app.use(
  "/bulk-assets",
  express.static(BULK_DIR, {
    index: false,
    dotfiles: "deny",
    maxAge: "1d",
    fallthrough: false,
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  })
);

// Banner video masters (lib/video.js). Hash-named, so a name never
// changes content; Range requests (seeking in the preview) come with
// express.static. The incoming/ folder holds half-read uploads only.
app.use(
  "/video-assets",
  (req, res, next) => (/^\/[a-f0-9]{64}\.mp4$/.test(req.path) ? next() : res.status(404).end()),
  express.static(VIDEO_DIR, {
    index: false,
    dotfiles: "deny",
    maxAge: "1d",
    fallthrough: false,
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  })
);

// Multer (in-memory; we convert straight to base64 — no temp files to leak)
const ACCEPTED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"];

const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter(req, file, cb) {
    const ok = ACCEPTED_IMAGE_MIMES.includes(file.mimetype);
    cb(ok ? null : new Error("Kun JPG, PNG, WEBP, AVIF eller GIF er tillatt"), ok);
  },
}).single("image");

// Videos go to disk, not memory: hundreds of MB, and ffmpeg reads a file. What
// the browser calls the type is only a first filter — a .mov from Windows can
// arrive as application/octet-stream — and ffprobe decides what it really is.
const VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i;
const uploadVideo = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      fsp.mkdir(VIDEO_INCOMING_DIR, { recursive: true }).then(() => cb(null, VIDEO_INCOMING_DIR), cb);
    },
    filename(req, file, cb) {
      cb(null, Date.now() + "-" + Math.random().toString(36).slice(2, 10) + ".upload");
    },
  }),
  limits: { fileSize: MAX_VIDEO_UPLOAD_BYTES, files: 1 },
  fileFilter(req, file, cb) {
    const ok = /^video\//.test(file.mimetype) || VIDEO_EXT_RE.test(file.originalname || "");
    cb(ok ? null : new Error("Kun video er tillatt her (MP4, MOV eller WEBM)"), ok);
  },
}).single("video");

// PNG/JPG only, deliberately. SVG is out because an uploaded one would be
// served from this origin and SVG can carry script — and the built-in mark is
// already vector, so nothing is lost. (A hand-placed assets/age-icon.svg is
// still honoured; that needs filesystem access anyway.) WEBP is out because
// the mark is copied into every Campaign Manager 360 package, and WEBP is not
// an accepted asset type there.
const uploadBadgeIcon = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    const ok = ["image/jpeg", "image/png"].includes(file.mimetype);
    cb(ok ? null : new Error("Ikonet må være PNG eller JPG"), ok);
  },
}).single("icon");

function withMulter(mw) {
  return (req, res, next) =>
    mw(req, res, (err) => {
      if (err) {
        const msg =
          err.code === "LIMIT_FILE_SIZE" ? "Filen er for stor (maks 10 MB)" : err.message || "Opplasting feilet";
        return res.status(400).json({ error: msg });
      }
      next();
    });
}

// --------------------------------------------------------------------------
// Routes
// --------------------------------------------------------------------------
app.get("/api/health", async (req, res) => {
  res.json({ ok: true, browser: !!(_browser && _browser.isConnected()), queueedAt: Date.now() });
});

// ---- Video (Norsk Tipping) -------------------------------------------------
app.post(
  "/api/video",
  (req, res, next) =>
    uploadVideo(req, res, (err) => {
      if (!err) return next();
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Videoen er for stor (maks 500 MB)" : err.message || "Opplasting feilet";
      res.status(400).json({ error: msg });
    }),
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Mangler video" });
    try {
      res.json(await enqueueVideo(() => videoTools.ingest(req.file.path)));
    } catch (err) {
      console.warn("[video] " + err.message);
      // ingest() speaks Norwegian to the user; anything else is ffmpeg talking.
      const known = /^(Video|Filen|Videoen)/.test(err.message);
      res.status(400).json({ error: known ? err.message : "Kunne ikke behandle videoen. Prøv å lagre den som MP4." });
    }
  }
);

// ---- Generate -------------------------------------------------------------
// The banner builder's own document is small JSON (text, choices, crop); a
// larger one is not ours.
const BANNER_PROJECT_MAX_CHARS = 32 * 1024;

/**
 * Write history/<id>/project.json for a banner, from the document the
 * builder sent. Best effort: a banner without it is still a banner, it just
 * cannot be reopened.
 *
 * @param {string} raw            JSON from the form field `project`
 * @param {Buffer} photo          the photo (or a video's still) that was rendered
 * @param {string} photoName
 * @param {string} folderAbs      history/<id>/
 * @returns {Promise<string|null>} "project.json", or null when none was written
 */
async function saveBannerProject(raw, photo, photoName, folderAbs) {
  if (typeof raw !== "string" || !raw || raw.length > BANNER_PROJECT_MAX_CHARS) return null;
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  try {
    // The photo is kept either way: for a video it is the still, the fallback
    // when the master has been cleaned away (VIDEO_KEEP_DAYS).
    const saved = await puff.store.save(photo, "media");
    const image = { kind: "image", url: saved.url, name: String(photoName || "bilde").slice(0, 200), size: photo.length };
    const v = doc.media && doc.media.kind === "video" && doc.media.video ? doc.media : null;
    const media =
      v && videoTools.isValidId(v.video.id)
        ? {
            kind: "video",
            video: { ...v.video, url: "/video-assets/" + v.video.id + ".mp4" },
            time: Number(v.time) || 0,
            name: String(v.name || "").slice(0, 200),
            size: Number(v.size) || 0,
            still: image.url,
          }
        : image;
    await fsp.writeFile(
      path.join(folderAbs, "project.json"),
      JSON.stringify({ v: 1, doc: { ...doc, media } }),
      "utf8"
    );
    return "project.json";
  } catch (err) {
    console.error("[generate:project] " + (err && err.message));
    return null;
  }
}

app.post("/api/generate", withMulter(uploadImage), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "Mangler bilde. Last opp en JPG, PNG eller WEBP." });
    }

    const settings = await loadSettings();
    const b = req.body || {};

    // Which product this generation belongs to. It decides the format list, the
    // typeface shipped with an HTML5 package, and — the part that must not be
    // left to the client — whether the regulated Norsk Tipping furniture (the
    // 18+/Hjelpelinjen mark, the Vinnersjanse strip) is drawn at all.
    const product = productId(b.product);
    const productCfg = formats.getProduct(product);
    const productSpecs = formats.specsFor(product);

    const headline = String(b.headline || "").slice(0, 200);
    // 120, same as the headline: the Ingress is allowed 3 rendered lines, and
    // the old 80-char cap ran out after two.
    const subtitle = String(b.subtitle || "").slice(0, 120);
    // An empty Merkevare field means "no label", not "use the default" — the
    // default belongs to the form, so only a request that omits the field
    // entirely falls back to it (kept for older clients / direct API calls).
    // ReadPeak carries the advertiser's own name, so it has no default at all.
    const brandLabel = (b.brandLabel == null ? productCfg.brandLabelDefault : String(b.brandLabel)).slice(0, 60);
    // "Les mer" is only the default wording; real creatives run "Les mer her",
    // "Sjekk utvalget her" and so on.
    const ctaText = (b.ctaText == null ? "Les mer" : String(b.ctaText)).slice(0, 40);
    const houseWeight = b.houseWeight === "regular" ? "regular" : "bold";
    // Only Norsk Tipping's own placements carry an odds claim.
    const vinnersjanse = productCfg.vinnersjanse ? String(b.vinnersjanse || "").slice(0, 120) : "";
    // Vinnersjanse defaults OFF on the 190×190 Nyhetsgrid (image too small to
    // read it well) — only switched on explicitly when fronting a jackpot.
    const showVinnerOnNewsgrid = b.showVinnerOnNewsgrid === "1" || b.showVinnerOnNewsgrid === "true";
    const imagePositionX = clampNumber(b.imagePositionX, 0, 100, 50);
    const imagePositionY = clampNumber(b.imagePositionY, 0, 100, 50);
    const imageZoom = clampNumber(b.imageZoom, 0, 30, 0);
    // Per-format headline scales, keyed by format type. Sent as JSON because the
    // set of formats now depends on the product. A legacy global headlineScale
    // (and the four old per-format fields) still work as a fallback.
    const legacyHl = clampNumber(b.headlineScale, 0.5, 2, 1);
    const LEGACY_HL_FIELDS = {
      readpeak: "headlineScaleReadpeak",
      desktop: "headlineScaleDesktop",
      mobile: "headlineScaleMobile",
      newsgrid: "headlineScaleNewsgrid",
    };
    let sentScales = {};
    try {
      const parsed = JSON.parse(b.headlineScales || "{}");
      if (parsed && typeof parsed === "object") sentScales = parsed;
    } catch {
      /* malformed → every format falls back to 1 */
    }
    const headlineScales = {};
    for (const spec of productSpecs) {
      const legacyField = LEGACY_HL_FIELDS[spec.type];
      const fallback = legacyField ? clampNumber(b[legacyField], 0.5, 2, legacyHl) : legacyHl;
      headlineScales[spec.type] = clampNumber(sentScales[spec.type], 0.5, 2, fallback);
    }
    let autoFitTypes = [];
    try {
      const parsed = JSON.parse(b.autoFitTypes || "[]");
      if (Array.isArray(parsed)) {
        autoFitTypes = parsed.map(String).filter((t) => productSpecs.some((spec) => spec.type === t && spec.autoFit));
      }
    } catch {
      /* malformed → nothing is re-checked, the sizes are used as sent */
    }
    const subtitleScale = clampNumber(b.subtitleScale, 0.5, 2, 1);
    const lesMerSize = clampNumber(b.lesMerSize, 12, 28, 17);
    const lesMerStyle = b.lesMerStyle === "button" ? "button" : "text";
    const accentColor = /^#[0-9a-fA-F]{3,8}$/.test(String(b.accentColor || "")) ? String(b.accentColor) : "#2f2f2f";
    // 1× is the size the ad server actually takes; 1.5×/2× exist for retina
    // and for reuse outside the placement.
    const resolution = clampNumber(b.resolution, 1, 2, 1);
    const format = ["png", "jpeg", "auto"].includes(b.format) ? b.format : settings.export.format || "png";
    const specBudget = (spec) => budgetFor(settings, spec);
    const baseName = sanitizeFilename(b.filename);
    // Norsk Tipping's creative code ("F1P0G1T0R0"), appended after the format
    // in every filename. Anything that is not exactly the five pairs is dropped
    // rather than sanitised into something a report would misread.
    const fileTag = productCfg.fileTags ? fileTags.clean(b.fileTag) : "";
    const fileStemFor = (spec) => fileTags.withCode(formats.fileStem(spec), fileTag);

    // "image" = flattened PNG/JPEG. "html" = a Campaign Manager 360 HTML5
    // creative per format, where the headline stays live text.
    const outputType = b.outputType === "html" ? "html" : "image";
    let clickUrl = "";
    let photoAsset = null;
    if (outputType === "html") {
      const parsed = normalizeClickUrl(b.clickUrl);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      clickUrl = parsed.url;
      photoAsset = imageTools.photoAsset(req.file.buffer);
      if (!photoAsset.ok) {
        return res.status(400).json({
          error:
            "HTML5-pakken kan bare bruke JPG, PNG eller GIF når bildebiblioteket (sharp) mangler. " +
            "Kjør «npm install» på nytt, eller last opp bildet som JPG.",
        });
      }
    }
    // A video only exists in the HTML5 package, and only where the product
    // allows one; with any other output its picked frame (the uploaded image)
    // is all there is. A gone master fails here, before anything is rendered.
    let video = null;
    if (outputType === "html" && productCfg.video && b.videoId) {
      const master = await videoTools.master(b.videoId).catch(() => null);
      if (!master) {
        return res.status(400).json({ error: "Videoen finnes ikke lenger på serveren – last den opp på nytt." });
      }
      video = { id: master.id, x: imagePositionX, y: imagePositionY, zoom: imageZoom, duration: master.duration };
    }

    // An HTML5 creative is always its ad.size, so the resolution control only
    // affects the images. Forcing 1× keeps the backup images the same size as
    // the creative — Campaign Manager 360 requires them to match.
    const renderScale = outputType === "html" ? 1 : resolution;

    const includeTs = settings.export.includeTimestampInFilename;
    const now = new Date();
    const fileBase = includeTs ? `${baseName}-${fileStamp(now)}` : baseName;

    const ageIcon = await findAgeIcon();
    const imageDataUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`;

    const data = {
      product,
      imageDataUrl,
      imagePositionX,
      imagePositionY,
      imageZoom,
      headlineScales,
      subtitleScale,
      lesMerSize,
      headline,
      subtitle,
      brandLabel,
      ctaText,
      vinnersjanse,
      showVinnerOnNewsgrid,
      lesMerStyle,
      accentColor,
      houseWeight,
      // Formats whose headline size the Auto rule picked: the template
      // re-measures those before the screenshot (see templates/_render.js).
      autoFitCheck: autoFitTypes.length ? { min: 0.5, types: autoFitTypes } : null,
      // Not client-controlled: the 18+/Hjelpelinjen lockup is a Norsk Tipping
      // obligation and must never appear on another advertiser's creative.
      hideAgeBadge: !productCfg.ageBadge,
      ageIconUrl: ageIcon ? pathToFileURL(ageIcon.abs).href : "",
      houseLogoUrl: pathToFileURL(ABC_LOGO).href,
      annonseText: settings.staticBadges.annonseText,
      ageBadgeText: settings.staticBadges.ageBadgeText,
    };

    // Serialize the heavy Puppeteer work.
    const rendered = await enqueue(() =>
      generateAll(productSpecs, data, {
        budgetFor: specBudget,
        scale: renderScale,
        superSample: settings.export.superSample,
        format,
        jpegQuality: settings.export.jpegQuality,
        // Only pay for the markup capture when an HTML5 package needs it.
        assetNames:
          outputType === "html"
            ? {
                photo: photoAsset.name,
                icon: ageIcon ? "age-icon." + ageIcon.ext : "",
                logo: ABC_LOGO_ASSET,
                video: video ? VIDEO_ASSET : "",
              }
            : null,
      })
    );

    // Persist to history/<id>/ — id carries a short random suffix so two
    // generations in the same millisecond with the same filename can't collide.
    const timestamp = now.getTime();
    const id = `${timestamp}-${baseName}-${Math.random().toString(36).slice(2, 8)}`;
    const folderRel = `history/${id}`;
    const folderAbs = path.join(HISTORY_DIR, id);
    await fsp.mkdir(folderAbs, { recursive: true });

    // The extension follows what the encoder actually produced: a PNG that
    // could not be squeezed under the byte budget comes back as a JPEG, and
    // the file it is written to has to say so.
    const files = {};
    const report = [];
    for (const spec of productSpecs) {
      const result = rendered[spec.key];
      const fname = `${fileBase}-${fileStemFor(spec)}.${result.image.ext}`;
      await fsp.writeFile(path.join(folderAbs, fname), result.image.buffer);
      files[spec.key] = fname;
      report.push({
        key: spec.key,
        label: spec.label,
        file: fname,
        width: result.width,
        height: result.height,
        bytes: result.image.bytes,
        // What this format was actually held to, so the UI flags an oversized
        // file against ITS ceiling rather than against a global one.
        limitBytes: specBudget(spec),
        note: result.image.note,
      });
    }

    let htmlFiles = null;
    if (outputType === "html") {
      htmlFiles = await buildHtmlPackages({
        specs: productSpecs,
        product,
        folderAbs,
        fileBase,
        rendered,
        fileStemFor,
        photoBuffer: req.file.buffer,
        zoom: imageZoom,
        clickUrl,
        ageIcon,
        budgetFor: specBudget,
        photoName: photoAsset.name,
        title: headline || baseName,
        report,
        video,
      });
    }

    // The builder's document, so Historikk can open this banner again
    // (project.json, same as the Storformat and the Artikkelpuff). The photo
    // goes into the puff media store, content-addressed, and the document
    // points at it; a video stays the master it already is.
    const project = await saveBannerProject(b.project, req.file.buffer, req.file.originalname, folderAbs);
    // The thumbnail is just "the first format this product renders" — there is
    // no `desktop` to lean on once a product can be ReadPeak or Houseads.
    const thumbKey = productSpecs[0].key;
    const entry = {
      id,
      product,
      filename: baseName,
      fileBase,
      fileTag,
      timestamp: now.toISOString(),
      headline,
      subtitle,
      vinnersjanse,
      outputType,
      clickUrl,
      // Kept so a later download of this entry can describe the video.
      video: video ? { duration: video.duration } : null,
      folderPath: folderRel + "/",
      thumbnailPath: `${folderRel}/${files[thumbKey]}`,
      files,
      htmlFiles,
      report,
      project,
    };

    // Atomic, serialized history update (no lost-update race with other requests).
    await withHistoryLock(async () => {
      let history = await loadHistory();
      history.unshift(entry);
      history = await trimHistory(history);
      await writeHistory(history);
    });

    // All four formats are rendered above and saved to history regardless.
    // `downloadSet` only controls what THIS response streams — the other
    // combinations remain one click away via /api/history/:id/download,
    // reusing the files already on disk (no re-render needed):
    //   "core"     → the original 3 (ReadPeak/Desktop/Mobil) — default
    //   "newsgrid" → just the 190×190 news-grid placement, as a single file
    //   "all"      → all 4, zipped together
    const downloadSet = setIdFor(product, b.downloadSet);
    const setSpecs = specsForSet(product, downloadSet);
    res.setHeader("X-Entry-Id", id);
    // Per-file sizes + any note ("saved as JPEG because PNG missed 200 KB"),
    // so the UI can show what actually came out instead of leaving the user to
    // discover it in Finder.
    res.setHeader("X-Banner-Report", encodeURIComponent(JSON.stringify(report)));

    if (outputType === "html") {
      return sendHtmlDownload(res, { folderAbs, fileBase, setSpecs, htmlFiles, files, clickUrl, hasVideo: !!video });
    }

    // A package of exactly one image goes out as that image — zipping a single
    // PNG only adds a step for whoever has to upload it.
    if (setSpecs.length === 1) {
      const spec = setSpecs[0];
      res.setHeader("Content-Type", rendered[spec.key].image.mime);
      res.setHeader("Content-Disposition", `attachment; filename="${files[spec.key]}"`);
      return res.send(rendered[spec.key].image.buffer);
    }

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${fileBase}.zip"`);

    const archive = archiver("zip", { zlib: { level: 9 } });
    archive.on("warning", (e) => console.warn("[archiver] " + e.message));
    archive.on("error", (e) => {
      console.error("[archiver] " + e.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke lage ZIP" });
      else res.destroy();
    });
    archive.pipe(res);
    for (const spec of setSpecs) {
      archive.append(rendered[spec.key].image.buffer, { name: files[spec.key] });
    }
    await archive.finalize();
  } catch (err) {
    console.error("[generate] " + (err && err.stack ? err.stack : err));
    if (!res.headersSent) {
      res.status(500).json({ error: "Generering feilet: " + (err && err.message ? err.message : "ukjent feil") });
    } else {
      res.destroy();
    }
  }
});

// ---- History --------------------------------------------------------------
// Bulk entries are sent as summaries: their rows (a few hundred per run) are
// only needed for the download, which reads them itself.
app.get("/api/history", async (req, res) => {
  res.json((await loadHistory()).map(bulkHistory.summarize));
});

app.get("/api/history/:id/download", async (req, res) => {
  const history = await loadHistory();
  const entry = history.find((e) => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: "Fant ikke historikk-oppføring" });
  if (entry.kind === "wallpaper") {
    return wallpaperDeliver.sendDownload(res, entry, HISTORY_DIR, req.query.type).catch((err) => {
      console.error("[wallpaper:download] " + err.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke laste ned" });
    });
  }

  if (entry.kind === "live") {
    return live.sendDownload(res, entry, req.query.type).catch((err) => {
      console.error("[live:download] " + err.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke laste ned" });
      else res.destroy();
    });
  }

  if (entry.kind === "ntstor") {
    return ntstor.sendDownload(res, entry, req.query.type).catch((err) => {
      console.error("[ntstor:download] " + err.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke laste ned" });
    });
  }

  if (entry.kind === "puff") {
    return puff.sendDownload(res, entry, req.query.type).catch((err) => {
      console.error("[puff:download] " + err.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke laste ned" });
    });
  }

  if (entry.kind === "bulk") {
    const send =
      req.query.row != null
        ? bulkDeliver.sendRow(res, entry, HISTORY_DIR, Number(req.query.row), req.query)
        : bulkDeliver.sendZip(res, entry, HISTORY_DIR, req.query, formats);
    return send.catch((err) => {
      console.error("[bulk:download] " + err.message);
      if (!res.headersSent) res.status(500).json({ error: "Kunne ikke laste ned" });
      else res.destroy();
    });
  }

  const folderAbs = path.join(HISTORY_DIR, entry.id);
  if (!(await pathExists(folderAbs))) {
    return res.status(404).json({ error: "Filene finnes ikke lenger" });
  }

  // ?set=core|newsgrid|all — which formats to include. Defaults to "all" so
  // the plain history "Last ned" link keeps giving everything that was
  // generated for that entry (older entries simply lack a "newsgrid" file,
  // and are skipped below, same as any other missing/removed file).
  // Entries written before products existed are Norsk Tipping by definition.
  const entryProduct = productId(entry.product);
  const set = setIdFor(entryProduct, req.query.set);
  const setSpecs = specsForSet(entryProduct, set);
  const files = entry.files || {};

  // ?type=html — the Campaign Manager 360 packages, when this entry was
  // generated as HTML5. Image entries simply have no htmlFiles and 404.
  if (req.query.type === "html") {
    return sendHtmlDownload(res, {
      folderAbs,
      fileBase: entry.fileBase || entry.filename,
      setSpecs,
      htmlFiles: entry.htmlFiles,
      files,
      clickUrl: entry.clickUrl,
      hasVideo: !!entry.video,
    });
  }

  // "all" is everything the entry was made with — an entry from before the
  // ReadPeak 308×380 was retired still has that file, and keeps it.
  const setKeys = setSpecs.map((spec) => spec.key);
  const keys = set === "all" ? setKeys.concat(Object.keys(files).filter((key) => !setKeys.includes(key))) : setKeys;

  if (keys.length === 1) {
    const fname = files[keys[0]];
    const fpath = fname && path.join(folderAbs, fname);
    if (!fname || !(await pathExists(fpath))) {
      return res.status(404).json({ error: "Denne størrelsen finnes ikke for oppføringen" });
    }
    return res.download(fpath, fname);
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${entry.fileBase || entry.filename}.zip"`);

  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (e) => {
    console.error("[archiver:history] " + e.message);
    if (!res.headersSent) res.status(500).json({ error: "Kunne ikke lage ZIP" });
    else res.destroy();
  });
  archive.pipe(res);
  for (const key of keys) {
    const fname = files[key];
    if (fname && (await pathExists(path.join(folderAbs, fname)))) {
      archive.file(path.join(folderAbs, fname), { name: fname });
    }
  }
  await archive.finalize();
});

app.delete("/api/history/:id", async (req, res) => {
  const result = await withHistoryLock(async () => {
    const history = await loadHistory();
    const idx = history.findIndex((e) => e.id === req.params.id);
    if (idx === -1) return { ok: false };
    const [entry] = history.splice(idx, 1);
    // entry.id is our own stored id (not raw user input) → safe path join.
    await fsp.rm(path.join(HISTORY_DIR, entry.id), { recursive: true, force: true }).catch(() => {});
    await writeHistory(history);
    return { ok: true };
  });
  if (!result.ok) return res.status(404).json({ error: "Fant ikke oppføring" });
  res.json({ ok: true });
});

// ---- Settings -------------------------------------------------------------
// The response carries two READ-ONLY extras next to the saved settings:
// `ageIcon` (a custom mark, if one was uploaded) and `imageTools`, so the UI
// can say out loud when the byte budget cannot be enforced. Both are ignored
// on the way back in — see normalizeSettings().
app.get("/api/settings", async (req, res) => {
  const settings = await loadSettings();
  const icon = await findAgeIcon();
  let version = 0;
  if (icon) {
    version = await fsp
      .stat(icon.abs)
      .then((s) => Math.round(s.mtimeMs))
      .catch(() => 0);
  }
  res.json({
    ...settings,
    ageIcon: icon ? { path: icon.rel, version } : null,
    imageTools: { available: imageTools.isAvailable(), reason: imageTools.unavailableReason() },
    video: await videoTools.check(),
  });
});

app.post("/api/settings", async (req, res) => {
  try {
    const body = { ...(req.body || {}) };
    // The Innstillinger drawer posts only the fields it shows. The text-size
    // rules are edited elsewhere (Bulk → Tekststørrelse-regler), so a save
    // that does not mention them keeps the stored ones instead of erasing them.
    if (!("autoFit" in body)) body.autoFit = (await loadSettings()).autoFit;
    const saved = await saveSettings(body);
    res.json(saved);
  } catch (err) {
    console.error("[settings] " + err.message);
    res.status(400).json({ error: "Kunne ikke lagre innstillinger" });
  }
});

// Replace the Norsk Tipping mark in the 18+ badge. Optional — with no upload
// the badge draws banner.js's built-in inline SVG, which is what everyone
// should normally use.
app.post("/api/settings/badge-icon", withMulter(uploadBadgeIcon), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Mangler ikon-fil" });
    await fsp.mkdir(ASSETS_DIR, { recursive: true });
    // Trust the BYTES, not the declared Content-Type — the extension decides how
    // this file is served back out of public/, so it has to match what it is.
    const ext = { "image/png": "png", "image/jpeg": "jpg" }[sniffImageMime(req.file.buffer)];
    if (!ext) return res.status(400).json({ error: "Ikonet må være PNG eller JPG" });
    // Only one custom mark can be active, so clear the other extensions first.
    for (const other of AGE_ICON_EXTS) {
      if (other !== ext) await fsp.rm(ageIconPath(other), { force: true }).catch(() => {});
    }
    await fsp.writeFile(ageIconPath(ext), req.file.buffer);
    res.json({ ok: true, ageIcon: { path: "assets/age-icon." + ext, version: Date.now() } });
  } catch (err) {
    console.error("[badge-icon] " + err.message);
    res.status(500).json({ error: "Kunne ikke lagre ikonet" });
  }
});

app.delete("/api/settings/badge-icon", async (req, res) => {
  try {
    for (const ext of AGE_ICON_EXTS) await fsp.rm(ageIconPath(ext), { force: true }).catch(() => {});
    res.json({ ok: true, ageIcon: null });
  } catch (err) {
    console.error("[badge-icon] " + err.message);
    res.status(500).json({ error: "Kunne ikke fjerne ikonet" });
  }
});

// ---- Fetch image from URL (proxy) ----------------------------------------
// Lets a user paste a Norsk Tipping image link (often AVIF) instead of
// downloading + converting. Fetching server-side avoids browser CORS — and
// means the server opens a socket to a URL a user typed, so every request goes
// through lib/safe-fetch.js, which refuses anything resolving inside the
// network and re-checks each redirect hop.
function sniffImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.slice(0, 3).toString("ascii") === "GIF") return "image/gif";
  // ISO-BMFF: 'ftyp' at offset 4, brand contains 'avif'/'avis'/'heic'
  if (buf.slice(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.slice(8, 20).toString("ascii");
    if (brand.includes("avif") || brand.includes("avis")) return "image/avif";
    if (brand.includes("heic") || brand.includes("heif") || brand.includes("mif1")) return "image/heic";
  }
  return null;
}

app.post("/api/fetch-image", async (req, res) => {
  try {
    const url = String((req.body && req.body.url) || "").trim();
    if (!url) return res.status(400).json({ error: "Mangler lenke (URL)" });

    const fetched = await safeFetch.fetchImage(url, {
      maxBytes: MAX_UPLOAD_BYTES,
      timeoutMs: 12000,
      headers: {
        // Browser-like UA: some image CDNs reject non-browser agents.
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/png,image/*,*/*;q=0.8",
      },
    });

    const buf = fetched.buffer;
    if (buf.length === 0) return res.status(400).json({ error: "Lenken returnerte et tomt svar" });

    // Trust the bytes first — a server claiming "image/png" while sending
    // something else must not get through. The declared type is only a
    // fallback for formats the sniffer does not know (and many CDNs send
    // application/octet-stream anyway).
    const declared = fetched.contentType.split(";")[0].trim().toLowerCase();
    const mime = sniffImageMime(buf) || (ACCEPTED_IMAGE_MIMES.includes(declared) ? declared : null);
    if (!mime || !ACCEPTED_IMAGE_MIMES.includes(mime)) {
      return res.status(400).json({ error: "Lenken er ikke et støttet bilde (JPG/PNG/WEBP/AVIF/GIF)" });
    }

    let name = "bilde";
    try {
      const last = decodeURIComponent(new URL(fetched.finalUrl).pathname.split("/").pop() || "");
      if (last) name = last.replace(/\.[a-z0-9]+$/i, "") || "bilde";
    } catch {}

    res.json({
      dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
      mimetype: mime,
      size: buf.length,
      name,
    });
  } catch (err) {
    console.warn("[fetch-image] " + (err && err.message ? err.message : err));
    // Only messages this module raised on purpose are shown; anything else
    // (DNS errors, TLS failures) could describe the internal network.
    const message = err && err.safe ? err.message : "Kunne ikke hente bildet fra lenken";
    res.status(400).json({ error: message });
  }
});

// ---- Wallpaper editor ----------------------------------------------------
const WP_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif" };

const uploadWallpaperAsset = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: WP_MAX_ASSET_BYTES },
  fileFilter(req, file, cb) {
    const ok = ACCEPTED_IMAGE_MIMES.includes(file.mimetype);
    cb(ok ? null : new Error("Kun JPG, PNG, WEBP, AVIF eller GIF er tillatt"), ok);
  },
}).single("file");

/** A user-facing message for errors raised on purpose; a generic one otherwise. */
function wallpaperError(res, err, fallback) {
  console.error("[wallpaper] " + (err && err.stack ? err.stack : err));
  if (res.headersSent) return res.destroy();
  const safe = err && err.safe;
  res.status(safe ? 400 : 500).json({ error: safe ? err.message : fallback });
}

// Images for the editor. Stored under their SHA-256, so a design can refer to
// an image by an id that is also a guarantee of its content.
app.post("/api/wallpaper/assets", (req, res) => {
  uploadWallpaperAsset(req, res, async (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Bildet er for stort (maks 25 MB)" : err.message || "Opplasting feilet";
      return res.status(400).json({ error: msg });
    }
    try {
      if (!req.file) return res.status(400).json({ error: "Mangler bildefil" });
      // Trust the bytes, never the declared type: the extension decides how
      // the file is served back out.
      const ext = WP_EXT[sniffImageMime(req.file.buffer)];
      if (!ext) return res.status(400).json({ error: "Filen er ikke et støttet bilde (JPG/PNG/WEBP/AVIF/GIF)" });
      const id = require("crypto").createHash("sha256").update(req.file.buffer).digest("hex") + "." + ext;
      const abs = path.join(WP_ASSET_DIR, id);
      if (!(await pathExists(abs))) await fsp.writeFile(abs, req.file.buffer);
      let width = 0;
      let height = 0;
      // JPEG can never be transparent; for the others, look at the pixels.
      // The editor uses this to tell when an image hides what is under it.
      let opaque = ext === "jpg";
      const sharp = imageTools.getSharp();
      if (sharp) {
        const meta = await sharp(req.file.buffer).metadata();
        if (!opaque) opaque = !meta.hasAlpha || (await sharp(req.file.buffer).stats()).isOpaque;
        // EXIF orientation 5–8 swaps the axes of what the browser shows.
        const swap = meta.orientation >= 5;
        width = (swap ? meta.height : meta.width) || 0;
        height = (swap ? meta.width : meta.height) || 0;
      }
      res.json({ id, url: "/wp-assets/" + id, width, height, opaque, bytes: req.file.buffer.length });
    } catch (e) {
      wallpaperError(res, e, "Kunne ikke lagre bildet");
    }
  });
});

// What the files will weigh with the chosen settings — the export dialog
// calls this as settings change, so the designer sees the KB before download.
app.post("/api/wallpaper/estimate", async (req, res) => {
  try {
    const body = req.body || {};
    res.json(await wallpaper.estimate(body.doc, body.options));
  } catch (err) {
    wallpaperError(res, err, "Kunne ikke beregne filstørrelsen");
  }
});

app.post("/api/wallpaper/export", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await wallpaper.exportAll(body.doc, body.options);
    const settings = await loadSettings();
    const now = new Date();
    const baseName = sanitizeFilename((body.options && body.options.filename) || result.doc.name || "wallpaper");
    const fileBase = settings.export.includeTimestampInFilename ? `${baseName}-${fileStamp(now)}` : baseName;
    const id = `${now.getTime()}-${baseName}-${Math.random().toString(36).slice(2, 8)}`;

    const entry = await wallpaperDeliver.saveToHistory({
      historyDir: HISTORY_DIR,
      id,
      fileBase,
      filename: baseName,
      now,
      result,
      html5,
    });
    await withHistoryLock(async () => {
      let history = await loadHistory();
      history.unshift(entry);
      history = await trimHistory(history);
      await writeHistory(history);
    });

    res.setHeader("X-Entry-Id", id);
    res.setHeader("X-Banner-Report", encodeURIComponent(JSON.stringify(entry.report)));
    await wallpaperDeliver.sendDownload(res, entry, HISTORY_DIR, result.opts.outputType);
  } catch (err) {
    wallpaperError(res, err, "Eksporten feilet. Prøv igjen – vedvarer det, se serverloggen.");
  }
});

// ---- Bulk (Houseads from a spreadsheet) ----------------------------------
const bulkImages = createBulkImages({ dir: BULK_DIR, imageTools, safeFetch, sniffImageMime, links: bulkLinks });
const bulkJobs = createBulkJobs({
  formats,
  enqueue,
  generateAll,
  buildHtmlPackages,
  loadSettings,
  budgetFor,
  normalizeClickUrl,
  fileStamp,
  images: bulkImages,
  imageTools,
  historyDir: HISTORY_DIR,
  logoPath: ABC_LOGO,
  logoAsset: ABC_LOGO_ASSET,
  findAgeIcon,
  // A run's entry is written after its first banner and replaced in place
  // after every one after it (see lib/bulk/history.js).
  // Only the first save inserts; a later one finding the entry gone (deleted
  // in Historikk, or trimmed out) reports false instead of re-adding it.
  upsertHistoryEntry: (entry, opts) =>
    withHistoryLock(async () => {
      let history = await loadHistory();
      const idx = history.findIndex((e) => e.id === entry.id);
      if (idx >= 0) {
        history = history.map((e, i) => (i === idx ? entry : e));
      } else if (opts && opts.insert) {
        history.unshift(entry);
        history = await trimHistory(history);
      } else {
        return false;
      }
      await writeHistory(history);
      return history.some((e) => e.id === entry.id);
    }),
});
registerBulkRoutes(app, {
  safeFetch,
  images: bulkImages,
  jobs: bulkJobs,
  // Merged into what is stored, so nothing else in settings.json is touched.
  updateAutoFit: async (autoFit) => saveSettings({ ...(await loadSettings()), autoFit }),
});

// NT Live — dynamic HTML5 creatives for Norsk Tipping: today's matches from a
// sheet, one Campaign Manager 360 package per format. Shares the browser, the
// render queue, the settings and the history with the banner builder.
const live = createLive({
  historyDir: HISTORY_DIR,
  publicDir: PUBLIC_DIR,
  formats,
  imageTools,
  safeFetch,
  html5,
  renderSpec,
  getBrowser,
  enqueue,
  loadSettings,
  budgetFor,
  findAgeIcon,
  normalizeClickUrl,
  sanitizeFilename,
  fileStamp,
  saveEntry: (entry) =>
    withHistoryLock(async () => {
      let history = await loadHistory();
      history.unshift(entry);
      history = await trimHistory(history);
      await writeHistory(history);
    }),
});
live.register(app);

// Artikkelpuff — the Houseads 980×600 with three stories (photo or video
// each). Shares the browser, the render queue, the settings and the history.
const puff = createPuff({
  historyDir: HISTORY_DIR,
  uploadsDir: UPLOADS_DIR,
  publicDir: PUBLIC_DIR,
  templatesDir: TEMPLATES_DIR,
  imageTools,
  videoTools,
  videoMaxBytes: VIDEO_PACKAGE_MAX_BYTES,
  html5,
  getBrowser,
  enqueue,
  loadSettings,
  budgetFor,
  normalizeClickUrl,
  sanitizeFilename,
  fileStamp,
  saveEntry: (entry) =>
    withHistoryLock(async () => {
      let history = await loadHistory();
      history.unshift(entry);
      history = await trimHistory(history);
      await writeHistory(history);
    }),
});
puff.register(app);

// Norsk Tipping Storformat — 980×400 and 980×600 beside the NT banners. Its
// uploads go through the Artikkelpuff's media store.
const ntstor = createNtStor({
  store: puff.store,
  historyDir: HISTORY_DIR,
  publicDir: PUBLIC_DIR,
  templatesDir: TEMPLATES_DIR,
  imageTools,
  videoTools,
  videoMaxBytes: VIDEO_PACKAGE_MAX_BYTES,
  html5,
  getBrowser,
  enqueue,
  loadSettings,
  findAgeIcon,
  budgetFor,
  normalizeClickUrl,
  sanitizeFilename,
  fileStamp,
  saveEntry: (entry) =>
    withHistoryLock(async () => {
      let history = await loadHistory();
      history.unshift(entry);
      history = await trimHistory(history);
      await writeHistory(history);
    }),
});
ntstor.register(app);

// SPA-ish fallback to index for unknown non-API GETs
app.get(/^(?!\/api\/).*/, (req, res, next) => {
  if (req.method !== "GET") return next();
  credit.sendFile(res, path.join(PUBLIC_DIR, "index.html"), next);
});

// JSON error fallback
app.use((err, req, res, next) => {
  console.error("[error] " + (err && err.stack ? err.stack : err));
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "Serverfeil" });
});

// --------------------------------------------------------------------------
// Startup
// --------------------------------------------------------------------------
async function start() {
  // Refuses to start when the author credit was tampered with.
  if (!credit.verify({ publicDir: PUBLIC_DIR, licenseFile: path.join(ROOT, "LICENSE"), serverFile: __filename })) return;
  ensureDirsSync();
  await loadSettings(); // creates settings.json if missing
  if (!(await pathExists(HISTORY_JSON))) await writeHistory([]);
  bulkImages.cleanUp().catch((e) => console.warn("[bulk] clean-up: " + e.message));
  bulkHistory
    .tidy({ historyDir: HISTORY_DIR, historyJson: HISTORY_JSON, withLock: withHistoryLock, writeHistory })
    .catch((e) => console.warn("[bulk] history tidy-up: " + e.message));
  // Half-read uploads from a run that was stopped, then masters unused for weeks.
  fsp
    .rm(VIDEO_INCOMING_DIR, { recursive: true, force: true })
    .then(() => videoTools.cleanup(VIDEO_KEEP_DAYS))
    .catch((e) => console.warn("[video] clean-up: " + e.message));
  videoTools.check().then((status) => {
    if (!status.available) console.warn("\n[video] " + status.reason + " – videoopplasting er slått av.");
  });

  if (!imageTools.isAvailable()) {
    console.warn(
      "\n[bilde] sharp er ikke tilgjengelig – supersampling og størrelsesgrensen " +
        "er slått av for denne økten.\n        Kjør `npm install` på nytt for å få den tilbake. (" +
        imageTools.unavailableReason() +
        ")"
    );
  }

  const server = app.listen(PORT, () => {
    console.log(`\n  ABC design kjører på  http://localhost:${PORT}\n`);
  });

  // Warm up the browser in the background so the first generation is fast.
  getBrowser().catch((e) => console.warn("[puppeteer] warm-up failed (vil prøve igjen ved bruk): " + e.message));

  const shutdown = async (sig) => {
    console.log(`\n[${sig}] avslutter…`);
    server.close();
    if (_browser) await _browser.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((e) => {
  console.error("Oppstart feilet:", e);
  process.exit(1);
});
