"use strict";
const test = require("node:test");
const assert = require("node:assert");
const C = require("../public/builder/crop.js");

test("room: a wide photo in a square box can only slide sideways", () => {
  const r = C.room(2000, 1000, 500, 500, 0);
  assert.strictEqual(r.y, 0);
  assert.strictEqual(r.x, 500); // shown 1000 wide in a 500 box
});

test("zoom adds room on both axes", () => {
  const r = C.room(1000, 1000, 500, 500, 20);
  assert.ok(Math.abs(r.x - 100) < 1e-9 && Math.abs(r.y - 100) < 1e-9);
});

test("panBy: the photo follows the pointer in the dragged format", () => {
  // 500 px of room: dragging 50 px right moves the position 10 % left.
  const p = C.panBy({ x: 50, y: 50 }, 50, 0, { iw: 2000, ih: 1000, bw: 500, bh: 500, zoom: 0 });
  assert.deepStrictEqual(p, { x: 40, y: 50 });
});

test("panBy: an axis without room in this box still moves the shared crop", () => {
  const p = C.panBy({ x: 50, y: 50 }, 0, 100, { iw: 2000, ih: 1000, bw: 500, bh: 500, zoom: 0 });
  assert.strictEqual(p.y, 25); // 100/500 · 100 · 1.25
});

test("panBy clamps to 0–100", () => {
  const p = C.panBy({ x: 5, y: 95 }, 400, -400, { iw: 2000, ih: 2000, bw: 500, bh: 500, zoom: 30 });
  assert.deepStrictEqual(p, { x: 0, y: 100 });
});

test("canMove looks across all formats", () => {
  const boxes = [{ w: 500, h: 500 }, { w: 1000, h: 300 }];
  assert.deepStrictEqual(C.canMove(1000, 1000, boxes, 0), { x: false, y: true });
  assert.deepStrictEqual(C.canMove(1000, 1000, [{ w: 500, h: 500 }], 0), { x: false, y: false });
});

test("worstEnlargement picks the box that blows the photo up most", () => {
  const w = C.worstEnlargement(600, 400, [{ w: 300, h: 200 }, { w: 980, h: 300 }], 0, 1);
  assert.strictEqual(w.index, 1);
  assert.ok(Math.abs(w.factor - 980 / 600) < 1e-9);
  assert.ok(Math.abs(C.worstEnlargement(600, 400, [{ w: 300, h: 200 }], 0, 2).factor - 1) < 1e-9);
});
