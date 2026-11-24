"use strict";

/* =========================================================================
 * video.js — video for the banner builder (HTML5 only).
 *
 * An uploaded video goes through ffmpeg twice:
 *
 *   1. ingest()  — once per upload: turned into a "master" (H.264 MP4, no
 *      sound, at most 30 seconds and 1920 px on the long side, rotation baked
 *      in). Every browser plays it, so the same file drives the live previews
 *      and the still-frame picker, and every later step starts from known
 *      dimensions instead of whatever a phone wrote into the container.
 *
 *   2. encodeForBox() — per format, per generation: cut from the master to
 *      EXACTLY the part of the frame the banner shows, and encoded small. The
 *      cut is the one the browser makes of the photo (object-fit: cover,
 *      object-position, transform: scale about the same point — see
 *      mediaImg() in public/assets/banner.js), computed by cropFor() below.
 *      Shipping the visible part only keeps the ZIP a fraction of the size.
 *
 * ffmpeg is a program on the machine, not an npm package. Without it the tool
 * still works; only the video upload says it is unavailable.
 * ========================================================================= */

const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

// A display creative, not a film: IAB and the ad servers expect in-banner
// video to stay within 30 seconds. Longer uploads are cut, and the UI says so.
const MAX_SECONDS = 30;
// Long side of the master. A 30 % zoom on the 580-wide desktop at the 1.5×
// output below needs ~1130 px, so 1920 leaves room without carrying 4K around.
const MASTER_LONG_SIDE = 1920;
const MAX_FPS = 30;
// Output resolution relative to the ad size: sharper than 1× on retina screens,
// about half the bytes of 2×.
const OUTPUT_SCALE = 1.5;
// Ceiling on the video bitrate per output pixel per frame (at 25 fps): keeps a
// 30-second desktop video near 2 MB; the smallest format gets a floor so it is
// not starved into blocks.
const BITS_PER_PIXEL = 0.05;
const MIN_BITRATE = 150000;
// Under a byte budget: when it allows less than this share of the ceiling,
// encode at 1× instead of 1.5×; below the floor the clip cannot look like
// anything and the encode gives up with a clear message instead.
const LOW_RATE_SHARE = 0.4;
const MIN_BUDGET_BITRATE = 40000;
const ENCODE_TIMEOUT_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30 * 1000;

const ID_RE = /^[a-f0-9]{64}$/;

/** Run a program, collect stderr, reject on a non-zero exit or the timeout. */
function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      reject(err);
      return;
    }
    const out = [];
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => {
      // Only the tail matters for an error message; ffmpeg is chatty.
      err = (err + chunk.toString()).slice(-4000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve(Buffer.concat(out));
      const why = signal ? "avbrutt (" + signal + ")" : "kode " + code;
      reject(new Error(bin + " feilet, " + why + ": " + err.trim().split("\n").slice(-3).join(" ")));
    });
  });
}

function even(n) {
  return Math.max(2, 2 * Math.round(n / 2));
}

/**
 * The part of a source frame (sw×sh at sx,sy, in source pixels) that a box
 * shows when the source is laid in with object-fit: cover, object-position
 * x% y% and transform: scale(1 + zoom/100) about x% y% — mediaImg() in
 * banner.js. Pure, so the browser's crop and ffmpeg's crop can be tested to be
 * the same thing.
 *
 * @param {{width:number,height:number}} source  frame size in pixels
 * @param {{width:number,height:number}} box     the banner's photo area
 * @param {{x:number,y:number,zoom:number}} pos  0–100, 0–100, 0–30
 * @returns {{x:number,y:number,width:number,height:number}} integers, inside the frame
 */
