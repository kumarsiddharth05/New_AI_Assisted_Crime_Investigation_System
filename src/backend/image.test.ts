import test from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticDemoScene, encodeMaskRgbaPng, rectifyPlanarImage } from "./image.ts";
import { estimateHomography, type Correspondence } from "./math.ts";

test("buildSyntheticDemoScene produces valid 640x480 PNG and accurate landmarks", () => {
  const scene = buildSyntheticDemoScene(1, "test_scene");
  assert.equal(scene.width, 640);
  assert.equal(scene.height, 480);
  assert.equal(scene.pngBytes[0], 0x89);
  assert.equal(scene.pngBytes[1], 0x50);
  assert.equal(scene.pngBytes[2], 0x4e);
  assert.equal(scene.pngBytes[3], 0x47);
  assert.equal(scene.pngBytes.readUInt32BE(16), 640);
  assert.equal(scene.pngBytes.readUInt32BE(20), 480);
  assert.ok(scene.detections.d1);
  assert.ok(scene.detections.d2);

  const maskPng = encodeMaskRgbaPng(scene.detections.d1.mask, 640, 480, [46, 204, 113, 115]);
  assert.equal(maskPng.readUInt32BE(16), 640);
  assert.equal(maskPng.readUInt32BE(20), 480);
});

test("rectifyPlanarImage recovers top-down 400x300 view with TL red corner landmark", () => {
  const scene = buildSyntheticDemoScene(1, "rect_test");
  const planeCorners: Array<[number, number]> = [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ];
  const corrs: Correspondence[] = scene.corners_uv.map(([u, v], idx) => ({
    imagePoint: { u, v },
    planePoint: { x: planeCorners[idx][0], y: planeCorners[idx][1], unit: "meters" },
    label: `C${idx}`,
  }));
  const sol = estimateHomography(corrs, 640, 480);
  const rect = rectifyPlanarImage(scene.rgb, 640, 480, sol.H, 4.0, 3.0, "meters", 100.0);

  assert.equal(rect.outputWidth, 400);
  assert.equal(rect.outputHeight, 300);
  assert.equal(rect.pngBytes.readUInt32BE(16), 400);
  assert.equal(rect.pngBytes.readUInt32BE(20), 300);

  // Sample pixel inside TL red square (x=20, y=20)
  const idx = (20 * 400 + 20) * 3;
  const r = rect.rgb[idx];
  const g = rect.rgb[idx + 1];
  const b = rect.rgb[idx + 2];
  assert.ok(r > 130 && g < 60 && b < 60, `Expected red TL landmark, got RGB(${r},${g},${b})`);
});
