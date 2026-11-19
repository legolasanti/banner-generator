/* =========================================================================
   banner.js — SINGLE SOURCE OF TRUTH for banner markup.
   Defines a global renderBanner() used by BOTH:
     • the Puppeteer templates (templates/*.html) → final PNG output
     • the in-browser live previews (public/app.js) → instant feedback
   Because the same function + banner.css produce both, the on-screen preview
   is a faithful representation of the downloaded banner.
   Plain ES5-ish global script (no modules) so it loads via <script src> in
   the Puppeteer pages too.
   ========================================================================= */
(function (global) {
  "use strict";

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clampPct(value, fallback) {
    var n = Number(value);
    if (!isFinite(n)) n = fallback;
    return Math.max(0, Math.min(100, n));
  }

  // Validate a hex colour before inlining it into a style attribute (prevents
  // CSS/style injection from the accent-colour field).
  function safeColor(value, fallback) {
    return /^#[0-9a-fA-F]{3,8}$/.test(String(value || "")) ? String(value) : fallback;
  }

  // Build the <img> for the photo area, including object-position and a
  // graceful fallback to the placeholder when there is no source.
  function mediaImg(data) {
    var src = data.imageDataUrl || data.placeholderUrl || "";
    if (!src) return ""; // no image: the .bn__media pattern shows through
    var x = clampPct(data.imagePositionX, 50);
    var y = clampPct(data.imagePositionY, 50);
    var z = Number(data.imageZoom);
    if (!isFinite(z)) z = 0;
    z = Math.max(0, Math.min(30, z));
    var scale = 1 + z / 100;
    // Zoom = scale the cover-image about the framed focal point so position +
    // zoom work together. Container overflow clips the excess.
    var style =
      "object-position:" + x + "% " + y + "%;" +
      "transform:scale(" + scale + ");" +
      "transform-origin:" + x + "% " + y + "%;";
    var img = '<img class="bn__img" alt="" src="' + src + '" style="' + style + '">';
    // A video plays over the still: the still is what shows until the video
    // runs (and stays if it never does), and it is the frame the PNG/JPEG and
    // the backup images are made from. Same framing as the photo here, since
    // the preview plays the whole master; the HTML5 package ships a video cut
    // to the frame already and drops the style (see server.js renderSpec).
    if (data.videoUrl) img += videoTag(data.videoUrl, style);
    return img;
  }

  // The one place the video element is spelled out, used by the preview and by
  // the HTML5 package. Muted + playsinline is what lets a browser autoplay it
  // inline (iOS refuses otherwise); no controls, so a click is the ad's click.
  // Starting it (and showing it only once it plays) is the page's job: the
  // package's VIDEO_START (lib/html5.js), the preview's BannerVideo.render().
  function videoTag(src, style) {
    return (
      '<video class="bn__video" src="' + escapeHtml(src) + '"' +
      (style ? ' style="' + style + '"' : "") +
      ' muted autoplay loop playsinline webkit-playsinline preload="auto"' +
      ' disablepictureinpicture disableremoteplayback aria-hidden="true"></video>'
    );
  }

  // Norsk Tipping brand mark, inlined so the badge needs no asset request and
  // stays razor sharp at every size. Keep in sync with
  // public/assets/norsktipping-icon.svg (both derive from
  // references/norsktipping-full-color.svg, wordmark removed).
  var AGE_ICON_SVG =
    '<svg class="bn__age-icon" viewBox="0 0 19.805 19.943" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
    '<polygon fill="#FFC000" points="4.048 0 0 4.076 5.856 9.972 0 15.867 4.048 19.943 13.951 9.972"/>' +
    '<polygon fill="#96D94E" points="5.856 9.972 13.951 9.972 0 4.076"/>' +
    '<polygon fill="#00A332" points="4.048 0 0 4.076 13.951 9.972"/>' +
    '<polygon fill="#FF7337" points="5.856 9.972 4.048 19.943 13.951 9.972"/>' +
    '<polygon fill="#FF7EA9" points="15.757 0 10.82 4.971 14.869 9.047 19.805 4.076"/>' +
    '<polygon fill="#EF2500" points="15.757 0 14.869 9.047 19.805 4.076"/>' +
    '<polygon fill="#00C1FF" points="19.805 15.867 14.869 10.896 10.82 14.972"/>' +
    '<polygon fill="#0058FF" points="15.757 19.943 19.805 15.867 10.82 14.972"/>' +
    "</svg>";

  // 18+ | Hjelpelinjen.no badge — REAL TEXT plus the brand mark, not one
  // flattened bitmap lockup. The old lockup was a 150×24 PNG that turned mushy
  // the moment the badge was scaled down (worst on the 190×190 Nyhetsgrid);
  // live text is rendered at the output resolution and stays legible. The part
  // before "|" is bold ("18+"), the rest regular, matching the official lockup.
  function ageBadge(data, extraClass) {
    // Only Norsk Tipping's own placements carry the mark. The ReadPeak and
    // Houseads products sell the same slots to other advertisers, where the
    // 18+/Hjelpelinjen lockup would be both wrong and misleading.
    if (data.hideAgeBadge) return "";
    var raw = String(data.ageBadgeText || "18+ | Hjelpelinjen.no").trim();
    var pipe = raw.indexOf("|");
    var text =
      pipe === -1
        ? '<span class="bn__age-rest">' + escapeHtml(raw) + "</span>"
        : '<span class="bn__age-lead">' + escapeHtml(raw.slice(0, pipe).trim()) + "</span>" +
          '<span class="bn__age-sep" aria-hidden="true">|</span>' +
          '<span class="bn__age-rest">' + escapeHtml(raw.slice(pipe + 1).trim()) + "</span>";
    // A custom mark uploaded in Innstillinger overrides the inline default.
    var icon = data.ageIconUrl
      ? '<img class="bn__age-icon" src="' + escapeHtml(data.ageIconUrl) + '" alt="">'
      : AGE_ICON_SVG;
    return (
      '<span class="bn__badge bn__age' +
      (extraClass ? " " + extraClass : "") +
      '">' +
      '<span class="bn__age-text">' +
      text +
      "</span>" +
      icon +
      "</span>"
    );
  }

  function vinnerBadge(data) {
    var text = (data.vinnersjanse || "").trim();
    if (!text) return ""; // Sport / empty → no badge at all
    return '<span class="bn__badge bn__vinner">' + escapeHtml(text) + "</span>";
  }

  function annonseBadge(data) {
    var text = data.annonseText || "Annonse";
    return '<span class="bn__badge bn__annonse">' + escapeHtml(text) + "</span>";
  }

  // "Les mer" — either a filled button or plain bold text, in the accent colour.
  // Default is plain text (button only when explicitly requested). The wording
  // is editable: real ReadPeak creatives run "Les mer her", "Sjekk utvalget
  // her" and so on, so only the default is "Les mer".
  function ctaMarkup(data) {
    var accent = safeColor(data.accentColor, "#2f2f2f");
    var size = Number(data.lesMerSize);
    if (!isFinite(size)) size = 17;
    size = Math.max(12, Math.min(28, size));
    var label = String(data.ctaText == null ? "Les mer" : data.ctaText).trim();
    if (!label) return ""; // cleared on purpose → no call to action at all
    var text = escapeHtml(label);
    if (data.lesMerStyle === "button") {
      return '<span class="bn__cta" style="background:' + accent + ";font-size:" + size + 'px">' + text + "</span>";
    }
    return (
      '<span class="bn__cta bn__cta--text" style="color:' + accent + ";font-size:" + size + 'px">' + text + "</span>"
    );
  }

  // Merkevare label. The default only applies when the field was never set at
  // all — clearing it in the form must actually clear it in the banner, so an
  // empty (or whitespace-only) value drops the element entirely instead of
  // falling back to "NORSK TIPPING" or leaving a blank line behind.
  function brandLabelMarkup(data) {
    var raw = data.brandLabel == null ? "NORSK TIPPING" : String(data.brandLabel);
    var text = raw.trim();
    if (!text) return "";
    return '<span class="bn__brandlabel">' + escapeHtml(text) + "</span>";
  }

  // "Les mer" now follows the Ingress directly (see .bn__cta in banner.css), so
  // an empty Ingress must not leave an empty flex child behind — its row gap
  // would show up as an unexplained extra step above "Les mer".
  function subtitleMarkup(data) {
    var text = String(data.subtitle == null ? "" : data.subtitle).trim();
    if (!text) return "";
    return '<p class="bn__subtitle">' + escapeHtml(text) + "</p>";
  }

  // The overlays on the ReadPeak photo: the small ANNONSE tag top-left, the
  // 18+ pill and the Vinnersjanse strip. Shared with the NT Live creative,
  // whose photo area carries exactly the same furniture.
  function readpeakOverlays(data) {
    var annonse = escapeHtml(data.annonseText || "Annonse");
    return '<span class="bn__annonse-top">' + annonse + "</span>" + ageBadge(data) + vinnerBadge(data);
  }

  // Desktop and Mobile: the Annonse pill bottom-left, 18+ top-right,
  // Vinnersjanse bottom-right.
  function standardOverlays(data) {
    return annonseBadge(data) + ageBadge(data) + vinnerBadge(data);
  }

  // Nyhetsgrid: Annonse + 18+ merged into one bar across the top of the
  // photo, Vinnersjanse only when explicitly switched on (see renderNewsgrid).
  function newsgridOverlays(data) {
    var annonse = escapeHtml(data.annonseText || "Annonse");
    var vinnerText = data.showVinnerOnNewsgrid ? String(data.vinnersjanse || "").trim() : "";
    var vinner = vinnerText ? '<span class="bn__badge bn__vinner">' + escapeHtml(vinnerText) + "</span>" : "";
    return (
      '<span class="bn__topbar">' +
      '<span class="bn__topbar-annonse">' +
      annonse +
      "</span>" +
      ageBadge(data, "bn__topbar-age") +
      "</span>" +
      vinner
    );
  }

  function renderReadpeak(data) {
    // The step above "Les mer" is an element rather than a margin so it can
    // shrink when the copy is long (see .bn__cta-gap in banner.css) — and it
    // only exists when there is a call to action to stand above.
    var ctaHtml = ctaMarkup(data);
    var cta = ctaHtml ? '<span class="bn__cta-gap" aria-hidden="true"></span>' + ctaHtml : "";
    return (
      // Image flush at the very top; Annonse + 18+ overlay the image (like
      // Desktop/Mobile), no separate top bar.
      '<div class="bn__media">' +
      mediaImg(data) +
      readpeakOverlays(data) +
      "</div>" +
      '<div class="bn__body">' +
      brandLabelMarkup(data) +
      '<h2 class="bn__headline">' +
      escapeHtml(data.headline || "Overskrift kommer her") +
      "</h2>" +
      subtitleMarkup(data) +
      cta +
      "</div>"
    );
  }

  function renderDesktopOrMobile(data) {
    return (
      '<div class="bn__media">' +
      mediaImg(data) +
      standardOverlays(data) +
      "</div>" +
      '<div class="bn__body">' +
      '<h2 class="bn__headline">' +
      escapeHtml(data.headline || "Overskrift kommer her") +
      "</h2>" +
      "</div>"
    );
  }

  // Nyhetsgrid 190×190 — the front-page news-grid placement. The image is
  // small at this size, so Annonse + 18/Hjelpelinjen are merged into one
  // full-width bar across the top of the photo (instead of two floating
  // pills) to stay legible; see the Canva reference "NT - 190x190".
  // Vinnersjanse defaults OFF here (too small to read) — only switched on
  // explicitly when fronting a jackpot ("vinnerpott"), per Monika.
  function renderNewsgrid(data) {
    return (
      '<div class="bn__media">' +
      mediaImg(data) +
      newsgridOverlays(data) +
      "</div>" +
      '<div class="bn__body">' +
      '<h2 class="bn__headline">' +
      escapeHtml(data.headline || "Overskrift kommer her") +
      "</h2>" +
      "</div>"
    );
  }

  function isHouse(type) {
    return String(type).indexOf("house-") === 0;
  }

  /* --------------------------- Houseads ---------------------------------
     abc shopping's own formats. The furniture is fixed on every size:
     ANNONSE upper-left, the abc shopping mark upper-right, white ground. The
     only editable parts are the photo and the headline, set in Noto Serif at a
     size and line count fixed per format (see formats.js / banner.css).

     One markup shape for all of them: .bn__house-row is a column on the
     upright formats (headline under the photo) and a row on the two 980-wide
     ones, 980×300 and 980×500 (headline beside it) — the direction is the only difference, so
     CSS decides it and the markup never forks. */
  function renderHouse(data) {
    // The same «Annonse»-tekst setting as every other format — the house
    // formats only differ in that they set it in caps, which is CSS's job
    // (.bn__house-annonse), not a second copy of the text.
    var annonse = escapeHtml(data.annonseText || "Annonse");
    // Absolute file:// URL from the server, page-relative in the live preview.
    var logo = data.houseLogoUrl || "assets/abc-shopping.png";
    return (
      '<div class="bn__house-head">' +
      '<span class="bn__house-annonse">' +
      annonse +
      "</span>" +
      '<img class="bn__house-logo" src="' +
      escapeHtml(logo) +
      '" alt="abc shopping">' +
      "</div>" +
      '<div class="bn__house-row">' +
      '<div class="bn__media">' +
      mediaImg(data) +
      "</div>" +
      '<div class="bn__body">' +
      '<h2 class="bn__headline">' +
      escapeHtml(data.headline || "Overskrift kommer her") +
      "</h2>" +
      "</div>" +
      "</div>"
    );
  }

  // Legacy per-format scale field names, kept so an older client (or a saved
  // request) still lands on the right format.
  var HL_SCALE_KEYS = {
    readpeak: "headlineScaleReadpeak",
    desktop: "headlineScaleDesktop",
    mobile: "headlineScaleMobile",
    newsgrid: "headlineScaleNewsgrid",
  };

  function headlineScale(data, type) {
    var scales = data.headlineScales;
    var value = scales && typeof scales === "object" ? Number(scales[type]) : NaN;
    if (!isFinite(value)) value = Number(data[HL_SCALE_KEYS[type]]);
    if (!isFinite(value)) value = Number(data.headlineScale);
    if (!isFinite(value)) value = 1;
    return value;
  }

  var RENDERERS = {
    readpeak: renderReadpeak,
    newsgrid: renderNewsgrid,
    desktop: renderDesktopOrMobile,
    mobile: renderDesktopOrMobile,
  };

  // Every house format shares one markup shape, so they are matched by prefix
  // rather than listed. Listing them meant a format added to formats.js and
  // banner.css still rendered as a Desktop banner until someone remembered to
  // name it here too — a third place to keep in sync, and a silent failure.
  function rendererFor(type) {
    if (isHouse(type)) return renderHouse;
    return RENDERERS[type] || renderDesktopOrMobile;
  }

  /**
   * Render a banner into a root element.
   * @param {HTMLElement} root
   * @param {string} type  a format type from formats.js (e.g. "readpeak",
   *                       "newsgrid", "house-panorama")
   * @param {Object} data
   */
  function renderBanner(root, type, data) {
    if (!root) return;
    data = data || {};
    var render = rendererFor(type);
    var cls = "bn bn--" + type;
    // The Houseads formats share a whole layout system (serif type, fixed
    // header, white ground); only the numbers differ, so they get one class to
    // hang the shared rules on.
    if (isHouse(type)) {
      cls += " bn--house";
      // The approved house creatives use both weights — "Spar opptil 50 %" is
      // set bold, "Gran Canarias 12 mest spektakulære designhotell" regular —
      // so it is a per-campaign choice rather than a property of the format.
      if (data.houseWeight === "regular") cls += " bn--house-regular";
    }
    // The product scopes the few rules that differ between them (a ReadPeak
    // Ingress is allowed two lines, Norsk Tipping's three).
    if (data.product) cls += " bn--p-" + String(data.product).replace(/[^a-z0-9-]/gi, "");
    var st = Number(data.subtitleScale);
    if (!isFinite(st)) st = 1;
    if (type === "readpeak" && !(data.subtitle && String(data.subtitle).trim())) {
      cls += " bn--no-ingress";
    }
    root.className = cls;
    root.style.setProperty("--hl-scale", Math.max(0.5, Math.min(2, headlineScale(data, type))));
    root.style.setProperty("--st-scale", Math.max(0.5, Math.min(2, st)));
    root.innerHTML = render(data);
  }

  global.renderBanner = renderBanner;
  // expose helpers for potential reuse/testing
  global.renderBanner.escapeHtml = escapeHtml;
  global.renderBanner.videoTag = videoTag;
  // The pieces NT Live (live.js) composes its slides from, so the regulated
  // furniture on a dynamic creative is the very same markup as on a static one.
  global.renderBanner.parts = {
    escapeHtml: escapeHtml,
    safeColor: safeColor,
    ageBadge: ageBadge,
    vinnerBadge: vinnerBadge,
    annonseBadge: annonseBadge,
    overlaysFor: function (type, data) {
      if (type === "newsgrid") return newsgridOverlays(data);
      if (type === "readpeak") return readpeakOverlays(data);
      return standardOverlays(data);
    },
  };
})(typeof window !== "undefined" ? window : this);
