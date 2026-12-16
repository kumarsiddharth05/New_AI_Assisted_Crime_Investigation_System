import test from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticDemoScene } from "./image.ts";
import {
  classifyExhibitGeometryType,
  computeAutoSpatialMapProposal,
  computeNonOverlappingLabels,
} from "./autoSpatial.ts";

test("classifyExhibitGeometryType maps physical items to point, line, polygon, or furniture footprint", () => {
  assert.equal(classifyExhibitGeometryType("Folding Knife", "weapon", [100, 200, 136, 226], 640, 480), "point");
  assert.equal(classifyExhibitGeometryType("Wooden Chair", "furniture", [200, 140, 320, 340], 640, 480), "footprint");
  assert.equal(classifyExhibitGeometryType("Blood Stain Pool", "biological", [120, 240, 210, 290], 640, 480), "polygon");
  assert.equal(classifyExhibitGeometryType("Drag Trail", "trace", [100, 300, 380, 320], 640, 480), "line");
});

test("computeAutoSpatialMapProposal generates valid unscaled 2D floor map and flags off-plane wall items honestly", () => {
  const scene = buildSyntheticDemoScene(1, "auto_test_scene", "primary");
  const detList = Object.values(scene.detections);

  // Add a wall-mounted clock high above the floor plane to verify off-plane protection
  const proposal = computeAutoSpatialMapProposal({
    rgb: scene.rgb,
    width: scene.width,
    height: scene.height,
    exhibits: [
      ...detList.map((d, idx) => ({
        evidence_id: `E${idx + 1}`,
        evidence_ref: d.evidence_ref,
        label: d.label,
        category: "physical_evidence",
        bbox_xyxy: d.bbox_xyxy,
        anchor_uv: d.anchor_uv,
        mask: d.mask,
      })),
      {
        evidence_id: "E3",
        evidence_ref: "evidence.E3",
        label: "Wall Clock",
        category: "fixture",
        bbox_xyxy: [280, 12, 340, 62],
        anchor_uv: [310, 62],
        mask: null,
      },
    ],
  });

  // Honest unscaled default (never invents metric dimensions)
  assert.equal(proposal.calibration_state, "rectified_unscaled");
  assert.equal(proposal.unit, "relative");
  assert.equal(proposal.corners_uv.length, 4);
  assert.ok(proposal.homography.normalizedConditionNumber < 5000);

  // Both floor exhibits mapped inside floor plane; wall clock flagged off_plane
  const e1 = proposal.mapped_exhibits.find((e) => e.evidence_id === "E1");
  const e2 = proposal.mapped_exhibits.find((e) => e.evidence_id === "E2");
  const e3 = proposal.mapped_exhibits.find((e) => e.evidence_id === "E3");
  assert.ok(e1 && e1.plane_xy !== null);
  assert.ok(e2 && e2.plane_xy !== null);
  assert.ok(e3 && e3.placement_status === "off_plane" && e3.plane_xy === null);
});

test("computeAutoSpatialMapProposal upgrades seamlessly to metric_calibrated when physical room dimensions are supplied", () => {
  const scene = buildSyntheticDemoScene(1, "auto_metric_scene", "primary");
  const detList = Object.values(scene.detections);
  const proposal = computeAutoSpatialMapProposal({
    rgb: scene.rgb,
    width: scene.width,
    height: scene.height,
    knownWidthM: 4.0,
    knownLengthM: 3.0,
    exhibits: detList.map((d, idx) => ({
      evidence_id: `E${idx + 1}`,
      evidence_ref: d.evidence_ref,
      label: d.label,
      category: "physical_evidence",
      bbox_xyxy: d.bbox_xyxy,
      anchor_uv: d.anchor_uv,
      mask: d.mask,
    })),
  });

  assert.equal(proposal.calibration_state, "metric_calibrated");
  assert.equal(proposal.unit, "meters");
  assert.equal(proposal.plane_width, 4.0);
  assert.equal(proposal.plane_length, 3.0);
  assert.equal(proposal.confidence_level, "metric_calibrated");
});

test("computeNonOverlappingLabels resolves densely clustered exhibits without overlapping boxes", () => {
  const positioned = computeNonOverlappingLabels(
    [
      { id: "E1", text: "E1 · Folding Knife", x: 200, y: 200 },
      { id: "E2", text: "E2 · Leather Wallet", x: 204, y: 202 },
      { id: "E3", text: "E3 · Doorway Stain", x: 198, y: 205 },
      { id: "E4", text: "E4 · Keycard", x: 206, y: 198 },
    ],
    { minX: 10, minY: 10, maxX: 600, maxY: 420 }
  );

  assert.equal(positioned.length, 4);
  for (let i = 0; i < positioned.length; i++) {
    for (let j = i + 1; j < positioned.length; j++) {
      const a = positioned[i];
      const b = positioned[j];
      const overlaps =
        a.labelX < b.labelX + b.width &&
        a.labelX + a.width > b.labelX &&
        a.labelY < b.labelY + b.height &&
        a.labelY + a.height > b.labelY;
      assert.equal(overlaps, false, `Labels ${a.id} and ${b.id} overlapped!`);
    }
  }
});
