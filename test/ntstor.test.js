"use strict";

// Norsk Tipping Storformat (980×400 / 980×600): the shared renderer's rules
// and geometry, the export checks, the HTML5 package, and one real export
// through Chrome for each layout.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const Stor = require("../public/assets/ntstor.js");
const pkg = require("../lib/ntstor/package");
const { createNtStor } = require("../lib/ntstor");
const media = require("../lib/puff/media");
const html5 = require("../lib/html5");
const imageTools = require("../lib/image");

const sharp = imageTools.getSharp();
let puppeteer = null;
try {
  puppeteer = require("puppeteer");
} catch (_) {
  puppeteer = null;
}

/** Names and bytes of every entry, read from the central directory. */
function unzip(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(start, start + size);
    files[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function normalizeClickUrl(raw) {
  try {
    const url = new URL(String(raw || "").trim());
    return /^https?:$/.test(url.protocol) ? { ok: true, url: url.href } : { ok: false, error: "Klikk-lenken må starte med http:// eller https://" };
  } catch {
    return { ok: false, error: "Mangler klikk-lenke (landingsside-URL)" };
  }
}

test("layouts are the measured Canva originals", () => {
  const wide = Stor.geometry({ layout: "wide" });
  assert.equal(wide.width, 980);
  assert.equal(wide.height, 400);
  assert.deepEqual(wide.stories[0].media, { x: 24, y: 40, w: 528, h: 332 });
  const t = wide.stories[0].text;
  assert.equal(t.x, 24 + 528 + 38);
  assert.equal(t.x + t.w, 980 - 24, "the text column ends at the right margin");

  const duo = Stor.geometry({ layout: "duo" });
  assert.equal(duo.height, 600);
  assert.equal(duo.stories.length, 2);
  assert.deepEqual(duo.stories[0].media, { x: 55, y: 69, w: 400, h: 306 });
  assert.equal(duo.stories[1].media.x + duo.stories[1].media.w, 980 - 55, "symmetric margins");
  assert.equal(duo.stories[0].text.y, 69 + 306 + 18);
  assert.ok(duo.stories[0].text.y + duo.stories[0].text.h <= 600 - 28);
});

test("980×400 options: the photo flips sides and changes width", () => {
  const flipped = Stor.geometry({ layout: "wide", flip: true, mediaW: 600 });
  const s = flipped.stories[0];
  assert.equal(s.media.x + s.media.w, 980 - 24, "photo on the right edge");
  assert.equal(s.text.x, 24, "text on the left edge");
  assert.equal(s.text.x + s.text.w + 38, s.media.x, "same gap as on the left");
  // Out-of-range widths are held to the limits.
  assert.equal(Stor.normalizeDoc({ mediaW: 9999 }).mediaW, Stor.LAYOUTS.wide.media.maxW);
  assert.equal(Stor.normalizeDoc({ mediaW: 1 }).mediaW, Stor.LAYOUTS.wide.media.minW);
});

test("980×400 height: at 400 the photo runs edge to edge and the header moves over the text", () => {
  const g = Stor.geometry({ layout: "wide", wideH: 400 });
  const s = g.stories[0];
  assert.equal(s.media.y, 0);
  assert.equal(s.media.h, 400);
  assert.equal(g.header.labelX, s.text.x, "ANNONSE starts the text column");
  assert.ok(s.text.y > g.header.cy + 12, "the text starts below the header");
  const flipped = Stor.geometry({ layout: "wide", wideH: 400, flip: true });
  assert.equal(980 - flipped.header.badgeRight, flipped.stories[0].text.x + flipped.stories[0].text.w, "18+ ends the text column");
  // At the Canva height nothing moves.
  const canva = Stor.geometry({ layout: "wide", wideH: 332 });
  assert.equal(canva.stories[0].media.y, 40);
  assert.equal(canva.header.labelX, 24);
  assert.equal(Stor.normalizeDoc({ wideH: 999 }).wideH, 400);
});

test("980×600 width: the pair stays centred with the same gap", () => {
  for (const w of [340, 400, 430]) {
    const [a, b] = Stor.geometry({ layout: "duo", duoW: w }).stories;
    assert.equal(a.media.w, w);
    assert.equal(b.media.x - (a.media.x + w), 70);
    assert.equal(a.media.x, 980 - (b.media.x + w), "equal side margins");
    assert.equal(a.text.w, w, "the text is as wide as its photo");
  }
  assert.equal(Stor.normalizeDoc({ duoW: 9999 }).duoW, 430);
});

test("980×600 options: a taller photo leaves less text room", () => {
  const tall = Stor.geometry({ layout: "duo", mediaH: 340 }).stories[0];
  const short = Stor.geometry({ layout: "duo", mediaH: 250 }).stories[0];
  assert.ok(tall.text.h < short.text.h);
  assert.equal(Stor.normalizeDoc({ mediaH: 1000 }).mediaH, Stor.LAYOUTS.duo.media.maxH);
});

test("document rules", () => {
  const d = Stor.normalizeDoc({
    layout: "nope",
    bg: "#FFF",
    label: "  Annonse\n ",
    valign: "sideways",
    textScale: 9,
    vinnerStyle: "neon",
    tags: { F: true, P: "yes", X: true },
    stories: [{ kind: "image", src: "/puff-assets/x.jpg", headline: "  To\n  linjer ", ingress: "a".repeat(500), game: "lotto", vinnersjanse: "En\nlinje" }],
  });
  assert.equal(d.layout, "wide");
  assert.equal(d.bg, "#ffffff", "short hex is expanded");
  assert.equal(Stor.normalizeDoc({ bg: "red" }).bg, Stor.DEFAULT_BG, "only hex colours");
  assert.equal(d.label, "Annonse");
  assert.equal(d.valign, "center");
  assert.equal(d.textScale, Stor.TEXT_SCALE.max);
  assert.equal(d.vinnerStyle, "strip");
  assert.deepEqual(d.tags, { F: true }, "only the four asked questions, only booleans");
  assert.equal(d.stories.length, 2, "story 2 is always kept, ready for 980×600");
  assert.equal(d.stories[0].headline, "To\nlinjer");
  assert.equal(d.stories[0].ingress.length, Stor.MAX_INGRESS);
  assert.equal(d.stories[0].vinnersjanse, "En linje", "the odds line is one line");
  assert.equal(d.stories[1].kind, "empty");
  assert.equal(Stor.activeStories(d).length, 1);
  assert.equal(Stor.activeStories({ ...d, layout: "duo" }).length, 2);
});

test("a new document starts with the first game's odds line", () => {
  const doc = Stor.emptyDoc({ id: "vikinglotto", vinnersjanse: "Vinnersjanse 1.premie 1:61 mill. per rekke" });
  assert.equal(doc.bg, "#f4f4f4", "white-grey background");
  assert.equal(doc.label, "ANNONSE");
  doc.stories.forEach((s) => {
    assert.equal(s.game, "vikinglotto");
    assert.match(s.vinnersjanse, /1:61/);
  });
});

test("18+ text splits into the circle and the rest", () => {
  assert.deepEqual(Stor.ageParts("18+ | Hjelpelinjen.no"), { lead: "18+", rest: "Hjelpelinjen.no" });
  assert.deepEqual(Stor.ageParts(""), { lead: "18+", rest: "Hjelpelinjen.no" }, "empty falls back to the standard text");
  assert.deepEqual(Stor.ageParts("Kun for voksne"), { lead: "", rest: "Kun for voksne" });
  assert.deepEqual(Stor.ageParts("Aldersgrense | 18 år"), { lead: "", rest: "Aldersgrense 18 år" }, "a long lead does not go in the circle");
});

test("crop: the visible part of the source", () => {
  const rect = Stor.visibleRect(2000, 1000, 400, 306, { zoom: 0, x: 50, y: 50 });
  assert.equal(rect.top, 0);
  assert.equal(rect.height, 1000);
  assert.ok(Math.abs(rect.width / rect.height - 400 / 306) < 0.01);
  assert.ok(Math.abs(rect.left - (2000 - rect.width) / 2) <= 1, "centred");
});

test("package: links, exits and size", () => {
  const html = pkg.buildIndexHtml({
    markup: '<div id="banner-root"><a class="ns__head" data-exit="1"></a><a class="ns__item" data-exit="2"></a></div>',
    css: "",
    links: ["https://a.no/1", ""],
    width: 980,
    height: 600,
    background: "#f4f4f4",
    title: "T",
  });
  assert.match(html, /<meta name="ad.size" content="width=980,height=600">/);
  assert.match(html, /var clickTag = "https:\/\/a.no\/1";/);
  assert.match(html, /var clickTag2 = "https:\/\/a.no\/1";/, "an empty second link falls back to the first");
  assert.match(html, /href="javascript:window.open\(window.clickTag2\)"[^>]*data-exit="2"/);
  assert.match(html, /background: #f4f4f4/);
  assert.match(html, /prefers-reduced-motion/);
});

function makeStor(dir, overrides) {
  const store = media.createMediaStore({ dir: path.join(dir, "uploads"), getSharp: imageTools.getSharp });
  return {
    store,
    stor: createNtStor(
      Object.assign(
        {
          store,
          historyDir: path.join(dir, "history"),
          publicDir: path.join(__dirname, "../public"),
          templatesDir: path.join(__dirname, "../templates"),
          imageTools,
          videoTools: { encodeFile: async () => Buffer.alloc(0) },
          videoMaxBytes: 1000 * 1000,
          html5,
          getBrowser: async () => {
            throw new Error("no browser here");
          },
          enqueue: (task) => task(),
          loadSettings: async () => ({
            export: { format: "png", jpegQuality: 92, maxFileSizeKb: 200, formatLimits: {}, superSample: false },
            staticBadges: { ageBadgeText: "18+ | Hjelpelinjen.no" },
          }),
          findAgeIcon: async () => null,
          budgetFor: (settings) => settings.export.maxFileSizeKb * 1024,
          normalizeClickUrl,
          sanitizeFilename: (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
          fileStamp: () => "",
          saveEntry: async () => {},
        },
        overrides
      )
    ),
  };
}

async function photo(store, w, h, color) {
  const buf = await sharp({ create: { width: w, height: h, channels: 3, background: color || "#4a7" } }).jpeg().toBuffer();
  return store.save(buf, "media");
}

test("export checks", { skip: !sharp }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ntstor-check-"));
  const { store, stor } = makeStor(dir);
  const img = await photo(store, 1600, 1000);
  const story = (over) => Object.assign({ kind: "image", src: img.url, w: 1600, h: 1000, headline: "Overskrift", link: "https://a.no/" }, over);

  await t.test("980×400 needs one complete story; story 2 is ignored", async () => {
    const { links, ids } = await stor.checkDoc({ layout: "wide", stories: [story(), { kind: "empty" }] });
    assert.deepEqual(links, ["https://a.no/"]);
    assert.equal(ids.media.length, 1);
  });

  await t.test("980×600 needs both; an empty second link falls back", async () => {
    const { links } = await stor.checkDoc({ layout: "duo", stories: [story(), story({ link: "" })] });
    assert.deepEqual(links, ["https://a.no/", ""]);
    await assert.rejects(stor.checkDoc({ layout: "duo", stories: [story(), { kind: "empty" }] }), /Sak 2 mangler bilde eller video/);
    await assert.rejects(stor.checkDoc({ layout: "duo", stories: [story({ headline: "" }), story()] }), /Sak 1 mangler overskrift/);
    await assert.rejects(stor.checkDoc({ layout: "duo", stories: [story(), story({ link: "javascript:alert(1)" })] }), /Sak 2: klikk-lenken må starte med http/);
  });

  await t.test("the single story is called «Saken»", async () => {
    await assert.rejects(stor.checkDoc({ layout: "wide", stories: [story({ link: "" })] }), /Saken: mangler klikk-lenke/);
  });

  await t.test("sources must be stored uploads of the right kind", async () => {
    const missing = "/puff-assets/" + "f".repeat(64) + ".jpg";
    await assert.rejects(stor.checkDoc({ layout: "wide", stories: [story({ src: missing })] }), /filen finnes ikke lenger/);
    await assert.rejects(stor.checkDoc({ layout: "wide", stories: [story({ kind: "video" })] }), /filen finnes ikke lenger/, "an image passed off as a video");
  });
});

async function launch() {
  if (!puppeteer) return null;
  const candidates = [];
  if (process.env.PUPPETEER_EXECUTABLE_PATH) candidates.push({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH });
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (process.platform === "darwin" && fs.existsSync(mac)) candidates.push({ executablePath: mac });
  candidates.push({});
  for (const c of candidates) {
    try {
      return await puppeteer.launch(Object.assign({ headless: "new", args: ["--no-sandbox"] }, c));
    } catch (_) {
      /* try the next one */
    }
  }
  return null;
}

test("a real export of each layout, through Chrome", { skip: !sharp || !puppeteer, timeout: 120000 }, async (t) => {
  const browser = await launch();
  if (!browser) return t.skip("no Chrome to launch");
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ntstor-export-"));
    const saved = [];
    const { store, stor } = makeStor(dir, { getBrowser: async () => browser, saveEntry: async (e) => saved.push(e) });
    // A noisy photo, so the 200 KB budget has something to bite on.
    const noisy = await sharp(Buffer.from(Array.from({ length: 1600 * 1000 * 3 }, () => Math.floor(Math.random() * 256))), {
      raw: { width: 1600, height: 1000, channels: 3 },
    })
      .jpeg({ quality: 95 })
      .toBuffer();
    const img = await store.save(noisy, "media");
    const story = (headline, ingress) => ({ kind: "image", src: img.url, w: 1600, h: 1000, headline, ingress, link: "https://www.norsk-tipping.no/", vinnersjanse: "Vinnersjanse 1.premie 1:140 mill. per rekke" });

    for (const layout of ["wide", "duo"]) {
      const doc = {
        layout,
        tags: { F: true, P: true, G: false, R: true },
        stories: [story("Norsk kvinne vant 405 millioner – her bor hun", "Vinneren leverte kupongen i Drammen."), story("Glimt har aldri vært større favoritter")],
      };
      const { entry, warnings } = await stor.exportStor({ doc, filename: "Test " + layout, outputType: "html", format: "png" });
      const L = Stor.LAYOUTS[layout];
      const report = entry.report[0];
      assert.deepEqual(warnings, [], layout + " fits");
      assert.equal(entry.kind, "ntstor");
      assert.equal(entry.product, "norsktipping");
      assert.match(report.file, new RegExp("^test-" + layout + "-" + L.fileStem + "_F1P1G0T0R1\\.png$"), "creative code in the name");
      assert.ok(report.bytes <= 200 * 1024, "backup image within the budget");
      const zip = fs.readFileSync(path.join(dir, "history", entry.id, entry.htmlFiles.ntstor));
      assert.ok(zip.length <= 200 * 1024, layout + " package within 200 KB, got " + zip.length);
      const files = unzip(zip);
      const names = Object.keys(files).sort();
      const photos = layout === "wide" ? ["image-1.jpg"] : ["image-1.jpg", "image-2.jpg"];
      assert.deepEqual(names, ["fonts/arimo-latin-400-normal.woff2", "fonts/arimo-latin-700-normal.woff2"].concat(photos, ["index.html"]).sort());
      const index = files["index.html"].toString("utf8");
      assert.match(index, new RegExp('content="width=980,height=' + L.height + '"'));
      assert.match(index, /18\+/);
      assert.match(index, /Hjelpelinjen\.no/);
      assert.match(index, /1:140 mill/);
      assert.ok(!/file:\/\//.test(index), "nothing points outside the ZIP");
      const exits = index.match(/data-exit="\d"/g) || [];
      assert.equal(new Set(exits).size, layout === "wide" ? 1 : 2);
      // Each photo is cut to exactly its box (at up to 2×).
      const meta = await sharp(files["image-1.jpg"]).metadata();
      const box = Stor.geometry(doc).stories[0].media;
      assert.ok(Math.abs(meta.width / meta.height - box.w / box.h) < 0.01, JSON.stringify([meta.width, meta.height, box]));
      assert.ok(fs.existsSync(path.join(dir, "history", entry.id, "project.json")));
    }
    assert.equal(saved.length, 2);

    // Every point of each package is a link — and the right one: the
    // 980×400 is one exit, the 980×600 splits down the middle.
    for (const entry of saved) {
      const zip = fs.readFileSync(path.join(dir, "history", entry.id, entry.htmlFiles.ntstor));
      const out = fs.mkdtempSync(path.join(os.tmpdir(), "ntstor-pkg-"));
      for (const [name, buf] of Object.entries(unzip(zip))) {
        fs.mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
        fs.writeFileSync(path.join(out, name), buf);
      }
      const L = Stor.LAYOUTS[entry.layout];
      const page = await browser.newPage();
      await page.setViewport({ width: L.width, height: L.height });
      await page.goto("file://" + path.join(out, "index.html"), { waitUntil: "load" });
      const misses = await page.evaluate((w, hgt) => {
        const bad = [];
        for (let y = 2; y < hgt; y += 14) {
          for (let x = 2; x < w; x += 14) {
            const a = document.elementFromPoint(x, y);
            const exit = a && a.closest("a[data-exit]");
            const want = exit && document.querySelectorAll("a[data-exit]").length > 1 ? (x < w / 2 ? "1" : "2") : "1";
            if (!exit || exit.getAttribute("data-exit") !== want) bad.push([x, y, exit && exit.getAttribute("data-exit")]);
          }
        }
        return bad;
      }, L.width, L.height);
      await page.close();
      assert.deepEqual(misses.slice(0, 5), [], entry.layout + ": points without the right link");
    }
  } finally {
    await browser.close();
  }
});

test("Artikkelpuff: every point below the header belongs to a story", { skip: !puppeteer, timeout: 60000 }, async (t) => {
  const browser = await launch();
  if (!browser) return t.skip("no Chrome to launch");
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 980, height: 600 });
    const assets = path.join(__dirname, "../public/assets");
    await page.setContent('<!DOCTYPE html><html><head><style>body{margin:0}</style></head><body><div id="r"></div></body></html>');
    await page.addStyleTag({ path: path.join(assets, "puff.css") });
    await page.addScriptTag({ path: path.join(assets, "puff.js") });
    const misses = await page.evaluate(() => {
      const doc = window.PuffAd.emptyDoc();
      doc.slots.forEach((s, i) => (s.headline = "Sak " + (i + 1)));
      window.PuffAd.render(document.getElementById("r"), doc, { mode: "package", exits: true, resolve: () => "" });
      const bad = [];
      for (let y = 2; y < 600; y += 12) {
        for (let x = 2; x < 980; x += 12) {
          const a = document.elementFromPoint(x, y);
          if (!(a && a.closest("a[data-exit]"))) bad.push([x, y]);
        }
      }
      return bad;
    });
    assert.deepEqual(misses.slice(0, 5), [], "dead points in the Artikkelpuff");
  } finally {
    await browser.close();
  }
});
