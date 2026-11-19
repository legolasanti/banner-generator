"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const { createVideoTools, cropFor, outputFor, MAX_SECONDS } = require("../lib/video");
const html5 = require("../lib/html5");
const formats = require("../public/assets/formats.js");

const HAS_FFMPEG = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

/**
 * Where a box pixel lands in the source under the browser's rules
 * (object-fit: cover, object-position, transform: scale about the same point) —
 * written out the long way, as the forward transform, so it checks cropFor()
 * rather than repeating it.
 */
function browserSourcePoint(source, box, pos, bx, by) {
  const px = pos.x / 100;
  const py = pos.y / 100;
  const s = 1 + pos.zoom / 100;
  const c = Math.max(box.width / source.width, box.height / source.height);
  const ox = (box.width - source.width * c) * px;
  const oy = (box.height - source.height * c) * py;
  const originX = box.width * px;
  const originY = box.height * py;
  // Undo the scale about the origin, then the cover placement.
  const preX = originX + (bx - originX) / s;
  const preY = originY + (by - originY) / s;
  return { x: (preX - ox) / c, y: (preY - oy) / c };
}

test("cropFor matches the browser's framing of the photo", () => {
  const sources = [
    { width: 1920, height: 1080 },
    { width: 1080, height: 1920 },
    { width: 1440, height: 1440 },
  ];
  const positions = [
    { x: 50, y: 50, zoom: 0 },
    { x: 0, y: 0, zoom: 0 },
    { x: 100, y: 100, zoom: 30 },
    { x: 23, y: 71, zoom: 12 },
  ];
  for (const spec of formats.ORDER.flatMap((id) => formats.specsFor(id))) {
    for (const source of sources) {
      for (const pos of positions) {
        const crop = cropFor(source, spec.media, pos);
        const tl = browserSourcePoint(source, spec.media, pos, 0, 0);
        const br = browserSourcePoint(source, spec.media, pos, spec.media.width, spec.media.height);
        const where = `${spec.key} ${source.width}x${source.height} ${JSON.stringify(pos)}`;
        assert.ok(Math.abs(crop.x - tl.x) <= 1, "left edge " + where);
        assert.ok(Math.abs(crop.y - tl.y) <= 1, "top edge " + where);
        assert.ok(Math.abs(crop.x + crop.width - br.x) <= 1.5, "right edge " + where);
        assert.ok(Math.abs(crop.y + crop.height - br.y) <= 1.5, "bottom edge " + where);
        assert.ok(crop.x >= 0 && crop.y >= 0, "inside " + where);
        assert.ok(crop.x + crop.width <= source.width && crop.y + crop.height <= source.height, "inside " + where);
      }
    }
  }
});

test("outputFor gives even sizes at 1.5× and a bitrate floor", () => {
  for (const spec of formats.ORDER.flatMap((id) => formats.specsFor(id))) {
    const out = outputFor(spec.media);
    assert.strictEqual(out.width % 2, 0);
    assert.strictEqual(out.height % 2, 0);
    assert.ok(Math.abs(out.width - spec.media.width * 1.5) <= 1);
    assert.ok(Math.abs(out.height - spec.media.height * 1.5) <= 1);
    assert.ok(out.maxrate >= 150000);
  }
});

test("every banner product takes video", () => {
  for (const id of formats.ORDER) assert.strictEqual(formats.getProduct(id).video, true, id);
});

test("index.html starts the video only when the markup carries one", () => {
  const spec = formats.specsFor("norsktipping")[0];
  const withVideo = html5.buildIndexHtml(
    spec,
    '<div id="banner-root"><img class="bn__img" src="image.jpg"><video class="bn__video" src="video.mp4" muted></video></div>',
    "",
    "https://www.norsk-tipping.no/",
    "T"
  );
  assert.ok(withVideo.includes(html5.VIDEO_START));
  const without = html5.buildIndexHtml(spec, '<div id="banner-root"><img class="bn__img"></div>', "", "https://a.no/", "T");
  assert.ok(!without.includes("bn__video\")"));
  assert.ok(!without.includes(html5.VIDEO_START));
});

test("the read-me lists video.mp4 only for video packages", () => {
  const entries = [{ zipName: "a.zip", width: 580, height: 500 }];
  assert.ok(html5.READ_ME("a", "https://a.no/", entries, { video: true }).includes("video.mp4"));
  assert.ok(!html5.READ_ME("a", "https://a.no/", entries).includes("video.mp4"));
});

