/* =========================================================================
   editor/canvas.js — the Wallpaper canvas: draws the artboard(s), the guides
   and the selection, and owns zoom.

   Two ways of looking at the design:
     • one artboard at a time (Bakgrunn or Toppbanner), or
     • "Samlet" — both together, exactly where they end up on the page: the
       top banner sits on the background at x 460, y 0. Clicking an element
       makes its artboard the active one, so both can be designed in one go.

   All coordinates the rest of the editor sees are in the ACTIVE artboard's
   own pixels. In Samlet view the top banner's origin (460, 0) is added on
   the way to the screen and taken off on the way back — see origin().

   Layout (screen space):
     .wp-stage            scroll container
       .wp-world          sized to the zoomed view + margin
         .wp-boardwrap    the view's on-screen box (W·zoom × H·zoom)
           .wp-scaler     transform: scale(zoom) — artboards at 1:1 inside
             .wp-ab                  background (or the single artboard)
             .wp-tbhost > .wp-ab     top banner, positioned in Samlet view
           svg.wp-guides  safe area, page overlay, snap lines (never exported)
           .wp-sel        selection boxes and handles
           .wp-uploads    progress boxes over images being uploaded

   Elements are rendered incrementally: a node is rebuilt only when its
   content changes; a move or resize just rewrites its frame.
   Pointer interaction lives in interact.js.
   ========================================================================= */
