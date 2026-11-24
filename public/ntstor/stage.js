/* =========================================================================
   ntstor/stage.js — the live Storformat ad on the right: the real 980×400 or
   980×600, scaled to the panel, with a hit layer over each photo area.

   On a photo you can drag to move the crop, double-click to reset it, use
   the arrow keys (Shift: further) and + / − to zoom, pinch on a trackpad,
   click an empty one to pick a file, and drop files straight onto it. The ad
   itself never takes pointer events, so what you see is exactly the creative.

   Re-rendering the ad would restart every video, so a change that keeps the
   same files and layout only patches the DOM: crop geometry and the text.
   ========================================================================= */
(function () {
  "use strict";

  var NTSTOR = (window.NTSTOR = window.NTSTOR || {});
  var Ad = window.NtStor;
  var h = window.WPE.util.h;

  var NUDGE = 2; // px in the ad per arrow key press
  var NUDGE_BIG = 10;
  var ZOOM_STEP = 5;
  var PLACEHOLDER = "Overskrift kommer her";

  /** Everything that needs a fresh render rather than a patch. */
  function structureKey(doc, opts) {
    return JSON.stringify([
      doc.layout,
      doc.flip,
      doc.valign,
      doc.mediaW,
      doc.wideH,
      doc.mediaH,
      doc.duoW,
      doc.bg,
      doc.label,
      doc.vinnerStyle,
      opts.ageText,
      opts.ageIcon,
      Ad.activeStories(doc).map(function (s) {
        return [s.kind, s.src, s.poster, s.vinnersjanse, !!s.ingress];
      }),
    ]);
  }

  function px(n) {
    return Math.round(n * 1000) / 1000 + "px";
  }

  /**
   * @param {HTMLElement} host
   * @param {Object} cb
   * @param {Function} cb.onPan    (index, crop)
   * @param {Function} cb.onReset  (index)
   * @param {Function} cb.onZoom   (index, zoom)
   * @param {Function} cb.onFiles  (files, index|null)
   * @param {Function} cb.onPick   (index)
   * @param {Function} cb.onFit    (results)
   */
  function create(host, cb) {
    var frame = h("div.ns-stage__frame");
    var adRoot = h("div.ns-stage__ad");
    var hits = h("div.ns-stage__hits");
    frame.appendChild(adRoot);
    frame.appendChild(hits);
    host.appendChild(frame);

    var doc = null;
    var opts = {};
    var geo = null;
    var key = "";
    var scale = 1;
    var drag = null;
    var hitNodes = [];
    var busy = [null, null];

    function hasMedia(i) {
      return doc && doc.stories[i] && doc.stories[i].kind !== "empty";
    }

    function boxOf(i) {
      return geo.stories[i].media;
    }

    function buildHit(i) {
      var name = geo.stories.length > 1 ? Ad.STORY_NAMES[i] : "Bildet";
      var progress = h("span.ns-hit__bar");
      var tag = h("span.ns-hit__tag");
      var node = h(
        "div.ns-hit",
        { dataset: { story: String(i) }, tabindex: "0" },
        tag,
        h("span.ns-hit__hint", null, "Dra for å flytte · knip for å zoome · dobbeltklikk nullstiller"),
        h("span.ns-hit__empty", null, "Klikk eller slipp bilde/video her"),
        h("span.ns-hit__busy", null, h("span.ns-hit__label", null, "Laster opp …"), h("span.ns-hit__track", null, progress))
      );
      node._bar = progress;
      node._tag = tag;
      node._name = name;

      node.addEventListener("pointerdown", function (e) {
        if (e.button !== 0 || !hasMedia(i)) return;
        e.preventDefault();
        node.setPointerCapture(e.pointerId);
        drag = { i: i, x: e.clientX, y: e.clientY, crop: doc.stories[i].crop };
        node.classList.add("is-dragging");
      });
      node.addEventListener("pointermove", function (e) {
        if (!drag || drag.i !== i) return;
        var story = doc.stories[i];
        var box = boxOf(i);
        var dx = (e.clientX - drag.x) / scale;
        var dy = (e.clientY - drag.y) / scale;
        drag.x = e.clientX;
        drag.y = e.clientY;
        drag.crop = Ad.panBy(story.w, story.h, box.w, box.h, drag.crop, dx, dy);
        cb.onPan(i, drag.crop);
      });
      var end = function () {
        if (!drag || drag.i !== i) return;
        drag = null;
        node.classList.remove("is-dragging");
      };
      node.addEventListener("pointerup", end);
      node.addEventListener("pointercancel", end);
      node.addEventListener("dblclick", function () {
        if (hasMedia(i)) cb.onReset(i);
      });
      node.addEventListener("keydown", function (e) {
        if (!hasMedia(i)) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            cb.onPick(i);
          }
          return;
        }
        var story = doc.stories[i];
        var step = e.shiftKey ? NUDGE_BIG : NUDGE;
        // Same direction as dragging: the photo moves the way the arrow points.
        var move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (move) {
          e.preventDefault();
          var box = boxOf(i);
          cb.onPan(i, Ad.panBy(story.w, story.h, box.w, box.h, story.crop, move[0], move[1]));
          return;
        }
        var dz = e.key === "+" || e.key === "=" ? ZOOM_STEP : e.key === "-" ? -ZOOM_STEP : 0;
        if (dz) {
          e.preventDefault();
          cb.onZoom(i, story.crop.zoom + dz);
        }
      });
      // Pinch on a trackpad (and Ctrl + wheel) zooms the photo.
      node.addEventListener(
        "wheel",
        function (e) {
          if (!e.ctrlKey || !hasMedia(i)) return;
          e.preventDefault();
          cb.onZoom(i, doc.stories[i].crop.zoom - e.deltaY * 0.5);
        },
        { passive: false }
      );
      node.addEventListener("click", function () {
        if (!hasMedia(i)) cb.onPick(i);
      });
      node.addEventListener("dragenter", function (e) {
        e.preventDefault();
        node.classList.add("is-drop");
      });
      node.addEventListener("dragover", function (e) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        node.classList.add("is-drop");
      });
      node.addEventListener("dragleave", function () {
        node.classList.remove("is-drop");
      });
      node.addEventListener("drop", function (e) {
        e.preventDefault();
        e.stopPropagation();
        node.classList.remove("is-drop");
        if (e.dataTransfer.files && e.dataTransfer.files.length) cb.onFiles(e.dataTransfer.files, i);
      });
      return node;
    }

    /** One hit box per photo area of the current layout, placed on it. */
    function layoutHits() {
      var want = geo.stories.length;
      while (hitNodes.length > want) hits.removeChild(hitNodes.pop());
      while (hitNodes.length < want) {
        var node = buildHit(hitNodes.length);
        hits.appendChild(node);
        hitNodes.push(node);
      }
      hitNodes.forEach(function (node, i) {
        var box = boxOf(i);
        node.style.left = px(box.x);
        node.style.top = px(box.y);
        node.style.width = px(box.w);
        node.style.height = px(box.h);
        var label = (want > 1 ? i + 1 + " · " + node._name : node._name) + " · " + Math.round(box.w) + "×" + Math.round(box.h);
        node._tag.textContent = label;
        node.title = label;
        node.setAttribute("aria-label", label + (hasMedia(i) ? " – piltaster flytter, + og − zoomer" : " – trykk Enter for å velge fil"));
        node.classList.toggle("is-empty", !hasMedia(i));
        setBusy(i, busy[i]);
      });
    }

    // Files dropped anywhere else on the stage are spread over the stories.
    host.addEventListener("dragover", function (e) {
      e.preventDefault();
      host.classList.add("is-drop");
    });
    host.addEventListener("dragleave", function (e) {
      if (!host.contains(e.relatedTarget)) host.classList.remove("is-drop");
    });
    host.addEventListener("drop", function (e) {
      e.preventDefault();
      host.classList.remove("is-drop");
      if (e.dataTransfer.files && e.dataTransfer.files.length) cb.onFiles(e.dataTransfer.files, null);
    });

    // ---- scale ------------------------------------------------------------------
    function resize() {
      if (!geo) return;
      var style = getComputedStyle(host);
      var room = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      scale = Math.max(0.2, Math.min(1, room / geo.width));
      frame.style.width = px(geo.width * scale);
      frame.style.height = px(geo.height * scale);
      adRoot.style.width = px(geo.width);
      adRoot.style.height = px(geo.height);
      hits.style.width = px(geo.width);
      hits.style.height = px(geo.height);
      adRoot.style.transform = "scale(" + scale + ")";
      hits.style.transform = "scale(" + scale + ")";
      frame.style.setProperty("--ns-scale", String(scale));
    }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
    window.addEventListener("resize", resize);

    // ---- drawing ------------------------------------------------------------------
    function fillText(node, value) {
      while (node.firstChild) node.removeChild(node.firstChild);
      String(value || "")
        .split("\n")
        .forEach(function (line, n) {
          if (n) node.appendChild(document.createElement("br"));
          node.appendChild(document.createTextNode(line));
        });
    }

    function patch() {
      var items = adRoot.querySelectorAll(".ns__item");
      Ad.activeStories(doc).forEach(function (story, i) {
        var item = items[i];
        if (!item) return;
        var media = item.querySelector(".ns__img");
        if (media) {
          var box = boxOf(i);
          var p = Ad.placement(story.w, story.h, box.w, box.h, story.crop);
          media.style.left = px(p.left);
          media.style.top = px(p.top);
          media.style.width = px(p.width);
          media.style.height = px(p.height);
        }
        var head = item.querySelector(".ns__headline");
        var text = story.headline || PLACEHOLDER;
        if (head && head._text !== text) {
          fillText(head, text);
          head._text = text;
          head.classList.toggle("is-placeholder", !story.headline);
        }
        var ing = item.querySelector(".ns__ingress");
        if (ing && ing._text !== story.ingress) {
          fillText(ing, story.ingress);
          ing._text = story.ingress;
        }
      });
    }

    var fitTimer = 0;
    function refit() {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(function () {
        var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
        ready.then(function () {
          cb.onFit(Ad.fit(adRoot, doc));
        });
      }, 30);
    }

    /**
     * @param {Object} next     the document
     * @param {Object} o        { ageText, ageIcon } from Innstillinger
     */
    function update(next, o) {
      doc = next;
      opts = o || {};
      geo = Ad.geometry(doc);
      var k = structureKey(doc, opts);
      if (k !== key) {
        key = k;
        Ad.render(adRoot, doc, { mode: "preview", ageText: opts.ageText, ageIcon: opts.ageIcon, placeholder: PLACEHOLDER });
        adRoot.classList.add("ns-stage__ad");
        adRoot.querySelectorAll(".ns__headline").forEach(function (node, i) {
          node._text = doc.stories[i].headline || PLACEHOLDER;
        });
        adRoot.querySelectorAll(".ns__ingress").forEach(function (node) {
          var i = Number(node.closest(".ns__item").getAttribute("data-story"));
          node._text = doc.stories[i].ingress;
        });
        adRoot.querySelectorAll("video").forEach(function (v) {
          var p = v.play && v.play();
          if (p && p.catch) p.catch(function () {});
        });
      } else {
        patch();
      }
      layoutHits();
      resize();
      refit();
    }

    function setBusy(i, progress) {
      busy[i] = progress;
      var node = hitNodes[i];
      if (!node) return;
      var on = progress != null;
      node.classList.toggle("is-busy", on);
      if (on) node._bar.style.width = Math.round(Math.max(0.04, progress) * 100) + "%";
    }

    return { update: update, setBusy: setBusy, resize: resize };
  }

  NTSTOR.stage = { create: create };
})();
