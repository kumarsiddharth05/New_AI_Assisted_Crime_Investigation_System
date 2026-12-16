import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateHomography,
  imageToPlane,
  planeToImage,
  normalizeLengthToMeters,
  simulateDistanceUncertainty,
  SpatialValidationError,
  type Correspondence,
} from "./math.ts";

const RECT_CORRS: Correspondence[] = [
  { imagePoint: { u: 135, v: 95 }, planePoint: { x: 0, y: 0, unit: "meters" }, label: "TL" },
  { imagePoint: { u: 505, v: 115 }, planePoint: { x: 4, y: 0, unit: "meters" }, label: "TR" },
  { imagePoint: { u: 565, v: 415 }, planePoint: { x: 4, y: 3, unit: "meters" }, label: "BR" },
  { imagePoint: { u: 85, v: 385 }, planePoint: { x: 0, y: 3, unit: "meters" }, label: "BL" },
];

test("4-point DLT homography achieves sub-nanometer corner accuracy and round-trip consistency", () => {
  const sol = estimateHomography(RECT_CORRS, 640, 480, {
    method: "four_point",
    calibrationState: "metric_calibrated",
    planeWidth: 4.0,
    planeLength: 3.0,
  });

  assert.equal(sol.qualityState, "unverified");
  assert.ok(sol.roundTripCornerErrorPx < 1e-9, `roundTrip=${sol.roundTripCornerErrorPx}`);
  assert.ok(sol.inverseConsistencyError < 1e-9, `invErr=${sol.inverseConsistencyError}`);

  for (const c of RECT_CORRS) {
    const mapped = imageToPlane(sol.H, c.imagePoint, "meters");
    assert.ok(Math.abs(mapped.x - c.planePoint.x) < 1e-9);
    assert.ok(Math.abs(mapped.y - c.planePoint.y) < 1e-9);
    const back = planeToImage(sol.HInv, mapped);
    assert.ok(Math.hypot(back.u - c.imagePoint.u, back.v - c.imagePoint.v) < 1e-9);
  }
});

test("homography rejects concave/bowtie quadrilaterals", () => {
  const bowtie: Correspondence[] = [
    RECT_CORRS[0],
    RECT_CORRS[2],
    RECT_CORRS[1],
    RECT_CORRS[3],
  ];
  assert.throws(
    () => estimateHomography(bowtie, 640, 480),
    (err: unknown) => err instanceof SpatialValidationError
  );
});

test("independent checkpoint establishes checkpoint_verified quality state", () => {
  const base = estimateHomography(RECT_CORRS, 640, 480);
  const centerImg = planeToImage(base.HInv, { x: 2.0, y: 1.5 });
  const withCp = estimateHomography(RECT_CORRS, 640, 480, {
    checkpoints: [
      {
        imagePoint: centerImg,
        planePoint: { x: 2.0, y: 1.5, unit: "meters" },
        label: "CP1",
      },
    ],
  });
  assert.equal(withCp.qualityState, "checkpoint_verified");
  assert.equal(withCp.checkpointEvaluation.independent_accuracy_established, true);
  assert.ok((withCp.checkpointEvaluation.rmse ?? 1) < 1e-9);
});

test("unit normalization converts imperial and metric units explicitly to meters", () => {
  assert.ok(Math.abs(normalizeLengthToMeters(400, "cm") - 4.0) < 1e-12);
  assert.ok(Math.abs(normalizeLengthToMeters(1000, "mm") - 1.0) < 1e-12);
  assert.ok(Math.abs(normalizeLengthToMeters(10, "ft") - 3.048) < 1e-12);
  assert.ok(Math.abs(normalizeLengthToMeters(12, "in") - 0.3048) < 1e-12);
  assert.throws(() => normalizeLengthToMeters(5, "yards"), SpatialValidationError);
});

test("correlated Monte Carlo distance uncertainty is deterministic for same seed", () => {
  const sol = estimateHomography(RECT_CORRS, 640, 480);
  const ptA = planeToImage(sol.HInv, { x: 1.2, y: 1.0 });
  const ptB = planeToImage(sol.HInv, { x: 3.0, y: 2.2 });

  const specA = {
    calibration_id: "CAL001",
    photo_id: "IMG_001",
    image_width: 640,
    image_height: 480,
    method: "four_point",
    plane_width_m: 4.0,
    plane_length_m: 3.0,
    control_correspondences: RECT_CORRS,
    image_point: ptA,
  };
  const specB = { ...specA, image_point: ptB };

  const r1 = simulateDistanceUncertainty(specA, specB, { n_samples: 150, seed: 42 });
  const r2 = simulateDistanceUncertainty(specA, specB, { n_samples: 150, seed: 42 });

  assert.equal(r1.reliability_state, "valid");
  assert.equal(r1.correlated_shared_calibration, true);
  assert.ok(Math.abs(r1.nominal_value - Math.hypot(1.8, 1.2)) < 1e-9);
  assert.equal(r1.lower_p2_5, r2.lower_p2_5);
  assert.equal(r1.upper_p97_5, r2.upper_p97_5);
  assert.ok((r1.lower_p2_5 ?? 0) < r1.nominal_value);
  assert.ok((r1.upper_p97_5 ?? 0) > r1.nominal_value);
});