test("extractedBytes counts every file the ZIP carries", () => {
  const spec = formats.specsFor("norsktipping")[0];
  const params = {
    spec,
    markup: '<div id="banner-root"></div>',
    css: "",
    fonts: [{ name: "a.woff2", buffer: Buffer.alloc(1000) }],
    clickUrl: "https://a.no/",
    title: "T",
    photo: { name: "image.jpg", buffer: Buffer.alloc(5000) },
  };
  const without = html5.extractedBytes(params);
  assert.ok(without > 6000);
  assert.strictEqual(html5.extractedBytes({ ...params, video: { name: "video.mp4", buffer: Buffer.alloc(7000) } }), without + 7000);
});

test("ingest makes a short, silent, even-sized master; encodeForBox cuts each format", { skip: !HAS_FFMPEG }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "abc-video-"));
  try {
    // 34 s of 1280×720 at 60 fps with a sound track: longer than allowed,
    // faster than allowed, and noisy — everything the master must not be.
    const src = path.join(dir, "in.mov");
    const made = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60:duration=34",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=34",
      "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", src,
    ]);
    assert.strictEqual(made.status, 0, String(made.stderr));

    const tools = createVideoTools({ dir: path.join(dir, "store") });
    assert.deepStrictEqual(await tools.check(), { available: true, reason: "" });
    const copy = path.join(dir, "upload.tmp");
    await fsp.copyFile(src, copy);
    const info = await tools.ingest(copy);
    assert.ok(!fs.existsSync(copy), "the upload is removed");
    assert.match(info.id, /^[a-f0-9]{64}$/);
    assert.strictEqual(info.url, "/video-assets/" + info.id + ".mp4");
    assert.ok(info.trimmed);
    assert.ok(Math.abs(info.duration - MAX_SECONDS) < 0.6, "cut to 30 s, got " + info.duration);
    assert.strictEqual(info.width, 1280);
    assert.strictEqual(info.height, 720);

    const probe = spawnSync("ffprobe", [
      "-v", "error", "-show_entries", "stream=codec_type,codec_name,avg_frame_rate", "-of", "json",
      path.join(dir, "store", info.id + ".mp4"),
    ]);
    const streams = JSON.parse(String(probe.stdout)).streams;
    assert.deepStrictEqual(streams.map((s) => s.codec_type), ["video"], "no sound in the master");
    assert.strictEqual(streams[0].codec_name, "h264");
    assert.strictEqual(streams[0].avg_frame_rate, "30/1");

    // The same upload again is the same master.
    const again = path.join(dir, "upload2.tmp");
    await fsp.copyFile(src, again);
    assert.strictEqual((await tools.ingest(again)).id, info.id);

    for (const spec of formats.ORDER.flatMap((id) => formats.specsFor(id))) {
      const mp4 = await tools.encodeForBox(info.id, spec.media, { x: 30, y: 60, zoom: 10 });
      const out = path.join(dir, spec.label + ".mp4");
      await fsp.writeFile(out, mp4);
      const p = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height,codec_type", "-of", "json", out]);
      const s = JSON.parse(String(p.stdout)).streams;
      const want = outputFor(spec.media);
      assert.deepStrictEqual(
        s.map((x) => [x.codec_type, x.width, x.height]),
        [["video", want.width, want.height]],
        spec.key
      );
      // Without a budget, a 30-second clip at the quality ceiling stays small.
      assert.ok(mp4.length < 4 * 1024 * 1024, spec.key + " is " + mp4.length + " bytes");
      // faststart: the index (moov) comes before the media (mdat).
      assert.ok(mp4.indexOf("moov") < mp4.indexOf("mdat"), spec.key + " faststart");
    }

    // Under a byte budget every format fits it, even at the full 30 seconds.
    for (const spec of formats.ORDER.flatMap((id) => formats.specsFor(id))) {
      const budget = 800 * 1024;
      const mp4 = await tools.encodeForBox(info.id, spec.media, { x: 50, y: 50, zoom: 0 }, { maxBytes: budget });
      assert.ok(mp4.length <= budget, spec.key + " is " + mp4.length + " bytes, budget " + budget);
      assert.ok(mp4.indexOf("moov") < mp4.indexOf("mdat"), spec.key + " faststart");
    }
    // A budget nothing can meet says so instead of handing over a broken file.
    await assert.rejects(
      tools.encodeForBox(info.id, formats.specsFor("houseads")[0].media, { x: 50, y: 50, zoom: 0 }, { maxBytes: 60 * 1024 }),
      /kortere video/
    );

    assert.strictEqual(await tools.master("../../etc/passwd"), null);
    assert.strictEqual(await tools.master("a".repeat(64)), null);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("ingest refuses a file that is not a video", { skip: !HAS_FFMPEG }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "abc-video-"));
  try {
    const bogus = path.join(dir, "x.upload");
    await fsp.writeFile(bogus, "dette er ikke en video");
    const tools = createVideoTools({ dir: path.join(dir, "store") });
    await assert.rejects(tools.ingest(bogus), /ikke en video|ingen video/);
    assert.ok(!fs.existsSync(bogus));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
