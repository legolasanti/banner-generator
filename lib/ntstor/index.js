"use strict";

/* =========================================================================
 * ntstor/index.js — Norsk Tipping Storformat (980×400 / 980×600) on the
 * server: the export (backup image + HTML5 package), history and download.
 *
 * Uploads go through the Artikkelpuff's media store (lib/puff/media.js):
 * content-addressed, type decided from the bytes, served at /puff-assets/.
 *
 * Package budget:
 *   • photos only — the format's KB limit from Innstillinger (200 KB by
 *     default): the photos are re-encoded until the ZIP fits.
 *   • with video  — Google Ad Manager's 1 MB, zipped and unzipped: the photos
 *     and posters are kept modest, and the video gets what is left (encoded
 *     to fit by lib/video.js).
 *
 * History layout (history/<id>/):
 *   <name>-980x400_<code>.png|jpg    the backup image, also the thumbnail
 *   html/<name>-980x400_<code>.zip   the creative (HTML5 exports only)
 *   project.json                     the document, to reopen it in the builder
 * ========================================================================= */

const fsp = require("fs/promises");
const path = require("path");
const { pathToFileURL } = require("url");
const express = require("express");

const Stor = require("../../public/assets/ntstor.js");
const fileTags = require("../../public/assets/filetags.js");
const media = require("../puff/media");
const pkg = require("./package");

const TEMPLATE = "ntstor.html";
// Photos ship at up to 2× their box (retina), never upscaled. These are the
// steps tried, best first, until the package fits its budget.
const PHOTO_LADDER = [
  { factor: 2, quality: 84 },
  { factor: 2, quality: 76 },
  { factor: 1.5, quality: 80 },
  { factor: 1.5, quality: 70 },
  { factor: 1.25, quality: 66 },
  { factor: 1, quality: 64 },
  { factor: 1, quality: 54 },
  { factor: 1, quality: 45 },
];
// With video, the photos and posters may take at most this share of the 1 MB,
// so the video is left room to look like something.
const STILLS_SHARE_WITH_VIDEO = 0.3;
const ZIP_MARGIN_BYTES = 6 * 1024;

const safeError = (message) => Object.assign(new Error(message), { safe: true });

/**
 * @param {Object} deps
 * @param {Object} deps.store          the puff media store (lib/puff/media.js)
 * @param {string} deps.historyDir
 * @param {string} deps.publicDir
 * @param {string} deps.templatesDir
 * @param {Object} deps.imageTools     lib/image.js
 * @param {Object} deps.videoTools     lib/video.js
 * @param {number} deps.videoMaxBytes  ceiling for a package with video
 * @param {Object} deps.html5          lib/html5.js (ZIP names)
 * @param {Function} deps.getBrowser
 * @param {Function} deps.enqueue
 * @param {Function} deps.loadSettings
 * @param {Function} deps.findAgeIcon  () → {abs, ext} | null
 * @param {Function} deps.budgetFor    (settings, spec) → bytes
 * @param {Function} deps.normalizeClickUrl
 * @param {Function} deps.sanitizeFilename
 * @param {Function} deps.fileStamp
 * @param {Function} deps.saveEntry    (entry) → Promise
 */