(function () {
  "use strict";

  var WPE = (window.WPE = window.WPE || {});
  var Render = window.WallpaperRender;
  var Spec = window.WallpaperSpec;
  var store = WPE.store;
  var geom = WPE.geom;
  var h = WPE.util.h;

  var SVG_NS = "http://www.w3.org/2000/svg";
  // Room around the artboard: a little at the sides, the board names above
  // and the overlay legend below (which may wrap to two lines).
  var PAD_X = 28;
  var PAD_TOP = 36;
  var PAD_BOTTOM = 60;
  var autoFit = true; // the zoom is "fit to window" until the user zooms
  var MIN_ZOOM = 0.05;
  var MAX_ZOOM = 4;

  var dom = {};
  var nodes = { background: {}, topbanner: {} }; // board → element id → { node, key }
  var snapGuides = [];
  var hoverId = null;
  var liveLabel = null;
  var raf = 0;
  var dirty = { board: false };
  var lastMode = null;
  var uploads = {}; // key → { board, x, y, w, h, progress } in artboard px

  function assetUrl(id) {
    return "/wp-assets/" + encodeURIComponent(id);
  }

  function combined() {
    return !!store.state.view.combined;
  }

  /** The size of what the canvas shows. */
  function viewSpec() {
    return combined() ? Spec.get("background") : store.boardSpec();
  }

  /** Where the active artboard's (0,0) sits inside the view, in px. */
  function origin(board) {
    var key = board || store.state.view.board;
    if (combined() && key === "topbanner") {
      var tb = Spec.get("background").site.topbanner;
      return { x: tb.x, y: tb.y };
    }
    return { x: 0, y: 0 };
  }

  /** Which artboard a point in VIEW coordinates belongs to. */
  function boardAtView(p) {
    if (!combined()) return store.state.view.board;
    var tb = Spec.get("background").site.topbanner;
    return p.x >= tb.x && p.x <= tb.x + tb.width && p.y >= tb.y && p.y <= tb.y + tb.height ? "topbanner" : "background";
  }

  // ---- mount -----------------------------------------------------------------
  function mount(host) {
    dom.stage = host;
    dom.world = h("div.wp-world");
    dom.wrap = h("div.wp-boardwrap");
    dom.scaler = h("div.wp-scaler");
    dom.roots = { background: h("div"), topbanner: h("div") };
    dom.tbHost = h("div.wp-tbhost");
    dom.tbHost.appendChild(dom.roots.topbanner);
    dom.guides = document.createElementNS(SVG_NS, "svg");
    dom.guides.setAttribute("class", "wp-guides");
    dom.sel = h("div.wp-sel");
    dom.uploads = h("div.wp-uploads", { "aria-live": "polite" });
    // Names above the artboards and a key to the overlays below them —
    // outside the design, so they never cover it.
    dom.frameTags = h("div.wp-frametags");
    dom.legend = h("div.wp-legend", { "aria-hidden": "true" });
    dom.empty = emptyCard();
    dom.marquee = h("div.wp-marquee", { hidden: true });
    dom.scaler.appendChild(dom.roots.background);
    dom.scaler.appendChild(dom.tbHost);
    dom.wrap.appendChild(dom.scaler);
    dom.wrap.appendChild(dom.guides);
    // Tags go under the selection layer: a rotate handle stays on top.
    dom.wrap.appendChild(dom.frameTags);
    dom.wrap.appendChild(dom.sel);
    dom.wrap.appendChild(dom.legend);
    dom.wrap.appendChild(dom.empty);
    dom.wrap.appendChild(dom.uploads);
    dom.world.appendChild(dom.wrap);
    dom.world.appendChild(dom.marquee);
    host.appendChild(dom.world);

    store.subscribe(function (what) {
      if (what === "doc") schedule(true);
      else if (what === "board") {
        schedule(true);
        // Switching artboards by clicking in Samlet view must not jump.
        if (!combined()) requestAnimationFrame(fit);
      } else if (what === "sel" || what === "view") {
        var mode = combined();
        if (mode !== lastMode) {
          lastMode = mode;
          schedule(true);
          requestAnimationFrame(fit);
        } else schedule(false);
      }
    });
    lastMode = combined();
    WPE.fontload.onChange(function () {
      schedule(true);
    });
    // Panels opening/closing fire a resize too: a board that was fitted
    // stays fitted to the new space; a zoom the user chose is left alone.
    window.addEventListener("resize", function () {
      if (autoFit) requestAnimationFrame(fit);
      else schedule(false);
    });
  }

  function schedule(board) {
    if (board) dirty.board = true;
    if (raf) return;
    raf = requestAnimationFrame(flush);
  }

  function flush() {
    raf = 0;
    if (dirty.board) renderBoards();
    layout();
    drawGuides();
    drawSelection();
    drawUploads();
    dirty.board = false;
  }

  function flushNow() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    dirty.board = true;
    flush();
  }

  // ---- artboards ---------------------------------------------------------------
  function visibleBoards() {
    return combined() ? ["background", "topbanner"] : [store.state.view.board];
  }

  function renderOne(key) {
    var root = dom.roots[key];
    var board = store.state.doc.artboards[key];
    var spec = Spec.get(key);
    var map = nodes[key];
    root.className = "wp-ab";
    root.style.width = spec.width + "px";
    root.style.height = spec.height + "px";
    root.style.background = Render.fillCss(board.bg);

    var editing = store.state.view.editing;
    var keep = {};
    board.elements.forEach(function (el, i) {
      keep[el.id] = true;
      var rec = map[el.id];
      var ckey = Render.contentKey(el);
      if (rec && (rec.key === ckey || editing === el.id)) {
        Render.applyFrame(rec.node, el);
      } else {
        var node = Render.renderElement(el, { assetUrl: assetUrl });
        if (rec) root.replaceChild(node, rec.node);
        rec = map[el.id] = { node: node, key: ckey };
      }
      if (root.children[i] !== rec.node) root.insertBefore(rec.node, root.children[i] || null);
    });
    Object.keys(map).forEach(function (id) {
      if (keep[id]) return;
      map[id].node.remove();
      delete map[id];
    });
    board.elements.forEach(function (el) {
      if (el.type === "text" && map[el.id]) geom.setMeasured(el.id, map[el.id].node.offsetHeight);
    });
  }

  function renderBoards() {
    var show = visibleBoards();
    ["background", "topbanner"].forEach(function (key) {
      var on = show.indexOf(key) !== -1;
      var host = key === "topbanner" ? dom.tbHost : dom.roots.background;
      host.style.display = on ? "" : "none";
      if (on) renderOne(key);
    });
    var o = combined() ? origin("topbanner") : { x: 0, y: 0 };
    dom.tbHost.style.left = o.x + "px";
    dom.tbHost.style.top = o.y + "px";
    dom.tbHost.classList.toggle("is-placed", combined());
  }

  function nodeFor(id, board) {
    var rec = nodes[board || store.state.view.board][id];
    return rec ? rec.node : null;
  }

  /** The artboard a rendered element node belongs to. */
  function boardOfNode(node) {
    if (dom.roots.topbanner.contains(node)) return "topbanner";
    if (dom.roots.background.contains(node)) return "background";
    return null;
  }

  // ---- zoom & layout -------------------------------------------------------------
  function zoom() {
    return store.state.view.zoom;
  }

  function layout() {
    var spec = viewSpec();
    var z = zoom();
    var w = spec.width * z;
    var hgt = spec.height * z;
    var sw = dom.stage.clientWidth;
    var sh = dom.stage.clientHeight;
    var worldW = Math.max(sw, w + PAD_X * 2);
    var worldH = Math.max(sh, hgt + PAD_TOP + PAD_BOTTOM);
    dom.world.style.width = worldW + "px";
    dom.world.style.height = worldH + "px";
    dom.wrap.style.width = w + "px";
    dom.wrap.style.height = hgt + "px";
    dom.wrap.style.left = Math.round((worldW - w) / 2) + "px";
    // Centred in the space between the labels' strip and the legend's.
    dom.wrap.style.top = Math.round(PAD_TOP + (worldH - PAD_TOP - PAD_BOTTOM - hgt) / 2) + "px";
    dom.scaler.style.transform = "scale(" + z + ")";
    dom.scaler.style.width = spec.width + "px";
    dom.scaler.style.height = spec.height + "px";
  }

  /** View coordinates (Samlet: background px) of a client point. */
  function toView(clientX, clientY) {
    var r = dom.wrap.getBoundingClientRect();
    var z = zoom();
    return { x: (clientX - r.left) / z, y: (clientY - r.top) / z };
  }

  /** Active-artboard coordinates of a client point. */
  function toBoard(clientX, clientY, board) {
    var v = toView(clientX, clientY);
    var o = origin(board);
    return { x: v.x - o.x, y: v.y - o.y };
  }

  function setZoom(z, anchor) {
    autoFit = false;
    var next = WPE.util.clamp(z, MIN_ZOOM, MAX_ZOOM);
    var sr = dom.stage.getBoundingClientRect();
    var a = anchor || { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 };
    var vp = toView(a.x, a.y);
    store.setView({ zoom: next });
    layout();
    var r = dom.wrap.getBoundingClientRect();
    dom.stage.scrollLeft += r.left + vp.x * next - a.x;
    dom.stage.scrollTop += r.top + vp.y * next - a.y;
    schedule(false);
  }

  function zoomBy(factor, anchor) {
    setZoom(zoom() * factor, anchor);
  }

  function fit() {
    if (!dom.stage) return;
    var spec = viewSpec();
    var sw = dom.stage.clientWidth - PAD_X * 2;
    var sh = dom.stage.clientHeight - PAD_TOP - PAD_BOTTOM;
    if (sw <= 0 || sh <= 0) return;
    autoFit = true;
    store.setView({ zoom: WPE.util.clamp(Math.min(sw / spec.width, sh / spec.height, 1), MIN_ZOOM, 1) });
    layout();
    dom.stage.scrollLeft = (dom.world.offsetWidth - dom.stage.clientWidth) / 2;
    dom.stage.scrollTop = (dom.world.offsetHeight - dom.stage.clientHeight) / 2;
    schedule(false);
  }

  /** Zoom so the selection fills the window, centred. False if none. */
  function zoomToSelection() {
    var sel = store.selected();
    if (!dom.stage || !sel.length) return false;
    var u = geom.unionBounds(sel);
    var o = origin();
    var sw = dom.stage.clientWidth - PAD_X * 2;
    var sh = dom.stage.clientHeight - PAD_TOP - PAD_BOTTOM;
    if (sw <= 0 || sh <= 0) return false;
    var z = WPE.util.clamp(Math.min(sw / Math.max(u.w, 1), sh / Math.max(u.h, 1)), MIN_ZOOM, MAX_ZOOM);
    autoFit = false;
    store.setView({ zoom: z });
    layout();
    var wr = dom.wrap.getBoundingClientRect();
    var sr = dom.stage.getBoundingClientRect();
    dom.stage.scrollLeft += wr.left + (o.x + u.x + u.w / 2) * z - (sr.left + sr.width / 2);
    dom.stage.scrollTop += wr.top + (o.y + u.y + u.h / 2) * z - (sr.top + sr.height / 2);
    schedule(false);
    return true;
  }

  /** Centre of what is visible, in active-artboard px — where new things go. */
  function viewCenter() {
    var sr = dom.stage.getBoundingClientRect();
    var spec = store.boardSpec();
    var p = toBoard(sr.left + sr.width / 2, sr.top + sr.height / 2);
    return { x: WPE.util.clamp(p.x, 0, spec.width), y: WPE.util.clamp(p.y, 0, spec.height) };
  }

  // ---- guides ------------------------------------------------------------------
  function svgEl(tag, attrs, parent) {
    var n = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(function (k) {
      n.setAttribute(k, attrs[k]);
    });
    if (parent) parent.appendChild(n);
    return n;
  }

  function label(parent, x, y, text, cls) {
    var t = svgEl("text", { x: x, y: y, class: cls || "wp-g-label" }, parent);
    t.textContent = text;
    return t;
  }

  function drawGuides() {
    var z = zoom();
    var v = store.state.view;
    var both = combined();
    var spec = both ? Spec.get("background") : store.boardSpec();
    var g = dom.guides;
    WPE.util.clear(g);
    g.setAttribute("width", spec.width * z);
    g.setAttribute("height", spec.height * z);
    var defs = svgEl("defs", {}, g);
    var pat = svgEl("pattern", { id: "wpHatch", width: 10, height: 10, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
    svgEl("rect", { width: 10, height: 10, fill: "rgba(28,33,22,0.5)" }, pat);
    svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 10, stroke: "rgba(255,255,255,0.22)", "stroke-width": 4 }, pat);

    if (v.site && spec.site) {
      var tb = spec.site.topbanner;
      var ct = spec.site.content;
      var cx = (ct.x + ct.width / 2) * z;
      // In Samlet view the real top banner is drawn there, so only the page
      // content is covered.
      if (!both) {
        svgEl("rect", { x: tb.x * z, y: tb.y * z, width: tb.width * z, height: tb.height * z, class: "wp-g-topbanner" }, g);
        label(g, cx, (tb.y + tb.height / 2) * z, "Toppbanner 1000×300 ligger her", "wp-g-label wp-g-center");
      }
      svgEl("rect", { x: ct.x * z, y: ct.y * z, width: ct.width * z, height: ct.height * z, fill: "url(#wpHatch)", class: "wp-g-content" }, g);
      // Centred in the covered area, clear of the top banner's tag above it.
      label(g, cx, (ct.y + ct.height / 2) * z, "Nettsidens innhold dekker dette området", "wp-g-label wp-g-center");
    }

    if (v.safe) {
      var s = spec.safe;
      var full = s.x === 0 && s.y === 0 && s.width === spec.width && s.height === spec.height;
      if (!full) {
        svgEl("path", {
          d:
            "M0,0H" + spec.width * z + "V" + spec.height * z + "H0Z " +
            "M" + s.x * z + "," + s.y * z + "V" + (s.y + s.height) * z + "H" + (s.x + s.width) * z + "V" + s.y * z + "Z",
          class: "wp-g-outside",
          "fill-rule": "evenodd",
        }, g);
      }
      svgEl("rect", { x: s.x * z + 1, y: s.y * z + 1, width: s.width * z - 2, height: s.height * z - 2, class: "wp-g-safe" }, g);
    }

    if (both) {
      // Which artboard is being edited, and where the top banner's edges are.
      var t = Spec.get("background").site.topbanner;
      var active = v.board === "topbanner";
      svgEl("rect", {
        x: t.x * z + 0.5, y: t.y * z + 0.5, width: t.width * z - 1, height: t.height * z - 1,
        class: "wp-g-tbframe" + (active ? " is-active" : ""),
      }, g);
    }
    drawFrameTags(z, both, spec);
    drawLegend(both, spec);
    var doc = store.state.doc;
    // An image on its way in is not "empty": its progress box takes the centre.
    dom.empty.hidden = !!(doc.artboards.background.elements.length || doc.artboards.topbanner.elements.length || Object.keys(uploads).length);

    var o = origin();
    var aspec = store.boardSpec();
    snapGuides.forEach(function (sg) {
      if (sg.axis === "x") svgEl("line", { x1: (o.x + sg.at) * z, y1: o.y * z, x2: (o.x + sg.at) * z, y2: (o.y + aspec.height) * z, class: "wp-g-snap" }, g);
      else svgEl("line", { x1: o.x * z, y1: (o.y + sg.at) * z, x2: (o.x + aspec.width) * z, y2: (o.y + sg.at) * z, class: "wp-g-snap" }, g);
    });
  }

  /** Shown on a design with nothing on it yet: the three ways to start. */
  function emptyCard() {
    var go = function (panel, icon, label) {
      return h("button.wp-btn.wp-btn--ghost.wp-btn--sm", {
        type: "button",
        on: { pointerdown: function (e) { e.stopPropagation(); }, click: function () { WPE.panels.open(panel, {}); } },
      }, WPE.util.icon(icon, 15), label);
    };
    return h("div.wp-emptycard", { hidden: true, on: { pointerdown: function (e) { e.stopPropagation(); } } },
      h("b", null, "Tomt design"),
      h("p", null, "Start med en ferdig mal, eller bygg selv med tekst, bilder og former. Bilder kan også dras rett inn her."),
      h("div.wp-emptycard__acts", null,
        h("button.wp-btn.wp-btn--primary.wp-btn--sm", {
          type: "button",
          on: { pointerdown: function (e) { e.stopPropagation(); }, click: function () { WPE.panels.open("templates", {}); } },
        }, WPE.util.icon("layout-template", 15), "Velg en mal"),
        go("text", "type", "Tekst"),
        go("images", "image", "Bilde")
      )
    );
  }

  /** The artboards' names above their top edge; in Samlet a click picks one. */
  function drawFrameTags(z, both, spec) {
    WPE.util.clear(dom.frameTags);
    var v = store.state.view;
    var list = both
      ? [{ key: "background", x: 0 }, { key: "topbanner", x: Spec.get("background").site.topbanner.x }]
      : [{ key: v.board, x: 0 }];
    list.forEach(function (t) {
      var bs = Spec.get(t.key);
      var active = both && v.board === t.key;
      var node = h(both ? "button.wp-frametag" : "span.wp-frametag", {
        type: both ? "button" : null,
        class: active ? "is-active" : "",
        style: { left: t.x * z + "px" },
        title: both ? (active ? "Du redigerer " + bs.name.toLowerCase() : "Klikk for å redigere " + bs.name.toLowerCase()) : null,
        // The stage reads pointerdown as "start selecting"; a tag is a button.
        on: both ? { pointerdown: function (e) { e.stopPropagation(); }, click: function () { store.setBoard(t.key); } } : null,
      }, h("b", null, bs.name), h("span.wp-frametag__size", null, bs.width + "×" + bs.height), active ? h("span.wp-frametag__state", null, "· redigeres") : null);
      dom.frameTags.appendChild(node);
    });
    // In Samlet the two tags share a line: zoomed far out, the background's
    // tag drops its size, then «redigeres» (the colour still says it), and
    // only then hides, rather than run under the other one.
    if (both) {
      var first = dom.frameTags.children[0];
      var gapTo = parseFloat(dom.frameTags.children[1].style.left) - 6;
      [".wp-frametag__size", ".wp-frametag__state"].forEach(function (part) {
        var n = first.offsetWidth > gapTo && first.querySelector(part);
        if (n) n.remove();
      });
      if (first.offsetWidth > gapTo) first.hidden = true;
    }
  }

  /** A key under the artboard for whichever overlays are switched on. */
  function drawLegend(both, spec) {
    WPE.util.clear(dom.legend);
    var v = store.state.view;
    var items = [];
    if (v.safe) {
      var s = spec.safe;
      var full = s.x === 0 && s.y === 0 && s.width === spec.width && s.height === spec.height;
      items.push(h("span.wp-legend__i", null, h("i.wp-legend__safe"),
        full ? "Hele flaten er synlig" : "Sikker sone " + s.width + "×" + s.height + " – logo, tekst og knapper her"));
    }
    if (v.site && spec.site) items.push(h("span.wp-legend__i", null, h("i.wp-legend__site"), "Dekkes av nettsiden"));
    if (both) items.push(h("span.wp-legend__i", null, h("i.wp-legend__tb"), "Toppbanneret ligger her"));
    items.forEach(function (n) { dom.legend.appendChild(n); });
    dom.legend.hidden = !items.length;
  }

  // ---- selection -----------------------------------------------------------------
  var HANDLES = {
    all: ["nw", "n", "ne", "e", "se", "s", "sw", "w"],
    text: ["nw", "ne", "e", "se", "sw", "w"],
    line: ["e", "w"],
  };

  function boxFor(el, cls) {
    var f = geom.frame(el);
    var z = zoom();
    var o = origin();
    return h("div", {
      class: cls,
      style: {
        left: (o.x + f.x) * z + "px",
        top: (o.y + f.y) * z + "px",
        width: f.w * z + "px",
        height: f.h * z + "px",
        transform: f.rot ? "rotate(" + f.rot + "deg)" : "",
      },
    });
  }

  function drawSelection() {
    var sel = store.selected();
    var v = store.state.view;
    WPE.util.clear(dom.sel);
    var z = zoom();
    var o = origin();

    if (hoverId && v.sel.indexOf(hoverId) === -1) {
      var hov = store.byId(hoverId);
      if (hov && !hov.hidden) dom.sel.appendChild(boxFor(hov, "wp-hover"));
    }
    if (!sel.length) return drawLabel();

    sel.forEach(function (el) {
      var box = boxFor(el, "wp-selbox" + (el.locked ? " is-locked" : ""));
      if (v.editing === el.id) box.classList.add("is-editing");
      if (sel.length === 1 && !el.locked && v.editing !== el.id) {
        var list = HANDLES[el.type] || HANDLES.all;
        list.forEach(function (hd) {
          box.appendChild(h("div", { class: "wp-handle wp-handle--" + hd, dataset: { handle: hd } }));
        });
        box.appendChild(h("div.wp-rotate", { dataset: { handle: "rotate" }, title: "Roter (Shift = 15° steg)" }, WPE.util.icon("rotate-cw", 12)));
      }
      if (el.locked) box.appendChild(h("div.wp-lockbadge", { title: "Låst" }, WPE.util.icon("lock", 11)));
      dom.sel.appendChild(box);
    });

    if (sel.length > 1) {
      var u = geom.unionBounds(sel);
      dom.sel.appendChild(h("div.wp-groupbox", {
        style: { left: (o.x + u.x) * z + "px", top: (o.y + u.y) * z + "px", width: u.w * z + "px", height: u.h * z + "px" },
      }));
    }
    drawLabel();
  }

  function drawLabel() {
    if (!liveLabel) return;
    var o = origin();
    var z = zoom();
    dom.sel.appendChild(h("div.wp-livelabel", { style: { left: liveLabel.x + o.x * z + "px", top: liveLabel.y + o.y * z + "px" } }, liveLabel.text));
  }

  /** A progress box over each image on its way up (only on boards in view). */
  function drawUploads() {
    WPE.util.clear(dom.uploads);
    var z = zoom();
    var shown = visibleBoards();
    Object.keys(uploads).forEach(function (key) {
      var u = uploads[key];
      if (shown.indexOf(u.board) === -1) return;
      var o = origin(u.board);
      var pct = Math.round(Math.max(0.04, u.progress) * 100);
      dom.uploads.appendChild(
        h(
          "div.wp-upload",
          {
            role: "status",
            style: { left: (o.x + u.x) * z + "px", top: (o.y + u.y) * z + "px", width: u.w * z + "px", height: u.h * z + "px" },
          },
          h("span.wp-upload__label", null, "Laster opp … " + Math.round(u.progress * 100) + " %"),
          h("span.wp-upload__track", null, h("span.wp-upload__bar", { style: { width: pct + "%" } }))
        )
      );
    });
  }

  /** Show (info) or remove (null) the progress box for upload `key`. */
  function setUpload(key, info) {
    if (info) uploads[key] = info;
    else delete uploads[key];
    schedule(false);
  }

  // ---- state from interact.js -------------------------------------------------------
  function setSnapGuides(list) {
    snapGuides = list || [];
    schedule(false);
  }
  function setHover(id) {
    if (id === hoverId) return;
    hoverId = id;
    schedule(false);
  }
  function setLiveLabel(l) {
    liveLabel = l;
    schedule(false);
  }

  WPE.canvas = {
    mount: mount,
    dom: dom,
    flushNow: flushNow,
    nodeFor: nodeFor,
    boardOfNode: boardOfNode,
    boardAtView: boardAtView,
    origin: origin,
    combined: combined,
    toView: toView,
    toBoard: toBoard,
    zoom: zoom,
    setZoom: setZoom,
    zoomBy: zoomBy,
    fit: fit,
    zoomToSelection: zoomToSelection,
    viewCenter: viewCenter,
    setSnapGuides: setSnapGuides,
    setHover: setHover,
    setLiveLabel: setLiveLabel,
    setUpload: setUpload,
    assetUrl: assetUrl,
    MIN_ZOOM: MIN_ZOOM,
    MAX_ZOOM: MAX_ZOOM,
  };
})();