function cropFor(source, box, pos) {
  const px = Math.max(0, Math.min(100, Number(pos.x))) / 100;
  const py = Math.max(0, Math.min(100, Number(pos.y))) / 100;
  const s = 1 + Math.max(0, Math.min(30, Number(pos.zoom) || 0)) / 100;
  const cover = Math.max(box.width / source.width, box.height / source.height);
  // Where cover + object-position put the image, in box pixels.
  const offX = (box.width - source.width * cover) * px;
  const offY = (box.height - source.height * cover) * py;
  // The scale keeps the point at x%,y% of the box fixed, so the box sees the
  // pre-scale region of size box/s that starts at P·(1 − 1/s).
  const startX = box.width * px * (1 - 1 / s);
  const startY = box.height * py * (1 - 1 / s);
  const width = Math.min(source.width, Math.round(box.width / s / cover));
  const height = Math.min(source.height, Math.round(box.height / s / cover));
  const x = Math.round((startX - offX) / cover);
  const y = Math.round((startY - offY) / cover);
  return {
    x: Math.max(0, Math.min(source.width - width, x)),
    y: Math.max(0, Math.min(source.height - height, y)),
    width,
    height,
  };
}

/** Output size and bitrate ceiling for one photo area, at `scale` × its size. */
function outputFor(box, scale = OUTPUT_SCALE) {
  const width = even(box.width * scale);
  const height = even(box.height * scale);
  const maxrate = Math.max(MIN_BITRATE, Math.round(width * height * 25 * BITS_PER_PIXEL));
  return { width, height, maxrate };
}

/** Frame rate as a number from ffprobe's "30000/1001". */
function parseRate(value) {
  const [num, den] = String(value || "").split("/").map(Number);
  if (!num) return 0;
  return den ? num / den : num;
}

/**
 * @param {{dir:string, ffmpeg?:string, ffprobe?:string}} opts
 */
