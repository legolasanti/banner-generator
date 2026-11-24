/* =========================================================================
   bulk/editor.js — one row up close.

   Left: the photo as a media card (file, Bytt fil, Zoom / Vannrett /
   Loddrett) and the row's text and settings. Right: every chosen format at
   a readable size, each with its own text size — "Auto" follows the rules,
   switching it off gives a slider — and how the text fits.

   Each format's photo is a stage, as in Storformat: drag to move the crop,
   arrow keys (Shift = further), + / − and trackpad pinch to zoom, double-
   click resets, and a photo file dropped on it replaces the row's photo.
   There is still one focus point and one zoom per row: dragging in a format
   converts the pointer's px into focus % with that format's overflow, so
   the photo follows the pointer there and the other formats move with it.

   Alt+← / Alt+→ step through the rows the list showed when the editor was
   opened, in its order — the same rows even when fixing one takes it out of
   the «Feil» filter — and Esc closes. Tab stays inside the editor.
   ========================================================================= */
(function () {
  "use strict";

  var BULK = (window.BULK = window.BULK || {});
  var store = BULK.store;
  var state = BULK.state;
  var h = window.WPE.util.h;
  var C = BULK.crop;

  var HEADLINE_DEBOUNCE_MS = 160;
  var NUDGE_PX = 2; // banner px the photo moves per arrow key press
  var NUDGE_PX_BIG = 10;
  var ZOOM_STEP = 2;
  var PINCH_RATE = 0.08; // zoom per wheel delta unit
  var SOFT_ABOVE = 1.15; // same limit as the row's «Bildet er lite» (fit.js)
  var HINT = "Dra for å flytte · knip for å zoome · dobbeltklikk nullstiller";
  var HINT_SHORT = "Dra · knip · dobbeltklikk";
  var HINT_MIN_PX = 380; // on-screen photo width the long hint needs
  var HINT_SHORT_MIN_PX = 180; // … and the short one; narrower gets none
  var SINGLE_BELOW = 560; // previews narrower than this: one card per line
  var CARD_INSET = 36; // a preview card's side padding and border, px
  var IMAGE_TYPES = /^image\/(jpeg|png|webp|avif|gif)$/;

  var dom = null;
  var current = null; // row
  var navList = []; // the rows Alt+←/→ walk through, fixed when the editor opens
  var focusType = null;
  var lastFocus = null;
  var sliding = false; // a size slider is being dragged
  var cards = []; // the previews on screen: { spec, bn, hit, box, view }
  var cardsKey = ""; // what they were drawn from, minus focus and zoom
  var drag = null;

  /** The rows to step through: the list as it was, minus rows since removed. */
  function stepRows() {
    return navList.filter(function (r) { return state.rows.indexOf(r) !== -1; });
  }

  function build() {
    dom = {};
    dom.title = h("h2");
    dom.counter = h("span.bk-ed__counter");
    dom.prev = h("button.iconbtn", { type: "button", title: "Forrige rad (Alt+←)", "aria-label": "Forrige rad" }, BULK.ui.icon("left", 18));
    dom.next = h("button.iconbtn", { type: "button", title: "Neste rad (Alt+→)", "aria-label": "Neste rad" }, BULK.ui.icon("right", 18));
    dom.close = h("button.btn-primary", { type: "button" }, "Ferdig");
    dom.duplicate = h("button.btn-ghost.btn-sm", { type: "button", title: "Lag en kopi av raden rett under" }, "Dupliser");
    dom.remove = h("button.btn-ghost.btn-sm.is-danger", { type: "button", title: "Fjern raden fra listen (regnearket endres ikke)" }, "Fjern");
    dom.duplicate.addEventListener("click", function () {
      store.flushEdits("ed:");
      var copy = store.duplicateRow(current);
      navList.splice(navList.indexOf(current) + 1, 0, copy);
      open(copy.rid);
    });
    dom.remove.addEventListener("click", function () {
      var row = current;
      if (!confirm("Fjerne denne raden fra listen? Regnearket endres ikke.")) return;
      var list = stepRows();
      var next = list[list.indexOf(row) + 1] || list[list.indexOf(row) - 1];
      store.flushEdits("ed:");
      store.removeRows([row]);
      if (next) open(next.rid);
      else close();
    });
    dom.prev.addEventListener("click", function () { step(-1); });
    dom.next.addEventListener("click", function () { step(1); });
    dom.close.addEventListener("click", close);

    buildMedia();

    // Text and settings
    dom.headline = h("textarea.bk-input", { rows: 3, maxlength: 200, "aria-label": "Overskrift" });
    dom.count = h("span.counter");
    dom.headline.addEventListener("input", function () {
      dom.count.textContent = window.BannerAutofit.countChars(dom.headline.value) + " tegn";
      // The row typed in, not whichever row is open when the timer fires.
      var row = current;
      var text = dom.headline.value;
      store.deferEdit("ed:" + row.rid, function () {
        if (state.rows.indexOf(row) === -1) return;
        store.updateRow(row, { headline: text.replace(/\s+/g, " ").trim() }, { refit: true });
      }, HEADLINE_DEBOUNCE_MS);
    });

    dom.weight = h("div.segmented.bk-seg", { role: "group", "aria-label": "Skrift" });
    [["", "Som resten"], ["bold", "Halvfet"], ["regular", "Normal"]].forEach(function (w) {
      var b = h("button.seg", { type: "button", "data-val": w[0] }, w[1]);
      b.addEventListener("click", function () { store.updateRow(current, { weight: w[0] }, { refit: true, touch: true }); });
      dom.weight.appendChild(b);
    });

    dom.filename = h("input.bk-input", { type: "text", maxlength: 100, placeholder: "lages fra overskriften" });
    dom.filename.addEventListener("input", function () { store.updateRow(current, { filename: dom.filename.value.trim() }, { touch: true }); });
    dom.fileOut = h("span.field__hint.bk-ed__fileout");
    dom.click = h("input.bk-input", { type: "url", placeholder: "https://… (bare for HTML5)", spellcheck: "false" });
    dom.click.addEventListener("input", function () { store.updateRow(current, { clickUrl: dom.click.value.trim() }, { touch: true }); });
    dom.include = h("input", { type: "checkbox" });
    dom.include.addEventListener("change", function () { store.updateRow(current, { include: dom.include.checked }); });
    dom.issues = h("ul.bk-issues.bk-issues--ed");

    var field = function (label, control, extra) {
      return h("div.bk-ed__field", null, h("label.field__label", null, label, extra || null), control);
    };

    dom.previews = h("div.bk-ed__previews");
    // The column can change width without the window resizing (a scrollbar
    // appearing, the layout settling after opening): draw the cards again.
    if (window.ResizeObserver) {
      var lastWidth = 0;
      new ResizeObserver(function () {
        var w = dom && dom.previews.clientWidth;
        if (current && w && w !== lastWidth) {
          lastWidth = w;
          renderSoon();
        }
      }).observe(dom.previews);
    }

    var left = h(
      "div.bk-ed__left",
      null,
      dom.media,
      h("h4.overline.bk-ed__section", null, "Tekst og fil"),
      field("Overskrift", dom.headline, dom.count),
      productFields(field),
      state.product === "houseads" ? field("Skrift", dom.weight) : null,
      field("Filnavn", dom.filename, dom.fileOut),
      field("Klikk-lenke", dom.click),
      h("label.bk-check", null, dom.include, h("span", null, "Ta med i nedlastingen")),
      dom.issues,
      h("div.bk-ed__rowacts", null, dom.duplicate, dom.remove)
    );

    dom.root = h(
      "div.wp-modal.bk-ed",
      { role: "dialog", "aria-modal": "true", "aria-label": "Juster banner" },
      h(
        "div.wp-modal__card.bk-ed__card",
        null,
        h("header.wp-modal__head", null, dom.prev, dom.next, dom.title, dom.counter, h("span.bk-ed__keys", null, "Alt + ← / → for å bla · Esc lukker"), dom.close),
        h(
          "div.bk-ed__grid",
          null,
          left,
          h(
            "div.bk-ed__right",
            null,
            h("p.bk-hint.bk-ed__righthint", null, "Dra i et bilde for å flytte utsnittet – det følger med i alle formatene. Slipp en bildefil rett på bildet for å bytte. Tekststørrelsen settes automatisk etter reglene; skru av Auto for å sette den selv."),
            dom.previews
          )
        )
      )
    );
    dom.root.addEventListener("mousedown", function (e) {
      if (e.target === dom.root) close();
    });
    dom.root.addEventListener("keydown", onKey);
  }

  /**
   * The fields the product's own tab has: Ingress and Merkevare for ReadPeak
   * and Norsk Tipping, Knappetekst for ReadPeak, Spilltype and Vinnersjanse
   * for Norsk Tipping. Empty means "the run's default", shown as placeholder.
   */
  function productFields(field) {
    var L = window.BULK_PRODUCTS.LIMITS;
    var out = [];
    var text = function (key, tag, attrs, refit) {
      var el = h(tag + ".bk-input", attrs);
      el.addEventListener("input", function () {
        var row = current;
        var value = el.value;
        store.deferEdit("ed:" + row.rid + ":" + key, function () {
          if (state.rows.indexOf(row) === -1) return;
          var patch = {};
          patch[key] = value.replace(/\s+/g, " ").trim();
          store.updateRow(row, patch, { refit: refit, touch: true });
        }, HEADLINE_DEBOUNCE_MS);
      });
      dom.text[key] = el;
      return el;
    };
    dom.text = {};
    if (store.has("subtitle")) {
      out.push(field("Ingress", text("subtitle", "textarea", { rows: 2, maxlength: L.subtitle, "aria-label": "Ingress" }, true), h("span.field__hint", null, "vises i 308×380")));
    }
    if (store.has("brandLabel")) {
      out.push(field("Merkevare", text("brandLabel", "input", { type: "text", maxlength: L.brandLabel, "aria-label": "Merkevare" }, true)));
    }
    if (store.has("ctaText")) {
      out.push(field("Knappetekst", text("ctaText", "input", { type: "text", maxlength: L.ctaText, "aria-label": "Knappetekst" }, true)));
    }
    if (store.has("gameType")) {
      dom.game = h("select.bk-input", { "aria-label": "Spilltype" });
      dom.game.addEventListener("change", function () {
        var preset = store.gamePresets().filter(function (g) { return g.id === dom.game.value; })[0];
        store.updateRow(current, { gameType: preset ? preset.label : "" }, { refit: true, touch: true });
      });
      out.push(field("Spilltype", dom.game));
      out.push(field("Vinnersjanse", text("vinnersjanse", "input", { type: "text", maxlength: L.vinnersjanse, "aria-label": "Vinnersjanse" }, true), h("span.field__hint", null, "tomt = spillets")));
    }
    return out;
  }

  /** Fill the product fields from the row; the run's defaults as placeholders. */
  function renderProductFields(row) {
    Object.keys(dom.text || {}).forEach(function (key) {
      var el = dom.text[key];
      if (document.activeElement !== el) el.value = row[key] || "";
    });
    if (dom.text.brandLabel) dom.text.brandLabel.placeholder = (state.common.brandLabel[state.product] || "Ingen") + " (felles)";
    if (dom.text.ctaText) dom.text.ctaText.placeholder = (state.common.ctaText || "Ingen knapp") + " (felles)";
    if (dom.game) {
      var presets = store.gamePresets();
      var match = window.BULK_PRODUCTS.matchGame(row.gameType, presets);
      var fallback = window.BULK_PRODUCTS.matchGame(store.defaultGame(), presets);
      dom.game.innerHTML = "";
      dom.game.appendChild(h("option", { value: "" }, "Som resten" + (fallback ? " (" + fallback.label + ")" : "")));
      presets.forEach(function (g) { dom.game.appendChild(h("option", { value: g.id }, g.label)); });
      dom.game.value = match ? match.id : "";
      dom.text.vinnersjanse.placeholder = store.vinnerOf(Object.assign({}, row, { vinnersjanse: "" })) || "Ingen vinnersjanse";
    }
  }

  function onKey(e) {
    BULK.ui.trapTab(dom.root, e);
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      step(e.key === "ArrowLeft" ? -1 : 1);
    }
  }

  // ---- the photo: one focus point and one zoom for every format ------------
  function hasPhoto() {
    return !!(current && current.image && current.image.status === "ok");
  }

  function setPos(x, y) {
    store.updateRow(current, { pos: { x: C.clampPct(x), y: C.clampPct(y) } });
  }

  function setZoom(z) {
    store.updateRow(current, { zoom: C.clampZoom(z) }, { touch: true });
  }

  /** Back to the middle of the photo at no zoom (double-click, «Nullstill utsnitt»). */
  function resetCrop() {
    var row = current;
    store.updateRow(row, { pos: { x: 50, y: 50 } });
    store.updateRow(row, { zoom: 0 }, { touch: true });
  }

  /** A photo file chosen or dropped: the same upload as «Bytt fil». */
  function replacePhoto(files) {
    var file = Array.prototype.filter.call(files || [], function (f) { return IMAGE_TYPES.test(f.type); })[0];
    if (!file) {
      if (files && files.length) BULK.source.toast("Kun JPG, PNG, WEBP, AVIF eller GIF", "err");
      return;
    }
    BULK.source.uploadImage(current, file).catch(function (err) { BULK.source.toast(err.message, "err"); });
  }

  /** Make `node` take dropped photo files, outlined while one is over it. */
  function dropTarget(node, cls) {
    node.addEventListener("dragover", function (e) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      node.classList.add(cls);
    });
    node.addEventListener("dragleave", function (e) {
      if (!node.contains(e.relatedTarget)) node.classList.remove(cls);
    });
    node.addEventListener("drop", function (e) {
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove(cls);
      if (e.dataTransfer.files && e.dataTransfer.files.length) replacePhoto(e.dataTransfer.files);
    });
  }

  /** The photo's overflow in one format at the row's zoom (banner px). */
  function roomOf(card, row) {
    var img = row.image || {};
    return C.room(img.width, img.height, card.spec.media.width, card.spec.media.height, row.zoom);
  }

  function slider(label, attrs, onInput) {
    var input = h("input", Object.assign({ type: "range", "aria-label": label }, attrs));
    var out = h("output.pu-slider__out");
    input.addEventListener("input", function () { onInput(Number(input.value)); });
    return { node: h("label.pu-slider", null, h("span.pu-slider__name", null, label), input, out), input: input, out: out };
  }

  /** The media card on the left, as Storformat's: file, swap, crop sliders. */
  function buildMedia() {
    dom.focusNote = h("span.bk-ed__note");
    dom.autoFocus = h("button.link.bk-link", { type: "button", title: "Tilbake til fokuspunktet fra arket eller det automatiske" }, "Automatisk");
    dom.autoFocus.addEventListener("click", function () { store.updateRow(current, { pos: null }); });

    dom.imgFile = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp,image/avif,image/gif", hidden: true });
    dom.imgFile.addEventListener("change", function () {
      var files = dom.imgFile.files;
      replacePhoto(files);
      dom.imgFile.value = "";
    });
    var pick = function () { dom.imgFile.click(); };
    dom.thumbImg = h("img.pu-slot__img", { alt: "" });
    dom.thumb = h("div.pu-slot__thumb", { title: "Bytt fil" }, dom.thumbImg);
    dom.thumb.addEventListener("click", pick);
    dom.fileInfo = h("span.pu-slot__file", { "aria-live": "polite" });
    dom.imgUpload = h("button.btn-ghost.btn-sm", { type: "button" }, "Bytt fil");
    dom.imgUpload.addEventListener("click", pick);
    dom.imgAgain = h("button.btn-ghost.btn-sm", { type: "button", title: "Hent bildet fra lenken i arket en gang til" }, "Hent på nytt");
    dom.imgAgain.addEventListener("click", function () { BULK.source.refetchImage(current); });

    dom.imgUrl = h("input.bk-input.input--sm", { type: "url", placeholder: "Lim inn ny bildelenke", spellcheck: "false", "aria-label": "Ny bildelenke" });
    dom.imgFetch = h("button.btn-ghost.btn-sm", { type: "button" }, "Hent");
    dom.imgFetch.addEventListener("click", function () {
      if (!dom.imgUrl.value.trim()) return dom.imgUrl.focus();
      BULK.source.setImageUrl(current, dom.imgUrl.value);
    });

    dom.zoom = slider("Zoom", { min: 0, max: C.MAX_ZOOM, step: 1 }, setZoom);
    dom.posX = slider("Vannrett", { min: 0, max: 100, step: 1 }, function (v) { setPos(v, store.positionOf(current).y); });
    dom.posY = slider("Loddrett", { min: 0, max: 100, step: 1 }, function (v) { setPos(store.positionOf(current).x, v); });
    dom.resetCrop = h("button.btn-ghost.btn-sm", { type: "button" }, "Nullstill utsnitt");
    dom.resetCrop.addEventListener("click", resetCrop);
    dom.warn = h("p.pu-slot__warn");

    dom.media = h(
      "article.pu-slot.bk-media",
      null,
      dom.imgFile,
      h("div.pu-slot__title", null, h("span", null, "Bilde"), dom.focusNote, dom.autoFocus),
      h("div.pu-slot__top", null, dom.thumb, h("div.pu-slot__body", null, dom.fileInfo, h("div.pu-slot__actions", null, dom.imgUpload, dom.imgAgain))),
      h("div.bk-row.bk-media__url", null, dom.imgUrl, dom.imgFetch),
      h(
        "div.pu-slot__controls",
        null,
        dom.zoom.node,
        dom.posX.node,
        dom.posY.node,
        h("div.pu-slot__row", null, h("span.field__help", null, "Dra i forhåndsvisningene, bruk piltastene eller knip for å zoome."), dom.resetCrop)
      ),
      dom.warn
    );
    dropTarget(dom.media, "is-drop");
  }

  /** «hotell.jpg» from a link or a local file name. */
  function fileName(row) {
    var s = String(row.imageUrl || "").replace(/^\(lokal fil\)\s*/, "");
    var last = s.split(/[?#]/)[0].split("/").filter(Boolean).pop() || "";
    try { last = decodeURIComponent(last); } catch (e) { /* keep it as written */ }
    return last.length > 40 ? last.slice(0, 28) + "…" + last.slice(-10) : last;
  }

  function renderMedia(row) {
    var img = row.image || {};
    var ok = img.status === "ok";
    var busy = img.status === "loading" || img.status === "waiting";
    if (ok) {
      if (dom.thumbImg.getAttribute("src") !== img.previewUrl) dom.thumbImg.setAttribute("src", img.previewUrl);
    } else dom.thumbImg.removeAttribute("src");
    dom.thumbImg.hidden = !ok;
    dom.media.classList.toggle("is-empty", !ok);
    dom.media.classList.toggle("is-busy", busy);
    var bytes = window.PUFF && window.PUFF.media ? window.PUFF.media.formatBytes(img.bytes) : "";
    dom.fileInfo.textContent = ok
      ? [img.name || fileName(row) || "bilde", img.width ? img.width + "×" + img.height : "", bytes].filter(Boolean).join(" · ")
      : img.status === "error"
      ? img.error || "Bildet kunne ikke hentes"
      : img.status === "missing"
      ? "Ingen bildelenke i arket – slipp et bilde her"
      : "Henter bilde …";
    dom.fileInfo.title = row.imageUrl || "";
    dom.fileInfo.classList.toggle("is-bad", img.status === "error" || img.status === "missing");
    dom.imgAgain.hidden = !/^https?:\/\//i.test(row.imageUrl) || busy;
    dom.focusNote.textContent = row.pos ? "· satt for hånd" : row.sheetFocus ? "· fra arket" : state.smartCrop && img.focus ? "· automatisk" : "· midten";
    dom.autoFocus.hidden = !row.pos;

    var pos = store.positionOf(row);
    var zoom = row.zoom || 0;
    setValue(dom.zoom.input, zoom);
    dom.zoom.out.textContent = 100 + Math.round(zoom) + " %"; // the photo's size, not «0 %»
    dom.zoom.input.disabled = !ok;
    dom.zoom.node.classList.toggle("is-disabled", !ok);
    // An axis is worth a slider when the photo can move along it in at least one format.
    var rooms = cards.map(function (c) { return roomOf(c, row); });
    [[dom.posX, pos.x, "x"], [dom.posY, pos.y, "y"]].forEach(function (s) {
      var free = rooms.some(function (r) { return r[s[2]] >= C.MIN_ROOM_PX; });
      setValue(s[0].input, pos[s[2]]);
      s[0].out.textContent = Math.round(s[1]) + " %";
      s[0].input.disabled = !ok || !free;
      s[0].node.classList.toggle("is-disabled", s[0].input.disabled);
      s[0].node.title = ok && !free ? "Zoom inn litt for å kunne flytte bildet denne veien" : "";
    });
    dom.resetCrop.disabled = !ok;

    // Measured against the format that enlarges the photo most, at the
    // chosen resolution — the same sum as the row's «Bildet er lite».
    var res = state.output.type === "html" ? 1 : state.output.resolution || 1;
    var worst = null;
    if (ok && img.width) {
      cards.forEach(function (c, i) {
        var k = rooms[i].scale * res;
        if (!worst || k > worst.k) worst = { k: k, name: c.spec.name };
      });
    }
    dom.warn.textContent = worst && worst.k > SOFT_ABOVE ? "Lav oppløsning: forstørres " + Math.round(worst.k * 100) + " % i " + worst.name + " og kan bli uskarp." : "";
    dom.warn.hidden = !dom.warn.textContent;
  }

  function setValue(input, value) {
    if (input.value !== String(value)) input.value = String(value);
  }

  // ---- the stage over each format's photo ----------------------------------
  /** One hit box over a format's photo: drag, keys, pinch, double-click, drop. */
  function buildHit(card) {
    var tag = h("span.ns-hit__tag");
    var hint = h("span.ns-hit__hint");
    var node = h(
      "div.ns-hit.bk-hit",
      { tabindex: "0", dataset: { type: card.spec.type } },
      tag,
      hint,
      h("span.ns-hit__empty", null, "Slipp et bilde her"),
      h("span.ns-hit__busy", null, h("span.ns-hit__label", null, "Henter bilde …"))
    );
    node._tag = tag;
    node._hint = hint;

    node.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || !hasPhoto()) return;
      e.preventDefault();
      node.focus({ preventScroll: true });
      node.setPointerCapture(e.pointerId);
      var pos = store.positionOf(current);
      drag = { type: card.spec.type, x: e.clientX, y: e.clientY, fx: pos.x, fy: pos.y };
      node.classList.add("is-dragging");
    });
    node.addEventListener("pointermove", function (e) {
      if (!drag || drag.type !== card.spec.type) return;
      var room = roomOf(card, current);
      // Kept unrounded and clamped step by step, so turning back after
      // running into an edge moves the photo straight away.
      drag.fx = Math.max(0, Math.min(100, drag.fx + C.dragToFocus((e.clientX - drag.x) / card.view, room.x)));
      drag.fy = Math.max(0, Math.min(100, drag.fy + C.dragToFocus((e.clientY - drag.y) / card.view, room.y)));
      drag.x = e.clientX;
      drag.y = e.clientY;
      setPos(drag.fx, drag.fy);
    });
    var end = function () {
      if (!drag || drag.type !== card.spec.type) return;
      drag = null;
      node.classList.remove("is-dragging");
      renderSoon();
    };
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    node.addEventListener("lostpointercapture", end);
    node.addEventListener("dblclick", function () {
      if (hasPhoto()) resetCrop();
    });
    node.addEventListener("keydown", function (e) {
      if (!hasPhoto() || e.altKey || e.metaKey || e.ctrlKey) return;
      var step = e.shiftKey ? NUDGE_PX_BIG : NUDGE_PX;
      // Same direction as dragging: the photo moves the way the arrow points.
      var move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (move) {
        e.preventDefault();
        var room = roomOf(card, current);
        var pos = store.positionOf(current);
        setPos(pos.x + C.dragToFocus(move[0], room.x), pos.y + C.dragToFocus(move[1], room.y));
        return;
      }
      var dz = e.key === "+" || e.key === "=" ? ZOOM_STEP : e.key === "-" ? -ZOOM_STEP : 0;
      if (dz) {
        e.preventDefault();
        setZoom((current.zoom || 0) + dz);
      }
    });
    // Pinch on a trackpad (and Ctrl + wheel) zooms the photo.
    node.addEventListener(
      "wheel",
      function (e) {
        if (!e.ctrlKey || !hasPhoto()) return;
        e.preventDefault();
        setZoom((current.zoom || 0) - e.deltaY * PINCH_RATE);
      },
      { passive: false }
    );
    dropTarget(node, "is-drop");
    return node;
  }

  /** Where each format's photo area sits, its hit box on it, and its labels. */
  function placeHits() {
    var ok = hasPhoto();
    var busy = current.image && (current.image.status === "loading" || current.image.status === "waiting");
    cards.forEach(function (c) {
      var media = c.bn.querySelector(".bn__media");
      if (!media) return;
      var outer = c.bn.getBoundingClientRect();
      var r = media.getBoundingClientRect();
      c.box = { x: (r.left - outer.left) / c.view, y: (r.top - outer.top) / c.view, w: c.spec.media.width, h: c.spec.media.height };
      var node = c.hit;
      node.style.left = c.box.x + "px";
      node.style.top = c.box.y + "px";
      node.style.width = c.box.w + "px";
      node.style.height = c.box.h + "px";
      var label = c.spec.name + " · bilde " + c.box.w + "×" + c.box.h;
      var onScreen = c.box.w * c.view;
      node._tag.textContent = onScreen >= HINT_SHORT_MIN_PX ? label : c.box.w + "×" + c.box.h;
      node._hint.textContent = onScreen >= HINT_MIN_PX ? HINT : onScreen >= HINT_SHORT_MIN_PX ? HINT_SHORT : "";
      node._hint.hidden = !node._hint.textContent;
      node.title = label;
      node.setAttribute("aria-label", label + (ok ? " – piltaster flytter utsnittet, + og − zoomer" : " – slipp en bildefil her"));
      node.classList.toggle("is-empty", !ok && !busy);
      node.classList.toggle("is-busy", !!busy);
    });
  }

  /**
   * A new focus point or zoom only moves the photos: the same style
   * banner.js mediaImg() writes, set on the drawn banners, so a drag or a
   * held arrow key does not rebuild the cards under the pointer or focus.
   */
  function patchPhotos() {
    var pos = store.positionOf(current);
    var x = C.clampPct(pos.x);
    var y = C.clampPct(pos.y);
    var scale = 1 + C.clampZoom(current.zoom) / 100;
    cards.forEach(function (c) {
      c.bn.querySelectorAll(".bn__img, .bn__video").forEach(function (el) {
        el.style.objectPosition = x + "% " + y + "%";
        el.style.transformOrigin = x + "% " + y + "%";
        el.style.transform = "scale(" + scale + ")";
      });
    });
  }

  // ---- previews ---------------------------------------------------------
  /** How the headline fits in one format, in the words Storformat uses. */
  function fitLine(f, isManual, spec) {
    if (!f) return { text: "", cls: "" };
    if (!f.fits) return { text: "For mye tekst – blir kuttet. " + window.BannerAutofit.describe(f) + ".", cls: "is-bad" };
    var pct = Math.round(f.scale * 100);
    if (isManual) return { text: "Passer – satt for hånd til " + pct + " %.", cls: "is-ok" };
    if (!spec.autoFit) {
      return f.scale < 1 - 1e-6
        ? { text: "Passer – overskriften er krympet til " + pct + " %.", cls: "is-warn" }
        : { text: "Passer – overskriften i full størrelse (100 %).", cls: "is-ok" };
    }
    if (f.scale < f.ruleScale - 1e-6) {
      return { text: "Passer – krympet til " + pct + " % (regelen sier " + Math.round(f.ruleScale * 100) + " %).", cls: "is-warn" };
    }
    return { text: "Passer – regel: " + f.chars + " tegn → " + pct + " %.", cls: "is-ok" };
  }

  /** The key/value list under a format: photo, text area, headline type. */
  function specList(c) {
    var body = c.bn.querySelector(".bn__body");
    var head = c.bn.querySelector(".bn__headline");
    var rows = [["Bilde", c.spec.media.width + "×" + c.spec.media.height]];
    if (body) {
      var r = body.getBoundingClientRect();
      rows.push(["Tekstfelt", Math.round(r.width / c.view) + "×" + Math.round(r.height / c.view)]);
    }
    if (head) {
      var cs = getComputedStyle(head);
      var family = cs.fontFamily.split(",")[0].replace(/["']/g, "").trim();
      rows.push(["Overskrift", family + (+cs.fontWeight >= 600 ? " Bold " : " ") + Math.round(parseFloat(cs.fontSize)) + " px"]);
    }
    return h(
      "dl.pu-spec.bk-ed__spec",
      null,
      rows.map(function (r) { return h("div", null, h("dt", null, r[0]), h("dd", null, r[1])); })
    );
  }

  /** Everything the cards are drawn from except the crop, which is patched. */
  function previewKey(row, width) {
    var data = Object.assign({}, store.bannerData(row), { imagePositionX: 0, imagePositionY: 0, imageZoom: 0 });
    return JSON.stringify([row.rid, width, store.specs().map(function (s) { return s.type; }), data, row.fit, row.manual, row.image && row.image.status]);
  }

  function renderPreviews() {
    var row = current;
    var width = Math.max(200, dom.previews.clientWidth);
    var key = previewKey(row, width);
    if (key === cardsKey && !focusType && cards.length) {
      patchPhotos(); // the photo areas and their hit boxes stay where they are
      return;
    }
    var active = document.activeElement;
    var refocus = active && active.classList && active.classList.contains("bk-hit") && dom.previews.contains(active) ? active.dataset.type : null;
    dom.previews.innerHTML = "";
    cards = [];
    cardsKey = key;
    // A phone has room for one card per line; two would shrink each banner
    // below the size its labels and the measurements need.
    var single = width < SINGLE_BELOW;
    dom.previews.classList.toggle("is-single", single);
    var data = store.bannerData(row);
    store.specs().forEach(function (spec) {
      var f = row.fit[spec.type];
      var isManual = row.manual[spec.type] != null;
      var scale = store.scaleOf(row, spec.type);
      var wide = spec.width >= 700;
      var colW = wide || single ? width : (width - 16) / 2;
      var view = Math.min(1, (colW - CARD_INSET) / spec.width);

      var bn = h("div.bn");
      var hits = h("div.bk-hits");
      var stage = h("div.preview-stage.bk-stage", null, h("div.preview-scaler", null, bn, hits));
      stage.style.setProperty("--w", spec.width);
      stage.style.setProperty("--h", spec.height);
      stage.style.setProperty("--scale", view.toFixed(4));
      stage.style.setProperty("--ns-scale", view.toFixed(4));
      window.renderBanner(bn, spec.type, data);
      var card = { spec: spec, bn: bn, view: view, box: null, hit: null };
      card.hit = buildHit(card);
      hits.appendChild(card.hit);
      cards.push(card);

      var auto = h("input", { type: "checkbox", checked: !isManual });
      var slider = h("input", { type: "range", min: 50, max: 160, step: 5, value: Math.round(scale * 100), disabled: !isManual, "aria-label": spec.name + " tekststørrelse" });
      var out = h("output", null, Math.round(scale * 100) + " %");
      auto.addEventListener("change", function () {
        var manual = Object.assign({}, row.manual);
        if (auto.checked) delete manual[spec.type];
        else manual[spec.type] = scale;
        store.updateRow(row, { manual: manual }, { refit: true });
      });
      // While the slider is held, only this banner is redrawn: rebuilding the
      // cards would replace the slider under the pointer and end the drag.
      slider.addEventListener("input", function () {
        sliding = true;
        out.textContent = slider.value + " %";
        var manual = Object.assign({}, row.manual);
        manual[spec.type] = +slider.value / 100;
        store.updateRow(row, { manual: manual }, { refit: true });
        window.renderBanner(bn, spec.type, store.bannerData(row));
      });
      slider.addEventListener("change", function () {
        sliding = false;
        renderSoon();
      });

      var fit = fitLine(f, isManual, spec);
      card.node = h(
        "article.pcard.bk-ed__pcard" + (wide ? ".pcard--wide" : "") + (f && !f.fits ? ".is-bad" : "") + (focusType === spec.type ? ".is-focus" : ""),
        null,
        h("header.pcard__head", null, h("span.pcard__name", null, spec.name), h("span.pcard__dim", null, spec.width + " × " + spec.height)),
        h("div.pcard__stage", null, stage),
        // The fit line above the controls, so the Auto/slider rows sit at
        // the bottom of every card and line up across a row of cards.
        h("p.pu-fit.bk-ed__fit" + (fit.cls ? "." + fit.cls : ""), { "aria-live": "polite" }, fit.text),
        h(
          "div.bk-ed__size",
          null,
          h("label.bk-check", { title: "Følg tekststørrelse-reglene" }, auto, h("span", null, "Auto")),
          slider,
          out
        )
      );
      dom.previews.appendChild(card.node);
    });
    // Measured once the banners are laid out on the page.
    cards.forEach(function (c) {
      c.node.appendChild(specList(c));
    });
    placeHits();
    if (refocus) {
      var again = dom.previews.querySelector('.bk-hit[data-type="' + refocus + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    if (focusType) {
      var target = dom.previews.querySelector(".is-focus");
      if (target) target.scrollIntoView({ block: "nearest" });
      focusType = null;
    }
  }

  function renderLeft() {
    var row = current;
    var list = stepRows();
    var idx = list.indexOf(row);
    dom.title.textContent = row.sheetRow ? "Rad " + row.sheetRow : "Banner";
    dom.counter.textContent = idx >= 0 ? idx + 1 + " av " + list.length : "";
    dom.prev.disabled = idx <= 0;
    dom.next.disabled = idx === -1 || idx >= list.length - 1;

    renderMedia(row);

    if (document.activeElement !== dom.headline && dom.headline.value !== row.headline) dom.headline.value = row.headline;
    dom.count.textContent = window.BannerAutofit.countChars(dom.headline.value) + " tegn";
    Array.prototype.forEach.call(dom.weight.children, function (b) {
      b.classList.toggle("is-active", b.dataset.val === (row.weight || ""));
    });
    if (document.activeElement !== dom.filename) dom.filename.value = row.filename;
    dom.fileOut.textContent = "→ " + store.fileBaseOf(row);
    dom.fileOut.title = "Navnet filene får i ZIP-en (uten format og filtype)";
    if (document.activeElement !== dom.click) dom.click.value = row.clickUrl;
    dom.click.placeholder = state.output.clickUrl ? state.output.clickUrl + " (standard)" : "https://… (bare for HTML5)";
    renderProductFields(row);
    dom.include.checked = row.include;
    dom.issues.innerHTML = "";
    row.issues
      .filter(function (i) { return i.level !== "pending"; })
      .forEach(function (i) { dom.issues.appendChild(h("li.bk-issue.bk-issue--" + i.level, null, i.text)); });
  }

  function render() {
    if (!current) return;
    renderPreviews(); // first: the media card reads the formats' photo areas
    renderLeft();
  }

  function open(rid, type) {
    var row = store.findRow(rid);
    if (!row) return;
    if (!dom) build();
    store.flushEdits(); // the card's headline, if it was still being typed
    // Another row: its own text in the fields, even the one that has focus
    // (renderLeft leaves a focused field alone so typing is not overwritten).
    if (row !== current) {
      dom.headline.value = row.headline;
      dom.filename.value = row.filename;
      dom.click.value = row.clickUrl;
      Object.keys(dom.text || {}).forEach(function (key) { dom.text[key].value = row[key] || ""; });
    }
    current = row;
    focusType = type || null;
    dom.imgUrl.value = "";
    if (!dom.root.isConnected) {
      lastFocus = document.activeElement;
      navList = store.viewRows();
      if (navList.indexOf(row) === -1) navList = state.rows.slice();
      document.body.appendChild(dom.root);
    }
    requestAnimationFrame(function () {
      render();
      dom.headline.focus({ preventScroll: true });
    });
  }

  function step(dir) {
    store.flushEdits("ed:");
    var list = stepRows();
    var idx = list.indexOf(current);
    var next = list[idx + dir];
    if (next) open(next.rid);
  }

  function close() {
    if (!dom || !dom.root.isConnected) return;
    store.flushEdits("ed:");
    dom.root.remove();
    current = null;
    navList = [];
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  var queued = false;
  function renderSoon() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      if (!current) return;
      if (sliding) renderLeft();
      else render();
    });
  }

  // Another product has other fields: the editor is built again next time.
  store.on(function (what) {
    if (what !== "product" || !dom) return;
    close();
    dom = null;
    cards = [];
    cardsKey = "";
  });

  store.on(function (what, payload) {
    if (!current || !dom || !dom.root.isConnected) return;
    if (what === "fit" && payload === current) renderSoon();
    else if (what === "row" && payload.row === current) renderSoon();
    else if (what === "evaluated" || what === "formats" || what === "crop") renderSoon();
    else if ((what === "rows" || what === "list") && state.rows.indexOf(current) === -1) close();
  });
  window.addEventListener("resize", function () {
    if (current) renderSoon();
  });

  BULK.editor = { open: open, close: close };
})();
