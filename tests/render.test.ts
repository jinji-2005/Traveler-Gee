import assert from "node:assert/strict";
import { test } from "node:test";
import { fitViewport, outputSize, project } from "../src/render/projection.js";

test("中心点投影到画布中心", () => {
  const viewport = fitViewport(
    [
      { lng: 121.48, lat: 31.23 },
      { lng: 121.49, lat: 31.24 },
    ],
    { width: 800, height: 600 },
  );
  const size = outputSize(viewport);
  const center = project(viewport, viewport.center);
  assert.ok(Math.abs(center.x - size.width / 2) < 0.001);
  assert.ok(Math.abs(center.y - size.height / 2) < 0.001);
  assert.equal(size.width, 800);
  assert.equal(size.height, 600);
});

test("fitViewport 把全部点收进画布内", () => {
  const points = [
    { lng: 121.475, lat: 31.233 },
    { lng: 121.4925, lat: 31.2277 },
    { lng: 121.4904, lat: 31.2391 },
    { lng: 121.4795, lat: 31.236 },
  ];
  const viewport = fitViewport(points, { width: 1000, height: 800 });
  const size = outputSize(viewport);

  for (const point of points) {
    const pixel = project(viewport, point);
    assert.ok(pixel.x > 0 && pixel.x < size.width, `x 越界：${pixel.x}`);
    assert.ok(pixel.y > 0 && pixel.y < size.height, `y 越界：${pixel.y}`);
  }
});

test("zoom 越高，同样的点占用的像素越多", () => {
  const a = { lng: 121.48, lat: 31.23 };
  const b = { lng: 121.49, lat: 31.24 };
  const wide = fitViewport([a, b], { width: 1600, height: 1200 });
  const narrow = fitViewport([a, b], { width: 600, height: 400 });
  assert.ok(narrow.zoom <= wide.zoom);
});