function createVideoTools(opts) {
  const dir = opts.dir;
  const ffmpeg = opts.ffmpeg || process.env.FFMPEG_PATH || "ffmpeg";
  const ffprobe = opts.ffprobe || process.env.FFPROBE_PATH || "ffprobe";
  let availability = null;

  /** Whether ffmpeg (with an H.264 encoder) and ffprobe can be run. Cached. */
  function check() {
    if (!availability) {
      availability = Promise.all([
        run(ffmpeg, ["-hide_banner", "-encoders"], PROBE_TIMEOUT_MS),
        run(ffprobe, ["-version"], PROBE_TIMEOUT_MS),
      ]).then(
        ([encoders]) =>
          /libx264/.test(encoders.toString())
            ? { available: true, reason: "" }
            : { available: false, reason: "ffmpeg mangler H.264-koderen (libx264)" },
        () => ({ available: false, reason: "ffmpeg er ikke installert på maskinen som kjører ABC design" })
      );
    }
    return availability;
  }

  async function probe(file) {
    const raw = await run(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file],
      PROBE_TIMEOUT_MS
    );
    let info;
    try {
      info = JSON.parse(raw.toString());
    } catch {
      throw new Error("Kunne ikke lese videoen");
    }
    const stream = (info.streams || []).find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
    if (!stream || !stream.width || !stream.height) throw new Error("Filen inneholder ingen video");
    const duration = Number(stream.duration) || Number(info.format && info.format.duration) || 0;
    return {
      width: stream.width,
      height: stream.height,
      duration,
      fps: parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate),
    };
  }

  function masterPath(id) {
    return path.join(dir, id + ".mp4");
  }

  async function hashFile(file) {
    const hash = crypto.createHash("sha256");
    await new Promise((resolve, reject) => {
      fs.createReadStream(file).on("data", (c) => hash.update(c)).on("end", resolve).on("error", reject);
    });
    return hash.digest("hex");
  }

  async function describe(id, sourceDuration) {
    const info = await probe(masterPath(id));
    return {
      id,
      url: "/video-assets/" + id + ".mp4",
      width: info.width,
      height: info.height,
      duration: Math.round(info.duration * 100) / 100,
      // How long the upload was, so the UI can say it was cut.
      sourceDuration: Math.round((sourceDuration || info.duration) * 100) / 100,
      trimmed: (sourceDuration || 0) > MAX_SECONDS + 0.05,
      maxSeconds: MAX_SECONDS,
    };
  }

  /**
   * Turn an uploaded file into a master. The same upload twice is one master:
   * the id is the hash of the uploaded bytes.
   *
   * @param {string} tmpFile  the upload on disk; always removed afterwards
   */
  async function ingest(tmpFile) {
    try {
      const status = await check();
      if (!status.available) throw new Error("Video er ikke tilgjengelig: " + status.reason);
      await fsp.mkdir(dir, { recursive: true });
      let source;
      try {
        source = await probe(tmpFile);
      } catch (err) {
        throw new Error(
          /ingen video/.test(err.message) ? err.message : "Filen er ikke en video ffmpeg kan lese (prøv MP4 eller MOV)"
        );
      }
      if (!(source.duration > 0.2)) throw new Error("Videoen er for kort");
      const id = await hashFile(tmpFile);
      const target = masterPath(id);
      const exists = await fsp.stat(target).then(() => true, () => false);
      if (!exists) {
        const filters = [
          // Long side to at most MASTER_LONG_SIDE, never enlarged, even sizes
          // (H.264 4:2:0 needs them). ffmpeg has already applied any rotation.
          `scale='if(gte(iw,ih),min(${MASTER_LONG_SIDE},iw),-2)':'if(gte(iw,ih),-2,min(${MASTER_LONG_SIDE},ih))'`,
          "scale=trunc(iw/2)*2:trunc(ih/2)*2",
          "setsar=1",
        ];
        if (source.fps > MAX_FPS + 0.5) filters.push("fps=" + MAX_FPS);
        const partial = target + ".part.mp4";
        await run(
          ffmpeg,
          [
            "-hide_banner", "-y", "-i", tmpFile,
            "-t", String(MAX_SECONDS),
            "-map", "0:v:0", "-an", "-sn", "-dn",
            "-vf", filters.join(","),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            partial,
          ],
          ENCODE_TIMEOUT_MS
        );
        await fsp.rename(partial, target);
      }
      return describe(id, source.duration);
    } finally {
      await fsp.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  /** The master for an id, or null when the id is malformed or gone. */
  async function master(id) {
    if (!ID_RE.test(String(id || ""))) return null;
    const file = masterPath(id);
    if (!(await fsp.stat(file).then(() => true, () => false))) return null;
    const info = await probe(file);
    // Touch it, so the clean-up below counts from the last use, not the upload.
    const now = new Date();
    await fsp.utimes(file, now, now).catch(() => {});
    return { id, file, ...info };
  }

  /** One ffmpeg pass: the crop scaled to `size`, at a bitrate ceiling or target. */
  async function encodeOnce(src, crop, size, rate) {
    // MP4 with the index up front (faststart, so playback starts before the
    // file is in) needs a seekable output, so it goes through a temp file.
    const tmp = path.join(dir, `${src.id}-${size.width}x${size.height}-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.tmp.mp4`);
    // Under a byte budget the bitrate is the target itself (average bitrate,
    // capped); otherwise constant quality with a ceiling.
    const rateArgs = rate.target
      ? ["-b:v", String(rate.target), "-maxrate", String(Math.round(rate.target * 1.3)), "-bufsize", String(rate.target * 2)]
      : ["-crf", "25", "-maxrate", String(rate.max), "-bufsize", String(rate.max * 2)];
    try {
      await run(
        ffmpeg,
        [
          "-hide_banner", "-y", "-i", src.file,
          "-t", String(MAX_SECONDS),
          "-an",
          "-vf", `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},scale=${size.width}:${size.height}:flags=lanczos,setsar=1`,
          "-c:v", "libx264", "-preset", "slow", "-profile:v", "main",
          ...rateArgs,
          "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-tag:v", "avc1",
          tmp,
        ],
        ENCODE_TIMEOUT_MS
      );
      return await fsp.readFile(tmp);
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }

  /**
   * One format's video: the visible part of the master, at the output size.
   *
   * With `maxBytes` the file is made to fit it: the bitrate is what the budget
   * allows over the clip's length (never more than the quality ceiling), and
   * if the encoder still overshoots, the clip is encoded again at a bitrate
   * cut by the overshoot. A budget too tight for 1.5× drops to 1× first —
   * fewer, cleaner pixels beat more, blockier ones.
   *
   * @param {{maxBytes?:number}} [limits]
   * @returns {Promise<Buffer>} MP4
   */
  async function encodeForBox(id, box, pos, limits) {
    const src = await master(id);
    if (!src) throw new Error("Videoen finnes ikke lenger på serveren – last den opp på nytt");
    return fitEncode(src, cropFor(src, box, pos), box, limits && limits.maxBytes);
  }

  /**
   * Any video file on disk (not a master): `rect` is the part of the frame to
   * keep, in source pixels; the rest as encodeForBox(). Used by layouts that
   * compute their own crop (Storformat).
   *
   * @param {string} file
   * @param {{left:number,top:number,width:number,height:number}} rect
   * @param {{width:number,height:number}} box
   * @param {{maxBytes?:number}} [limits]
   */
  async function encodeFile(file, rect, box, limits) {
    const status = await check();
    if (!status.available) throw new Error("Video er ikke tilgjengelig: " + status.reason);
    const info = await probe(file);
    const crop = {
      x: Math.max(0, Math.round(rect.left)),
      y: Math.max(0, Math.round(rect.top)),
      width: Math.max(2, Math.round(rect.width)),
      height: Math.max(2, Math.round(rect.height)),
    };
    crop.width = Math.min(crop.width, info.width - crop.x);
    crop.height = Math.min(crop.height, info.height - crop.y);
    const id = crypto.createHash("sha1").update(file).digest("hex").slice(0, 16);
    await fsp.mkdir(dir, { recursive: true });
    return fitEncode({ id, file, duration: Math.min(info.duration, MAX_SECONDS) }, crop, box, limits && limits.maxBytes);
  }

  async function fitEncode(src, crop, box, maxBytes) {
    if (!maxBytes) {
      const out = outputFor(box);
      return encodeOnce(src, crop, out, { max: out.maxrate });
    }
    const seconds = Math.max(1, src.duration || MAX_SECONDS);
    // The MP4 container (index, headers) costs a little on top of the stream.
    const fits = (bytes) => Math.floor(((bytes - 8 * 1024) * 8) / seconds);
    let out = outputFor(box);
    if (fits(maxBytes) < out.maxrate * LOW_RATE_SHARE) out = outputFor(box, 1);
    let target = Math.min(out.maxrate, Math.floor(fits(maxBytes) * 0.92));
    for (let attempt = 0; attempt < 4; attempt++) {
      if (target < MIN_BUDGET_BITRATE) break;
      const mp4 = await encodeOnce(src, crop, out, { target });
      if (mp4.length <= maxBytes) return mp4;
      target = Math.floor(target * (maxBytes / mp4.length) * 0.9);
    }
    throw new Error(
      "Videoen er for lang til å holde pakken under " +
        Math.round(maxBytes / 1024) +
        " KB i dette formatet. Bruk en kortere video."
    );
  }

  /** Remove masters nobody has used for `days`. History keeps its own copies. */
  async function cleanup(days) {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const names = await fsp.readdir(dir).catch(() => []);
    await Promise.all(
      names.map(async (name) => {
        const file = path.join(dir, name);
        const stat = await fsp.stat(file).catch(() => null);
        if (stat && stat.isFile() && stat.mtimeMs < cutoff) await fsp.rm(file, { force: true }).catch(() => {});
      })
    );
  }

  return { check, ingest, master, encodeForBox, encodeFile, cleanup, isValidId: (id) => ID_RE.test(String(id || "")) };
}

// The ceiling for an HTML5 package with video. Google Ad Manager: "An HTML5
// bundle or the total size of extracted files cannot exceed 1MB"
// (support.google.com/admanager/answer/7046902) — counted here as 1,000,000
// bytes, the reading that is safe either way.
const PACKAGE_MAX_BYTES = 1000 * 1000;

module.exports = { createVideoTools, cropFor, outputFor, MAX_SECONDS, PACKAGE_MAX_BYTES };
