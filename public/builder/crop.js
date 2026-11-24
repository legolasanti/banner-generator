/* =========================================================================
   builder/crop.js — the banner builder's crop maths, for dragging a photo
   straight on the previews (the Storformat way).

   The banners frame a photo with CSS: object-fit cover, object-position x% y%,
   then scale(1 + zoom/100) about that same point (assets/banner.js mediaImg).
   One x/y/zoom serves every format. Seen from one format, moving x by 1 %
   moves the photo by 1 % of `room` pixels, where room = the photo's shown
   size minus the box — so a drag of d px is d / room · 100 %, and the photo
   follows the pointer exactly in the format being dragged.

   UMD so the tests can load it under Node.
   ========================================================================= */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BannerCrop = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_ZOOM = 30;
  // A format the photo cannot slide in (same shape, no zoom) still moves the
  // shared crop for the others: then a drag across the box is 125 %, the feel
  // the old crop frame had.
  var FALLBACK_GAIN = 1.25;
  // Below this many pixels of slack the photo is treated as unable to move.
  var MIN_ROOM = 0.5;

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  /** Shown photo pixels per source pixel in a box (cover + zoom). */
  function scaleFor(iw, ih, bw, bh, zoom) {
    if (!(iw > 0 && ih > 0 && bw > 0 && bh > 0)) return 0;
    return Math.max(bw / iw, bh / ih) * (1 + clamp(Number(zoom) || 0, 0, MAX_ZOOM) / 100);
  }

  /** How far the photo can slide in a box, per axis, in box pixels. */
  function room(iw, ih, bw, bh, zoom) {
    var s = scaleFor(iw, ih, bw, bh, zoom);
    if (!s) return { x: 0, y: 0 };
    return { x: Math.max(0, iw * s - bw), y: Math.max(0, ih * s - bh) };
  }

  /**
   * The position (%) after dragging the photo by `delta` box pixels along one
   * axis. Dragging right shows more of the left side, so the % goes down.
   */
  function panAxis(pos, delta, slack, boxSize) {
    var pct = slack > MIN_ROOM ? (delta / slack) * 100 : boxSize > 0 ? (delta / boxSize) * 100 * FALLBACK_GAIN : 0;
    return clamp(pos - pct, 0, 100);
  }

  /**
   * @param {{x:number,y:number}} pos   current position in %
   * @param {number} dx, dy             drag in box pixels
   * @param {{iw,ih,bw,bh,zoom}} g      photo and box
   * @returns {{x:number,y:number}}
   */
  function panBy(pos, dx, dy, g) {
    var r = room(g.iw, g.ih, g.bw, g.bh, g.zoom);
    return {
      x: Math.round(panAxis(pos.x, dx, r.x, g.bw) * 10) / 10,
      y: Math.round(panAxis(pos.y, dy, r.y, g.bh) * 10) / 10,
    };
  }

  /**
   * Can the photo slide along each axis in at least one of the boxes?
   * @param {number} iw, ih
   * @param {Array<{w:number,h:number}>} boxes
   */
  function canMove(iw, ih, boxes, zoom) {
    var out = { x: false, y: false };
    (boxes || []).forEach(function (b) {
      var r = room(iw, ih, b.w, b.h, zoom);
      if (r.x > MIN_ROOM) out.x = true;
      if (r.y > MIN_ROOM) out.y = true;
    });
    return out;
  }

  /**
   * The box that enlarges the photo most, and by how much (1 = source pixels
   * shown one to one). `density` is the output resolution (1×, 1.5×, 2×).
   * @returns {{factor:number, index:number}}
   */
  function worstEnlargement(iw, ih, boxes, zoom, density) {
    var worst = { factor: 0, index: -1 };
    (boxes || []).forEach(function (b, i) {
      var k = scaleFor(iw, ih, b.w, b.h, zoom) * (density || 1);
      if (k > worst.factor) worst = { factor: k, index: i };
    });
    return worst;
  }

  return {
    MAX_ZOOM: MAX_ZOOM,
    scaleFor: scaleFor,
    room: room,
    panBy: panBy,
    canMove: canMove,
    worstEnlargement: worstEnlargement,
  };
});
