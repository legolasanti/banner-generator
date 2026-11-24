/* =========================================================================
   builder/stage.js — the hit layer over each photo in the banner builder's
   previews, so a photo is cropped right on the ad, as in the Storformat:
   drag to move it, arrow keys (Shift: further), + / − and trackpad pinch to
   zoom, double-click to reset, drop a file on it to replace it, click an
   empty one to pick a file. Hovering shows which format and how big the
   photo area is; an upload shows its progress on the photo.

   The banner itself never takes pointer events, so what is seen is exactly
   the creative. Reuses the Storformat's .ns-hit look (ntstor-ui.css).
   ========================================================================= */
(function () {
  "use strict";

  var NUDGE = 2; // banner px per arrow key press
  var NUDGE_BIG = 10;
  var ZOOM_STEP = 2; // % per + / − press (the banners zoom 0–30 %)
  var PINCH_GAIN = 0.15;

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  /** Offset of `node` inside `root`, in unscaled CSS pixels. */
  function offsetIn(node, root) {
    var x = 0;
    var y = 0;
    var n = node;
    while (n && n !== root) {
      x += n.offsetLeft;
      y += n.offsetTop;
      n = n.offsetParent;
    }
    return { x: x, y: y };
  }

  /**
   * @param {HTMLElement} scaler   the card's .preview-scaler (banner coordinates)
   * @param {Object} cb
   * @param {Function} cb.hasMedia  () → bool
   * @param {Function} cb.onPan     (dx, dy, box, phase) — box px; phase "start"|"move"
   * @param {Function} cb.onZoom    (delta)
   * @param {Function} cb.onReset   ()
   * @param {Function} cb.onFile    (File)
   * @param {Function} cb.onPick    ()
   */
  function attach(scaler, cb) {
    var tag = make("span", "ns-hit__tag");
    var bar = make("span", "ns-hit__bar");
    var track = make("span", "ns-hit__track");
    track.appendChild(bar);
    var busyLabel = make("span", "ns-hit__label", "Laster opp …");
    var busy = make("span", "ns-hit__busy");
    busy.appendChild(busyLabel);
    busy.appendChild(track);
    var node = make("div", "ns-hit bm-hit");
    node.tabIndex = 0;
    node.appendChild(tag);
    node.appendChild(make("span", "ns-hit__hint", "Dra for å flytte · knip for å zoome · dobbeltklikk nullstiller"));
    node.appendChild(busy);
    scaler.appendChild(node);

    var box = { w: 0, h: 0 };
    var drag = null;
    var label = "";

    node.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || !cb.hasMedia()) return;
      e.preventDefault();
      node.focus({ preventScroll: true });
      node.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY };
      node.classList.add("is-dragging");
      cb.onPan(0, 0, box, "start");
    });
    node.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var scale = parseFloat(getComputedStyle(node).getPropertyValue("--ns-scale")) || 1;
      // From the start of the drag, so rounding never accumulates.
      cb.onPan((e.clientX - drag.x) / scale, (e.clientY - drag.y) / scale, box, "move");
    });
    var end = function () {
      if (!drag) return;
      drag = null;
      node.classList.remove("is-dragging");
    };
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    node.addEventListener("dblclick", function () {
      if (cb.hasMedia()) cb.onReset();
    });
    node.addEventListener("click", function () {
      if (!cb.hasMedia() && !node.classList.contains("is-busy")) cb.onPick();
    });
    node.addEventListener("keydown", function (e) {
      if (!cb.hasMedia()) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          cb.onPick();
        }
        return;
      }
      var step = e.shiftKey ? NUDGE_BIG : NUDGE;
      // Same direction as dragging: the photo moves the way the arrow points.
      var move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (move) {
        e.preventDefault();
        cb.onPan(0, 0, box, "start");
        cb.onPan(move[0], move[1], box, "move");
        return;
      }
      var dz = e.key === "+" || e.key === "=" ? ZOOM_STEP : e.key === "-" ? -ZOOM_STEP : 0;
      if (dz) {
        e.preventDefault();
        cb.onZoom(dz);
      }
    });
    // Pinch on a trackpad (and Ctrl + wheel) zooms the photo.
    node.addEventListener(
      "wheel",
      function (e) {
        if (!e.ctrlKey || !cb.hasMedia()) return;
        e.preventDefault();
        cb.onZoom(-e.deltaY * PINCH_GAIN);
      },
      { passive: false }
    );
    ["dragenter", "dragover"].forEach(function (type) {
      node.addEventListener(type, function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        node.classList.add("is-drop");
      });
    });
    node.addEventListener("dragleave", function () {
      node.classList.remove("is-drop");
    });
    node.addEventListener("drop", function (e) {
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove("is-drop");
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) cb.onFile(file);
    });

    return {
      node: node,
      /**
       * Put the layer on the banner's photo area (bn = the rendered .bn).
       * @param {HTMLElement} bn
       * @param {string} name     the format's name, for the tag
       * @param {number} scale    the preview scale
       */
      layout: function (bn, name, scale) {
        var media = bn && bn.querySelector(".bn__media");
        if (!media || !media.offsetWidth) {
          node.hidden = true;
          return;
        }
        var at = offsetIn(media, bn);
        box = { w: media.offsetWidth, h: media.offsetHeight };
        node.hidden = false;
        node.style.left = at.x + "px";
        node.style.top = at.y + "px";
        node.style.width = box.w + "px";
        node.style.height = box.h + "px";
        node.style.setProperty("--ns-scale", String(scale || 1));
        var has = cb.hasMedia();
        node.classList.toggle("is-empty", !has);
        var text = name + " · bilde " + box.w + "×" + box.h;
        if (text !== label) {
          label = text;
          tag.textContent = text;
          node.title = text;
        }
        node.setAttribute("aria-label", text + (has ? " – piltaster flytter, + og − zoomer" : " – trykk Enter for å velge fil"));
      },
      /** null = not busy; 0–1 = progress; "work" = processing, no fraction. */
      setBusy: function (progress, text) {
        var on = progress != null;
        node.classList.toggle("is-busy", on);
        if (!on) return;
        busyLabel.textContent = text || "Laster opp …";
        bar.style.width = progress === "work" ? "100%" : Math.round(Math.max(0.04, progress) * 100) + "%";
        track.classList.toggle("is-working", progress === "work");
      },
      box: function () {
        return box;
      },
    };
  }

  window.BuilderStage = { attach: attach };
})();