function createNtStor(deps) {
  const { store, historyDir, publicDir, templatesDir, imageTools, videoTools, getBrowser, enqueue } = deps;
  const assetsDir = path.join(publicDir, "assets");

  // ---- validation ------------------------------------------------------------
  /**
   * The document as the export may use it: every source a stored upload of
   * the right kind, every link a valid http(s) URL. Throws a safe, Norwegian
   * message on the first problem.
   */
  async function checkDoc(input) {
    const doc = Stor.normalizeDoc(input);
    const stories = Stor.activeStories(doc);
    const multi = stories.length > 1;
    const ids = { media: [], posters: [] };
    const links = [];
    for (let i = 0; i < stories.length; i++) {
      const story = stories[i];
      const name = multi ? Stor.STORY_NAMES[i] : "Saken";
      if (story.kind === "empty") throw safeError(name + " mangler bilde eller video.");
      const id = media.idFromUrl(story.src);
      if (!id || media.kindOf(id) !== story.kind || !(await store.exists(id))) {
        throw safeError(name + ": filen finnes ikke lenger på serveren – last den opp på nytt.");
      }
      if (!(story.w > 0 && story.h > 0)) throw safeError(name + ": mangler mål for " + (story.kind === "video" ? "videoen" : "bildet") + ".");
      let poster = null;
      if (story.kind === "video") {
        poster = media.idFromUrl(story.poster);
        if (!poster || media.kindOf(poster) !== "image" || !(await store.exists(poster))) {
          throw safeError(name + ": stillbildet fra videoen mangler – velg videoen på nytt.");
        }
      }
      if (!story.headline) throw safeError(name + " mangler overskrift.");
      ids.media.push(id);
      ids.posters.push(poster);

      if (!story.link && i > 0) {
        links.push("");
        continue;
      }
      const res = deps.normalizeClickUrl(story.link);
      if (!res.ok) throw safeError(name + ": " + res.error.charAt(0).toLowerCase() + res.error.slice(1));
      links.push(res.url);
    }
    return { doc, ids, links };
  }

  // ---- rendering ----------------------------------------------------------------
  /** The document with every source as a file:// URL the template can load. */
  function forTemplate(doc, ids) {
    const fileUrl = (id) => (id ? pathToFileURL(store.abs(id)).href : "");
    return {
      ...doc,
      stories: doc.stories.map((story, i) =>
        i < ids.media.length ? { ...story, src: fileUrl(ids.media[i]), poster: fileUrl(ids.posters[i]) } : story
      ),
    };
  }

  /**
   * Screenshot the backup image and, from the same page, the package markup.
   * @returns {Promise<{shot:Buffer, markup:string|null, fit:Array}>}
   */
  async function renderPage(data, L, names, superSample) {
    const browser = await getBrowser();
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: L.width, height: L.height, deviceScaleFactor: superSample ? 2 : 1 });
      await page.evaluateOnNewDocument((d) => {
        window.__DATA__ = d;
      }, data);
      await page.goto(pathToFileURL(path.join(templatesDir, TEMPLATE)).href, { waitUntil: "load", timeout: 20000 });
      await page.waitForFunction("window.__BANNER_READY__ === true", { timeout: 15000 });
      const { error, fit } = await page.evaluate(() => ({ error: window.__BANNER_ERROR__, fit: window.__FIT__ || [] }));
      if (error) throw new Error("Storformat render error: " + error);
      await new Promise((r) => setTimeout(r, 150));
      const shot = await page.screenshot({
        type: "png",
        clip: { x: 0, y: 0, width: L.width, height: L.height },
        captureBeyondViewport: false,
      });
      const markup = names ? await page.evaluate((n) => window.__packageMarkup(n), names) : null;
      return { shot, markup, fit };
    } finally {
      await page.close().catch(() => {});
    }
  }

  // ---- package files ----------------------------------------------------------------
  /** A still (photo or poster) cut to the box at `step`. */
  async function stillFile(id, srcW, srcH, crop, box, step, name) {
    const sharp = imageTools.getSharp();
    const source = await fsp.readFile(store.abs(id));
    if (!sharp) return { name: name + "." + (media.extOf(id) === "png" ? "png" : "jpg"), buffer: source };
    // The file's own pixels decide the cut (a poster is the video's frame at
    // the browser's capture size); the crop — zoom and focus point — is the
    // same. EXIF orientations 5–8 turn the picture a quarter, as .rotate() does.
    const meta = await sharp(source).metadata();
    const turned = meta.orientation >= 5;
    const w = (turned ? meta.height : meta.width) || srcW;
    const h = (turned ? meta.width : meta.height) || srcH;
    const rect = Stor.visibleRect(w, h, box.w, box.h, crop);
    const k = Math.max(1, Math.min(step.factor, rect.width / box.w, rect.height / box.h));
    const buffer = await sharp(source)
      .rotate()
      .extract(rect)
      .resize(Math.round(box.w * k), Math.round(box.h * k), { fit: "fill" })
      .flatten({ background: "#ffffff" })
      .jpeg(imageTools.jpegOptions(step.quality))
      .toBuffer();
    return { name: name + ".jpg", buffer };
  }

  async function loadFonts() {
    return Promise.all(
      pkg.FONT_FILES.map(async (name) => ({ name, buffer: await fsp.readFile(path.join(assetsDir, "fonts", name)) }))
    );
  }

  /** The stills of every story at one ladder step, and their names. */
  async function stillsAt(doc, ids, g, step) {
    const files = [];
    const names = { image: [], video: [], poster: [] };
    for (let i = 0; i < ids.media.length; i++) {
      const story = doc.stories[i];
      const box = g.stories[i].media;
      const n = i + 1;
      if (story.kind === "image") {
        const file = await stillFile(ids.media[i], story.w, story.h, story.crop, box, step, "image-" + n);
        files.push(file);
        names.image[i] = file.name;
      } else {
        const file = await stillFile(ids.posters[i], story.w, story.h, story.crop, box, step, "poster-" + n);
        files.push(file);
        names.poster[i] = file.name;
        names.video[i] = "video-" + n + ".mp4";
      }
    }
    return { files, names };
  }

  /**
   * Build the package: stills stepped down the ladder until they fit, then
   * the videos encoded into what is left.
   */
  async function buildPackage(ctx) {
    const { doc, ids, g, L, links, settings, markupFor, title } = ctx;
    const videos = ids.media.map((id, i) => (doc.stories[i].kind === "video" ? i : -1)).filter((i) => i >= 0);
    const hasVideo = videos.length > 0;
    const budget = deps.budgetFor(settings, { label: L.label });
    const ceiling = hasVideo ? deps.videoMaxBytes : budget;
    const stillsCeiling = hasVideo ? Math.round(deps.videoMaxBytes * STILLS_SHARE_WITH_VIDEO) : ceiling;

    const css = await fsp.readFile(path.join(assetsDir, "ntstor.css"), "utf8");
    const fonts = await loadFonts();
    const icon = ctx.ageIcon ? { name: "age-icon." + ctx.ageIcon.ext, buffer: await fsp.readFile(ctx.ageIcon.abs) } : null;
    const common = { css, fonts, links, width: L.width, height: L.height, background: doc.bg, title };

    // Stills: the first ladder step that fits (or the last one, reported).
    let built = null;
    let names = null;
    let markup = null;
    for (const step of PHOTO_LADDER) {
      const stills = await stillsAt(doc, ids, g, step);
      names = { ...stills.names, ageIcon: icon ? icon.name : "" };
      markup = markup || (await markupFor(names));
      const files = stills.files.concat(icon ? [icon] : []);
      // Videos are not in yet; their size is what this leaves.
      built = { files, ...(await pkg.buildZip({ ...common, markup, files })) };
      const size = Math.max(built.zip.length, built.extracted);
      if (!stillsCeiling || size <= stillsCeiling) break;
    }

    if (hasVideo) {
      const rest = Math.max(built.zip.length, built.extracted);
      const room = ceiling - rest - ZIP_MARGIN_BYTES;
      // Split by photo area: two equal boxes share it equally.
      const areas = videos.map((i) => g.stories[i].media.w * g.stories[i].media.h);
      const total = areas.reduce((a, b) => a + b, 0);
      const clips = await Promise.all(
        videos.map(async (i, k) => {
          const story = doc.stories[i];
          const box = g.stories[i].media;
          const rect = Stor.visibleRect(story.w, story.h, box.w, box.h, story.crop);
          const buffer = await videoTools.encodeFile(store.abs(ids.media[i]), rect, { width: box.w, height: box.h }, {
            maxBytes: Math.floor((room * areas[k]) / total),
          });
          return { name: names.video[i], buffer };
        })
      );
      const files = built.files.concat(clips);
      built = { files, ...(await pkg.buildZip({ ...common, markup, files })) };
    }
    return { ...built, budget, ceiling, hasVideo, videoBytes: built.files.filter((f) => /\.mp4$/.test(f.name)).reduce((s, f) => s + f.buffer.length, 0) };
  }

  // ---- export -----------------------------------------------------------------------
  /**
   * @param {Object} body { doc, filename, outputType: "image"|"html", format: "png"|"jpeg"|"auto" }
   * @returns {Promise<{entry:Object, warnings:string[]}>}
   */
  async function exportStor(body) {
    const b = body || {};
    const { doc, ids, links } = await checkDoc(b.doc);
    const g = Stor.geometry(doc);
    const L = g.layout;
    const asHtml = b.outputType === "html";
    const settings = await deps.loadSettings();
    const format = ["png", "jpeg", "auto"].includes(b.format) ? b.format : settings.export.format;
    const now = new Date();
    const first = doc.stories[0];
    const baseName = deps.sanitizeFilename(b.filename || first.headline.split("\n")[0] || "storformat") || "storformat";
    const fileBase = settings.export.includeTimestampInFilename ? baseName + "-" + deps.fileStamp(now) : baseName;
    // Norsk Tipping's creative code, from the same answers the form shows.
    const tag = fileTags.code(doc.tags, first.headline);
    const stem = fileTags.withCode(L.fileStem, tag);
    const id = `${now.getTime()}-${baseName}-${Math.random().toString(36).slice(2, 8)}`;
    const folderAbs = path.join(historyDir, id);

    const ageIcon = await deps.findAgeIcon();
    const ageText = (settings.staticBadges && settings.staticBadges.ageBadgeText) || Stor.DEFAULT_AGE;
    const data = {
      doc: forTemplate(doc, ids),
      ageText,
      ageIcon: ageIcon ? pathToFileURL(ageIcon.abs).href : "",
    };
    const superSample = !!settings.export.superSample && imageTools.isAvailable();
    const warnings = [];

    // One page for the backup image, and a second for the package markup once
    // the package's file names are known.
    const rendered = await enqueue(() => renderPage(data, L, null, superSample));
    const markupFor = async (names) => {
      const again = await enqueue(() => renderPage(data, L, names, false));
      return again.markup;
    };

    const limit = deps.budgetFor(settings, { label: L.label });
    const resampled = await imageTools.downscale(rendered.shot, L.width, L.height);
    const image = await imageTools.encodeToBudget(resampled, { format, maxBytes: limit, jpegQuality: settings.export.jpegQuality });

    await fsp.mkdir(folderAbs, { recursive: true });
    const backupName = `${fileBase}-${stem}.${image.ext}`;
    await fsp.writeFile(path.join(folderAbs, backupName), image.buffer);

    rendered.fit.forEach((f, i) => {
      const name = rendered.fit.length > 1 ? Stor.STORY_NAMES[i] : "Teksten";
      if (!f.fits) warnings.push(name + " er for lang og blir kuttet. Kort ned overskriften eller ingressen.");
    });
    const report = {
      key: "ntstor",
      label: L.label,
      file: backupName,
      width: L.width,
      height: L.height,
      bytes: image.bytes,
      limitBytes: limit,
      note: image.note,
      fit: rendered.fit,
    };

    let htmlFiles = null;
    if (asHtml) {
      const title = first.headline.replace(/\n/g, " ").slice(0, 120);
      const built = await buildPackage({ doc, ids, g, L, links, settings, markupFor, title, ageIcon });
      const zipName = deps.html5.creativeZipName(fileBase, stem);
      await fsp.mkdir(path.join(folderAbs, "html"), { recursive: true });
      await fsp.writeFile(path.join(folderAbs, "html", zipName), built.zip);
      htmlFiles = { ntstor: "html/" + zipName };
      const size = Math.max(built.zip.length, built.extracted);
      report.htmlFile = zipName;
      report.htmlBytes = built.zip.length;
      report.htmlLimitBytes = built.ceiling;
      if (built.hasVideo) {
        report.htmlNote = "med video (" + Math.round(built.videoBytes / 1024) + " KB)" + (size > built.ceiling ? " – over 1 MB-grensen i Google Ad Manager" : "");
      } else if (built.ceiling && size > built.ceiling) {
        report.htmlNote = "over " + Math.round(built.ceiling / 1024) + " KB – bildene kan ikke komprimeres mer uten å bli synlig dårligere";
      }
      if (built.ceiling && size > built.ceiling) {
        warnings.push("HTML5-pakken er " + Math.round(size / 1024) + " KB – over grensen på " + Math.round(built.ceiling / 1024) + " KB.");
      }
    }

    await fsp.writeFile(
      path.join(folderAbs, "project.json"),
      JSON.stringify({ v: 1, doc, filename: baseName, outputType: asHtml ? "html" : "image", format }),
      "utf8"
    );

    const entry = {
      id,
      kind: "ntstor",
      product: "norsktipping",
      filename: baseName,
      fileBase,
      fileTag: tag,
      timestamp: now.toISOString(),
      headline: Stor.activeStories(doc)
        .map((s) => s.headline.replace(/\n/g, " "))
        .join(" · "),
      layout: doc.layout,
      outputType: asHtml ? "html" : "image",
      clickUrl: links[0],
      folderPath: "history/" + id + "/",
      thumbnailPath: "history/" + id + "/" + backupName,
      files: { ntstor: backupName },
      htmlFiles,
      project: "project.json",
      report: [report],
    };
    await deps.saveEntry(entry);
    return { entry, warnings };
  }

  // ---- download ---------------------------------------------------------------------
  async function sendDownload(res, entry, type) {
    const folderAbs = path.join(historyDir, entry.id);
    const rel = type === "html" ? entry.htmlFiles && entry.htmlFiles.ntstor : entry.files && entry.files.ntstor;
    if (!rel) return res.status(404).json({ error: type === "html" ? "Denne oppføringen har ingen HTML5-pakke" : "Filene finnes ikke lenger" });
    const abs = path.join(folderAbs, rel);
    const ok = await fsp.access(abs).then(() => true, () => false);
    if (!ok) return res.status(404).json({ error: "Filene finnes ikke lenger" });
    return res.download(abs, path.basename(rel));
  }

  // ---- routes -------------------------------------------------------------------------
  function register(app) {
    app.post("/api/ntstor/export", express.json({ limit: "1mb" }), async (req, res) => {
      try {
        const { entry, warnings } = await exportStor(req.body);
        res.json({ id: entry.id, report: entry.report[0], outputType: entry.outputType, warnings });
      } catch (err) {
        if (!(err && err.safe)) console.error("[ntstor:export] " + (err && err.stack ? err.stack : err));
        if (res.headersSent) return res.destroy();
        // A video that cannot be squeezed under 1 MB is the user's to fix.
        const userFacing = err && (err.safe || /kortere video|Video er ikke tilgjengelig/.test(err.message));
        res.status(userFacing ? 400 : 500).json({ error: userFacing ? err.message : "Eksporten feilet" });
      }
    });
  }

  return { register, exportStor, sendDownload, checkDoc };
}

module.exports = { createNtStor };
