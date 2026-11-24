"use strict";

/* =========================================================================
 * ntstor/package.js — the HTML5 package for a Norsk Tipping Storformat ad.
 *
 * Same contract as lib/html5.js (ad.size, top-level click variables in a
 * classic <script> in <head>, the documented javascript: exits, nothing
 * referenced that is not in the ZIP). The 980×400 is one link (clickTag);
 * the 980×600 has one per story (clickTag, clickTag2), and an empty second
 * link falls back to the first, so every exit goes somewhere.
 *
 *   <name>-980x600_F1P0G0T0R1.zip
 *     index.html                     ← markup and styles inline
 *     image-1.jpg …                  ← each photo cut to exactly its box
 *     video-1.mp4, poster-1.jpg …    ← videos at the ZIP root, cut the same way
 *     age-icon.png                   ← only with a custom mark from Innstillinger
 *     fonts/arimo-latin-400-normal.woff2
 *     fonts/arimo-latin-700-normal.woff2
 * ========================================================================= */

const html5 = require("../html5");

const EXIT_VARS = ["clickTag", "clickTag2"];
const FONT_FILES = ["arimo-latin-400-normal.woff2", "arimo-latin-700-normal.woff2"];

function escapeAttr(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function jsString(value) {
  return JSON.stringify(String(value == null ? "" : value)).replace(/</g, "\\u003c");
}

/** The javascript: exit for link n (1-based), as the ad servers document it. */
function exitHref(n) {
  return "javascript:window.open(window." + EXIT_VARS[n - 1] + ")";
}

/**
 * Give every [data-exit] anchor its documented exit. Done on the serialised
 * string because the markup comes out of Puppeteer; the anchors are our own,
 * written as `<a class="…" data-exit="n"` with no href yet.
 */
function wireExits(markup) {
  return String(markup).replace(/<a ([^>]*?)data-exit="([12])"/g, (all, before, n) => {
    return '<a href="' + exitHref(Number(n)) + '" ' + before + 'data-exit="' + n + '"';
  });
}

// As in lib/puff/package.js: once the page runs, each anchor points straight
// at its click variable (new tab), re-read on every interaction so a late ad
// server rewrite still wins. Videos are nudged to play — some hosts start
// iframes paused — and readers who ask for less motion keep the still.
const RUNTIME = `<script type="text/javascript">
  (function () {
    var names = ${JSON.stringify(EXIT_VARS)};
    var exits = document.querySelectorAll("a[data-exit]");
    function sync(a) {
      var url = window[names[Number(a.getAttribute("data-exit")) - 1]] || window.clickTag;
      if (!url) return;
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
    }
    for (var i = 0; i < exits.length; i++) {
      (function (a) {
        sync(a);
        ["mousedown", "touchstart", "contextmenu", "auxclick", "focus", "click"].forEach(function (type) {
          a.addEventListener(type, function () { sync(a); }, true);
        });
      })(exits[i]);
    }
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var videos = document.querySelectorAll("video");
    for (var v = 0; v < videos.length; v++) {
      videos[v].muted = true;
      if (still) {
        videos[v].removeAttribute("autoplay");
        videos[v].pause();
        continue;
      }
      var p = videos[v].play && videos[v].play();
      if (p && p.catch) p.catch(function () {});
    }
  })();
</script>`;

/**
 * @param {Object} p
 * @param {string} p.markup   #banner-root outerHTML from the template (package mode)
 * @param {string} p.css      ntstor.css, already pruned to the shipped fonts
 * @param {string[]} p.links  validated landing pages (an empty one → the first)
 * @param {number} p.width
 * @param {number} p.height
 * @param {string} p.background
 * @param {string} p.title
 */
function buildIndexHtml(p) {
  const links = EXIT_VARS.map((_, i) => p.links[i] || p.links[0]);
  const vars = links.map((url, i) => `  var ${EXIT_VARS[i]} = ${jsString(url)};`).join("\n");
  return `<!DOCTYPE html>
<html lang="nb">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="ad.size" content="width=${p.width},height=${p.height}">
<title>${escapeAttr(p.title)} — ${p.width}×${p.height}</title>
<script type="text/javascript">
${vars}
</script>
<style>
html, body {
  margin: 0;
  padding: 0;
  background: ${p.background};
  overflow: hidden;
  width: ${p.width}px;
  height: ${p.height}px;
}
${p.css}
</style>
</head>
<body>
${wireExits(p.markup)}
${RUNTIME}
</body>
</html>
`;
}

/** Every file of the package, index.html first. */
function packageFiles(p) {
  const css = html5.pruneFontFaces(p.css, p.fonts);
  const files = [{ name: "index.html", buffer: Buffer.from(buildIndexHtml({ ...p, css }), "utf8") }];
  for (const font of p.fonts) files.push({ name: "fonts/" + font.name, buffer: font.buffer });
  for (const file of p.files) files.push({ name: file.name, buffer: file.buffer });
  return files;
}

/** What the files weigh once unzipped — Google Ad Manager limits that too. */
function extractedBytes(files) {
  return files.reduce((sum, f) => sum + f.buffer.length, 0);
}

/**
 * @param {Object} p  buildIndexHtml() params plus
 * @param {Array<{name:string,buffer:Buffer}>} p.fonts  → fonts/<name>
 * @param {Array<{name:string,buffer:Buffer}>} p.files  → ZIP root
 * @returns {Promise<{zip:Buffer, extracted:number}>}
 */
async function buildZip(p) {
  const files = packageFiles(p);
  return { zip: await html5.zipToBuffer(files), extracted: extractedBytes(files) };
}

module.exports = { buildIndexHtml, buildZip, wireExits, exitHref, EXIT_VARS, FONT_FILES };
