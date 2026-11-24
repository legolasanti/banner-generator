/* =========================================================================
   app.js — ABC design frontend.
   No framework. Talks to the Express API, drives the live previews via the
   shared window.renderBanner(), handles upload + drag-to-reframe, history and
   settings. Live previews use the SAME renderer as the final PNG output.
   ========================================================================= */
(function () {
  "use strict";

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  const CUSTOM = "__custom__";
  const DEFAULTS = {
    gamePresets: [
      { id: "vikinglotto", label: "Vikinglotto", vinnersjanse: "Vinnersjanse 1.premie 1:61 mill. per rekke" },
      { id: "eurojackpot", label: "Eurojackpot", vinnersjanse: "Vinnersjanse 1.premie 1:140 mill. per rekke" },
      { id: "lotto", label: "Lotto", vinnersjanse: "Vinnersjanse 1.premie 1:5,4 mill. per rekke" },
      { id: "sport", label: "Sport (ingen vinnersjanse)", vinnersjanse: "" },
    ],
    staticBadges: { annonseText: "Annonse", ageBadgeText: "18+ | Hjelpelinjen.no" },
    export: {
      jpegQuality: 92,
      includeTimestampInFilename: false,
      format: "png",
      maxFileSizeKb: 200,
      formatLimits: {},
      superSample: true,
    },
  };

  // The product registry, shared verbatim with the server (assets/formats.js).
  const F = window.BannerFormats;
  // Norsk Tipping's creative code at the end of the filename (assets/filetags.js).
  const TAGS = window.BannerFileTags;

  const state = {
    // Which product tab is open. Decides the formats, the visible fields and
    // the furniture drawn on the banner itself.
    product: F.DEFAULT_PRODUCT,
    // Houseads: "bannere" (the six formats) or "puff" (the 980×600 Artikkelpuff).
    houseMode: "bannere",
    // Norsk Tipping: "bannere" (the three formats) or "stor" (980×400 / 980×600).
    ntMode: "bannere",
    settings: JSON.parse(JSON.stringify(DEFAULTS)),
    imageDataUrl: null,
    imageBlob: null,
    imageName: "bilde.png",
    // Video: the master the server made ({ id, url, duration,
    // … }, see lib/video.js) — the still above is a frame picked from it.
    video: null,
    videoName: "",
    videoSize: 0,
    videoTime: 0,
    videoGrabber: null,
    // The upload in flight ({ abort }), and whether one is running at all.
    videoUpload: null,
    videoBusy: false,
    // From /api/settings: can this server make video at all (ffmpeg present)?
    videoStatus: null,
    posX: 50,
    posY: 50,
    zoom: 0,
    // The photo's own pixel size, for the crop maths (builder/crop.js) and
    // the «Lav oppløsning» warning.
    imgW: 0,
    imgH: 0,
    // Where the photo also lives on the server (the puff media store), so a
    // reload or Historikk can bring it back: { url, name, size }.
    imageRef: null,
    // Headline scale per "<product>:<format type>" — ReadPeak's 308×380 and
    // Norsk Tipping's are the same box but different campaigns, so they keep
    // their own setting.
    hl: {},
    // Formats on "Auto" text size, same keys as `hl`. Only formats with an
    // autoFit rule (the house formats) can be; missing = on.
    hlAuto: {},
    // Last auto-fit result per format type, for the preview warnings.
    fit: {},
    // Kept per product: Norsk Tipping's label is always the same, ReadPeak
    // carries whichever advertiser bought the placement.
    brandLabels: {},
    downloadSets: {},
    subtitleScale: 1,
    lesMerSize: 17,
    resolution: 1,
    format: "png",
    lesMerStyle: "text",
    accentColor: "#2f2f2f",
    ctaText: "Les mer",
    houseWeight: "bold",
    ageIcon: null, // { path, version } when a custom mark has been uploaded
    lastBlobUrl: null,
    outputType: "image", // "image" (PNG/JPEG) | "html" (Campaign Manager 360)
    showVinnerOnNewsgrid: false, // off by default — only turned on when fronting a jackpot
    // The Kreativkode answers, { F: true, P: false, … }; unanswered = missing.
    // T is never stored: it is measured from the headline.
    tags: {},
  };

  // ---- product helpers -----------------------------------------------------
  const productCfg = () => F.getProduct(state.product);
  const productSpecs = () => F.specsFor(state.product);
  // A video is loaded AND the open product plays it (formats.js `video`;
  // where a product does not, its still is simply the photo).
  const videoActive = () => !!state.video && !!productCfg().video;
  const hlKey = (type) => state.product + ":" + type;
  const getHl = (type) => {
    const v = state.hl[hlKey(type)];
    return typeof v === "number" ? v : 1;
  };
  const currentSet = () => state.downloadSets[state.product] || productCfg().defaultSet;
  const isAuto = (spec) => !!spec.autoFit && state.hlAuto[hlKey(spec.type)] !== false;

  /**
   * Auto text size (Houseads): pick each format's size from the headline's
   * length (the rules in formats.js / Innstillinger) and prove it fits — see
   * assets/autofit.js. Formats switched to manual keep their slider value.
   * Fonts must be loaded first, or the measuring would use a fallback face.
   */
  let fontsReady = null;
  function applyAutoFit() {
    const specs = productSpecs().filter((spec) => spec.autoFit);
    if (!specs.length || !window.BannerAutofit) return;
    if (!fontsReady) {
      fontsReady = Promise.all([
        document.fonts.load('700 30px "Noto Serif"'),
        document.fonts.load('400 30px "Noto Serif"'),
      ]).catch(() => {});
      fontsReady.then(applyAutoFit);
      return;
    }
    const A = window.BannerAutofit;
    const data = { product: state.product, headline: el.headline.value, houseWeight: state.houseWeight };
    const overrides = state.settings.autoFit || {};
    state.fit = {};
    specs.forEach((spec) => {
      const rule = A.cleanRule(F.autoFitRule(spec, overrides), spec.autoFit);
      if (isAuto(spec)) {
        const result = A.fit(spec.type, data, rule);
        state.fit[spec.type] = result;
        if (result.chars) state.hl[hlKey(spec.type)] = result.scale;
      } else {
        // Manual: keep the size, but still say when it cuts the headline.
        const scale = getHl(spec.type);
        state.fit[spec.type] = A.fit(spec.type, data, { min: scale, max: scale, tiers: [[100000, scale]] });
      }
    });
    syncSizeSliders();
    renderPreviews();
    renderFitNotes();
  }

  /** "For lang …" under a preview whose headline does not fit. */
  function renderFitNotes() {
    productSpecs().forEach((spec) => {
      const bn = el.previews[spec.type];
      const card = bn && bn.closest(".pcard");
      if (!card) return;
      let note = card.querySelector(".pcard__fit");
      const result = state.fit[spec.type];
      const text = result && result.chars && !result.fits ? window.BannerAutofit.describe(result) : "";
      if (!text) {
        if (note) note.remove();
        card.classList.remove("is-bad");
        return;
      }
      if (!note) {
        note = document.createElement("p");
        note.className = "pcard__fit";
        card.appendChild(note);
      }
      note.textContent = text;
      card.classList.add("is-bad");
    });
  }

  /**
   * Wording for the Generer button and the download links. Derived from the
   * product's own set list rather than hardcoded, so adding a format or a
   * package needs no change here.
   */
  function setLabels(setId) {
    const set = F.findSet(state.product, setId);
    const n = set.keys.length;
    if (state.outputType === "html") {
      return {
        count: n === 1 ? "1 HTML5-pakke (" + set.label + ")" : n + " HTML5-pakker",
        primary: n === 1 ? "Last ned HTML5-pakke" : "Last ned " + n + " HTML5-pakker",
        alt: set.label + " (HTML5)",
      };
    }
    return {
      count: set.count || n + " størrelser",
      primary: n === 1 ? "Last ned " + set.label : "Last ned " + set.label.toLowerCase() + " (ZIP)",
      alt: set.label,
    };
  }

  // The choice cards already say what each option is; this only adds what they
  // have no room for. Empty for "image", where there is nothing more to say.
  const OUTPUT_TYPE_NOTES = {
    image: "",
    html:
      "Overskriften blir ekte tekst i stedet for piksler, så den er knivskarp på alle " +
      "skjermer — og pakken blir mye lettere. Velger du flere formater, kommer de som " +
      "én ZIP per format.",
  };

  const IMAGE_MIME_RE = /^image\/(jpeg|png|webp|avif|gif)$/;
  // With a video loaded, what each choice does with it.
  const VIDEO_OUTPUT_NOTES = {
    image: "Bilde-nedlastingen bruker stillbildet fra videoen. Velg HTML5 for å få med selve videoen.",
    html:
      "Videoen spilles uten lyd og i loop over stillbildet, kuttet til hvert format. " +
      "Pakken holdes under 1 MB, grensen i Google Ad Manager – jo kortere video, desto skarpere bilde.",
  };
  const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/avif,image/gif";
  const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.m4v,.mov,.webm";
  const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
  // A banner at least this wide takes a preview row of its own.
  const WIDE_PREVIEW = 700;

  // -------- element refs ----------------------------------------------------
  const el = {
    tabs: $$(".tab"),
    viewHome: $("#view-home"),
    viewNew: $("#view-new"),
    viewHistory: $("#view-history"),
    viewWallpaper: $("#view-wallpaper"),
    viewBulk: $("#view-bulk"),
    viewLive: $("#view-live"),
    viewPuff: $("#view-puff"),
    viewStor: $("#view-ntstor"),
    historyCount: $("#historyCount"),

    dropzone: $("#dropzone"),
    fileInput: $("#fileInput"),
    dropzoneEmpty: $("#dropzoneEmpty"),
    mediaEmpty: $("#mediaEmpty"),
    mediaCard: $("#mediaCard"),
    mediaThumb: $("#mediaThumb"),
    swapImage: $("#swapImage"),
    resetCrop: $("#resetCrop"),
    lowResWarn: $("#lowResWarn"),
    fileName: $("#fileName"),
    fileSize: $("#fileSize"),
    fileKind: $("#fileKind"),
    fileProgress: $("#fileProgress"),
    fileProgressBar: $("#fileProgressBar"),
    mediaTitle: $("#mediaTitle"),
    dropzoneLead: $("#dropzoneLead"),
    dropzoneVideoHint: $("#dropzoneVideoHint"),
    videoField: $("#videoField"),
    videoTime: $("#videoTime"),
    videoTimeOut: $("#videoTimeOut"),
    videoNote: $("#videoNote"),
    removeImage: $("#removeImage"),
    imageUrl: $("#imageUrl"),
    imageUrlError: $("#imageUrlError"),
    fetchUrlBtn: $("#fetchUrlBtn"),

    cropField: $("#cropField"),
    cropImg: $("#cropImg"),
    zoomInput: $("#zoom"),
    zoomOut: $("#zoomOut"),
    posXInput: $("#posX"),
    posYInput: $("#posY"),
    posXOut: $("#posXOut"),
    posYOut: $("#posYOut"),
    zoomRow: $("#zoomRow"),
    posXRow: $("#posXRow"),
    posYRow: $("#posYRow"),

    headline: $("#headline"),
    headlineCount: $("#headlineCount"),
    subtitle: $("#subtitle"),
    subtitleCount: $("#subtitleCount"),
    headlineHint: $("#headlineHint"),
    headlineWarn: $("#headlineWarn"),
    subtitleHint: $("#subtitleHint"),
    brandLabelHint: $("#brandLabelHint"),
    advToggle: $("#advToggle"),
    advPanel: $("#advPanel"),
    sizeCtrls: $("#sizeCtrls"),
    lesMerSize: $("#lesMerSize"),
    lesMerSizeOut: $("#lesMerSizeOut"),
    resolution: $("#resolution"),
    resolutionGroup: $("#resolutionGroup"),
    formatSel: $("#formatSel"),
    budgetNote: $("#budgetNote"),
    setFormat: $("#setFormat"),
    outputType: $("#outputType"),
    outputTypeNote: $("#outputTypeNote"),
    clickUrlField: $("#clickUrlField"),
    clickUrl: $("#clickUrl"),
    clickUrlError: $("#clickUrlError"),
    brandLabel: $("#brandLabel"),
    ctaText: $("#ctaText"),
    houseWeight: $("#houseWeight"),
    gameType: $("#gameType"),
    customVinnerField: $("#customVinnerField"),
    customVinner: $("#customVinner"),
    lesMerStyle: $("#lesMerStyle"),
    accentColor: $("#accentColor"),
    accentHex: $("#accentHex"),
    filename: $("#filename"),
    filenamePreview: $("#filenamePreview"),
    tagQuestions: $("#tagQuestions"),
    tagList: $("#tagList"),
    tagCode: $("#tagCode"),
    tagNote: $("#tagNote"),

    form: $("#bannerForm"),
    downloadSet: $("#downloadSet"),
    generateBtn: $("#generateBtn"),
    productTitle: $("#productTitle"),
    generateHint: $("#generateHint"),
    productDesc: $("#productDesc"),
    result: $("#result"),
    resultStale: $("#resultStale"),
    downloadLink: $("#downloadLink"),
    resultMore: $("#resultMore"),
    resultSummary: $("#resultSummary"),
    resultFiles: $("#resultFiles"),
    resultAlt: $("#resultAlt"),
    resultAltLabel: $("#resultAltLabel"),

    previewsList: $("#previewsList"),
    previewSpec: $("#previewSpec"),
    previewsBody: $(".previews__body"),
    // Format type → the .bn element inside its preview card. Rebuilt whenever
    // the product changes (see buildPreviewCards).
    previews: {},
    // Format type → its hit layer (builder/stage.js).
    hits: {},
    newsgridVinner: $("#showVinnerOnNewsgrid"), // Norsk Tipping only

    historyGrid: $("#historyGrid"),
    historyFilters: $("#historyFilters"),
    homeResume: $("#homeResume"),
    homeResumeList: $("#homeResumeList"),
    historyEmpty: $("#historyEmpty"),

    openSettings: $("#openSettings"),
    closeSettings: $("#closeSettings"),
    drawer: $("#settingsDrawer"),
    drawerOverlay: $("#drawerOverlay"),
    presetsList: $("#presetsList"),
    addPreset: $("#addPreset"),
    setAnnonse: $("#setAnnonse"),
    setAge: $("#setAge"),
    iconPreview: $("#iconPreview"),
    setPreview: $("#setPreview"),
    iconInput: $("#iconInput"),
    resetIcon: $("#resetIcon"),
    setQuality: $("#setQuality"),
    qualityOut: $("#qualityOut"),
    setMaxSize: $("#setMaxSize"),
    maxSizeOut: $("#maxSizeOut"),
    formatLimits: $("#formatLimits"),
    setSuperSample: $("#setSuperSample"),
    setTimestamp: $("#setTimestamp"),
    imageToolsWarning: $("#imageToolsWarning"),
    saveSettings: $("#saveSettings"),
    resetSettings: $("#resetSettings"),

    toasts: $("#toasts"),
  };

  // -------- helpers ---------------------------------------------------------
  // The server's own rule (bulk/names.js), so the preview never promises a
  // name the download does not get.
  const sanitizeFilename = window.BULK_NAMES.sanitizeFilename;

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function formatDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const date = new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "long", year: "numeric" }).format(d);
    const time = new Intl.DateTimeFormat("nb-NO", { hour: "2-digit", minute: "2-digit" }).format(d);
    return date + " – " + time;
  }

  // Errors stay long enough to be read and are announced at once. A toast
  // with the same key replaces the one before it, so "Bilde hentet" and
  // "Kunne ikke hente" never stand side by side.
  const TOAST_MS = 3200;
  const TOAST_ERR_MS = 6500;
  function toast(message, kind, key) {
    const id = key || message;
    $$(".toast", el.toasts).forEach((old) => {
      if (old.dataset.key === id) old.remove();
    });
    const t = document.createElement("div");
    t.className = "toast" + (kind ? " toast--" + kind : "");
    t.dataset.key = id;
    if (kind === "err") t.setAttribute("role", "alert");
    t.innerHTML = '<span class="toast__dot"></span><span></span>';
    t.lastChild.textContent = message;
    el.toasts.appendChild(t);
    setTimeout(() => {
      t.classList.add("is-out");
      setTimeout(() => t.remove(), 320);
    }, kind === "err" ? TOAST_ERR_MS : TOAST_MS);
  }

  /** An inline error under a field (with aria-invalid), or none. */
  function setFieldError(input, box, message) {
    box.textContent = message || "";
    box.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }

  // The server's rule for a landing page (normalizeClickUrl in server.js): a
  // whole http(s) address. Checked here too so the problem shows by the field.
  function clickUrlProblem(value) {
    const v = value.trim();
    if (!v) return "";
    let url = null;
    try {
      url = new URL(v);
    } catch (_) {
      url = null;
    }
    if (!url || !/^https?:$/.test(url.protocol) || url.hostname.indexOf(".") === -1) {
      return "Ikke en gyldig lenke. Lim inn hele adressen med https:// foran, f.eks. https://www.norsk-tipping.no/lotto";
    }
    return "";
  }

  // Empty string means "no custom mark" — banner.js then draws its built-in
  // inline SVG, which is the normal case.
  function ageIconUrl() {
    if (!state.ageIcon || !state.ageIcon.path) return "";
    return state.ageIcon.path + (state.ageIcon.version ? "?v=" + state.ageIcon.version : "");
  }

  // -------- previews --------------------------------------------------------
  function currentVinnersjanse() {
    const val = el.gameType.value;
    if (val === CUSTOM) return el.customVinner.value;
    const preset = state.settings.gamePresets.find((g) => g.id === val);
    return preset ? preset.vinnersjanse : "";
  }

  /** Everything the shared renderer needs, for whichever product is open. */
  function buildData() {
    const cfg = productCfg();
    const headlineScales = {};
    productSpecs().forEach((spec) => {
      headlineScales[spec.type] = getHl(spec.type);
    });
    return {
      product: state.product,
      // The 18+/Hjelpelinjen mark and the Vinnersjanse strip are Norsk Tipping
      // obligations; the server enforces the same rule on the real render.
      hideAgeBadge: !cfg.ageBadge,
      imageDataUrl: state.imageDataUrl,
      // The preview shows what the download will be: the video only plays in
      // an HTML5 package, so a Bilde download previews the still.
      videoUrl: videoActive() && state.outputType === "html" ? state.video.url : "",
      placeholderUrl: "assets/placeholder.svg",
      imagePositionX: state.posX,
      imagePositionY: state.posY,
      headline: el.headline.value,
      subtitle: F.hasField(state.product, "subtitle") ? el.subtitle.value : "",
      brandLabel: F.hasField(state.product, "brandLabel") ? el.brandLabel.value : "",
      ctaText: F.hasField(state.product, "ctaText") ? el.ctaText.value : "Les mer",
      vinnersjanse: cfg.vinnersjanse ? currentVinnersjanse() : "",
      showVinnerOnNewsgrid: state.showVinnerOnNewsgrid,
      imageZoom: state.zoom,
      headlineScales,
      subtitleScale: state.subtitleScale,
      lesMerSize: state.lesMerSize,
      lesMerStyle: state.lesMerStyle,
      accentColor: state.accentColor,
      houseWeight: state.houseWeight,
      houseLogoUrl: "assets/abc-shopping.png",
      ageIconUrl: ageIconUrl(),
      annonseText: state.settings.staticBadges.annonseText,
      ageBadgeText: state.settings.staticBadges.ageBadgeText,
    };
  }

  function renderPreviews() {
    const data = buildData();
    productSpecs().forEach((spec) => {
      window.BannerVideo.render(el.previews[spec.type], spec.type, data);
    });
    scheduleHeadlineCheck();
    scheduleSave();
  }

  // ---- headline fit --------------------------------------------------------
  // The previews use the same renderer as the files, so a headline the
  // preview clamps is clamped in the download too. Say which formats, under
  // the field, while it can still be shortened.
  let headlineCheckRaf = 0;
  function scheduleHeadlineCheck() {
    cancelAnimationFrame(headlineCheckRaf);
    headlineCheckRaf = requestAnimationFrame(checkHeadlineFit);
  }

  /** More text than the headline box shows (a clamped line or more). */
  function isHeadlineCut(bn) {
    const h = bn && bn.querySelector(".bn__headline");
    if (!h || !h.clientHeight) return false;
    const lineHeight = parseFloat(getComputedStyle(h).lineHeight) || 1;
    return h.scrollHeight - h.clientHeight > lineHeight * 0.5;
  }

  /** "A", "A og B", "A, B og C". */
  function listNb(names) {
    if (names.length < 2) return names.join("");
    return names.slice(0, -1).join(", ") + " og " + names[names.length - 1];
  }

  /**
   * The live fit line under the headline, worded like the Storformat's:
   * green when it fits everywhere, amber when Auto had to shrink it, red
   * when a format cuts it. Also lays the crop layers over the photos and
   * refreshes the measurements, since all three read the rendered previews.
   */
  function checkHeadlineFit() {
    // Hidden previews have no layout to measure; re-checked on return.
    if (!el.headlineWarn || el.viewNew.classList.contains("is-hidden")) return;
    layoutHits();
    renderSpecTable();
    const specs = productSpecs();
    let text = "";
    let tone = "";
    if (el.headline.value.trim()) {
      const cut = specs.filter((spec) => isHeadlineCut(el.previews[spec.type])).map((spec) => spec.name);
      const shrunk = specs
        .filter((spec) => isAuto(spec) && state.fit[spec.type] && getHl(spec.type) < 0.995)
        .sort((a, b) => getHl(a.type) - getHl(b.type));
      if (cut.length) {
        const where = cut.length > 2 && cut.length === specs.length ? "alle formatene" : listNb(cut);
        text = "For mye tekst – blir kuttet i " + where + ". Kort ned overskriften.";
        tone = "is-bad";
      } else if (shrunk.length) {
        const s0 = shrunk[0];
        text =
          "Passer – overskriften er krympet til " + Math.round(getHl(s0.type) * 100) + " % i " + s0.name +
          (shrunk.length > 1 ? ", og mindre krympet i " + (shrunk.length - 1) + " formater til." : ".");
        tone = "is-warn";
      } else {
        text = specs.length > 1 ? "Passer i alle " + specs.length + " formatene." : "Passer.";
        tone = "is-ok";
      }
    }
    if (el.headlineWarn.textContent !== text) el.headlineWarn.textContent = text;
    el.headlineWarn.className = "pu-fit" + (tone ? " " + tone : "");
  }

  /**
   * The measurements under the previews, as the Storformat lists them: per
   * format its size, the photo area and the headline's face and size, read
   * off the rendered previews so they are what the files will have.
   */
  let specSig = "";
  function renderSpecTable() {
    if (!el.previewSpec) return;
    const rows = productSpecs().map((spec) => {
      const bn = el.previews[spec.type];
      const hit = el.hits[spec.type];
      const box = hit && hit.box();
      const head = bn && bn.querySelector(".bn__headline");
      let font = "–";
      if (head) {
        const cs = getComputedStyle(head);
        const face = cs.fontFamily.split(",")[0].replace(/["']/g, "").trim();
        const weight = Number(cs.fontWeight) >= 600 ? " Bold" : "";
        font = face + weight + " " + Math.round(parseFloat(cs.fontSize)) + " px";
      }
      return [
        spec.name,
        spec.width + "×" + spec.height,
        box && box.w ? box.w + "×" + box.h : spec.media.width + "×" + spec.media.height,
        font,
      ];
    });
    const sig = JSON.stringify(rows);
    if (sig === specSig) return;
    specSig = sig;
    el.previewSpec.innerHTML = "";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Format", "Størrelse", "Bilde", "Overskrift"].forEach((t) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = t;
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    const tbody = document.createElement("tbody");
    rows.forEach((r) => {
      const tr = document.createElement("tr");
      r.forEach((cell, i) => {
        const td = document.createElement(i ? "td" : "th");
        if (!i) td.scope = "row";
        td.textContent = cell;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    el.previewSpec.appendChild(thead);
    el.previewSpec.appendChild(tbody);
  }

  /**
   * A small drawing of the formats in a package, to scale with each other —
   * the same idea as the Storformat's format cards.
   */
  function setDrawing(set) {
    const specs = F.specsFor(state.product, set.id);
    const all = productSpecs();
    const maxW = Math.max.apply(null, all.map((s) => s.width));
    const maxH = Math.max.apply(null, all.map((s) => s.height));
    const k = Math.min(44 / maxW, 26 / maxH);
    const wrap = document.createElement("span");
    wrap.className = "bm-sizes";
    wrap.setAttribute("aria-hidden", "true");
    specs.forEach((spec) => {
      const i = document.createElement("i");
      i.style.width = Math.max(4, Math.round(spec.width * k)) + "px";
      i.style.height = Math.max(4, Math.round(spec.height * k)) + "px";
      wrap.appendChild(i);
    });
    return wrap;
  }

  // -------- product-driven UI ----------------------------------------------
  /**
   * Build one preview card per format of the current product. Cards are made
   * here rather than written into index.html because the format list is not the
   * same for the three products — and the 980×300 toppbanner needs a full row
   * to itself where the others sit two-up.
   */
  function buildPreviewCards() {
    const specs = productSpecs();
    el.previewsList.innerHTML = "";
    el.previews = {};
    el.hits = {};
    // One format (Nyhetsgrid) gets one centred column instead of half a row.
    el.previewsList.classList.toggle("is-single", specs.length === 1);
    // An odd number of two-up cards would leave the last one beside a hole.
    const narrow = specs.filter((spec) => spec.width < WIDE_PREVIEW);
    const lastNarrow = narrow.length % 2 === 1 && narrow.length > 1 ? narrow[narrow.length - 1] : null;

    specs.forEach((spec) => {
      const card = document.createElement("article");
      card.className = "pcard";
      // A banner wider than the panel's own column has to span both.
      if (spec.width >= WIDE_PREVIEW) card.classList.add("pcard--wide");
      if (spec === lastNarrow) card.classList.add("pcard--span");

      const head = document.createElement("header");
      head.className = "pcard__head";
      const name = document.createElement("span");
      name.className = "pcard__name";
      name.textContent = spec.name;
      // Houseads' hints are the size itself, already shown on the right.
      if (spec.hint && spec.hint !== spec.width + "×" + spec.height) {
        const hint = document.createElement("span");
        hint.className = "field__hint";
        hint.textContent = " " + spec.hint;
        name.appendChild(hint);
      }
      const dim = document.createElement("span");
      dim.className = "pcard__dim";
      dim.textContent = spec.width + " × " + spec.height;
      head.appendChild(name);
      head.appendChild(dim);

      const stageWrap = document.createElement("div");
      stageWrap.className = "pcard__stage";
      const stage = document.createElement("div");
      stage.className = "preview-stage";
      stage.style.setProperty("--w", spec.width);
      stage.style.setProperty("--h", spec.height);
      stage.style.setProperty("--scale", 1);
      const scaler = document.createElement("div");
      scaler.className = "preview-scaler";
      const bn = document.createElement("div");
      bn.className = "bn";
      scaler.appendChild(bn);
      el.hits[spec.type] = window.BuilderStage.attach(scaler, stageCallbacks(spec));
      stage.appendChild(scaler);
      stageWrap.appendChild(stage);

      card.appendChild(head);
      card.appendChild(stageWrap);

      el.previewsList.appendChild(card);
      el.previews[spec.type] = bn;
    });
  }

  /** One "Tekststørrelse" slider per format, plus the Ingress where it exists. */
  function buildSizeSliders() {
    el.sizeCtrls.innerHTML = "";
    const addSlider = (name, value, onInput, spec) => {
      const row = document.createElement("div");
      row.className = "slider";
      const label = document.createElement("span");
      label.className = "slider__name";
      label.textContent = name;
      const input = document.createElement("input");
      input.type = "range";
      input.min = 70;
      input.max = 160;
      input.step = 5;
      input.value = Math.round(value * 100);
      input.setAttribute("aria-label", name + " tekststørrelse");
      const out = document.createElement("output");
      out.textContent = input.value + "%";
      let auto = null;
      input.addEventListener("input", () => {
        out.textContent = input.value + "%";
        // Dragging a slider takes that format off Auto.
        if (auto && auto.checked) {
          auto.checked = false;
          state.hlAuto[hlKey(spec.type)] = false;
        }
        onInput(+input.value / 100);
        if (spec && spec.autoFit) applyAutoFit();
        else renderPreviews();
      });
      row.appendChild(label);
      row.appendChild(input);
      row.appendChild(out);
      if (spec && spec.autoFit) {
        const wrap = document.createElement("label");
        wrap.className = "slider__auto";
        wrap.title = "Velg størrelsen ut fra antall tegn";
        auto = document.createElement("input");
        auto.type = "checkbox";
        auto.checked = isAuto(spec);
        auto.addEventListener("change", () => {
          state.hlAuto[hlKey(spec.type)] = auto.checked;
          applyAutoFit();
        });
        wrap.appendChild(auto);
        wrap.appendChild(document.createTextNode("Auto"));
        row.appendChild(wrap);
        row.dataset.type = spec.type;
      }
      el.sizeCtrls.appendChild(row);
    };

    productSpecs().forEach((spec) => {
      addSlider(
        spec.name + (spec.hint ? " " + spec.hint : ""),
        getHl(spec.type),
        (v) => {
          state.hl[hlKey(spec.type)] = v;
        },
        spec
      );
    });
    if (F.hasField(state.product, "subtitle")) {
      addSlider("Ingress", state.subtitleScale, (v) => (state.subtitleScale = v));
    }
  }

  /** Move the sliders to the sizes Auto just chose (without rebuilding them). */
  function syncSizeSliders() {
    $$(".slider[data-type]", el.sizeCtrls).forEach((row) => {
      const value = Math.round(getHl(row.dataset.type) * 100);
      const input = $('input[type="range"]', row);
      if (input && +input.value !== value) input.value = value;
      const out = $("output", row);
      if (out) out.textContent = value + "%";
    });
  }

  /** The "Pakke" chips — which combination of the product's formats to get. */
  function buildDownloadSets() {
    const active = currentSet();
    const sets = productCfg().sets;
    el.downloadSet.innerHTML = "";
    // An even grid, never a ragged wrap: up to four choices share one row;
    // with more (Houseads' "Alle 6" + six sizes) "Alle" gets the top row and
    // the sizes sit three by three under it.
    // One package is no choice at all (the Nyhetsgrid tab): no chooser.
    const field = el.downloadSet.closest(".field");
    if (field) field.hidden = sets.length < 2;
    el.downloadSet.classList.toggle("is-many", sets.length > 4);
    el.downloadSet.style.setProperty("--cols", sets.length > 4 ? 3 : sets.length);
    sets.forEach((set) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "seg" + (set.id === active ? " is-active" : "");
      btn.dataset.val = set.id;
      // Up to four choices: every cell gets the same two lines (what, and how
      // many/which size), so «Kun Nyhetsgrid 190×190» never wraps on its own.
      btn.appendChild(setDrawing(set));
      if (sets.length > 4) {
        const main = document.createElement("span");
        main.className = "seg__main";
        main.textContent = set.label;
        btn.appendChild(main);
      } else {
        const m = /^(.*?)\s+(\d+×\d+)$/.exec(set.label);
        const main = document.createElement("span");
        main.className = "seg__main";
        main.textContent = m ? m[1] : set.label;
        const sub = document.createElement("span");
        sub.className = "seg__sub";
        sub.textContent = m ? m[2] : set.count;
        btn.append(main, sub);
      }
      btn.addEventListener("click", () => {
        $$(".seg", el.downloadSet).forEach((x) => x.classList.toggle("is-active", x === btn));
        state.downloadSets[state.product] = set.id;
        setLoading(false); // refreshes the "Generer bannere · N størrelser" label
      });
      el.downloadSet.appendChild(btn);
    });
  }

  /**
   * Show only the fields this product actually uses: data-when names the
   * products, data-field names a field from the product's `fields` in formats.js.
   */
  function applyFieldVisibility() {
    $$("[data-when]").forEach((node) => {
      const products = node.dataset.when.split(/\s+/);
      node.classList.toggle("is-off", products.indexOf(state.product) === -1);
    });
    $$("[data-field]").forEach((node) => {
      node.classList.toggle("is-off", !F.hasField(state.product, node.dataset.field));
    });
  }

  // Per-product wording, so the limits in the form match what the banner does.
  const HEADLINE_HINTS = {
    norsktipping: "maks 3 linjer",
    readpeak: "maks 3 linjer",
    houseads: "størrelsen følger lengden (Auto)",
  };

  // The line under the product name at the top of the form: what this
  // product is for, so nobody has to guess which tab they need.
  const PRODUCT_INTRO = {
    norsktipping: "Spillbannere i 3 formater. Vinnersjanse, 18+-merke og «Annonse» legges på automatisk.",
    readpeak: "Forsidens nyhetsgrid for alle annonsører: bilde og overskrift i 190×190.",
    houseads: "Egne annonser for abc shopping i 6 formater.",
  };

  /** Switch the whole builder over to another product. */
  function applyProduct(product) {
    state.product = F.PRODUCTS[product] ? product : F.DEFAULT_PRODUCT;
    const cfg = productCfg();
    el.productTitle.textContent = cfg.label;
    el.productDesc.textContent = PRODUCT_INTRO[state.product] || "";

    applyFieldVisibility();

    // Merkevare is remembered per product: Norsk Tipping's is fixed, ReadPeak's
    // is whichever advertiser bought the slot.
    if (!(state.product in state.brandLabels)) state.brandLabels[state.product] = cfg.brandLabelDefault;
    el.brandLabel.value = state.brandLabels[state.product];
    el.brandLabel.placeholder = cfg.brandLabelDefault || "F.eks. INTERFLORA";
    if (el.brandLabelHint) {
      el.brandLabelHint.textContent =
        state.product === "readpeak" ? "annonsørnavn — vises i grønt" : "ReadPeak-etikett";
    }
    el.ctaText.value = state.ctaText;
    if (el.headlineHint) el.headlineHint.textContent = HEADLINE_HINTS[state.product] || "";
    if (el.subtitleHint) {
      el.subtitleHint.textContent =
        state.product === "readpeak" ? "vises kun på 308×380 — maks 2 linjer" : "vises kun på ReadPeak";
    }

    applyMediaWording();
    updateBudgetNote();
    buildPreviewCards();
    buildSizeSliders();
    buildDownloadSets();
    updateFilenamePreview();
    renderPreviews();
    applyAutoFit();
    setLoading(false);
    requestAnimationFrame(fitPreviews);
  }

  // -------- position / crop -------------------------------------------------
  // One x/y/zoom for every format (the server renders the same way). It is
  // changed from the sliders in the media card or by working on the photos
  // in the previews (builder/stage.js); the previews are patched in place
  // rather than re-rendered, so a drag stays smooth and videos keep playing.
  const C = window.BannerCrop;

  function cropStyle() {
    return {
      objectPosition: state.posX + "% " + state.posY + "%",
      transform: "scale(" + (1 + state.zoom / 100) + ")",
      transformOrigin: state.posX + "% " + state.posY + "%",
    };
  }

  function applyCropTransform() {
    const style = cropStyle();
    // The thumbnail shows the photo whole; the crop is judged on the previews.
    productSpecs().forEach((spec) => {
      const bn = el.previews[spec.type];
      if (!bn) return;
      $$(".bn__img, .bn__video", bn).forEach((node) => Object.assign(node.style, style));
    });
  }

  /** Photo boxes of the open product, in banner pixels. */
  function mediaBoxes() {
    return productSpecs().map((spec) => {
      const hit = el.hits[spec.type];
      const b = hit && hit.box();
      return b && b.w ? { w: b.w, h: b.h } : { w: spec.media.width, h: spec.media.height };
    });
  }

  /**
   * The media card's crop controls: values, which directions can move at all
   * (a slider that would do nothing is greyed out and says why), and the
   * «Lav oppløsning» warning against the format that enlarges the photo most.
   */
  function refreshCropUi() {
    el.posXInput.value = state.posX;
    el.posYInput.value = state.posY;
    el.zoomInput.value = state.zoom;
    el.posXOut.textContent = Math.round(state.posX) + " %";
    el.posYOut.textContent = Math.round(state.posY) + " %";
    el.zoomOut.textContent = Math.round(state.zoom) + " %";
    const has = !!state.imageDataUrl && state.imgW > 0;
    const boxes = mediaBoxes();
    const moves = has ? C.canMove(state.imgW, state.imgH, boxes, state.zoom) : { x: false, y: false };
    [[el.posXInput, el.posXRow, moves.x], [el.posYInput, el.posYRow, moves.y]].forEach(([input, row, ok]) => {
      input.disabled = !ok;
      row.classList.toggle("is-disabled", !ok);
      row.title = ok ? "" : "Zoom inn litt for å kunne flytte bildet denne veien";
    });
    let warn = "";
    if (has) {
      const worst = C.worstEnlargement(state.imgW, state.imgH, boxes, state.zoom, state.resolution);
      const spec = productSpecs()[worst.index];
      if (worst.factor > 1.05 && spec) {
        warn =
          "Lav oppløsning: forstørres " + Math.round(worst.factor * 100) + " % i " + spec.name +
          " og kan bli uskarp. Bruk et større bilde, eller zoom ut.";
      }
    }
    el.lowResWarn.textContent = warn;
    el.lowResWarn.hidden = !warn;
  }

  function setPosition(x, y) {
    state.posX = Math.max(0, Math.min(100, Math.round(x * 10) / 10));
    state.posY = Math.max(0, Math.min(100, Math.round(y * 10) / 10));
    applyCropTransform();
    refreshCropUi();
    markStale();
    scheduleSave();
  }

  function setZoom(z) {
    state.zoom = Math.max(0, Math.min(C.MAX_ZOOM, Math.round(z * 10) / 10));
    applyCropTransform();
    refreshCropUi();
    markStale();
    scheduleSave();
  }

  /** What one preview's photo layer does (see builder/stage.js). */
  function stageCallbacks(spec) {
    let base = null;
    return {
      hasMedia: () => !!state.imageDataUrl,
      onPan: (dx, dy, box, phase) => {
        if (phase === "start" || !base) base = { x: state.posX, y: state.posY };
        const next = C.panBy(base, dx, dy, { iw: state.imgW, ih: state.imgH, bw: box.w, bh: box.h, zoom: state.zoom });
        setPosition(next.x, next.y);
      },
      onZoom: (delta) => setZoom(state.zoom + delta),
      onReset: resetCrop,
      onFile: (file) => handleFile(file),
      onPick: () => {
        if (!state.videoBusy) el.fileInput.click();
      },
      name: spec.name,
    };
  }

  function resetCrop() {
    state.zoom = 0;
    setPosition(50, 50);
  }

  /** Lay each hit layer over its format's photo area (after a render or resize). */
  function layoutHits() {
    productSpecs().forEach((spec) => {
      const hit = el.hits[spec.type];
      const bn = el.previews[spec.type];
      if (!hit || !bn) return;
      const stage = bn.closest(".preview-stage");
      const scale = stage ? parseFloat(stage.style.getPropertyValue("--scale")) || 1 : 1;
      hit.layout(bn, spec.name, scale);
    });
    refreshCropUi();
  }

  /** Progress on every photo while a video uploads and is processed. */
  function setHitsBusy(progress, text) {
    Object.keys(el.hits).forEach((type) => el.hits[type].setBusy(progress, text));
  }

  function initDrag() {
    el.posXInput.addEventListener("input", () => setPosition(+el.posXInput.value, state.posY));
    el.posYInput.addEventListener("input", () => setPosition(state.posX, +el.posYInput.value));
    el.zoomInput.addEventListener("input", () => setZoom(+el.zoomInput.value));
    el.resetCrop.addEventListener("click", resetCrop);
    // Files dropped anywhere on the previews (not on a photo) load as well.
    const body = el.previewsBody;
    if (body) {
      body.addEventListener("dragover", (e) => {
        e.preventDefault();
        body.classList.add("is-drop");
      });
      body.addEventListener("dragleave", (e) => {
        if (!body.contains(e.relatedTarget)) body.classList.remove("is-drop");
      });
      body.addEventListener("drop", (e) => {
        e.preventDefault();
        body.classList.remove("is-drop");
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) handleFile(file);
      });
    }
  }

  // -------- upload ----------------------------------------------------------
  /** Empty state (drop zone + link) or the media card. */
  function showMediaCard(on) {
    el.mediaEmpty.hidden = on;
    el.mediaCard.hidden = !on;
  }

  /** «bilde.jpg», «2400×1600 · 1,2 MB» in the media card. */
  function describeFile(size) {
    const parts = [];
    if (state.imgW) parts.push(state.imgW + "×" + state.imgH);
    if (size) parts.push(formatBytes(size));
    return parts.join(" · ");
  }

  // Shared by upload, URL-fetch, a video's still and a restored draft: store
  // the image (as a blob, so the generate request works identically for all
  // of them) and show the media card. Like the Storformat, a new photo keeps
  // the text and settings — only the finished download goes, since it was
  // made from the old photo. `opts.keepCrop` keeps the framing (a new still
  // from the same video, or a restored draft).
  function applyImage(blob, dataUrl, name, size, fromVideo, opts) {
    const o = opts || {};
    // A new photo replaces a video too; only the video's own still keeps it.
    if (!fromVideo) dropVideo();
    state.imageBlob = blob;
    state.imageDataUrl = dataUrl;
    state.imageName = name || "bilde.png";
    if (!fromVideo) state.imageRef = o.ref || null;
    el.cropImg.src = dataUrl;
    el.fileName.textContent = state.imageName;
    el.fileSize.textContent = size ? formatBytes(size) : "";
    showMediaCard(true);
    el.cropField.hidden = false;
    hideResult();
    const probe = new Image();
    probe.onload = () => {
      if (state.imageDataUrl !== dataUrl) return;
      state.imgW = probe.naturalWidth;
      state.imgH = probe.naturalHeight;
      if (!state.video) el.fileSize.textContent = describeFile(size);
      refreshCropUi();
    };
    probe.src = dataUrl;
    if (!o.keepCrop) {
      state.zoom = 0;
      state.posX = 50;
      state.posY = 50;
    }
    setLoading(false);
    renderPreviews();
    refreshCropUi();
    // Keep a copy on the server so the draft survives a reload (not for a
    // video's still: that is cut from the video again).
    if (!fromVideo && !state.imageRef) storeImageCopy(blob, dataUrl, state.imageName, size);
  }

  function handleFile(file) {
    if (!file) return;
    if (window.BannerVideo && window.BannerVideo.isVideoFile(file)) {
      handleVideo(file);
      return;
    }
    if (!IMAGE_MIME_RE.test(file.type)) {
      toast(
        productCfg().video
          ? "Kun bilde (JPG, PNG, WEBP, AVIF, GIF) eller video (MP4, MOV, WEBM) er tillatt"
          : "Kun JPG, PNG, WEBP, AVIF eller GIF er tillatt",
        "err"
      );
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("Filen er for stor (maks 10 MB)", "err");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => applyImage(file, reader.result, file.name, file.size);
    reader.readAsDataURL(file);
  }

  function dataUrlToBlob(dataUrl) {
    const comma = dataUrl.indexOf(",");
    const mime = (/data:([^;]+)/.exec(dataUrl.slice(0, comma)) || [])[1] || "image/png";
    const bin = atob(dataUrl.slice(comma + 1));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  function extForMime(m) {
    return (
      { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif" }[m] ||
      "png"
    );
  }

  function setFetching(on) {
    el.fetchUrlBtn.disabled = on;
    el.fetchUrlBtn.classList.toggle("is-loading", on);
  }

  async function fetchFromUrl() {
    const url = el.imageUrl.value.trim();
    if (!url) {
      setFieldError(el.imageUrl, el.imageUrlError, "Feltet er tomt. Lim inn lenken til et bilde, eller last opp en fil over.");
      el.imageUrl.focus();
      return;
    }
    setFieldError(el.imageUrl, el.imageUrlError, "");
    setFetching(true);
    try {
      const res = await fetch("/api/fetch-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Kunne ikke hente bildet");
      const blob = dataUrlToBlob(data.dataUrl);
      const name = (data.name || "bilde") + "." + extForMime(data.mimetype);
      applyImage(blob, data.dataUrl, name, data.size);
      toast("Bilde hentet fra lenke", "ok", "fetch");
    } catch (err) {
      // Cause from the server, then what to do about it — right under the field.
      const cause = (err.message || "Kunne ikke hente bildet").replace(/\.?$/, ".");
      setFieldError(
        el.imageUrl,
        el.imageUrlError,
        cause + " Bruk lenken til selve bildet (høyreklikk → «Kopier bildeadresse»), eller last det ned og dra det inn over."
      );
    } finally {
      setFetching(false);
    }
  }

  // Removing the photo ends the banner it belonged to, so the form goes back to
  // its starting state — same as loading a new one (see resetForm).
  // Like the Storformat's «Fjern»: the photo goes, the text and settings stay.
  function clearImage() {
    dropVideo();
    state.imageBlob = null;
    state.imageDataUrl = null;
    state.imageRef = null;
    state.imgW = 0;
    state.imgH = 0;
    el.fileInput.value = "";
    el.cropImg.removeAttribute("src");
    showMediaCard(false);
    el.cropField.hidden = true;
    state.zoom = 0;
    state.posX = 50;
    state.posY = 50;
    hideResult();
    setLoading(false);
    renderPreviews();
    refreshCropUi();
  }

  // -------- video -----------------------------------------------------------
  /** "0:07", "1:30" — for the length of a video. */
  function formatClock(seconds) {
    const total = Math.round(seconds);
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  }

  /** "2,4 s" — for a point in a video. */
  function formatSeconds(seconds) {
    return (Math.round(seconds * 10) / 10).toFixed(1).replace(".", ",") + " s";
  }

  /**
   * Say what the media field takes in the open product: Norsk Tipping a photo
   * or a video, the others a photo. With a video loaded, also which parts of it
   * apply here.
   */
  function applyMediaWording() {
    const takesVideo = !!productCfg().video;
    el.mediaTitle.textContent = takesVideo ? "Bilde eller video" : "Bilde";
    el.dropzoneLead.textContent = takesVideo ? "Dra og slipp bilde eller video her" : "Dra og slipp bilde her";
    el.dropzone.setAttribute("aria-label", takesVideo ? "Last opp bilde eller video" : "Last opp bilde");
    el.dropzoneVideoHint.hidden = !takesVideo;
    el.fileInput.accept = takesVideo ? IMAGE_ACCEPT + "," + VIDEO_ACCEPT : IMAGE_ACCEPT;
    // The still is the photo in every product, so its picker stays; the note
    // says where the video itself does not play.
    el.videoField.hidden = !state.video;
    el.fileKind.hidden = !state.video && !state.videoBusy;
    el.outputTypeNote.textContent = outputTypeNote();
    updateVideoNote();
  }

  function updateVideoNote() {
    if (!state.video) {
      el.videoNote.textContent = "";
      return;
    }
    const v = state.video;
    let text = v.trimmed
      ? "Videoen er " + formatClock(v.sourceDuration) + " lang – de første " + v.maxSeconds + " sekundene brukes."
      : "";
    if (!productCfg().video) text = "Video spilles ikke i dette produktet. Her brukes stillbildet som bilde.";
    else if (state.outputType !== "html") {
      text = (text ? text + " " : "") + "Velg HTML5 under Nedlasting for at videoen skal spilles i annonsen.";
    }
    el.videoNote.textContent = text;
    el.videoNote.hidden = !text;
  }

  /** Progress in the file row while a video uploads and ffmpeg works on it. */
  function showVideoProgress(fraction, phase) {
    el.fileProgress.hidden = false;
    el.fileProgress.classList.toggle("is-working", phase === "processing");
    el.fileProgressBar.style.width = Math.round(fraction * 100) + "%";
    el.fileSize.textContent =
      phase === "processing"
        ? "Behandler videoen … dette kan ta et halvt minutt"
        : "Laster opp " + Math.round(fraction * 100) + " % av " + formatBytes(state.videoSize);
    // The same progress right on the photos, as in the Storformat.
    if (phase === "processing") setHitsBusy("work", "Behandler videoen …");
    else setHitsBusy(fraction, "Laster opp " + Math.round(fraction * 100) + " %");
  }

  /** Forget the video (and any upload of one); the still, if any, stays. */
  function dropVideo() {
    if (state.videoUpload) state.videoUpload.abort();
    state.videoUpload = null;
    state.videoBusy = false;
    if (state.videoGrabber) state.videoGrabber.destroy();
    state.videoGrabber = null;
    state.video = null;
    el.fileProgress.hidden = true;
    el.fileKind.hidden = true;
    el.videoField.hidden = true;
    setHitsBusy(null);
  }

  function handleVideo(file) {
    if (!productCfg().video) {
      toast("Video kan ikke brukes her. Last opp et bilde.", "err");
      return;
    }
    if (state.videoStatus && !state.videoStatus.available) {
      toast("Video er ikke tilgjengelig: " + state.videoStatus.reason + ".", "err");
      return;
    }
    if (file.size > MAX_VIDEO_BYTES) {
      toast("Videoen er for stor (maks 500 MB)", "err");
      return;
    }
    // A new video is a new banner, same as a new photo — clear the old one
    // out of the form now, so nothing of it is generated while this uploads.
    if (state.imageDataUrl) clearImage();
    else dropVideo();
    state.videoBusy = true;
    state.videoName = file.name || "video.mp4";
    state.videoSize = file.size;
    el.fileName.textContent = state.videoName;
    el.fileKind.hidden = false;
    showMediaCard(true);
    el.cropImg.removeAttribute("src");
    el.cropField.hidden = true;
    showVideoProgress(0, "upload");
    setLoading(false);

    const job = window.BannerVideo.upload(file, showVideoProgress);
    state.videoUpload = job;
    job.promise
      .then((info) => {
        if (state.videoUpload !== job) return null; // replaced or removed meanwhile
        return startFromVideo(info, job).then(() => {
          toast("Videoen er klar – velg stillbildet under", "ok", "video");
        });
      })
      .catch((err) => {
        if (state.videoUpload !== job || err.aborted) return;
        clearImage();
        toast(err.message || "Kunne ikke laste opp videoen", "err", "video");
      });
  }

  /**
   * The master is ready: pick a first still, then hand it to the builder.
   * `restore` = { time } when a saved draft brings an existing master back.
   */
  async function startFromVideo(info, job, restore) {
    const grabber = window.BannerVideo.frameGrabber(info.url);
    // Not the very first frame — that is often black or a fade — but early
    // enough to be what the video opens on.
    const t = restore
      ? Math.max(0, Math.min(Number(restore.time) || 0, info.duration - 0.05))
      : Math.round(Math.min(1, info.duration / 3) * 10) / 10;
    let frame;
    try {
      await grabber.ready;
      frame = await grabber.grab(t);
    } catch (err) {
      grabber.destroy();
      throw err;
    }
    if (state.videoUpload !== job) {
      grabber.destroy();
      return; // removed or replaced while the frame was being made
    }
    applyImage(frame.blob, frame.dataUrl, stillName(), state.videoSize, true, { keepCrop: !!restore });
    state.video = info;
    setHitsBusy(null);
    state.videoGrabber = grabber;
    state.videoUpload = null;
    state.videoBusy = false;
    state.videoTime = t;
    el.fileProgress.hidden = true;
    el.fileName.textContent = state.videoName;
    el.fileSize.textContent =
      formatBytes(state.videoSize) + " · " + formatClock(Math.min(info.sourceDuration, info.duration)) +
      (info.trimmed ? " (kuttet fra " + formatClock(info.sourceDuration) + ")" : "");
    el.videoTime.max = String(Math.max(0.1, Math.floor((info.duration - 0.05) * 10) / 10));
    el.videoTime.value = String(t);
    el.videoTimeOut.textContent = formatSeconds(t);
    // The video only plays in HTML5, so that is what a video upload is for.
    if (!restore) {
      state.outputType = "html";
      segmentedSet(el.outputType, "html");
      applyOutputType();
    }
    applyMediaWording();
    renderPreviews();
  }

  function stillName() {
    return (state.videoName.replace(/\.[^.]+$/, "") || "video") + "-stillbilde.jpg";
  }

  /** Slider moved: make the frame at that point the still. */
  function onVideoTime() {
    if (!state.videoGrabber) return;
    const t = Number(el.videoTime.value) || 0;
    state.videoTime = t;
    el.videoTimeOut.textContent = formatSeconds(t);
    const grabber = state.videoGrabber;
    grabber
      .grab(t)
      .then((frame) => {
        if (state.videoGrabber !== grabber) return;
        state.imageBlob = frame.blob;
        state.imageDataUrl = frame.dataUrl;
        state.imageName = stillName();
        el.cropImg.src = frame.dataUrl;
        renderPreviews();
        applyCropTransform();
      })
      .catch((err) => toast(err.message || "Kunne ikke lage stillbilde", "err", "video"));
  }

  function initUpload() {
    el.videoTime.addEventListener("input", onVideoTime);
    el.dropzone.addEventListener("click", () => {
      // Don't reopen the picker while a video is on its way.
      if (state.videoBusy) return;
      el.fileInput.click();
    });
    el.dropzone.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && !state.videoBusy) {
        e.preventDefault();
        el.fileInput.click();
      }
    });
    el.fileInput.addEventListener("change", () => {
      handleFile(el.fileInput.files[0]);
      el.fileInput.value = "";
    });
    el.removeImage.addEventListener("click", () => clearImage());
    const swap = () => el.fileInput.click();
    el.swapImage.addEventListener("click", swap);
    el.mediaThumb.addEventListener("click", swap);
    // The media card takes a dropped file too.
    ["dragenter", "dragover"].forEach((ev) =>
      el.mediaCard.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.mediaCard.classList.add("is-drop");
      })
    );
    el.mediaCard.addEventListener("dragleave", (e) => {
      if (!el.mediaCard.contains(e.relatedTarget)) el.mediaCard.classList.remove("is-drop");
    });
    el.mediaCard.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.mediaCard.classList.remove("is-drop");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    ["dragenter", "dragover"].forEach((ev) =>
      el.dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        el.dropzone.classList.add("is-drag");
      })
    );
    ["dragleave", "drop"].forEach((ev) =>
      el.dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        if (ev === "dragleave" && el.dropzone.contains(e.relatedTarget)) return;
        el.dropzone.classList.remove("is-drag");
      })
    );
    el.dropzone.addEventListener("drop", (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    el.fetchUrlBtn.addEventListener("click", fetchFromUrl);
    el.imageUrl.addEventListener("input", () => setFieldError(el.imageUrl, el.imageUrlError, ""));
    el.imageUrl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        fetchFromUrl();
      }
    });
  }

  function initAppearance() {
    $$(".seg", el.lesMerStyle).forEach((b) =>
      b.addEventListener("click", () => {
        state.lesMerStyle = b.dataset.val;
        $$(".seg", el.lesMerStyle).forEach((x) => x.classList.toggle("is-active", x === b));
        renderPreviews();
      })
    );
    el.accentColor.addEventListener("input", () => {
      state.accentColor = el.accentColor.value;
      if (el.accentHex) el.accentHex.textContent = el.accentColor.value;
      renderPreviews();
    });
  }

  // Measuring six formats per keystroke is cheap, but once per frame is plenty.
  let autoFitRaf = 0;
  function scheduleAutoFit() {
    cancelAnimationFrame(autoFitRaf);
    autoFitRaf = requestAnimationFrame(applyAutoFit);
  }

  // -------- form fields -----------------------------------------------------
  function updateCounters() {
    el.headlineCount.textContent = el.headline.value.length + " / 120";
    el.subtitleCount.textContent = el.subtitle.value.length + " / 120";
  }
  // lib/html5.js creativeZipName: DV360 refuses package names of 50+
  // characters, so the user's part is shortened and the format part kept.
  const MAX_ZIP_NAME = 49;

  /** The code the files get right now: "F1P0G1T0R0", or "" while incomplete. */
  function currentFileTag() {
    return productCfg().fileTags ? TAGS.code(state.tags, el.headline.value) : "";
  }

  /**
   * "→ euro-fredaguke44-desktop_F1P0G1T0R0.png", shown against the product's
   * first format — every file in the package is named the same way, only the
   * format part differs. Exactly what the files get: the code only once every
   * question is answered (the draft "_F?P1G?T1R?" lives in Kreativkode above).
   */
  function updateFilenamePreview() {
    updateTagSummary();
    const v = el.filename.value.trim();
    el.filenamePreview.textContent = "";
    if (!v) return;
    const ts = state.settings.export.includeTimestampInFilename ? "-{tidsstempel}" : "";
    const stem = F.fileStem(productSpecs()[0]);
    const tag = currentFileTag();
    const tail = tag ? "_" + tag : "";
    // "auto" — and any format that has to give way to the size limit — is
    // decided at render time, so show both possibilities rather than lie.
    const ext =
      state.outputType === "html" ? "zip" : state.format === "jpeg" ? "jpg" : state.format === "auto" ? "png/jpg" : "png";
    let head = sanitizeFilename(v) + ts;
    if (state.outputType === "html") {
      const room = MAX_ZIP_NAME - ("-" + stem + tail + ".zip").length;
      if (head.length > room) head = head.slice(0, Math.max(1, room)).replace(/-+$/, "");
    }

    const name = document.createElement("span");
    name.className = "fname__base";
    name.textContent = head + "-" + stem;
    el.filenamePreview.append("→ ", name);
    if (tail) {
      const code = document.createElement("span");
      code.className = "fname__code";
      code.textContent = tail;
      el.filenamePreview.appendChild(code);
    }
    el.filenamePreview.append("." + ext);
  }

  // -------- Kreativkode -----------------------------------------------------
  /**
   * One row per question in assets/filetags.js: a letter, the question, and
   * Ja/Nei. T is measured from the headline, so its row shows the result and
   * the character count instead of buttons.
   */
  function buildTagQuestions() {
    el.tagList.innerHTML = "";
    TAGS.QUESTIONS.forEach((q) => {
      const row = document.createElement("div");
      row.className = "tagq__row";
      row.dataset.q = q.id;

      const key = document.createElement("span");
      key.className = "tagq__key";
      key.textContent = q.id;
      key.setAttribute("aria-hidden", "true");

      const text = document.createElement("span");
      text.className = "tagq__text";
      text.id = "tagq-" + q.id;
      const title = document.createElement("span");
      title.className = "tagq__title";
      title.textContent = q.title;
      const ask = document.createElement("span");
      ask.className = "tagq__ask";
      ask.textContent = q.question + (q.example ? " F.eks. «" + q.example + "»" : "");
      text.append(title, ask);
      row.append(key, text);

      if (q.auto) {
        const auto = document.createElement("span");
        auto.className = "tagq__auto";
        auto.setAttribute("aria-labelledby", text.id);
        row.appendChild(auto);
      } else {
        const group = document.createElement("div");
        group.className = "segmented tagq__seg";
        group.setAttribute("role", "radiogroup");
        group.setAttribute("aria-labelledby", text.id);
        [["1", "Ja"], ["0", "Nei"]].forEach(([val, label]) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "seg";
          btn.dataset.val = val;
          btn.setAttribute("role", "radio");
          btn.textContent = label;
          btn.addEventListener("click", () => {
            // A second click on the chosen answer takes it back — a mis-tap
            // should not leave a wrong code in the report.
            const answer = val === "1";
            state.tags = Object.assign({}, state.tags, { [q.id]: state.tags[q.id] === answer ? null : answer });
            updateFilenamePreview();
          });
          group.appendChild(btn);
        });
        row.appendChild(group);
      }
      el.tagList.appendChild(row);
    });
  }

  /** Reflect the answers in the rows, the code chip and the note under them. */
  function updateTagSummary() {
    if (!el.tagList) return;
    const headline = el.headline.value;
    const answers = TAGS.resolve(state.tags, headline);
    $$(".tagq__row", el.tagList).forEach((row) => {
      const v = answers[row.dataset.q];
      row.classList.toggle("is-answered", v !== null);
      $$(".seg", row).forEach((btn) => {
        const on = v !== null && (btn.dataset.val === "1") === v;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-checked", on ? "true" : "false");
      });
      const auto = $(".tagq__auto", row);
      if (auto) {
        const n = TAGS.textLength(headline);
        auto.textContent = n ? (v ? "Ja" : "Nei") + " · " + n + " tegn" : "Skriv overskrift";
        auto.classList.toggle("is-empty", !n);
      }
    });

    const code = TAGS.code(state.tags, headline);
    el.tagCode.textContent = code || TAGS.draft(state.tags, headline);
    el.tagCode.classList.toggle("is-done", !!code);
    const open = TAGS.QUESTIONS.filter((q) => answers[q.id] === null);
    if (code) {
      el.tagNote.textContent = "Koden står i navnet på alle filene i pakken.";
    } else if (open.length === 1 && open[0].auto) {
      el.tagNote.textContent = "Skriv en overskrift, så måles T automatisk.";
    } else {
      const left = open.filter((q) => !q.auto).length;
      el.tagNote.textContent =
        "Svar på " + (left === 1 ? "ett spørsmål til" : left + " spørsmål til") + ", så kommer koden i filnavnet.";
    }
    el.tagNote.classList.toggle("is-done", !!code);
  }

  /** The KB ceiling one format is held to: its own, or the default. 0 = off. */
  function limitKbFor(spec) {
    const limits = state.settings.export.formatLimits || {};
    return Object.prototype.hasOwnProperty.call(limits, spec.label)
      ? limits[spec.label]
      : state.settings.export.maxFileSizeKb;
  }

  /**
   * What the current product's formats are actually held to. Says one number
   * when they share it and lists them when they do not — a note claiming "every
   * file under 200 KB" while the toppbanner is allowed 300 is worse than none.
   */
  function updateBudgetNote() {
    if (!el.budgetNote) return;
    const tools = state.settings.imageTools;
    // Never promise a limit the server cannot actually enforce.
    if (tools && tools.available === false) {
      el.budgetNote.textContent =
        "Størrelsesgrensen er av: bildebiblioteket «sharp» mangler. Kjør «npm install» på nytt.";
      return;
    }
    const specs = productSpecs();
    const perFormat = specs.map((spec) => ({ spec, kb: limitKbFor(spec) }));
    const distinct = new Set(perFormat.map((row) => row.kb));

    if (distinct.size === 1) {
      const kb = perFormat[0].kb;
      el.budgetNote.textContent = kb
        ? "Hver fil holdes under " + kb + " KB. Kommer en PNG over, lagres den som JPEG."
        : "Ingen størrelsesgrense er satt (skrus på i Innstillinger).";
      return;
    }
    el.budgetNote.textContent =
      "Egne grenser per format: " +
      perFormat
        .map((row) => row.spec.width + "×" + row.spec.height + " " + (row.kb ? row.kb + " KB" : "uten grense"))
        .join(", ") +
      ".";
  }

  function rebuildGameSelect(keepValue) {
    const prev = keepValue || el.gameType.value;
    el.gameType.innerHTML = "";
    state.settings.gamePresets.forEach((g) => {
      const o = document.createElement("option");
      o.value = g.id;
      o.textContent = g.label;
      el.gameType.appendChild(o);
    });
    const custom = document.createElement("option");
    custom.value = CUSTOM;
    custom.textContent = "Tom / egendefinert";
    el.gameType.appendChild(custom);

    if (prev && $$("option", el.gameType).some((o) => o.value === prev)) {
      el.gameType.value = prev;
    }
    onGameChange();
  }

  // "Tom / egendefinert" starts blank on purpose: it is both the free-text
  // option AND the way to get no Vinnersjanse badge at all. Prefilling an
  // example would put a wrong odds claim in the banner for anyone who picked it
  // to write their own text — or to write nothing.
  function onGameChange() {
    const isCustom = el.gameType.value === CUSTOM;
    el.customVinnerField.hidden = !isCustom;
    renderPreviews();
  }

  function initFields() {
    ["input", "change"].forEach((ev) => {
      el.headline.addEventListener(ev, () => {
        updateCounters();
        renderPreviews();
        scheduleAutoFit();
        // T in the creative code is measured from the headline.
        if (productCfg().fileTags) updateFilenamePreview();
      });
      el.subtitle.addEventListener(ev, () => { updateCounters(); renderPreviews(); });
      el.brandLabel.addEventListener(ev, () => {
        state.brandLabels[state.product] = el.brandLabel.value;
        renderPreviews();
      });
      el.ctaText.addEventListener(ev, () => {
        state.ctaText = el.ctaText.value;
        renderPreviews();
      });
      el.customVinner.addEventListener(ev, renderPreviews);
    });
    el.newsgridVinner.addEventListener("change", () => {
      state.showVinnerOnNewsgrid = el.newsgridVinner.checked;
      renderPreviews();
    });
    el.filename.addEventListener("input", updateFilenamePreview);
    el.gameType.addEventListener("change", onGameChange);
    segmented(el.houseWeight, (val) => {
      state.houseWeight = val === "regular" ? "regular" : "bold";
      renderPreviews();
      applyAutoFit();
    });
    updateCounters();
  }

  // Generic segmented control: highlights the clicked button, calls onChange.
  function segmented(container, onChange) {
    $$(".seg", container).forEach((b) =>
      b.addEventListener("click", () => {
        $$(".seg", container).forEach((x) => x.classList.toggle("is-active", x === b));
        onChange(b.dataset.val);
      })
    );
  }
  function segmentedSet(container, val) {
    $$(".seg", container).forEach((x) => x.classList.toggle("is-active", x.dataset.val === String(val)));
  }

  function initAdvanced() {
    el.advToggle.addEventListener("click", () => {
      const willOpen = el.advPanel.hidden;
      el.advPanel.hidden = !willOpen;
      el.advToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });

    el.lesMerSize.addEventListener("input", () => {
      state.lesMerSize = +el.lesMerSize.value;
      el.lesMerSizeOut.textContent = el.lesMerSize.value;
      renderPreviews();
    });

    segmented(el.resolution, (val) => (state.resolution = +val));
    segmented(el.formatSel, (val) => {
      state.format = val;
      updateFilenamePreview();
    });
  }

  // Image vs HTML5 changes what is produced, what the button says, and whether
  // a landing-page URL is required.
  function outputTypeNote() {
    return (videoActive() ? VIDEO_OUTPUT_NOTES[state.outputType] : OUTPUT_TYPE_NOTES[state.outputType]) || "";
  }

  function applyOutputType() {
    const isHtml = state.outputType === "html";
    el.clickUrlField.hidden = !isHtml;
    // An HTML5 creative always serves at its ad.size, so the resolution control
    // has nothing to act on — and the backup images have to stay at 1× to match
    // what Campaign Manager 360 expects.
    if (el.resolutionGroup) el.resolutionGroup.hidden = isHtml;
    el.outputTypeNote.textContent = outputTypeNote();
    updateFilenamePreview();
    // Never clear the spinner out from under a generation that is still running.
    if (!el.generateBtn.classList.contains("is-loading")) setLoading(false);
  }

  function initOutputType() {
    segmented(el.outputType, (val) => {
      state.outputType = val === "html" ? "html" : "image";
      hideResult();
      applyOutputType();
      // The preview plays the video only for HTML5.
      if (state.video) {
        updateVideoNote();
        renderPreviews();
      }
    });
    el.clickUrl.addEventListener("input", () => {
      hideResult();
      // A fixed link clears its error at once; a new one is judged on leaving.
      if (!clickUrlProblem(el.clickUrl.value)) setFieldError(el.clickUrl, el.clickUrlError, "");
      if (!el.generateBtn.classList.contains("is-loading")) setLoading(false);
    });
    el.clickUrl.addEventListener("change", () => {
      setFieldError(el.clickUrl, el.clickUrlError, clickUrlProblem(el.clickUrl.value));
    });
    applyOutputType();
  }

  // Everything around a preview banner inside its card: the card padding, the
  // header line, the flex gaps and the stage's own padding. Subtracting it is
  // what lets the height budget below be about the BANNER rather than the box.
  const CARD_CHROME = 78;

  /**
   * Size every preview so the whole product's format set is visible at once, at
   * the largest scale that still fits.
   *
   * Two constraints, whichever bites first: the width of the card, and the
   * height of one row — because having to scroll to compare the formats defeats
   * the point of a live preview. How many rows there are depends on the
   * product: two of the four Norsk Tipping / Houseads formats sit side by side,
   * ReadPeak's two fill one row, and a banner wider than the column (the 980×300
   * toppbanner) takes a row on its own.
   */
  function fitPreviews() {
    const body = $(".previews__body");
    const list = $(".previews__list");
    if (!body || !list) return;

    const cards = $$(".pcard", list);
    if (!cards.length) return;
    const twoUp = getComputedStyle(list).gridTemplateColumns.split(" ").length > 1;
    // A wide (or spanning) card always occupies a whole row; the rest pair up
    // when there is room for two columns.
    const wide = cards.filter((c) => c.classList.contains("pcard--wide") || c.classList.contains("pcard--span")).length;
    const narrow = cards.length - wide;
    const rows = wide + (twoUp ? Math.ceil(narrow / 2) : narrow);

    let rowHeight = Infinity;
    if (body.clientHeight && rows > 0) {
      const style = getComputedStyle(body);
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      const gap = parseFloat(getComputedStyle(list).rowGap) || 20;
      rowHeight = (body.clientHeight - padding - gap * (rows - 1)) / rows;
    }

    $$(".preview-stage", list).forEach((stage) => {
      const card = stage.closest(".pcard");
      if (!card) return;
      const w = parseFloat(stage.style.getPropertyValue("--w")) || 320;
      const h = parseFloat(stage.style.getPropertyValue("--h")) || 400;
      const isNewsgrid = w <= 200 && h <= 200;
      // Upper bounds: the small formats stop at life-size, which is the most
      // honest a preview can be; the big ones are too wide for that; the
      // 190×190 needs magnifying to be judged at all.
      const max = isNewsgrid ? 2 : w >= 500 ? 0.85 : 1;

      // Measure the CARD, not the stage: the stage shrink-wraps its own
      // content, so measuring it just reads back the scale already applied and
      // the banner never actually shrinks to fit a narrow column.
      const pad = parseFloat(getComputedStyle(card).paddingLeft) || 0;
      const availWidth = card.clientWidth - pad * 2;
      const availHeight = rowHeight - CARD_CHROME;

      let scale = max;
      if (availWidth > 0) scale = Math.min(scale, availWidth / w);
      if (isFinite(availHeight) && availHeight > 80) {
        // …but a preview shrunk past the point of being readable helps nobody.
        // On a short screen, let the panel scroll instead.
        const floor = isNewsgrid ? 1.2 : 0.6;
        scale = Math.min(scale, Math.max(availHeight / h, floor));
      }
      if (!isFinite(scale) || scale <= 0) scale = max;
      stage.style.setProperty("--scale", scale.toFixed(4));
    });
    layoutHits();
  }

  // -------- generate --------------------------------------------------------
  function hideResult() {
    el.result.hidden = true;
    el.result.classList.remove("is-stale");
    el.resultStale.hidden = true;
    el.resultMore.open = false;
    el.resultFiles.innerHTML = "";
    // The alternative packages point at one specific history entry, so they go
    // out with the result they belong to rather than lingering behind it.
    $$(".result__alt-link", el.resultAlt).forEach((node) => node.remove());
    el.downloadLink.removeAttribute("href");
    if (state.lastBlobUrl) {
      URL.revokeObjectURL(state.lastBlobUrl);
      state.lastBlobUrl = null;
    }
  }

  /**
   * A finished download made before the form changed is the previous banner,
   * so say so on it — until the next run replaces it.
   */
  function markStale() {
    if (el.result.hidden || el.result.classList.contains("is-stale")) return;
    el.result.classList.add("is-stale");
    el.resultStale.hidden = false;
  }

  // Every edit to the banner after a run: typing, sliders, selects, the
  // segmented choices and dragging the crop. Not the photo-link field (a new
  // photo resets the form anyway), the Pakke chips (other packages of the same
  // run) or the Houseads mode switch.
  function initStale() {
    const ignored = (target) => !!target.closest("#imageUrl, #fileInput");
    ["input", "change"].forEach((ev) =>
      el.form.addEventListener(ev, (e) => {
        if (!ignored(e.target)) markStale();
      })
    );
    el.form.addEventListener("click", (e) => {
      const seg = e.target.closest(".seg");
      if (seg && !seg.closest("#downloadSet, #outputType, .house-mode")) markStale();
    });
  }

  /** What stops a run right now, in words for the hint under the button. */
  function generateBlocker() {
    if (state.videoBusy) return "Venter på videoen – den lastes opp og behandles.";
    if (!state.imageDataUrl) return "Last opp et bilde eller hent det fra en lenke først.";
    if (state.outputType === "html") {
      if (!el.clickUrl.value.trim()) return "HTML5 trenger en klikk-lenke: fyll inn landingssiden under Nedlasting.";
      if (clickUrlProblem(el.clickUrl.value)) return "Klikk-lenken under Nedlasting er ikke en gyldig adresse.";
    }
    return "";
  }

  function setLoading(on) {
    el.generateBtn.classList.toggle("is-loading", on);
    const blocker = generateBlocker();
    el.generateBtn.disabled = on || !!blocker;
    // Say why the button is grey instead of leaving people to guess.
    el.generateHint.textContent = blocker;
    el.generateHint.hidden = on || !blocker;
    el.generateBtn.querySelector(".btn-generate__label").textContent = on
      ? "Genererer …"
      : "Generer bannere · " + setLabels(currentSet()).count;
  }

  // The server reports the ceiling it actually applied to each file, so the
  // flag cannot disagree with the limit the file was rendered against.
  function isOverBudget(bytes, limitBytes) {
    return limitBytes > 0 && bytes > limitBytes;
  }

  // What actually came out: name, size, and any compromise the encoder had to
  // make. Without this the user only finds out in Finder — which is exactly how
  // an over-the-limit file gets uploaded by accident.
  // Returns whether any file needs a look (over the limit or a compromise),
  // so the folded list can open itself.
  function renderReport(rawHeader, asHtml) {
    el.resultFiles.innerHTML = "";
    if (!rawHeader) return false;
    let rows;
    try {
      rows = JSON.parse(decodeURIComponent(rawHeader));
    } catch (_) {
      return false;
    }
    if (!Array.isArray(rows)) return false;

    let needsLook = false;
    rows.forEach((row) => {
      const bytes = asHtml ? row.htmlBytes : row.bytes;
      if (!bytes) return;
      const li = document.createElement("li");
      li.className = "result__file";

      const name = document.createElement("span");
      name.className = "result__file-name";
      name.textContent = (asHtml ? row.htmlFile : row.file) || row.label;

      // A package with video is held to Google Ad Manager's 1 MB instead.
      const limit = asHtml && row.htmlLimitBytes ? row.htmlLimitBytes : row.limitBytes;
      const size = document.createElement("span");
      size.className = "result__file-size" + (isOverBudget(bytes, limit) ? " is-over" : "");
      size.textContent = formatBytes(bytes);

      li.appendChild(name);
      li.appendChild(size);
      // Whatever the encoder (or the packager) had to compromise on.
      const noteText = asHtml ? row.htmlNote : row.note;
      if (noteText) {
        const note = document.createElement("span");
        note.className = "result__file-note";
        note.textContent = noteText;
        li.appendChild(note);
      }
      if (noteText || isOverBudget(bytes, limit)) needsLook = true;
      el.resultFiles.appendChild(li);
    });
    return needsLook;
  }

  /**
   * Links to the packages this run did NOT stream. Every generation renders the
   * product's whole format set and saves it, so the other combinations are
   * already on disk — no re-render, just a different way of bundling them.
   */
  function renderAltLinks(entryId, product, currentSetId, isHtml) {
    $$(".result__alt-link", el.resultAlt).forEach((node) => node.remove());
    const suffix = isHtml ? "&type=html" : "";
    // HTML5 is said once in the label rather than on every chip.
    el.resultAltLabel.textContent = isHtml ? "eller last ned i stedet (HTML5):" : "eller last ned i stedet:";
    const sets = F.getProduct(product).sets.filter((set) => set.id !== currentSetId);
    sets.forEach((set) => {
      const link = document.createElement("a");
      link.className = "result__alt-link";
      link.download = "";
      link.href = "/api/history/" + encodeURIComponent(entryId) + "/download?set=" + set.id + suffix;
      link.textContent = set.label;
      el.resultAlt.appendChild(link);
    });
    // An even grid: up to three per row, never one left hanging on its own.
    el.resultAlt.style.setProperty("--cols", sets.length === 4 ? 2 : Math.min(sets.length, 3) || 1);
    return sets.length;
  }

  function filenameFromDisposition(header, fallback) {
    if (!header) return fallback;
    const m = /filename="?([^"]+)"?/.exec(header);
    return m ? m[1] : fallback;
  }

  async function onGenerate(e) {
    e.preventDefault();
    if (!state.imageBlob) {
      toast("Last opp et bilde eller hent fra lenke først", "err");
      return;
    }
    if (state.outputType === "html") {
      const problem = el.clickUrl.value.trim()
        ? clickUrlProblem(el.clickUrl.value)
        : "Mangler klikk-lenke. Lim inn adressen til landingssiden, med https:// foran.";
      if (problem) {
        setFieldError(el.clickUrl, el.clickUrlError, problem);
        el.clickUrl.focus();
        return;
      }
    }
    hideResult();
    setLoading(true);
    // Freeze what this run is producing: the controls stay live while the
    // server works, and the result has to describe the request that was sent,
    // not whatever the form says by the time it comes back.
    const outputType = state.outputType;
    const downloadSet = currentSet();
    const product = state.product;
    // The renderer takes exactly what the previews were built from, so what
    // comes back cannot differ from what was on screen.
    const data = buildData();

    const fd = new FormData();
    fd.append("image", state.imageBlob, state.imageName);
    fd.append("product", product);
    fd.append("headline", data.headline);
    fd.append("subtitle", data.subtitle);
    fd.append("brandLabel", data.brandLabel);
    fd.append("ctaText", data.ctaText);
    fd.append("vinnersjanse", data.vinnersjanse);
    fd.append("showVinnerOnNewsgrid", state.showVinnerOnNewsgrid ? "1" : "0");
    fd.append("imagePositionX", state.posX);
    fd.append("imagePositionY", state.posY);
    fd.append("imageZoom", state.zoom);
    fd.append("headlineScales", JSON.stringify(data.headlineScales));
    fd.append(
      "autoFitTypes",
      JSON.stringify(productSpecs().filter((spec) => isAuto(spec)).map((spec) => spec.type))
    );
    fd.append("subtitleScale", state.subtitleScale);
    fd.append("lesMerSize", state.lesMerSize);
    fd.append("lesMerStyle", state.lesMerStyle);
    fd.append("accentColor", state.accentColor);
    fd.append("houseWeight", state.houseWeight);
    fd.append("resolution", state.resolution);
    fd.append("format", state.format);
    fd.append("filename", el.filename.value);
    fd.append("fileTag", currentFileTag());
    fd.append("jpegQuality", state.settings.export.jpegQuality);
    fd.append("downloadSet", downloadSet);
    fd.append("outputType", outputType);
    fd.append("clickUrl", el.clickUrl.value.trim());
    // The still above is the photo either way; the video rides along only where
    // it plays (the server applies the same rule).
    if (videoActive() && outputType === "html") fd.append("videoId", state.video.id);
    // Saved next to the files, so Historikk can open this banner again.
    fd.append("project", JSON.stringify(draftDoc()));

    try {
      const res = await fetch("/api/generate", { method: "POST", body: fd });
      const ctype = res.headers.get("content-type") || "";
      const isDownloadable = ctype.indexOf("application/zip") !== -1 || ctype.indexOf("image/") === 0;
      if (!res.ok || !isDownloadable) {
        let msg = "Generering feilet";
        try { msg = (await res.json()).error || msg; } catch (_) {}
        throw new Error(msg);
      }
      const entryId = res.headers.get("x-entry-id");
      const blob = await res.blob();
      const isHtml = outputType === "html";
      // Only a single-image download can end in something other than .zip, and
      // the size limit may have turned that PNG into a JPEG — so trust the
      // server's Content-Disposition first and keep this purely as a fallback.
      const singleImage = !isHtml && F.specsFor(product, downloadSet).length === 1;
      const fallbackExt = singleImage ? "png" : "zip";
      const name = filenameFromDisposition(
        res.headers.get("content-disposition"),
        (sanitizeFilename(el.filename.value) || "banner") + "." + fallbackExt
      );
      state.lastBlobUrl = URL.createObjectURL(blob);
      el.downloadLink.href = state.lastBlobUrl;
      el.downloadLink.download = name;
      el.downloadLink.textContent = setLabels(downloadSet).primary;
      const needsLook = renderReport(res.headers.get("x-banner-report"), isHtml);

      // Every generation renders + saves all 4 formats regardless of Pakke —
      // only THIS response (the blob above) matches what was selected. The
      // other two combinations are already on disk too, so offer them as
      // quick secondary links against that same history entry (no re-render).
      // A product with one package (Nyhetsgrid) has nothing to offer here.
      const altCount = entryId ? renderAltLinks(entryId, product, downloadSet, isHtml) : 0;
      el.resultAlt.hidden = altCount === 0;
      el.resultSummary.textContent = altCount ? "Filer og andre pakker" : "Filer";
      el.resultMore.hidden = altCount === 0 && !el.resultFiles.children.length;
      // A file over the limit or with a compromise should not hide in the fold.
      el.resultMore.open = needsLook;
      el.result.hidden = false;
      el.result.scrollIntoView({ behavior: "smooth", block: "nearest" });
      // Best-effort auto-download. If the browser blocks the programmatic
      // click (e.g. "multiple downloads"), the visible "Last ned" link below
      // is the reliable fallback.
      try { el.downloadLink.click(); } catch (_) {}
      toast("Bannere generert", "ok", "generate");
      loadHistory();
    } catch (err) {
      toast(err.message || "Generering feilet", "err", "generate");
    } finally {
      setLoading(false);
    }
  }

  // -------- history ---------------------------------------------------------
  async function loadHistory() {
    let items = [];
    try {
      items = await (await fetch("/api/history")).json();
    } catch (_) {
      items = [];
    }
    if (Array.isArray(items) && items.length) {
      el.historyCount.hidden = false;
      el.historyCount.textContent = items.length;
    } else {
      el.historyCount.hidden = true;
    }
    renderHistory(items);
  }

  /** The tool an entry came from, as the card's tag and the filter chips say it. */
  function historyLabel(entry) {
    return entry.kind === "wallpaper"
      ? "Wallpaper"
      : entry.kind === "bulk"
      ? "Bulk"
      : entry.kind === "live"
      ? "NT Live"
      : entry.kind === "puff"
      ? "Artikkelpuff"
      : entry.kind === "ntstor"
      ? "NT Storformat"
      : F.getProduct(entry.product).label;
  }

  let historyItems = [];
  let historyFilter = "";

  /** «Alle 18», «Norsk Tipping 4», … — only tools that have entries. */
  function renderHistoryFilters() {
    const counts = new Map();
    historyItems.forEach((entry) => {
      const label = historyLabel(entry);
      counts.set(label, (counts.get(label) || 0) + 1);
    });
    if (historyFilter && !counts.has(historyFilter)) historyFilter = "";
    el.historyFilters.innerHTML = "";
    el.historyFilters.hidden = counts.size < 2;
    const chip = (label, value, n) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (historyFilter === value ? " is-active" : "");
      b.setAttribute("aria-pressed", historyFilter === value ? "true" : "false");
      b.textContent = label;
      const count = document.createElement("span");
      count.className = "history__chip-n";
      count.textContent = String(n);
      b.appendChild(count);
      b.addEventListener("click", () => {
        historyFilter = value;
        renderHistory(historyItems);
      });
      el.historyFilters.appendChild(b);
    };
    chip("Alle", "", historyItems.length);
    Array.from(counts.keys())
      .sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, "nb"))
      .forEach((label) => chip(label, label, counts.get(label)));
  }

  function renderHistory(items) {
    historyItems = items;
    el.historyGrid.innerHTML = "";
    if (!items.length) {
      el.historyFilters.hidden = true;
      el.historyEmpty.hidden = false;
      return;
    }
    el.historyEmpty.hidden = true;
    renderHistoryFilters();
    items.filter((entry) => !historyFilter || historyLabel(entry) === historyFilter).forEach((entry, i) => {
      const card = document.createElement("article");
      card.className = "hcard";
      card.style.animationDelay = Math.min(i * 0.03, 0.4) + "s";

      const thumb = document.createElement("img");
      thumb.className = "hcard__thumb";
      thumb.loading = "lazy";
      thumb.alt = entry.filename;
      thumb.src = "/" + entry.thumbnailPath;
      // Wide formats are shown whole (never cropped) so the design reads as it is.
      if (entry.kind === "bulk" || entry.kind === "puff" || entry.kind === "ntstor" || entry.kind === "wallpaper") thumb.classList.add("hcard__thumb--wide");
      thumb.onerror = () => { thumb.src = "assets/placeholder.svg"; };

      const body = document.createElement("div");
      body.className = "hcard__body";
      const name = document.createElement("div");
      name.className = "hcard__name";
      name.textContent = entry.filename;
      // Entries predating the three-product split are Norsk Tipping.
      const tag = document.createElement("span");
      tag.className = "hcard__tag";
      tag.textContent = historyLabel(entry);
      name.appendChild(tag);
      const head = document.createElement("div");
      head.className = "hcard__head";
      head.textContent = entry.headline || "—";
      const time = document.createElement("span");
      time.className = "hcard__time";
      time.textContent = formatDate(entry.timestamp);

      const actions = document.createElement("div");
      actions.className = "hcard__actions";
      const base = "/api/history/" + encodeURIComponent(entry.id) + "/download";
      const button = (tag, text) => {
        const node = document.createElement(tag);
        node.className = "btn-ghost btn-sm";
        node.textContent = text;
        return node;
      };
      // One vocabulary on every card: «Last ned bilder/bilde», «Last ned
      // HTML5», «Åpne i editoren». Entries generated as HTML5 keep both: the
      // images (also the backup images for CM360) and the ready-to-upload
      // packages.
      const oneImage = entry.kind === "puff" || entry.kind === "ntstor" || entry.product === "readpeak";
      const dl = button("a", oneImage ? "Last ned bilde" : "Last ned bilder");
      dl.download = "";
      dl.href = base;
      let htmlHref = "";
      // A bulk run downloads as one ZIP, one folder per size; its HTML5
      // packages (when it made them) are a second ZIP.
      if (entry.kind === "bulk") {
        dl.href = base + "?layout=format";
        if (entry.outputType === "html") htmlHref = base + "?layout=format&type=html";
      } else if (entry.kind === "puff" || entry.kind === "ntstor") {
        if (entry.htmlFiles) htmlHref = base + "?type=html";
      } else if (entry.htmlFiles) {
        htmlHref = base + "?set=all&type=html";
      }
      actions.appendChild(dl);
      if (htmlHref) {
        const htmlDl = button("a", "Last ned HTML5");
        htmlDl.download = "";
        htmlDl.href = htmlHref;
        actions.appendChild(htmlDl);
      } else {
        dl.classList.add("hcard__wide");
      }

      // NT Live, Artikkelpuff, Storformat, Wallpaper and now the banners keep
      // their document (project.json), so they can be reopened, changed and
      // exported again.
      const reopen = entry.project && {
        banner: () => openBannerProject(entry),
        live: () => {
          switchTab("live", false, true);
          window.NTLIVE.main.openProject("/" + entry.folderPath + entry.project);
        },
        puff: () => {
          setHouseMode("puff");
          window.PUFF.main.openProject("/" + entry.folderPath + entry.project);
        },
        ntstor: () => {
          setNtMode("stor");
          window.NTSTOR.main.openProject("/" + entry.folderPath + entry.project);
        },
        wallpaper: () => {
          if (!confirm("Åpne dette designet i Wallpaper-editoren? Det du jobber med nå, kan hentes tilbake med Angre.")) return;
          switchTab("wallpaper", false, true);
          window.WPE.main.openProject("/" + entry.folderPath + entry.project);
        },
      }[entry.kind || "banner"];
      if (reopen) {
        const edit = button("button", "Åpne i editoren");
        edit.type = "button";
        edit.classList.add("hcard__wide");
        edit.addEventListener("click", reopen);
        actions.appendChild(edit);
      }

      // Delete is a square icon beside the name, so the action rows below
      // line up across the grid whatever each card offers.
      const del = document.createElement("button");
      del.className = "btn-ghost btn-sm is-danger hcard__del";
      del.type = "button";
      del.title = "Slett";
      del.setAttribute("aria-label", "Slett " + entry.filename + " fra " + formatDate(entry.timestamp));
      del.innerHTML =
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>';
      del.addEventListener("click", () => deleteEntry(entry, card));

      const top = document.createElement("div");
      top.className = "hcard__top";
      top.appendChild(name);
      top.appendChild(del);
      body.appendChild(top);
      body.appendChild(head);
      body.appendChild(time);
      body.appendChild(actions);
      card.appendChild(thumb);
      card.appendChild(body);
      el.historyGrid.appendChild(card);
    });
  }

  async function deleteEntry(entry, card) {
    if (!confirm("Slette «" + entry.filename + "» fra " + formatDate(entry.timestamp) + "? Det kan ikke angres.")) return;
    try {
      const res = await fetch("/api/history/" + encodeURIComponent(entry.id), { method: "DELETE" });
      if (!res.ok) throw new Error();
      card.remove();
      toast("Slettet", "ok", "delete");
      loadHistory();
    } catch (_) {
      toast("Kunne ikke slette pakken. Last siden på nytt og prøv igjen.", "err", "delete");
    }
  }

  // -------- tabs ------------------------------------------------------------
  // Three of the four tabs open the builder on a different product; the fourth
  // is the history log.
  // The open tab lives in the URL (#/houseads), so a reload or a shared link
  // lands on the same tab.
  // Same order as the tabs in the top bar (arrow keys follow it).
  const TAB_IDS = () => ["home", "norsktipping", "readpeak", "houseads", "live", "bulk", "wallpaper", "history"];
  /** The tab the address asks for; "#/" or no hash is the overview. */
  function tabFromHash() {
    const hash = location.hash || "";
    if (hash === "" || hash === "#" || hash === "#/") return "home";
    const m = /^#\/([\w-]+)/.exec(hash);
    return m && TAB_IDS().includes(m[1]) ? m[1] : null;
  }

  /** Houseads has two parts: the banners and the Artikkelpuff ("#/houseads/puff"). */
  function houseModeFromHash() {
    return /^#\/houseads\/puff\b/.test(location.hash || "") ? "puff" : "bannere";
  }

  /** Norsk Tipping has two parts: the banners and Storformat ("#/norsktipping/stor"). */
  function ntModeFromHash() {
    return /^#\/norsktipping\/stor\b/.test(location.hash || "") ? "stor" : "bannere";
  }

  function markNtMode() {
    $$("[data-nt-mode]").forEach((b) => {
      const on = b.dataset.ntMode === state.ntMode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  /** Switch Norsk Tipping between its banners and Storformat (a user choice). */
  function setNtMode(mode, replace) {
    state.ntMode = mode === "stor" ? "stor" : "bannere";
    markNtMode();
    switchTab("norsktipping", false, !replace);
  }

  /** Switch Houseads between its banners and the Artikkelpuff (a user choice). */
  function setHouseMode(mode, replace) {
    state.houseMode = mode === "puff" ? "puff" : "bannere";
    $$("[data-house-mode]").forEach((b) => {
      const on = b.dataset.houseMode === state.houseMode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    switchTab("houseads", false, !replace);
  }

  /**
   * Show a tab. `push` (a click on a tab, a card or a link) adds a history
   * entry so Back returns to the previous tool; everything else (first load,
   * arrow keys, following the address) only rewrites the current one.
   */
  function switchTab(tab, focusTab, push) {
    const isPuff = tab === "houseads" && state.houseMode === "puff";
    const isStor = tab === "norsktipping" && state.ntMode === "stor";
    const hash = tab === "home" ? "#/" : isPuff ? "#/houseads/puff" : isStor ? "#/norsktipping/stor" : "#/" + tab;
    if (location.hash !== hash) history[push ? "pushState" : "replaceState"](null, "", hash);
    state.shownHash = hash;
    const isHome = tab === "home";
    const isHistory = tab === "history";
    const isWallpaper = tab === "wallpaper";
    const isBulk = tab === "bulk";
    const isLive = tab === "live";
    const isBuilder = !isHome && !isHistory && !isWallpaper && !isBulk && !isLive && !isPuff && !isStor;
    el.tabs.forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
      b.tabIndex = active ? 0 : -1; // roving tabindex
      if (active && focusTab) b.focus();
      // A narrow bar scrolls its tabs sideways; keep the open one in view.
      if (active) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    el.viewHome.classList.toggle("is-hidden", !isHome);
    el.viewHome.tabIndex = isHome ? 0 : -1;
    el.viewNew.classList.toggle("is-hidden", !isBuilder);
    el.viewHistory.classList.toggle("is-hidden", !isHistory);
    el.viewWallpaper.classList.toggle("is-hidden", !isWallpaper);
    el.viewBulk.classList.toggle("is-hidden", !isBulk);
    el.viewLive.classList.toggle("is-hidden", !isLive);
    el.viewPuff.classList.toggle("is-hidden", !isPuff);
    el.viewPuff.tabIndex = isPuff ? 0 : -1;
    el.viewStor.classList.toggle("is-hidden", !isStor);
    el.viewStor.tabIndex = isStor ? 0 : -1;
    el.viewNew.tabIndex = isBuilder ? 0 : -1;
    el.viewHistory.tabIndex = isHistory ? 0 : -1;
    if (isHome) {
      renderResume();
      return;
    }
    if (isHistory) {
      loadHistory();
      return;
    }
    // Storformat is its own workspace inside Norsk Tipping, built on first use.
    if (isStor) {
      if (window.NTSTOR && window.NTSTOR.main) window.NTSTOR.main.activate();
      return;
    }
    // The Artikkelpuff is its own workspace inside Houseads, built on first use.
    if (isPuff) {
      if (window.PUFF && window.PUFF.main) window.PUFF.main.activate();
      return;
    }
    // NT Live is its own workspace, built on first use.
    if (isLive) {
      if (window.NTLIVE && window.NTLIVE.main) window.NTLIVE.main.activate();
      return;
    }
    // Bulk is its own workspace too, built on first use.
    if (isBulk) {
      if (window.BULK && window.BULK.main) window.BULK.main.activate();
      return;
    }
    // The wallpaper editor is its own workspace; it builds itself on first use.
    if (isWallpaper) {
      if (window.WPE && window.WPE.main) window.WPE.main.activate();
      return;
    }
    // The builder panel is shared, so say which tab it currently belongs to.
    el.viewNew.setAttribute("aria-labelledby", "tab-" + tab);
    if (tab !== state.product) {
      hideResult();
      applyProduct(tab);
    } else {
      requestAnimationFrame(fitPreviews);
      scheduleHeadlineCheck();
    }
  }

  /** Follow the address (Back/Forward, a typed or pasted link). */
  function syncFromHash() {
    const tab = tabFromHash();
    // Back/Forward can fire both events for one step; act once.
    if (!tab || location.hash === state.shownHash) return;
    if (tab === "norsktipping") {
      state.ntMode = ntModeFromHash();
      markNtMode();
    }
    if (tab === "houseads") {
      state.houseMode = houseModeFromHash();
      $$("[data-house-mode]").forEach((b) => {
        const on = b.dataset.houseMode === state.houseMode;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    switchTab(tab);
  }

  function initTabs() {
    el.tabs.forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab, false, true)));
    // WAI-ARIA tablist keyboard support: Arrow / Home / End move + select.
    const order = TAB_IDS();
    const tablist = document.querySelector(".tabs");
    tablist.addEventListener("keydown", (e) => {
      const activeBtn = document.querySelector(".tab.is-active");
      const cur = Math.max(0, order.indexOf(activeBtn ? activeBtn.dataset.tab : F.DEFAULT_PRODUCT));
      let next = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (cur + 1) % order.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (cur - 1 + order.length) % order.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = order.length - 1;
      if (next !== null) {
        e.preventDefault();
        switchTab(order[next], true);
      }
    });
    $$("[data-goto]").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.goto, false, true)));
    // pushState entries come back through popstate; links and typed
    // addresses through hashchange. Both just show what the address says.
    window.addEventListener("popstate", syncFromHash);
    window.addEventListener("hashchange", syncFromHash);
    // The Bannere | Artikkelpuff switch appears in both Houseads views.
    document.addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest("[data-house-mode]");
      if (btn) setHouseMode(btn.dataset.houseMode);
      const nt = e.target.closest && e.target.closest("[data-nt-mode]");
      if (nt) setNtMode(nt.dataset.ntMode);
    });
    window.ABC = Object.assign(window.ABC || {}, { setHouseMode, setNtMode });
  }

  // -------- settings --------------------------------------------------------
  function renderPresetRows(presets) {
    el.presetsList.innerHTML = "";
    presets.forEach((g) => el.presetsList.appendChild(presetRow(g)));
  }

  function presetRow(g) {
    const row = document.createElement("div");
    row.className = "preset-row";
    const label = document.createElement("input");
    label.type = "text";
    label.placeholder = "Navn";
    label.value = g.label || "";
    label.dataset.role = "label";
    label.setAttribute("aria-label", "Navn på spilltype");
    const vinner = document.createElement("input");
    vinner.type = "text";
    vinner.placeholder = "Vinnersjanse-tekst (tom = skjult)";
    vinner.value = g.vinnersjanse || "";
    vinner.dataset.role = "vinner";
    const del = document.createElement("button");
    del.type = "button";
    del.className = "preset-row__del";
    del.title = "Fjern";
    del.textContent = "×";
    del.addEventListener("click", () => row.remove());
    // The row's own name, so a screen reader hears whose text and whose ×.
    const nameRow = () => {
      const name = label.value.trim() || "ny spilltype";
      vinner.setAttribute("aria-label", "Vinnersjanse-tekst for " + name);
      del.setAttribute("aria-label", "Fjern " + name);
    };
    label.addEventListener("input", nameRow);
    nameRow();
    row.appendChild(label);
    row.appendChild(vinner);
    row.appendChild(del);
    return row;
  }

  /**
   * Every distinct format in the build, in product order. Keyed by the format's
   * label, which is the SIZE's identity — the ReadPeak 308×380 is one placement
   * whether Norsk Tipping or a florist bought it, so both share a row.
   */
  function limitRows() {
    const seen = new Set();
    const rows = [];
    F.ORDER.forEach((id) => {
      F.getProduct(id).specs.forEach((spec) => {
        if (seen.has(spec.label)) return;
        seen.add(spec.label);
        const house = spec.label.indexOf("house-") === 0;
        rows.push({
          label: spec.label,
          name: (house ? "Houseads " : "") + spec.name,
          size: spec.width + "×" + spec.height,
        });
      });
    });
    return rows;
  }

  function renderLimitRows(limits) {
    el.formatLimits.innerHTML = "";
    limitRows().forEach((row) => {
      const line = document.createElement("div");
      line.className = "limit-row";

      const name = document.createElement("span");
      name.className = "limit-row__name";
      name.textContent = row.name;
      const size = document.createElement("span");
      size.className = "limit-row__size";
      size.textContent = row.size;

      const input = document.createElement("input");
      input.type = "number";
      input.min = 0;
      input.max = 5000;
      input.step = 10;
      input.inputMode = "numeric";
      input.dataset.label = row.label;
      input.setAttribute("aria-label", "Maks KB for " + row.name + " " + row.size);
      const value = limits && Object.prototype.hasOwnProperty.call(limits, row.label) ? limits[row.label] : "";
      input.value = value === "" ? "" : String(value);

      const unit = document.createElement("span");
      unit.className = "limit-row__unit";
      unit.textContent = "KB";

      line.appendChild(name);
      line.appendChild(size);
      line.appendChild(input);
      line.appendChild(unit);
      el.formatLimits.appendChild(line);
    });
    syncLimitPlaceholders();
  }

  /** Blank inputs advertise the default they will actually inherit. */
  function syncLimitPlaceholders() {
    const fallback = +el.setMaxSize.value;
    const text = fallback > 0 ? String(fallback) : "av";
    $$("input", el.formatLimits).forEach((input) => (input.placeholder = text));
  }

  function collectFormatLimits() {
    const out = {};
    $$("input", el.formatLimits).forEach((input) => {
      const raw = input.value.trim();
      if (raw === "") return; // inherit the default
      const kb = Number(raw);
      if (isFinite(kb) && kb >= 0) out[input.dataset.label] = Math.round(kb);
    });
    return out;
  }

  function activeSeg(container) {
    const b = container.querySelector(".seg.is-active");
    return b ? b.dataset.val : null;
  }

  function collectSettingsFromForm() {
    const presets = $$(".preset-row", el.presetsList)
      .map((row) => ({
        label: $('[data-role="label"]', row).value.trim(),
        vinnersjanse: $('[data-role="vinner"]', row).value,
      }))
      .filter((g) => g.label);
    return {
      gamePresets: presets,
      staticBadges: {
        annonseText: el.setAnnonse.value.trim() || "Annonse",
        ageBadgeText: el.setAge.value.trim() || "18+ | Hjelpelinjen.no",
      },
      // Not edited in this drawer; sent back as loaded so a save never drops it.
      autoFit: state.settings.autoFit || {},
      export: {
        jpegQuality: +el.setQuality.value,
        maxFileSizeKb: +el.setMaxSize.value,
        formatLimits: collectFormatLimits(),
        superSample: el.setSuperSample.checked,
        includeTimestampInFilename: el.setTimestamp.checked,
        format: activeSeg(el.setFormat) || "png",
      },
    };
  }

  function maxSizeLabel(kb) {
    return kb > 0 ? kb + " KB" : "ingen grense";
  }

  function fillSettingsForm(s) {
    renderPresetRows(s.gamePresets);
    el.setAnnonse.value = s.staticBadges.annonseText;
    el.setAge.value = s.staticBadges.ageBadgeText;
    el.setQuality.value = s.export.jpegQuality;
    el.qualityOut.textContent = s.export.jpegQuality;
    el.setMaxSize.value = s.export.maxFileSizeKb;
    el.maxSizeOut.textContent = maxSizeLabel(s.export.maxFileSizeKb);
    renderLimitRows(s.export.formatLimits || {});
    el.setSuperSample.checked = s.export.superSample !== false;
    el.setTimestamp.checked = s.export.includeTimestampInFilename;
    segmentedSet(el.setFormat, s.export.format || "png");
    el.iconPreview.src = ageIconUrl() || "assets/norsktipping-icon.svg";
    el.resetIcon.hidden = !state.ageIcon;
  }

  // What sits behind the drawer: unreachable while it is open (modal).
  const behindDrawer = () => $$("body > .topbar, body > .main, body > footer");
  // The form as it was opened or last saved, to catch unsaved edits on close.
  const settingsSnapshot = () => JSON.stringify(collectSettingsFromForm());

  function openDrawer() {
    if (state._overlayTimer) {
      clearTimeout(state._overlayTimer);
      state._overlayTimer = null;
    }
    state._lastFocused = document.activeElement;
    fillSettingsForm(state.settings);
    state._settingsSaved = settingsSnapshot();
    renderSettingsPreview();
    el.drawerOverlay.hidden = false;
    el.drawer.removeAttribute("inert");
    el.drawer.setAttribute("aria-hidden", "false");
    behindDrawer().forEach((node) => node.setAttribute("inert", ""));
    requestAnimationFrame(() => {
      el.drawerOverlay.classList.add("is-open");
      el.drawer.classList.add("is-open");
      el.closeSettings.focus();
    });
  }
  function closeDrawer() {
    if (
      settingsSnapshot() !== state._settingsSaved &&
      !confirm("Du har endringer i Innstillinger som ikke er lagret. Lukke uten å lagre?")
    ) {
      return;
    }
    behindDrawer().forEach((node) => node.removeAttribute("inert"));
    el.drawerOverlay.classList.remove("is-open");
    el.drawer.classList.remove("is-open");
    el.drawer.setAttribute("aria-hidden", "true");
    el.drawer.setAttribute("inert", "");
    if (state._lastFocused && state._lastFocused.focus) state._lastFocused.focus();
    if (state._overlayTimer) clearTimeout(state._overlayTimer);
    state._overlayTimer = setTimeout(() => {
      el.drawerOverlay.hidden = true;
      state._overlayTimer = null;
    }, 320);
  }

  async function saveSettings() {
    const payload = collectSettingsFromForm();
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error();
      state.settings = await res.json();
      // saving a new default format also updates the current session
      state.format = state.settings.export.format || "png";
      segmentedSet(el.formatSel, state.format);
      fillSettingsForm(state.settings);
      state._settingsSaved = settingsSnapshot();
      rebuildGameSelect();
      renderPreviews();
      updateFilenamePreview();
      updateBudgetNote();
      toast("Innstillinger lagret", "ok", "settings");
    } catch (_) {
      toast("Kunne ikke lagre innstillinger. Sjekk at serveren kjører, og prøv igjen.", "err", "settings");
    }
  }

  async function uploadIcon(file) {
    if (!file) return;
    const fd = new FormData();
    fd.append("icon", file);
    try {
      const res = await fetch("/api/settings/badge-icon", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      state.ageIcon = data.ageIcon || null;
      el.iconPreview.src = ageIconUrl() || "assets/norsktipping-icon.svg";
      el.resetIcon.hidden = !state.ageIcon;
      renderPreviews();
      toast("Merket er oppdatert", "ok");
    } catch (err) {
      toast(err.message || "Kunne ikke laste opp merket", "err");
    }
  }

  async function resetIcon() {
    try {
      const res = await fetch("/api/settings/badge-icon", { method: "DELETE" });
      if (!res.ok) throw new Error();
      state.ageIcon = null;
      el.iconPreview.src = "assets/norsktipping-icon.svg";
      el.resetIcon.hidden = true;
      renderPreviews();
      toast("Standardmerket er i bruk igjen", "ok");
    } catch (_) {
      toast("Kunne ikke fjerne merket", "err");
    }
  }

  /**
   * The mark preview in Innstillinger: Norsk Tipping's Mobil banner with the
   * texts and mark as they stand in the form (not yet saved), and the photo
   * and headline from the builder when there is one.
   */
  function renderSettingsPreview() {
    if (!el.setPreview || !window.renderBanner) return;
    const preset = state.settings.gamePresets && state.settings.gamePresets[0];
    window.renderBanner(el.setPreview, "mobile", {
      product: "norsktipping",
      hideAgeBadge: false,
      imageDataUrl: state.imageDataUrl,
      placeholderUrl: "assets/placeholder.svg",
      imagePositionX: state.posX,
      imagePositionY: state.posY,
      imageZoom: state.zoom,
      headline: el.headline.value || "Overskrift kommer her",
      vinnersjanse: preset ? preset.vinnersjanse : "",
      headlineScales: {},
      ageIconUrl: el.iconPreview.getAttribute("src") || ageIconUrl(),
      annonseText: el.setAnnonse.value || el.setAnnonse.placeholder,
      ageBadgeText: el.setAge.value || el.setAge.placeholder,
    });
  }

  function initSettings() {
    [el.setAnnonse, el.setAge].forEach((input) => input.addEventListener("input", renderSettingsPreview));
    el.iconPreview.addEventListener("load", renderSettingsPreview);
    el.openSettings.addEventListener("click", openDrawer);
    el.closeSettings.addEventListener("click", closeDrawer);
    el.drawerOverlay.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && el.drawer.classList.contains("is-open")) closeDrawer();
    });
    el.addPreset.addEventListener("click", () =>
      el.presetsList.appendChild(presetRow({ label: "", vinnersjanse: "" }))
    );
    el.setQuality.addEventListener("input", () => (el.qualityOut.textContent = el.setQuality.value));
    el.setMaxSize.addEventListener("input", () => {
      el.maxSizeOut.textContent = maxSizeLabel(+el.setMaxSize.value);
      syncLimitPlaceholders();
    });
    segmented(el.setFormat, () => {});
    el.saveSettings.addEventListener("click", saveSettings);
    el.resetSettings.addEventListener("click", () => {
      if (confirm("Tilbakestille til standardverdier? (Lagre for å bekrefte)")) {
        fillSettingsForm(JSON.parse(JSON.stringify(DEFAULTS)));
      }
    });
    el.iconInput.addEventListener("change", () => {
      uploadIcon(el.iconInput.files[0]);
      el.iconInput.value = "";
    });
    el.resetIcon.addEventListener("click", resetIcon);
  }

  // -------- draft (survives a reload) ---------------------------------------
  // Like the Storformat: the banner being made is kept in localStorage, so a
  // reload or a closed tab does not lose it. Only references are stored — the
  // photo itself is kept on the server (the puff media store), a video is the
  // master the server already holds (lib/video.js keeps it for 21 days).
  // The same document is sent with every generation and saved next to it,
  // which is what «Åpne i editoren» in Historikk opens.
  const DRAFT_KEY = "abc-banner-draft-v1";
  let saveTimer = 0;
  let restoring = false;

  /** The banner being made, as plain data (no photo bytes). */
  function draftDoc() {
    const media = state.video
      ? { kind: "video", video: state.video, time: state.videoTime, name: state.videoName, size: state.videoSize }
      : state.imageRef
      ? { kind: "image", url: state.imageRef.url, name: state.imageName, size: state.imageRef.size || 0 }
      : null;
    return {
      v: 1,
      product: state.product,
      headline: el.headline.value,
      subtitle: el.subtitle.value,
      brandLabels: Object.assign({}, state.brandLabels),
      ctaText: state.ctaText,
      game: el.gameType.value,
      customVinner: el.customVinner.value,
      showVinnerOnNewsgrid: state.showVinnerOnNewsgrid,
      lesMerStyle: state.lesMerStyle,
      accentColor: state.accentColor,
      houseWeight: state.houseWeight,
      hl: Object.assign({}, state.hl),
      hlAuto: Object.assign({}, state.hlAuto),
      subtitleScale: state.subtitleScale,
      lesMerSize: state.lesMerSize,
      resolution: state.resolution,
      format: state.format,
      filename: el.filename.value,
      tags: Object.assign({}, state.tags),
      clickUrl: el.clickUrl.value,
      downloadSets: Object.assign({}, state.downloadSets),
      outputType: state.outputType,
      posX: state.posX,
      posY: state.posY,
      zoom: state.zoom,
      media,
    };
  }

  function scheduleSave() {
    if (restoring) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(draftDoc()));
      } catch (_) {
        /* private mode or full storage: the work simply does not survive a reload */
      }
    }, 250);
  }

  /** Keep a copy of a new photo on the server, for the draft. */
  function storeImageCopy(blob, dataUrl, name, size) {
    const fd = new FormData();
    fd.append("file", blob, name);
    fetch("/api/puff/media", { method: "POST", body: fd })
      .then((res) => (res.ok ? res.json() : null))
      .then((up) => {
        // Only if the photo is still the one that was sent.
        if (!up || !up.url || state.imageDataUrl !== dataUrl) return;
        state.imageRef = { url: up.url, size: size || up.bytes || 0 };
        scheduleSave();
      })
      .catch(() => {
        /* the banner still works; only a reload would lose the photo */
      });
  }

  const num = (v, lo, hi, fallback) => {
    const n = Number(v);
    return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
  };
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");

  /** Fill the form from a saved document (a draft or a Historikk project). */
  function applyDraftFields(d) {
    el.headline.value = str(d.headline, 120);
    el.subtitle.value = str(d.subtitle, 120);
    state.brandLabels = obj(d.brandLabels);
    state.ctaText = str(d.ctaText, 40) || "Les mer";
    if (d.game && $$("option", el.gameType).some((o) => o.value === d.game)) el.gameType.value = d.game;
    el.customVinner.value = str(d.customVinner, 120);
    onGameChange();
    state.showVinnerOnNewsgrid = !!d.showVinnerOnNewsgrid;
    el.newsgridVinner.checked = state.showVinnerOnNewsgrid;
    state.lesMerStyle = d.lesMerStyle === "button" ? "button" : "text";
    segmentedSet(el.lesMerStyle, state.lesMerStyle);
    state.accentColor = /^#[0-9a-fA-F]{6}$/.test(d.accentColor || "") ? d.accentColor : "#2f2f2f";
    el.accentColor.value = state.accentColor;
    if (el.accentHex) el.accentHex.textContent = state.accentColor;
    state.houseWeight = d.houseWeight === "regular" ? "regular" : "bold";
    segmentedSet(el.houseWeight, state.houseWeight);
    state.hl = obj(d.hl);
    state.hlAuto = obj(d.hlAuto);
    state.subtitleScale = num(d.subtitleScale, 0.5, 2, 1);
    state.lesMerSize = num(d.lesMerSize, 10, 40, 17);
    el.lesMerSize.value = state.lesMerSize;
    el.lesMerSizeOut.textContent = String(state.lesMerSize);
    state.resolution = [1, 1.5, 2].indexOf(Number(d.resolution)) !== -1 ? Number(d.resolution) : 1;
    segmentedSet(el.resolution, state.resolution);
    if (["png", "jpeg", "auto"].indexOf(d.format) !== -1) {
      state.format = d.format;
      segmentedSet(el.formatSel, state.format);
    }
    el.filename.value = str(d.filename, 120);
    state.tags = obj(d.tags);
    el.clickUrl.value = str(d.clickUrl, 2000);
    state.downloadSets = obj(d.downloadSets);
    state.outputType = d.outputType === "html" ? "html" : "image";
    segmentedSet(el.outputType, state.outputType);
    state.posX = num(d.posX, 0, 100, 50);
    state.posY = num(d.posY, 0, 100, 50);
    state.zoom = num(d.zoom, 0, C.MAX_ZOOM, 0);
    updateCounters();
    updateTagSummary();
    applyOutputType();
    applyProduct(state.product);
  }

  /** Bring a saved document's photo or video back. Resolves either way. */
  async function applyDraftMedia(media) {
    if (!media) return;
    if (media.kind === "video" && media.video && media.video.url) {
      const alive = await fetch(media.video.url, { method: "HEAD" }).then((r) => r.ok, () => false);
      if (!alive) {
        toast("Videoen er ikke lenger på serveren – last den opp på nytt. Stillbildet er hentet.", "err", "video");
        if (media.still) await applyDraftMedia({ kind: "image", url: media.still, name: "stillbilde.jpg" });
        return;
      }
      state.videoName = str(media.name, 200) || "video.mp4";
      state.videoSize = Number(media.size) || 0;
      state.videoBusy = true;
      const job = { abort() {} };
      state.videoUpload = job;
      showMediaCard(true);
      el.fileName.textContent = state.videoName;
      el.fileKind.hidden = false;
      setHitsBusy("work", "Henter videoen …");
      try {
        await startFromVideo(media.video, job, { time: media.time });
      } catch (_) {
        dropVideo();
        clearImage();
      }
      return;
    }
    if (media.kind === "image" && typeof media.url === "string" && /^\/(puff-assets|history)\//.test(media.url)) {
      setHitsBusy("work", "Henter bildet …");
      try {
        const res = await fetch(media.url);
        if (!res.ok) throw new Error("gone");
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        applyImage(blob, dataUrl, str(media.name, 200) || "bilde.jpg", Number(media.size) || blob.size, false, {
          keepCrop: true,
          ref: { url: media.url, size: Number(media.size) || blob.size },
        });
      } catch (_) {
        toast("Bildet fra forrige økt finnes ikke lenger – last det opp på nytt.", "err", "fetch");
      } finally {
        setHitsBusy(null);
      }
    }
  }

  async function openDoc(d) {
    restoring = true;
    try {
      applyDraftFields(d);
      await applyDraftMedia(d.media);
      applyCropTransform();
      refreshCropUi();
    } finally {
      restoring = false;
    }
    applyAutoFit();
    scheduleSave();
  }

  function restoreDraft() {
    let d = null;
    try {
      d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    } catch (_) {
      d = null;
    }
    if (d && d.v === 1) return openDoc(d);
    return Promise.resolve();
  }

  /** «Åpne i editoren» on a banner in Historikk. */
  async function openBannerProject(entry) {
    try {
      const res = await fetch("/" + entry.folderPath + entry.project);
      if (!res.ok) throw new Error();
      const p = await res.json();
      const product = F.PRODUCTS[entry.product] ? entry.product : state.product;
      if (product === "houseads") setHouseMode("bannere");
      if (product === "norsktipping") setNtMode("bannere");
      switchTab(product, false, true);
      dropVideo();
      if (state.imageDataUrl) clearImage();
      await openDoc(p.doc || {});
      toast("Banneret er åpnet – endre og generer det på nytt.", "ok", "reopen");
    } catch (_) {
      toast("Kunne ikke åpne banneret.", "err", "reopen");
    }
  }

  /**
   * Oversikt: one card per builder that has unfinished work in this browser —
   * the banners, the Storformat and the Artikkelpuff keep a draft.
   */
  function renderResume() {
    if (!el.homeResume) return;
    const read = (key) => {
      try {
        return JSON.parse(localStorage.getItem(key) || "null");
      } catch (_) {
        return null;
      }
    };
    const firstHeadline = (doc) => {
      if (!doc) return "";
      const stories = Array.isArray(doc.stories) ? doc.stories : [];
      const hit = stories.map((st) => st && st.headline).filter(Boolean)[0];
      return String(hit || doc.headline || "").replace(/\s+/g, " ").trim();
    };
    const hasMedia = (doc) =>
      !!doc && Array.isArray(doc.stories) && doc.stories.some((st) => st && st.src);
    const items = [];
    const banner = read(DRAFT_KEY);
    if (banner && (banner.media || (banner.headline || "").trim())) {
      const product = F.PRODUCTS[banner.product] ? banner.product : "norsktipping";
      items.push({ tool: F.getProduct(product).label + " · bannere", text: firstHeadline(banner), href: "#/" + product, media: !!banner.media });
    }
    const stor = read("ntstor:v1");
    if (stor && stor.doc && (firstHeadline(stor.doc) || hasMedia(stor.doc))) {
      items.push({ tool: "Norsk Tipping · Storformat", text: firstHeadline(stor.doc), href: "#/norsktipping/stor", media: hasMedia(stor.doc) });
    }
    const puffDraft = read("puff:v1");
    if (puffDraft && puffDraft.doc && (firstHeadline(puffDraft.doc) || hasMedia(puffDraft.doc))) {
      items.push({ tool: "Houseads · Artikkelpuff", text: firstHeadline(puffDraft.doc), href: "#/houseads/puff", media: hasMedia(puffDraft.doc) });
    }
    el.homeResumeList.innerHTML = "";
    items.forEach((it) => {
      const a = document.createElement("a");
      a.className = "resume";
      a.href = it.href;
      const tool = document.createElement("span");
      tool.className = "resume__tool";
      tool.textContent = it.tool;
      const text = document.createElement("span");
      text.className = "resume__text";
      text.textContent = it.text ? "«" + it.text + "»" : it.media ? "Bilde lastet opp, ingen overskrift ennå" : "Uten overskrift";
      const go = document.createElement("span");
      go.className = "resume__go";
      go.textContent = "Fortsett";
      go.setAttribute("aria-hidden", "true");
      a.append(tool, text, go);
      el.homeResumeList.appendChild(a);
    });
    el.homeResume.hidden = !items.length;
  }

  function initDraft() {
    ["input", "change", "click"].forEach((ev) => el.form.addEventListener(ev, scheduleSave));
  }

  // -------- boot ------------------------------------------------------------
  async function loadSettings() {
    try {
      const s = await (await fetch("/api/settings")).json();
      if (!s || !s.gamePresets) return;
      state.settings = s;
      state.ageIcon = s.ageIcon || null;
      state.videoStatus = s.video || null;
      // The size limit and the extra-sharpness pass both need sharp. Say so
      // plainly rather than quietly producing 1 MB files.
      if (s.imageTools && !s.imageTools.available) {
        el.imageToolsWarning.hidden = false;
        el.imageToolsWarning.textContent =
          "Bildebiblioteket «sharp» mangler, så størrelsesgrensen og ekstra skarphet er slått av " +
          "for denne økten. Kjør «npm install» på nytt for å få dem tilbake.";
      }
    } catch (_) {
      /* keep defaults */
    }
  }

  async function boot() {
    initUpload();
    initDrag();
    initFields();
    buildTagQuestions();
    initAppearance();
    initAdvanced();
    initOutputType();
    initTabs();
    initSettings();
    el.form.addEventListener("submit", onGenerate);
    initStale();
    initDraft();
    el.generateBtn.disabled = true;

    await loadSettings();
    // initialise the per-session download format from the saved default
    state.format = state.settings.export.format || "png";
    segmentedSet(el.formatSel, state.format);
    rebuildGameSelect("vikinglotto");
    updateBudgetNote();
    // Builds the previews, the size sliders and the packages for the product
    // whose tab is open, then renders everything.
    applyProduct(state.product);
    restoreDraft();
    state.houseMode = houseModeFromHash();
    $$("[data-house-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.houseMode === state.houseMode));
    state.ntMode = ntModeFromHash();
    markNtMode();
    switchTab(tabFromHash() || "home");
    loadHistory();
    // Wallpaper exports land in the same history.
    window.addEventListener("wallpaper:exported", loadHistory);
    window.addEventListener("bulk:exported", loadHistory);
    window.addEventListener("live:exported", loadHistory);
    window.addEventListener("puff:exported", loadHistory);
    window.addEventListener("ntstor:exported", loadHistory);
    // Text-size rules saved from the Bulk tab apply here at once.
    window.addEventListener("autofit:rules", (e) => {
      state.settings.autoFit = e.detail || {};
      applyAutoFit();
    });

    let raf = 0;
    window.addEventListener("resize", () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fitPreviews);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
