/* =========================================================================
   ntstor.js — Norsk Tipping «Storformat»: the two large placements that sit
   beside the banners in the Norsk Tipping tab.

     980×400  «Bred»  one story: the photo on one side, the text on the other
     980×600  «Duo»   two stories side by side, each photo with its text under

   Both carry ANNONSE top-left and the 18+ | Hjelpelinjen.no lockup with the
   Norsk Tipping mark top-right, and the game's Vinnersjanse line on the photo.
   The geometry is measured from the approved Canva originals («Norsk tipping
   980x400 – test» and «980x600 – test»); the Canva typeface is not available
   to the tool, so the text is set in Arimo like every other Norsk Tipping ad.

   Text: the headline is required, the ingress optional. Each story's text has
   a fixed area; without an ingress the headline may use all of it. The
   headline shrinks until the whole block fits (fit()), and on the 980×600
   both stories end at the same size so the two read as a pair.

   One renderer for all three outputs, so they can never disagree:
     • "preview" — the builder: video plays, images are the uploads
     • "still"   — the backup image (Puppeteer): video shows its poster frame
     • "package" — the HTML5 creative: photo, poster and video are files cut
                   to exactly the box, every story is its own exit

   Loaded by the browser (global NtStor), by the Puppeteer template and by the
   server (require) for the geometry and the document rules.
   ========================================================================= */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NtStor = api;
})(typeof window !== "undefined" ? window : this, function () {
  "use strict";

  var MAX_HEADLINE = 160;
  var MAX_INGRESS = 240;
  var MAX_ZOOM = 100; // percent added on top of "cover"
  var DEFAULT_CROP = { zoom: 12, x: 50, y: 50 };
  var DEFAULT_LABEL = "ANNONSE";
  var DEFAULT_AGE = "18+ | Hjelpelinjen.no";
  var MIN_SCALE = 0.55;
  var TEXT_SCALE = { min: 0.7, max: 1.3, def: 1 };

  // Background: a white-grey by default (the Canva originals sit on white, the
  // site around them is white, so a faint grey frames the ad). White and a
  // warm grey are one click away; any hex works.
  var BACKGROUNDS = [
    { id: "#f4f4f4", name: "Lys grå" },
    { id: "#ffffff", name: "Hvit" },
    { id: "#efedea", name: "Varm grå" },
  ];
  var DEFAULT_BG = BACKGROUNDS[0].id;

  // Measured from the Canva originals, in ad pixels.
  var LAYOUTS = {
    wide: {
      key: "wide",
      name: "980×400",
      title: "Én sak · bilde og tekst side om side",
      width: 980,
      height: 400,
      label: "nt-980x400",
      fileStem: "980x400",
      stories: 1,
      margin: 24,
      header: { cy: 20, labelSize: 19, badge: 25 },
      // The photo: Canva has 528×331 from y 39. Width and height can be
      // changed; at the full 400 the photo runs from the top edge to the
      // bottom edge, and the header moves over to the text column.
      media: { y: 40, w: 528, h: 332, minW: 440, maxW: 600, minH: 260, maxH: 400, bottom: 28 },
      gap: 38, // photo ↔ text column
      head: { size: 38, lh: 1.3 },
      ingress: { size: 20, lh: 1.4, gap: 14 },
      vinner: { size: 13, inset: 10 },
    },
    duo: {
      key: "duo",
      name: "980×600",
      title: "To saker · bilde over tekst",
      width: 980,
      height: 600,
      label: "nt-980x600",
      fileStem: "980x600",
      stories: 2,
      margin: 55,
      header: { cy: 30, labelSize: 21, badge: 29 },
      // Two 400 px photos 70 px apart. The height can be changed (more photo,
      // less text, or the other way round), and the width: the pair stays
      // centred with the same 70 px between, so the side margins give.
      media: { y: 69, w: 400, h: 306, minH: 250, maxH: 340, minW: 340, maxW: 430 },
      gap: 70,
      textGap: 18, // photo ↔ text
      bottom: 28,
      head: { size: 42, lh: 1.28 },
      ingress: { size: 19, lh: 1.4, gap: 10 },
      vinner: { size: 12, inset: 10 },
    },
  };
  var LAYOUT_ORDER = ["wide", "duo"];

  var STORY_NAMES = ["Sak 1", "Sak 2"];

  // Norsk Tipping's mark — the same polygons as AGE_ICON_SVG in banner.js and
  // assets/norsktipping-icon.svg. Kept as data so the renderer can build it
  // with createElementNS (no markup strings).
  var MARK = {
    viewBox: "0 0 19.805 19.943",
    ratio: 19.805 / 19.943,
    polygons: [
      ["#FFC000", "4.048 0 0 4.076 5.856 9.972 0 15.867 4.048 19.943 13.951 9.972"],
      ["#96D94E", "5.856 9.972 13.951 9.972 0 4.076"],
      ["#00A332", "4.048 0 0 4.076 13.951 9.972"],
      ["#FF7337", "5.856 9.972 4.048 19.943 13.951 9.972"],
      ["#FF7EA9", "15.757 0 10.82 4.971 14.869 9.047 19.805 4.076"],
      ["#EF2500", "15.757 0 14.869 9.047 19.805 4.076"],
      ["#00C1FF", "19.805 15.867 14.869 10.896 10.82 14.972"],
      ["#0058FF", "15.757 19.943 19.805 15.867 10.82 14.972"],
    ],
  };

  // ---- document --------------------------------------------------------------
  function emptyStory(game) {
    return {
      kind: "empty",
      src: "",
      poster: "",
      w: 0,
      h: 0,
      crop: { zoom: 0, x: 50, y: 50 },
      name: "",
      bytes: 0,
      duration: 0,
      posterTime: 0,
      game: game ? game.id : "",
      vinnersjanse: game ? game.vinnersjanse : "",
      headline: "",
      ingress: "",
      link: "",
    };
  }

  /** A new document; `game` is the preset the stories start with. */
  function emptyDoc(game) {
    return {
      v: 1,
      layout: "wide",
      bg: DEFAULT_BG,
      label: DEFAULT_LABEL,
      flip: false,
      valign: "center",
      mediaW: LAYOUTS.wide.media.w,
      wideH: LAYOUTS.wide.media.h,
      mediaH: LAYOUTS.duo.media.h,
      duoW: LAYOUTS.duo.media.w,
      textScale: TEXT_SCALE.def,
      vinnerStyle: "strip",
      tags: {},
      stories: [emptyStory(game), emptyStory(game)],
    };
  }

  function clamp(n, min, max, fallback) {
    var v = Number(n);
    if (!isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  }

  function text(value, max) {
    return String(value == null ? "" : value)
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim()
      .slice(0, max);
  }

  function color(value, fallback) {
    var v = String(value || "").trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(v)) v = "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    return /^#[0-9a-f]{6}$/.test(v) ? v : fallback;
  }

  /** A crop: zoom 0–100 % on top of "cover", focus point x/y in 0–100 %. */
  function normalizeCrop(c) {
    var crop = c || {};
    return {
      zoom: clamp(crop.zoom, 0, MAX_ZOOM, 0),
      x: clamp(crop.x, 0, 100, 50),
      y: clamp(crop.y, 0, 100, 50),
    };
  }

  function normalizeTags(t) {
    var out = {};
    ["F", "P", "G", "R"].forEach(function (k) {
      if (t && typeof t[k] === "boolean") out[k] = t[k];
    });
    return out;
  }

  function normalizeStory(input) {
    var s = input || {};
    var kind = s.kind === "image" || s.kind === "video" ? s.kind : "empty";
    return {
      kind: kind,
      src: kind === "empty" || typeof s.src !== "string" ? "" : s.src,
      poster: kind === "video" && typeof s.poster === "string" ? s.poster : "",
      w: clamp(s.w, 0, 20000, 0),
      h: clamp(s.h, 0, 20000, 0),
      crop: normalizeCrop(s.crop),
      name: text(s.name, 120),
      bytes: clamp(s.bytes, 0, 1e10, 0),
      duration: clamp(s.duration, 0, 36000, 0),
      posterTime: clamp(s.posterTime, 0, 36000, 0),
      game: text(s.game, 40),
      vinnersjanse: text(s.vinnersjanse, 120).replace(/\n/g, " "),
      headline: text(s.headline, MAX_HEADLINE),
      ingress: text(s.ingress, MAX_INGRESS),
      link: text(s.link, 2000).replace(/\s+/g, ""),
    };
  }

  /**
   * The document with every field in range. Sources are kept as given — the
   * server checks them against its own store; the browser only ever puts its
   * own upload URLs there.
   */
  function normalizeDoc(input) {
    var d = input || {};
    var stories = Array.isArray(d.stories) ? d.stories : [];
    var wide = LAYOUTS.wide.media;
    var duo = LAYOUTS.duo.media;
    return {
      v: 1,
      layout: LAYOUTS[d.layout] ? d.layout : "wide",
      bg: color(d.bg, DEFAULT_BG),
      label: text(d.label == null ? DEFAULT_LABEL : d.label, 40).replace(/\n/g, " "),
      flip: d.flip === true,
      valign: ["top", "center", "bottom"].indexOf(d.valign) !== -1 ? d.valign : "center",
      // 980×400 photo width × height, 980×600 photo height × width.
      mediaW: Math.round(clamp(d.mediaW, wide.minW, wide.maxW, wide.w)),
      wideH: Math.round(clamp(d.wideH, wide.minH, wide.maxH, wide.h)),
      mediaH: Math.round(clamp(d.mediaH, duo.minH, duo.maxH, duo.h)),
      duoW: Math.round(clamp(d.duoW, duo.minW, duo.maxW, duo.w)),
      textScale: Math.round(clamp(d.textScale, TEXT_SCALE.min, TEXT_SCALE.max, TEXT_SCALE.def) * 100) / 100,
      vinnerStyle: ["strip", "dark", "light"].indexOf(d.vinnerStyle) !== -1 ? d.vinnerStyle : "strip",
      tags: normalizeTags(d.tags),
      stories: [0, 1].map(function (i) {
        return normalizeStory(stories[i]);
      }),
    };
  }

  /** The stories this layout shows (the 980×400 keeps story 2 for later). */
  function activeStories(doc) {
    return doc.stories.slice(0, LAYOUTS[doc.layout].stories);
  }

  // ---- geometry ----------------------------------------------------------------
  /**
   * Where everything sits for this document: the header, and per story the
   * photo box, the text box and the click area, in ad pixels.
   */
  function geometry(docInput) {
    var doc = normalizeDoc(docInput);
    var L = LAYOUTS[doc.layout];
    var boxes = [];
    var header = { labelX: L.margin, badgeRight: L.margin, cy: L.header.cy };
    if (L.key === "wide") {
      var m = L.media;
      var mw = doc.mediaW;
      var mh = doc.wideH;
      // Up to the Canva height the photo stays centred on its band; above it
      // the photo grows towards both edges and reaches them at 400.
      var extra = L.height - m.h; // the 40 px above + 28 px below
      var mediaY = mh <= m.h ? m.y + (m.h - mh) / 2 : m.y * (1 - (mh - m.h) / extra);
      var tw = L.width - 2 * L.margin - mw - L.gap;
      var mediaX = doc.flip ? L.width - L.margin - mw : L.margin;
      var textX = doc.flip ? L.margin : L.margin + mw + L.gap;
      // A photo that reaches into the header band pushes ANNONSE and the 18+
      // lockup over the text column, and the text below them.
      var headerBottom = L.header.cy + L.header.badge / 2;
      var tall = mediaY < headerBottom + 4;
      if (tall) header = { labelX: textX, badgeRight: L.width - textX - tw, cy: L.header.cy };
      var textTop = tall ? headerBottom + 14 : mediaY;
      var textBottom = Math.min(mediaY + mh, L.height - 20);
      boxes.push({
        media: { x: mediaX, y: mediaY, w: mw, h: mh },
        text: { x: textX, y: textTop, w: tw, h: textBottom - textTop, valign: doc.valign },
        hit: { x: 0, y: 0, w: L.width, h: L.height },
      });
    } else {
      var w = doc.duoW;
      var h = doc.mediaH;
      var margin = (L.width - L.gap - 2 * w) / 2;
      var textY = L.media.y + h + L.textGap;
      header = { labelX: margin, badgeRight: margin, cy: L.header.cy };
      for (var i = 0; i < L.stories; i++) {
        var x = margin + i * (w + L.gap);
        boxes.push({
          media: { x: x, y: L.media.y, w: w, h: h },
          text: { x: x, y: textY, w: w, h: L.height - L.bottom - textY, valign: "top" },
          // Each story is clickable on its whole half of the ad, margins and
          // header included, so there is no dead zone anywhere.
          hit: { x: (i * L.width) / 2, y: 0, w: L.width / 2, h: L.height },
        });
      }
    }
    return { layout: L, width: L.width, height: L.height, header: header, stories: boxes };
  }

  /**
   * Where the media sits inside its box: "cover", magnified by the zoom, and
   * slid so the focus point (x/y in %) lines up — 0 % shows the left/top
   * edge, 100 % the right/bottom one, exactly like CSS object-position.
   */
  function placement(mediaW, mediaH, boxW, boxH, crop) {
    var c = normalizeCrop(crop);
    if (!(mediaW > 0 && mediaH > 0)) return { left: 0, top: 0, width: boxW, height: boxH };
    var cover = Math.max(boxW / mediaW, boxH / mediaH);
    var scale = cover * (1 + c.zoom / 100);
    var width = mediaW * scale;
    var height = mediaH * scale;
    return { left: (boxW - width) * (c.x / 100), top: (boxH - height) * (c.y / 100), width: width, height: height };
  }

  /** The part of the source (in source pixels) the box shows. */
  function visibleRect(mediaW, mediaH, boxW, boxH, crop) {
    var p = placement(mediaW, mediaH, boxW, boxH, crop);
    var k = mediaW / p.width;
    var left = Math.max(0, Math.round(-p.left * k));
    var top = Math.max(0, Math.round(-p.top * k));
    var width = Math.min(mediaW - left, Math.round(boxW * k));
    var height = Math.min(mediaH - top, Math.round(boxH * k));
    return { left: left, top: top, width: Math.max(1, width), height: Math.max(1, height) };
  }

  /** How far (px in the box) the media can slide each way at this crop. */
  function spare(mediaW, mediaH, boxW, boxH, crop) {
    var p = placement(mediaW, mediaH, boxW, boxH, crop);
    return { x: Math.max(0, p.width - boxW), y: Math.max(0, p.height - boxH) };
  }

  /** The crop focus after dragging the media by dx/dy box pixels. */
  function panBy(mediaW, mediaH, boxW, boxH, crop, dx, dy) {
    var c = normalizeCrop(crop);
    var p = placement(mediaW, mediaH, boxW, boxH, c);
    var spareX = p.width - boxW;
    var spareY = p.height - boxH;
    return {
      zoom: c.zoom,
      x: spareX > 0.5 ? clamp(c.x - (dx / spareX) * 100, 0, 100, 50) : 50,
      y: spareY > 0.5 ? clamp(c.y - (dy / spareY) * 100, 0, 100, 50) : 50,
    };
  }

  /** The 18+ text split into the part in the circle and the rest. */
  function ageParts(raw) {
    var s = String(raw == null || !String(raw).trim() ? DEFAULT_AGE : raw).trim();
    var pipe = s.indexOf("|");
    if (pipe === -1) return { lead: "", rest: s };
    var lead = s.slice(0, pipe).trim();
    var rest = s.slice(pipe + 1).trim();
    // Only a short mark («18+») fits the circle; anything longer is text.
    if (lead.length > 4) return { lead: "", rest: lead + " " + rest };
    return { lead: lead, rest: rest };
  }

  // ---- DOM -----------------------------------------------------------------------
  function el(tag, cls, parent) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (parent) parent.appendChild(node);
    return node;
  }

  function px(n) {
    return Math.round(n * 1000) / 1000 + "px";
  }

  function setBox(node, box) {
    node.style.left = px(box.x);
    node.style.top = px(box.y);
    node.style.width = px(box.w);
    if (box.h != null) node.style.height = px(box.h);
  }

  /** Text with its line breaks kept and nothing else interpreted. */
  function fillText(node, value) {
    while (node.firstChild) node.removeChild(node.firstChild);
    String(value || "")
      .split("\n")
      .forEach(function (line, i) {
        if (i) node.appendChild(document.createElement("br"));
        node.appendChild(document.createTextNode(line));
      });
  }

  function markSvg(size) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ns__mark");
    svg.setAttribute("viewBox", MARK.viewBox);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", String(Math.round(size * MARK.ratio * 100) / 100));
    svg.setAttribute("height", String(size));
    MARK.polygons.forEach(function (p) {
      var poly = document.createElementNS(ns, "polygon");
      poly.setAttribute("fill", p[0]);
      poly.setAttribute("points", p[1]);
      svg.appendChild(poly);
    });
    return svg;
  }

  /** 18+ in a black circle, «Hjelpelinjen.no», the Norsk Tipping mark. */
  function ageBadge(parent, L, header, opts) {
    var hgt = L.header.badge;
    var parts = ageParts(opts.ageText);
    var badge = el("span", "ns__age", parent);
    badge.style.right = px(header.badgeRight);
    badge.style.top = px(header.cy - hgt / 2);
    badge.style.height = px(hgt);
    badge.style.gap = px(hgt * 0.3);
    if (parts.lead) {
      var circle = el("span", "ns__age-circle", badge);
      circle.style.width = px(hgt);
      circle.style.height = px(hgt);
      circle.style.fontSize = px(hgt * 0.42);
      circle.textContent = parts.lead;
    }
    var rest = el("span", "ns__age-text", badge);
    rest.style.fontSize = px(hgt * 0.72);
    rest.textContent = parts.rest;
    var mark = opts.ageIcon;
    if (mark) {
      var img = el("img", "ns__mark ns__mark--img", badge);
      img.alt = "";
      img.setAttribute("src", mark);
      img.style.height = px(hgt);
    } else {
      badge.appendChild(markSvg(hgt));
    }
    return badge;
  }

  function mediaNode(story, box, mode, resolve, index) {
    if (story.kind === "empty") {
      var ph = el("div", "ns__empty");
      ph.textContent = Math.round(box.w) + "×" + Math.round(box.h);
      return ph;
    }
    // In the package the photo, the poster and the video are already cut to
    // exactly what the box shows.
    var baked = mode === "package";
    var place = baked ? { left: 0, top: 0, width: box.w, height: box.h } : placement(story.w, story.h, box.w, box.h, story.crop);
    var node;
    if (story.kind === "video" && mode !== "still") {
      node = el("video", "ns__img");
      node.muted = true;
      node.defaultMuted = true;
      node.loop = true;
      node.autoplay = true;
      node.playsInline = true;
      // Attributes as well as properties: the package is serialised markup.
      ["muted", "loop", "autoplay", "playsinline"].forEach(function (a) {
        node.setAttribute(a, "");
      });
      node.setAttribute("preload", "auto");
      node.setAttribute("aria-hidden", "true");
      var poster = resolve("poster", story, index);
      if (poster) node.setAttribute("poster", poster);
      node.setAttribute("src", resolve("video", story, index));
    } else {
      node = el("img", "ns__img");
      node.alt = "";
      node.draggable = false;
      var src = story.kind === "video" ? resolve("poster", story, index) : resolve("image", story, index);
      if (src) node.setAttribute("src", src);
    }
    node.style.left = px(place.left);
    node.style.top = px(place.top);
    node.style.width = px(place.width);
    node.style.height = px(place.height);
    return node;
  }

  function defaultResolve(kind, story) {
    return kind === "poster" ? story.poster : story.src;
  }

  /**
   * Draw the ad into `root` (emptied first).
   *
   * @param {HTMLElement} root
   * @param {Object} doc       normalizeDoc() shape
   * @param {Object} [opts]
   * @param {"preview"|"still"|"package"} [opts.mode]
   * @param {Function} [opts.resolve]  (kind "image"|"video"|"poster", story, index) → URL
   * @param {boolean} [opts.exits]     links: the whole ad (980×400), or one per story
   * @param {string} [opts.ageText]    settings: «18+ | Hjelpelinjen.no»
   * @param {string} [opts.ageIcon]    a custom mark from Innstillinger (URL), or ""
   * @param {string} [opts.placeholder] headline shown while the field is empty
   */
  function render(root, docInput, opts) {
    var o = opts || {};
    var mode = o.mode || "preview";
    var resolve = o.resolve || defaultResolve;
    var doc = normalizeDoc(docInput);
    var g = geometry(doc);
    var L = g.layout;
    while (root.firstChild) root.removeChild(root.firstChild);
    root.className = "ns ns--" + L.key + " ns--vinner-" + doc.vinnerStyle;
    root.style.width = L.width + "px";
    root.style.height = L.height + "px";
    root.style.background = doc.bg;

    // The 980×400 is one story, so the whole ad is one link. The 980×600 has
    // a link per story; the header goes with the first.
    var single = L.stories === 1;
    var frame = o.exits && single ? el("a", "ns__exit", root) : root;
    if (o.exits && single) frame.setAttribute("data-exit", "1");

    // The header is never a link of its own: on the 980×400 it sits inside
    // the one exit, on the 980×600 a click on it falls through to the story
    // whose half it is on.
    var head = el("div", "ns__head", frame);
    var label = el("span", "ns__label", head);
    label.textContent = doc.label || DEFAULT_LABEL;
    label.style.left = px(g.header.labelX);
    label.style.top = px(g.header.cy - L.header.labelSize * 0.6);
    label.style.fontSize = px(L.header.labelSize);
    label.style.lineHeight = px(L.header.labelSize * 1.2);
    ageBadge(head, L, g.header, o);

    activeStories(doc).forEach(function (story, i) {
      var box = g.stories[i];
      var item = el(o.exits && !single ? "a" : "div", "ns__item", frame);
      item.setAttribute("data-story", String(i));
      if (o.exits && !single) {
        item.setAttribute("data-exit", String(i + 1));
        var hit = el("span", "ns__hit", item);
        setBox(hit, box.hit);
      }

      var media = el("div", "ns__media", item);
      setBox(media, box.media);
      media.appendChild(mediaNode(story, box.media, mode, resolve, i));
      if (story.vinnersjanse) {
        var vin = el("span", "ns__vinner", media);
        vin.textContent = story.vinnersjanse;
        vin.style.fontSize = px(L.vinner.size);
        vin.style.right = px(L.vinner.inset);
        vin.style.bottom = px(L.vinner.inset);
        vin.style.maxWidth = px(box.media.w - 2 * L.vinner.inset);
      }

      var txt = el("div", "ns__text ns__text--" + box.text.valign, item);
      setBox(txt, box.text);
      var hl = el("p", "ns__headline", txt);
      var headline = story.headline || (mode === "preview" ? o.placeholder || "" : "");
      fillText(hl, headline);
      hl.classList.toggle("is-placeholder", !story.headline && !!headline);
      if (story.ingress) {
        var ing = el("p", "ns__ingress", txt);
        fillText(ing, story.ingress);
      }
      applyScale(txt, L, doc.textScale, 1);
    });
    return doc;
  }

  function applyScale(txt, L, headScale, ingressScale) {
    var hl = txt.querySelector(".ns__headline");
    var ing = txt.querySelector(".ns__ingress");
    hl.style.fontSize = px(L.head.size * headScale);
    hl.style.lineHeight = px(L.head.size * headScale * L.head.lh);
    if (ing) {
      ing.style.fontSize = px(L.ingress.size * ingressScale);
      ing.style.lineHeight = px(L.ingress.size * ingressScale * L.ingress.lh);
      ing.style.marginTop = px(L.ingress.gap * Math.min(1, headScale));
    }
  }

  /**
   * Fit every story's text into its area: the headline shrinks from the
   * chosen size (down to 55 %), then the ingress (down to 80 %). On the
   * 980×600 both stories end at the smaller of the two sizes, so they read as
   * a pair. Needs the fonts loaded to measure right.
   *
   * @returns {Array<{scale:number, fits:boolean, ingressScale:number}>}
   */
  function fit(root, docInput) {
    var doc = normalizeDoc(docInput);
    var L = LAYOUTS[doc.layout];
    var texts = root.querySelectorAll(".ns__text");
    var start = doc.textScale;
    var results = [];
    var fitsAt = function (txt, s, si) {
      applyScale(txt, L, s, si);
      // Layout height, not scrollHeight: Arimo's descenders reach past the
      // line box and would read as overflow on a text that fits.
      var used = 0;
      for (var c = 0; c < txt.children.length; c++) {
        var child = txt.children[c];
        used += child.offsetHeight + (parseFloat(child.style.marginTop) || 0);
      }
      return used <= txt.offsetHeight + 1;
    };
    for (var i = 0; i < texts.length; i++) {
      var txt = texts[i];
      var s = start;
      var si = 1;
      while (!fitsAt(txt, s, si) && s > MIN_SCALE + 0.001) s = Math.max(MIN_SCALE, Math.round((s - 0.02) * 100) / 100);
      while (!fitsAt(txt, s, si) && si > 0.801) si = Math.max(0.8, Math.round((si - 0.05) * 100) / 100);
      results.push({ scale: s, ingressScale: si, fits: fitsAt(txt, s, si) });
    }
    if (results.length > 1) {
      var shared = Math.min.apply(null, results.map(function (r) { return r.scale; }));
      var sharedIngress = Math.min.apply(null, results.map(function (r) { return r.ingressScale; }));
      for (var j = 0; j < texts.length; j++) {
        results[j] = { scale: shared, ingressScale: sharedIngress, fits: fitsAt(texts[j], shared, sharedIngress) };
      }
    }
    return results.map(function (r) {
      return { scale: r.scale / start, size: r.scale, ingressScale: r.ingressScale, fits: r.fits };
    });
  }

  return {
    LAYOUTS: LAYOUTS,
    LAYOUT_ORDER: LAYOUT_ORDER,
    BACKGROUNDS: BACKGROUNDS,
    DEFAULT_BG: DEFAULT_BG,
    DEFAULT_LABEL: DEFAULT_LABEL,
    DEFAULT_AGE: DEFAULT_AGE,
    STORY_NAMES: STORY_NAMES,
    MAX_HEADLINE: MAX_HEADLINE,
    MAX_INGRESS: MAX_INGRESS,
    MAX_ZOOM: MAX_ZOOM,
    DEFAULT_CROP: DEFAULT_CROP,
    TEXT_SCALE: TEXT_SCALE,
    emptyDoc: emptyDoc,
    emptyStory: emptyStory,
    normalizeDoc: normalizeDoc,
    normalizeCrop: normalizeCrop,
    activeStories: activeStories,
    geometry: geometry,
    placement: placement,
    visibleRect: visibleRect,
    spare: spare,
    panBy: panBy,
    ageParts: ageParts,
    render: render,
    fit: fit,
  };
});
