import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  CaseWorkspacePayload,
  WorkspaceActionCue,
  WorkspaceTab,
} from "../types.ts";
import { RefLink } from "./RefLink.tsx";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Crosshair,
  Layers,
  Loader2,
  Plus,
  Ruler,
  Sliders,
  Sparkles,
} from "lucide-react";

interface SpatialMapViewProps {
  workspace: CaseWorkspacePayload;
  actionCue?: WorkspaceActionCue;
  onConsumeActionCue?: () => void;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

type CanvasMode = "calibrate" | "checkpoint" | "position";

interface SvgLabelItem {
  id: string;
  anchorX: number;
  anchorY: number;
  title: string;
  subtitle: string;
  width: number;
  height: number;
}

interface PlacedSvgLabel extends SvgLabelItem {
  x: number;
  y: number;
  needsLeader: boolean;
}

function placeNonOverlappingSvgLabels(
  items: SvgLabelItem[],
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
): PlacedSvgLabel[] {
  const placed: PlacedSvgLabel[] = [];
  const offsets: Array<[number, number]> = [
    [14, -18],
    [14, 12],
    [-14, -18],
    [-14, 12],
    [22, -34],
    [22, 26],
    [-22, -34],
    [-22, 26],
    [0, -34],
    [0, 30],
    [42, -14],
    [-42, -14],
    [42, 20],
    [-42, 20],
  ];

  const overlaps = (
    ax: number,
    ay: number,
    aw: number,
    ah: number,
    bx: number,
    by: number,
    bw: number,
    bh: number
  ) =>
    ax < bx + bw + 4 &&
    ax + aw + 4 > bx &&
    ay < by + bh + 4 &&
    ay + ah + 4 > by;

  for (const item of items) {
    let bestX = Math.max(bounds.minX, Math.min(bounds.maxX - item.width, item.anchorX + 12));
    let bestY = Math.max(bounds.minY, Math.min(bounds.maxY - item.height, item.anchorY - 16));
    let bestScore = Infinity;

    for (const [dx, dy] of offsets) {
      const candX = dx < 0 ? item.anchorX + dx - item.width : item.anchorX + dx;
      const candY = item.anchorY + dy - item.height / 2;
      const cx = Math.max(bounds.minX, Math.min(bounds.maxX - item.width, candX));
      const cy = Math.max(bounds.minY, Math.min(bounds.maxY - item.height, candY));

      let penalty =
        Math.hypot(cx + item.width / 2 - item.anchorX, cy + item.height / 2 - item.anchorY) * 0.2;
      if (Math.abs(cx - candX) > 2 || Math.abs(cy - candY) > 2) penalty += 25;

      for (const prev of placed) {
        if (overlaps(cx, cy, item.width, item.height, prev.x, prev.y, prev.width, prev.height)) {
          penalty += 1000;
        }
      }
      for (const other of items) {
        if (other.id === item.id) continue;
        if (
          other.anchorX >= cx - 6 &&
          other.anchorX <= cx + item.width + 6 &&
          other.anchorY >= cy - 6 &&
          other.anchorY <= cy + item.height + 6
        ) {
          penalty += 250;
        }
      }

      if (penalty < bestScore) {
        bestScore = penalty;
        bestX = cx;
        bestY = cy;
        if (penalty < 18) break;
      }
    }

    const dist = Math.hypot(
      bestX + item.width / 2 - item.anchorX,
      bestY + item.height / 2 - item.anchorY
    );
    placed.push({
      ...item,
      x: bestX,
      y: bestY,
      needsLeader: dist > 20,
    });
  }

  return placed;
}

export const SpatialMapView: React.FC<SpatialMapViewProps> = ({
  workspace,
  actionCue,
  onConsumeActionCue,
  onNavigate,
  onRefresh,
  onInspectRef,
  onError,
  onNotify,
}) => {
  const [selectedPlaneId, setSelectedPlaneId] = useState<string>(
    workspace.planes[0]?.plane.plane_id ?? ""
  );
  const [selectedPhotoId, setSelectedPhotoId] = useState<string>(
    workspace.photos[0]?.photo_id ?? ""
  );
  const [mode, setMode] = useState<CanvasMode>("calibrate");
  const [showRectifiedBg, setShowRectifiedBg] = useState(false);
  const [showMasks, setShowMasks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [generatingAutoMap, setGeneratingAutoMap] = useState(false);

  // Optional room dimensions for scaled distances
  const [autoKnownWidth, setAutoKnownWidth] = useState("");
  const [autoKnownLength, setAutoKnownLength] = useState("");

  // Optional Adjustments drawer (collapsed by default)
  const [showManualPanel, setShowManualPanel] = useState(false);
  const [showCreatePlane, setShowCreatePlane] = useState(false);
  const [newPlaneName, setNewPlaneName] = useState("");
  const [newPlaneSurface, setNewPlaneSurface] = useState("floor");
  const [newPlaneMode, setNewPlaneMode] = useState<"metric_calibrated" | "rectified_unscaled">(
    "metric_calibrated"
  );
  const [newPlaneW, setNewPlaneW] = useState("4.0");
  const [newPlaneL, setNewPlaneL] = useState("3.0");
  const [newPlaneAspect, setNewPlaneAspect] = useState("1.33");

  // Interactive 4-point corners
  const [controlPoints, setControlPoints] = useState<
    Array<{ label: string; u: number; v: number }>
  >([
    { label: "TL", u: 132, v: 136 },
    { label: "TR", u: 508, v: 136 },
    { label: "BR", u: 598, v: 428 },
    { label: "BL", u: 42, v: 428 },
  ]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Reposition / Off-floor controls
  const [posEvidenceRef, setPosEvidenceRef] = useState<string>(workspace.evidence[0]?.ref ?? "");
  const [posUv, setPosUv] = useState<{ u: number; v: number } | null>(null);
  const [offPlaneReason, setOffPlaneReason] = useState("");
  const [showOffPlane, setShowOffPlane] = useState(false);

  // Custom distance check
  const [measurePosA, setMeasurePosA] = useState("");
  const [measurePosB, setMeasurePosB] = useState("");

  // Canvas & image
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoImgRef = useRef<HTMLImageElement | null>(null);
  const [imgLoadedVersion, setImgLoadedVersion] = useState(0);

  useEffect(() => {
    setSelectedPlaneId((prev) =>
      workspace.planes.some((p) => p.plane.plane_id === prev)
        ? prev
        : workspace.planes[0]?.plane.plane_id ?? ""
    );
    setSelectedPhotoId((prev) =>
      workspace.photos.some((p) => p.photo_id === prev)
        ? prev
        : workspace.photos[0]?.photo_id ?? ""
    );
    setPosEvidenceRef((prev) =>
      workspace.evidence.some((e) => e.ref === prev)
        ? prev
        : workspace.evidence[0]?.ref ?? ""
    );
  }, [workspace.case.case_id, workspace.planes, workspace.photos, workspace.evidence]);

  useEffect(() => {
    if (actionCue === "new-plane") {
      setShowManualPanel(true);
      setShowCreatePlane(true);
      onConsumeActionCue?.();
    }
  }, [actionCue, onConsumeActionCue]);

  const activePlane = useMemo(
    () =>
      workspace.planes.find((p) => p.plane.plane_id === selectedPlaneId) ??
      workspace.planes[0] ??
      null,
    [workspace.planes, selectedPlaneId]
  );

  const activePlaneRev = useMemo(
    () =>
      activePlane?.revisions.find(
        (r) => r.plane_revision_id === activePlane.plane.current_revision_id
      ) ??
      activePlane?.revisions[activePlane.revisions.length - 1] ??
      null,
    [activePlane]
  );

  const activePhoto = useMemo(
    () =>
      workspace.photos.find((p) => p.photo_id === selectedPhotoId) ??
      workspace.photos[0] ??
      null,
    [workspace.photos, selectedPhotoId]
  );

  const activeCalibration = useMemo(() => {
    if (!activePlane || !activePhoto) return null;
    return (
      workspace.calibrations.find(
        (c) =>
          c.calibration.plane_id === activePlane.plane.plane_id &&
          c.calibration.photo_id === activePhoto.photo_id
      ) ??
      workspace.calibrations.find((c) => c.calibration.plane_id === activePlane.plane.plane_id) ??
      null
    );
  }, [workspace.calibrations, activePlane, activePhoto]);

  const activeCalRev = useMemo(() => {
    if (!activeCalibration) return null;
    return (
      activeCalibration.revisions.find((r) => r.status.is_current) ??
      activeCalibration.revisions[activeCalibration.revisions.length - 1] ??
      null
    );
  }, [activeCalibration]);

  const activeAutoMeta = useMemo(() => {
    if (!activePlane || !workspace.auto_spatial_metadata) return null;
    return workspace.auto_spatial_metadata[activePlane.plane.plane_id] ?? null;
  }, [activePlane, workspace.auto_spatial_metadata]);

  // Pre-fill dimension inputs when switching to an already scaled floorplan
  useEffect(() => {
    if (activePlaneRev?.calibration_state === "metric_calibrated") {
      if (activePlaneRev.width_m) setAutoKnownWidth(String(activePlaneRev.width_m));
      if (activePlaneRev.length_m) setAutoKnownLength(String(activePlaneRev.length_m));
    }
  }, [activePlaneRev?.plane_revision_id]);

  useEffect(() => {
    if (activeCalRev && activeCalRev.control_points.length === 4) {
      setControlPoints(
        activeCalRev.control_points.map((cp) => ({
          label: cp.label,
          u: cp.image_u,
          v: cp.image_v,
        }))
      );
    } else if (activePhoto) {
      const w = activePhoto.canonical_width || activePhoto.width;
      const h = activePhoto.canonical_height || activePhoto.height;
      setControlPoints([
        { label: "TL", u: Math.round(w * 0.2), v: Math.round(h * 0.48) },
        { label: "TR", u: Math.round(w * 0.8), v: Math.round(h * 0.48) },
        { label: "BR", u: Math.round(w * 0.94), v: Math.round(h * 0.92) },
        { label: "BL", u: Math.round(w * 0.06), v: Math.round(h * 0.92) },
      ]);
    }
  }, [activeCalRev?.revision.calibration_revision_id, activePhoto?.photo_id]);

  const planePositions = useMemo(() => {
    if (!activePlane) return [];
    const list: Array<{
      posRevId: string;
      positionId: string;
      evidenceRef: string;
      label: string;
      x: number;
      y: number;
      u: number;
      v: number;
      photoId: string;
      unit: string;
      status: string;
      geometryType: "point" | "line" | "polygon" | "footprint";
      footprintPolygon: Array<[number, number]>;
      offPlane: boolean;
      offPlaneReason: string | null;
    }> = [];
    for (const p of workspace.positions) {
      const cur = p.revisions.find((r) => r.status.is_current);
      if (!cur || cur.revision.plane_id !== activePlane.plane.plane_id) continue;
      const ev = workspace.evidence.find((e) => e.ref === cur.revision.evidence_id);
      list.push({
        posRevId: cur.revision.position_revision_id,
        positionId: cur.revision.position_id,
        evidenceRef: cur.revision.evidence_id,
        label: ev?.label ?? cur.revision.evidence_id,
        x: cur.revision.plane_x,
        y: cur.revision.plane_y,
        u: cur.revision.image_u,
        v: cur.revision.image_v,
        photoId: cur.revision.photo_id,
        unit: cur.revision.unit,
        status: cur.revision.confirmation_status,
        geometryType: cur.revision.geometry_type ?? "point",
        footprintPolygon: cur.revision.plane_geometry ?? [],
        offPlane: cur.revision.off_plane_flag,
        offPlaneReason: cur.revision.off_plane_reason,
      });
    }
    return list;
  }, [workspace.positions, workspace.evidence, activePlane]);

  const confirmedOnPlanePositions = useMemo(
    () => planePositions.filter((p) => p.status === "confirmed" && !p.offPlane),
    [planePositions]
  );

  const offPlanePositions = useMemo(
    () => planePositions.filter((p) => p.offPlane),
    [planePositions]
  );

  useEffect(() => {
    if (confirmedOnPlanePositions.length >= 2) {
      const nextA = confirmedOnPlanePositions.some((p) => p.posRevId === measurePosA)
        ? measurePosA
        : confirmedOnPlanePositions[0].posRevId;
      const nextB =
        confirmedOnPlanePositions.some((p) => p.posRevId === measurePosB && p.posRevId !== nextA)
          ? measurePosB
          : confirmedOnPlanePositions.find((p) => p.posRevId !== nextA)?.posRevId ?? "";
      setMeasurePosA(nextA);
      setMeasurePosB(nextB);
    } else {
      setMeasurePosA("");
      setMeasurePosB("");
    }
  }, [confirmedOnPlanePositions]);

  const planeMeasurements = useMemo(() => {
    if (!activePlane) return [];
    const seenPairs = new Set<string>();
    const list = [];
    for (const m of workspace.measurements) {
      if (!m.status.is_current || m.measurement.plane_id !== activePlane.plane.plane_id) continue;
      const pa = planePositions.find((p) => p.posRevId === m.measurement.position_revision_id_a);
      const pb = planePositions.find((p) => p.posRevId === m.measurement.position_revision_id_b);
      const key =
        pa && pb
          ? [pa.evidenceRef, pb.evidenceRef].sort().join("|")
          : [m.measurement.position_revision_id_a, m.measurement.position_revision_id_b]
              .sort()
              .join("|");
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      list.push(m);
    }
    return list;
  }, [workspace.measurements, activePlane, planePositions]);

  useEffect(() => {
    if (!activePhoto) {
      photoImgRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      photoImgRef.current = img;
      setImgLoadedVersion((v) => v + 1);
    };
    img.src = activePhoto.image_url;
  }, [activePhoto?.image_url]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const img = photoImgRef.current;
    if (!canvas || !activePhoto) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = activePhoto.canonical_width || activePhoto.width;
    const h = activePhoto.canonical_height || activePhoto.height;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    ctx.clearRect(0, 0, w, h);
    if (img) {
      ctx.drawImage(img, 0, 0, w, h);
    } else {
      ctx.fillStyle = "#EAE7DF";
      ctx.fillRect(0, 0, w, h);
    }

    if (showMasks) {
      const photoDets = workspace.detections.filter((d) => d.photo_id === activePhoto.photo_id);
      for (const det of photoDets) {
        if (det.disposition === "dismissed") continue;
        const [x1, y1, x2, y2] = det.bbox_xyxy;
        ctx.save();
        ctx.strokeStyle = det.disposition === "confirmed" ? "#1E3A5F" : "#92400E";
        ctx.lineWidth = 1.5;
        if (det.disposition !== "confirmed") ctx.setLineDash([4, 3]);
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        ctx.restore();
      }
    }

    if (controlPoints.length === 4) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(controlPoints[0].u, controlPoints[0].v);
      for (let i = 1; i < 4; i++) ctx.lineTo(controlPoints[i].u, controlPoints[i].v);
      ctx.closePath();
      ctx.fillStyle = "rgba(30, 58, 95, 0.1)";
      ctx.fill();
      ctx.strokeStyle = "#1E3A5F";
      ctx.lineWidth = 2;
      ctx.stroke();

      if (showManualPanel) {
        controlPoints.forEach((pt, idx) => {
          ctx.beginPath();
          ctx.arc(pt.u, pt.v, dragIdx === idx ? 9 : 7, 0, Math.PI * 2);
          ctx.fillStyle = dragIdx === idx ? "#991B1B" : "#1E3A5F";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#FFFFFF";
          ctx.stroke();
        });
      }
      ctx.restore();
    }

    for (const pos of planePositions.filter((p) => p.photoId === activePhoto.photo_id)) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.u, pos.v, 6, 0, Math.PI * 2);
      ctx.fillStyle = pos.offPlane ? "#92400E" : "#991B1B";
      ctx.fill();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2;
      ctx.stroke();

      const tag = pos.evidenceRef.replace("evidence.", "");
      ctx.font = "600 11px 'IBM Plex Mono', monospace";
      const tw = ctx.measureText(tag).width;
      const tx = pos.u > w - tw - 20 ? pos.u - tw - 14 : pos.u + 9;
      const ty = pos.v < 24 ? pos.v + 14 : pos.v - 8;
      ctx.fillStyle = pos.offPlane ? "rgba(146, 64, 14, 0.92)" : "rgba(23,26,33,0.9)";
      ctx.fillRect(tx - 3, ty - 11, tw + 6, 14);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(tag, tx, ty);
      ctx.restore();
    }

    if (mode === "position" && posUv && showManualPanel) {
      ctx.save();
      ctx.strokeStyle = "#991B1B";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(posUv.u - 10, posUv.v);
      ctx.lineTo(posUv.u + 10, posUv.v);
      ctx.moveTo(posUv.u, posUv.v - 10);
      ctx.lineTo(posUv.u, posUv.v + 10);
      ctx.stroke();
      ctx.restore();
    }
  }, [
    activePhoto,
    imgLoadedVersion,
    controlPoints,
    dragIdx,
    mode,
    posUv,
    showMasks,
    showManualPanel,
    planePositions,
    workspace.detections,
  ]);

  const toPhotoCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { u: 0, v: 0 };
    const rect = canvas.getBoundingClientRect();
    const u = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const v = ((e.clientY - rect.top) / rect.height) * canvas.height;
    return {
      u: Math.max(0, Math.min(canvas.width, Number(u.toFixed(1)))),
      v: Math.max(0, Math.min(canvas.height, Number(v.toFixed(1)))),
    };
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!showManualPanel) return;
    const pt = toPhotoCoords(e);
    if (mode === "calibrate") {
      const found = controlPoints.findIndex(
        (cp) => Math.hypot(cp.u - pt.u, cp.v - pt.v) < 18
      );
      if (found >= 0) setDragIdx(found);
    } else if (mode === "position") {
      setPosUv(pt);
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragIdx !== null && mode === "calibrate" && showManualPanel) {
      const pt = toPhotoCoords(e);
      setControlPoints((prev) =>
        prev.map((cp, i) => (i === dragIdx ? { ...cp, u: pt.u, v: pt.v } : cp))
      );
    }
  };

  const handleCanvasMouseUp = () => {
    setDragIdx(null);
  };

  const handleGenerateFloorplan = async () => {
    if (!activePhoto) {
      onError("Upload a scene photo first.");
      return;
    }
    const wNum = autoKnownWidth.trim() ? Number(autoKnownWidth) : null;
    const lNum = autoKnownLength.trim() ? Number(autoKnownLength) : null;
    if (
      (wNum !== null && (!Number.isFinite(wNum) || wNum <= 0)) ||
      (lNum !== null && (!Number.isFinite(lNum) || lNum <= 0))
    ) {
      onError("Room dimensions must be positive numbers in meters.");
      return;
    }
    if ((wNum !== null && lNum === null) || (wNum === null && lNum !== null)) {
      onError("Enter both width and length in meters, or leave both blank.");
      return;
    }

    setBusy(true);
    setGeneratingAutoMap(true);
    try {
      const res = await api.generateAutoSpatialMap(workspace.case.case_id, {
        photo_id: activePhoto.photo_id,
        known_width_m: wNum,
        known_length_m: lNum,
      });
      await onRefresh();
      setSelectedPlaneId(res.plane_id);
      const mappedArr = res.mapped_exhibits as Array<{ placement_status?: string }>;
      const onPlaneCount = mappedArr.filter((m) => m.placement_status === "mapped").length;
      const offPlaneCount = mappedArr.filter((m) => m.placement_status !== "mapped").length;
      const offText = offPlaneCount > 0 ? ` · ${offPlaneCount} elevated item(s) listed separately` : "";
      onNotify(
        `Floorplan updated (${
          res.calibration_state === "metric_calibrated"
            ? `${wNum?.toFixed(2)} m × ${lNum?.toFixed(2)} m`
            : "unscaled"
        }) · ${onPlaneCount} exhibit(s) mapped${offText}.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setGeneratingAutoMap(false);
    }
  };

  const handleCreatePlane = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaneName.trim()) return;
    setBusy(true);
    try {
      const res = (await api.createPlane(workspace.case.case_id, {
        name: newPlaneName.trim(),
        surface_type: newPlaneSurface,
        room: activePhoto?.room ?? "Scene",
        calibration_state: newPlaneMode,
        width_m: newPlaneMode === "metric_calibrated" ? Number(newPlaneW) : null,
        length_m: newPlaneMode === "metric_calibrated" ? Number(newPlaneL) : null,
        aspect_ratio: newPlaneMode === "rectified_unscaled" ? Number(newPlaneAspect) : null,
        confirm: true,
      })) as { plane: { plane_id: string } };
      setShowCreatePlane(false);
      setNewPlaneName("");
      await onRefresh();
      if (res?.plane?.plane_id) setSelectedPlaneId(res.plane.plane_id);
      onNotify("Custom surface added.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateCorners = async () => {
    if (!activePlane || !activePhoto || !activePlaneRev) return;
    setBusy(true);
    try {
      const targetW =
        activePlaneRev.calibration_state === "metric_calibrated"
          ? activePlaneRev.width_m ?? 4.0
          : activePlaneRev.aspect_ratio ?? 1.33;
      const targetL =
        activePlaneRev.calibration_state === "metric_calibrated"
          ? activePlaneRev.length_m ?? 3.0
          : 1.0;
      const rectXY: Array<[number, number]> = [
        [0, 0],
        [targetW, 0],
        [targetW, targetL],
        [0, targetL],
      ];
      const draft = (await api.createCalibrationDraft(workspace.case.case_id, {
        photo_id: activePhoto.photo_id,
        plane_id: activePlane.plane.plane_id,
        method: "four_point",
        correspondences: controlPoints.map((cp, idx) => ({
          u: cp.u,
          v: cp.v,
          x: rectXY[idx]?.[0] ?? 0,
          y: rectXY[idx]?.[1] ?? 0,
          label: cp.label,
        })),
      })) as { revision?: { calibration_revision_id?: string } };
      if (draft?.revision?.calibration_revision_id) {
        await api.confirmCalibration(
          workspace.case.case_id,
          draft.revision.calibration_revision_id,
          { allow_unverified: true }
        );
      }
      await onRefresh();
      onNotify("Floorplan corners updated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndConfirmPosition = async () => {
    if (!activePhoto || !activeCalRev || !posEvidenceRef || !posUv) return;
    setBusy(true);
    try {
      const draft = (await api.createPositionDraft(workspace.case.case_id, {
        evidence_id: posEvidenceRef,
        photo_id: activePhoto.photo_id,
        calibration_revision_id: activeCalRev.revision.calibration_revision_id,
        image_u: posUv.u,
        image_v: posUv.v,
        positioning_method: "manual",
        plane_membership_confirmed: true,
      })) as { revision: { position_revision_id: string } };
      if (draft?.revision?.position_revision_id) {
        await api.confirmPosition(workspace.case.case_id, draft.revision.position_revision_id, true);
      }
      setPosUv(null);
      await onRefresh();
      onNotify("Exhibit position updated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleMarkOffPlane = async () => {
    if (!activePhoto || !activeCalRev || !posEvidenceRef || !offPlaneReason.trim()) {
      onError("Enter where the item is located (e.g., mounted on wall, on desk).");
      return;
    }
    setBusy(true);
    try {
      await api.markOffPlane(workspace.case.case_id, {
        evidence_id: posEvidenceRef,
        photo_id: activePhoto.photo_id,
        calibration_revision_id: activeCalRev.revision.calibration_revision_id,
        image_u: posUv?.u ?? Math.round((activePhoto.canonical_width || activePhoto.width) / 2),
        image_v: posUv?.v ?? Math.round((activePhoto.canonical_height || activePhoto.height) / 2),
        reason: offPlaneReason.trim(),
      });
      setOffPlaneReason("");
      setShowOffPlane(false);
      await onRefresh();
      onNotify("Exhibit marked as off the floor.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleMeasure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!measurePosA || !measurePosB || measurePosA === measurePosB) {
      onError("Choose two different floor exhibits.");
      return;
    }
    setBusy(true);
    try {
      await api.measurePositions(workspace.case.case_id, {
        position_revision_id_a: measurePosA,
        position_revision_id_b: measurePosB,
        include_uncertainty: true,
        save: true,
      });
      await onRefresh();
      onNotify("Distance calculated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Floorplan SVG layout
  const planeW = activePlaneRev?.width_m ?? activePlaneRev?.aspect_ratio ?? 1.4;
  const planeL = activePlaneRev?.length_m ?? 1.0;
  const isMetric = activePlaneRev?.calibration_state === "metric_calibrated";

  const svgW = 620;
  const svgH = 440;
  const padL = 52;
  const padR = 32;
  const padT = 34;
  const padB = 48;
  const availW = svgW - padL - padR;
  const availH = svgH - padT - padB;
  const scale = Math.min(availW / Math.max(planeW, 0.1), availH / Math.max(planeL, 0.1));
  const mapW = planeW * scale;
  const mapH = planeL * scale;
  const mapX0 = padL + (availW - mapW) / 2;
  const mapY0 = padT + (availH - mapH) / 2;
  const toSvgX = (x: number) => mapX0 + x * scale;
  const toSvgY = (y: number) => mapY0 + y * scale;

  const rectBgUrl =
    activeCalRev?.revision.asset_url ?? activeCalRev?.revision.draft_rectified_url ?? null;

  const placedExhibitLabels = useMemo(() => {
    const items: SvgLabelItem[] = planePositions
      .filter((p) => !p.offPlane)
      .map((p) => {
        const tag = p.evidenceRef.replace("evidence.", "");
        const title = `${tag} · ${p.label.slice(0, 18)}`;
        const subtitle = isMetric ? `(${p.x.toFixed(2)}, ${p.y.toFixed(2)} m)` : "On floor";
        const width = Math.max(82, Math.max(title.length * 6.2, subtitle.length * 5.6) + 12);
        return {
          id: p.posRevId,
          anchorX: toSvgX(p.x),
          anchorY: toSvgY(p.y),
          title,
          subtitle,
          width,
          height: 28,
        };
      });
    return placeNonOverlappingSvgLabels(items, {
      minX: 8,
      minY: 8,
      maxX: svgW - 8,
      maxY: svgH - 36,
    });
  }, [planePositions, isMetric, planeW, planeL]);

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-[#171A21]">
            Floorplan
          </h1>
          <p className="text-xs text-[#525B6B] mt-0.5">
            Generate a top-down 2D room layout from a scene photo and estimate distances between
            floor-level exhibits.
          </p>
        </div>

        {workspace.planes.length > 1 && (
          <select
            aria-label="Select floorplan"
            value={activePlane?.plane.plane_id ?? ""}
            onChange={(e) => setSelectedPlaneId(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5] rounded-[2px] text-[#171A21]"
          >
            {workspace.planes.map((p) => (
              <option key={p.plane.plane_id} value={p.plane.plane_id}>
                {p.plane.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {workspace.photos.length === 0 ? (
        <div className="bg-white border border-[#E2DFD7] p-8 text-center space-y-3">
          <Compass className="w-6 h-6 mx-auto text-[#525B6B]" />
          <h2 className="font-serif text-lg text-[#171A21]">Upload a scene photo first</h2>
          <p className="text-xs text-[#525B6B] max-w-md mx-auto leading-relaxed">
            Once you add a scene photo, you can generate a 2D floorplan in one click.
          </p>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate("plates", "upload-photo")}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]"
            >
              Upload Photo
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Compact Single-Row Generator Bar */}
          <div className="bg-white border border-[#E2DFD7] p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label className="block text-xs text-[#525B6B] mb-1">Scene Photo</label>
              <select
                value={activePhoto?.photo_id ?? ""}
                onChange={(e) => setSelectedPhotoId(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-white border border-[#D4D0C5] rounded-[2px] text-[#171A21]"
              >
                {workspace.photos.map((p, idx) => (
                  <option key={p.photo_id} value={p.photo_id}>
                    Photo {idx + 1} · {p.room}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs text-[#525B6B] mb-1">
                Width (m) <span className="text-[#7A8291]">opt.</span>
              </label>
              <input
                type="number"
                step="0.05"
                min="0.2"
                value={autoKnownWidth}
                onChange={(e) => setAutoKnownWidth(e.target.value)}
                placeholder="Unscaled"
                className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs text-[#525B6B] mb-1">
                Length (m) <span className="text-[#7A8291]">opt.</span>
              </label>
              <input
                type="number"
                step="0.05"
                min="0.2"
                value={autoKnownLength}
                onChange={(e) => setAutoKnownLength(e.target.value)}
                placeholder="Unscaled"
                className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
              />
            </div>
            <div className="md:col-span-4">
              <button
                type="button"
                disabled={busy || !activePhoto}
                onClick={handleGenerateFloorplan}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
              >
                {generatingAutoMap ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {generatingAutoMap
                  ? "Generating Floorplan…"
                  : activePlane
                  ? "Update Floorplan"
                  : "Generate Floorplan"}
              </button>
            </div>
          </div>

          {/* 2D Floorplan + Source Photo Sidebar */}
          {activePlane ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              <div className="xl:col-span-8 bg-white border border-[#E2DFD7] flex flex-col">
                <div className="px-4 py-3 border-b border-[#E2DFD7] flex flex-wrap items-center justify-between gap-2 bg-[#F5F3EE]/60">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[#171A21]">{activePlane.plane.name}</span>
                    <span className="text-[#D4D0C5]">·</span>
                    <span
                      className={`font-medium ${isMetric ? "text-[#2E5E4E]" : "text-[#92400E]"}`}
                    >
                      {isMetric
                        ? `${planeW.toFixed(2)} m × ${planeL.toFixed(2)} m`
                        : "Unscaled layout"}
                    </span>
                  </div>
                  {rectBgUrl && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#525B6B] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showRectifiedBg}
                        onChange={(e) => setShowRectifiedBg(e.target.checked)}
                      />
                      Photo overlay
                    </label>
                  )}
                </div>

                <div className="p-3 bg-[#FAF9F6] flex-1 flex items-center justify-center">
                  <svg
                    viewBox={`0 0 ${svgW} ${svgH}`}
                    className="w-full h-auto max-h-[480px] border border-[#E2DFD7] bg-[#FFFFFF]"
                  >
                    <defs>
                      <clipPath id="floorplan-bounds-clip">
                        <rect x={mapX0 - 2} y={mapY0 - 2} width={mapW + 4} height={mapH + 4} />
                      </clipPath>
                    </defs>

                    {showRectifiedBg && rectBgUrl && (
                      <image
                        href={rectBgUrl}
                        x={mapX0}
                        y={mapY0}
                        width={mapW}
                        height={mapH}
                        opacity={0.28}
                        preserveAspectRatio="none"
                      />
                    )}

                    <rect
                      x={mapX0}
                      y={mapY0}
                      width={mapW}
                      height={mapH}
                      fill={showRectifiedBg && rectBgUrl ? "none" : "#FAF9F6"}
                      stroke="#171A21"
                      strokeWidth="1.6"
                    />

                    {activeAutoMeta &&
                      activeAutoMeta.observed_floor_polygon_plane.length >= 3 && (
                        <g clipPath="url(#floorplan-bounds-clip)">
                          <polygon
                            points={activeAutoMeta.observed_floor_polygon_plane
                              .map(([px, py]) => `${toSvgX(px).toFixed(1)},${toSvgY(py).toFixed(1)}`)
                              .join(" ")}
                            fill="rgba(30, 58, 95, 0.035)"
                            stroke="#1E3A5F"
                            strokeWidth="1"
                            strokeDasharray="4 3"
                          />
                        </g>
                      )}

                    {Array.from({ length: isMetric ? Math.floor(planeW * 2) + 1 : 5 }).map(
                      (_, idx) => {
                        const xm = isMetric ? idx * 0.5 : (planeW / 4) * idx;
                        if (xm <= 0.01 || xm >= planeW - 0.01) return null;
                        const sx = toSvgX(xm);
                        const major = !isMetric || idx % 2 === 0;
                        return (
                          <g key={`gx-${idx}`}>
                            <line
                              x1={sx}
                              y1={mapY0}
                              x2={sx}
                              y2={mapY0 + mapH}
                              stroke={major ? "#DFDCD4" : "#EFECE4"}
                              strokeWidth={major ? "0.9" : "0.6"}
                            />
                            {isMetric && major && (
                              <text
                                x={sx}
                                y={mapY0 - 8}
                                textAnchor="middle"
                                fontSize="9"
                                fontFamily="'IBM Plex Mono', monospace"
                                fill="#525B6B"
                              >
                                {xm.toFixed(1)}m
                              </text>
                            )}
                          </g>
                        );
                      }
                    )}
                    {Array.from({ length: isMetric ? Math.floor(planeL * 2) + 1 : 5 }).map(
                      (_, idx) => {
                        const ym = isMetric ? idx * 0.5 : (planeL / 4) * idx;
                        if (ym <= 0.01 || ym >= planeL - 0.01) return null;
                        const sy = toSvgY(ym);
                        const major = !isMetric || idx % 2 === 0;
                        return (
                          <g key={`gy-${idx}`}>
                            <line
                              x1={mapX0}
                              y1={sy}
                              x2={mapX0 + mapW}
                              y2={sy}
                              stroke={major ? "#DFDCD4" : "#EFECE4"}
                              strokeWidth={major ? "0.9" : "0.6"}
                            />
                            {isMetric && major && (
                              <text
                                x={mapX0 - 8}
                                y={sy + 3}
                                textAnchor="end"
                                fontSize="9"
                                fontFamily="'IBM Plex Mono', monospace"
                                fill="#525B6B"
                              >
                                {ym.toFixed(1)}m
                              </text>
                            )}
                          </g>
                        );
                      }
                    )}

                    {/* Architectural room features */}
                    {activeAutoMeta?.architectural_features.map((feat, idx) => {
                      if (feat.plane_polygon.length < 2) return null;
                      const pts = feat.plane_polygon
                        .map(([px, py]) => `${toSvgX(px).toFixed(1)},${toSvgY(py).toFixed(1)}`)
                        .join(" ");
                      const cx = toSvgX(feat.center_xy[0]);
                      const cy = toSvgY(feat.center_xy[1]);
                      if (feat.role === "opening") {
                        return (
                          <g key={`feat-${idx}`}>
                            <polyline
                              points={pts}
                              fill="none"
                              stroke="#2E5E4E"
                              strokeWidth="3.5"
                            />
                            <text
                              x={cx}
                              y={cy - 6}
                              textAnchor="middle"
                              fontSize="8.5"
                              fontFamily="'IBM Plex Mono', monospace"
                              fill="#2E5E4E"
                            >
                              {feat.label}
                            </text>
                          </g>
                        );
                      }
                      return (
                        <g key={`feat-${idx}`}>
                          <polygon
                            points={pts}
                            fill={
                              feat.role === "rug"
                                ? "rgba(180,165,140,0.12)"
                                : "rgba(100,116,139,0.12)"
                            }
                            stroke={feat.role === "rug" ? "#8C7B65" : "#64748B"}
                            strokeWidth="1"
                            strokeDasharray={feat.role === "rug" ? "3 2" : undefined}
                          />
                          <text
                            x={cx}
                            y={cy + 3}
                            textAnchor="middle"
                            fontSize="8.5"
                            fontFamily="'IBM Plex Mono', monospace"
                            fill="#525B6B"
                          >
                            {feat.label}
                          </text>
                        </g>
                      );
                    })}

                    {/* Estimated pairwise distances */}
                    {isMetric &&
                      planeMeasurements.map((m) => {
                        const pa = planePositions.find(
                          (p) => p.posRevId === m.measurement.position_revision_id_a
                        );
                        const pb = planePositions.find(
                          (p) => p.posRevId === m.measurement.position_revision_id_b
                        );
                        if (!pa || !pb) return null;
                        const x1 = toSvgX(pa.x);
                        const y1 = toSvgY(pa.y);
                        const x2 = toSvgX(pb.x);
                        const y2 = toSvgY(pb.y);
                        const mx = (x1 + x2) / 2;
                        const my = (y1 + y2) / 2;
                        const label = `${m.measurement.distance_m.toFixed(2)} m`;
                        return (
                          <g key={m.measurement.measurement_id}>
                            <line
                              x1={x1}
                              y1={y1}
                              x2={x2}
                              y2={y2}
                              stroke="#1E3A5F"
                              strokeWidth="1.4"
                              strokeDasharray="4 3"
                            />
                            <rect
                              x={mx - 28}
                              y={my - 9}
                              width={56}
                              height={16}
                              fill="#FFFFFF"
                              stroke="#1E3A5F"
                              strokeWidth="0.8"
                            />
                            <text
                              x={mx}
                              y={my + 2}
                              textAnchor="middle"
                              fontSize="8.5"
                              fontWeight="600"
                              fontFamily="'IBM Plex Mono', monospace"
                              fill="#1E3A5F"
                            >
                              {label}
                            </text>
                          </g>
                        );
                      })}

                    {/* Floor exhibits */}
                    {planePositions
                      .filter((p) => !p.offPlane)
                      .map((p) => {
                        const sx = toSvgX(p.x);
                        const sy = toSvgY(p.y);
                        const hasPoly = p.footprintPolygon.length >= 2;
                        const polyPts = p.footprintPolygon
                          .map(([px, py]) => `${toSvgX(px).toFixed(1)},${toSvgY(py).toFixed(1)}`)
                          .join(" ");
                        return (
                          <g
                            key={`geom-${p.posRevId}`}
                            onClick={() => onInspectRef(p.evidenceRef)}
                            className="cursor-pointer"
                          >
                            {p.geometryType === "line" && hasPoly && (
                              <polyline
                                points={polyPts}
                                fill="none"
                                stroke="#991B1B"
                                strokeWidth="3"
                                strokeLinecap="round"
                              />
                            )}
                            {p.geometryType === "polygon" && p.footprintPolygon.length >= 3 && (
                              <polygon
                                points={polyPts}
                                fill="rgba(153, 27, 27, 0.16)"
                                stroke="#991B1B"
                                strokeWidth="1.4"
                              />
                            )}
                            {p.geometryType === "footprint" && p.footprintPolygon.length >= 3 && (
                              <polygon
                                points={polyPts}
                                fill="rgba(30, 58, 95, 0.14)"
                                stroke="#1E3A5F"
                                strokeWidth="1.5"
                              />
                            )}
                            <circle
                              cx={sx}
                              cy={sy}
                              r={5.5}
                              fill="#991B1B"
                              stroke="#FFFFFF"
                              strokeWidth="1.8"
                            />
                          </g>
                        );
                      })}

                    {placedExhibitLabels.map((lbl) => {
                      const cx = lbl.x + lbl.width / 2;
                      const cy = lbl.y + lbl.height / 2;
                      return (
                        <g
                          key={`lbl-${lbl.id}`}
                          onClick={() => {
                            const match = planePositions.find((p) => p.posRevId === lbl.id);
                            if (match) onInspectRef(match.evidenceRef);
                          }}
                          className="cursor-pointer"
                        >
                          {lbl.needsLeader && (
                            <line
                              x1={lbl.anchorX}
                              y1={lbl.anchorY}
                              x2={cx}
                              y2={cy}
                              stroke="#525B6B"
                              strokeWidth="0.9"
                              strokeDasharray="2 2"
                            />
                          )}
                          <rect
                            x={lbl.x}
                            y={lbl.y}
                            width={lbl.width}
                            height={lbl.height}
                            fill="#FFFFFF"
                            fillOpacity="0.96"
                            stroke="#D4D0C5"
                            strokeWidth="0.9"
                          />
                          <text
                            x={lbl.x + 6}
                            y={lbl.y + 12}
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="'IBM Plex Mono', monospace"
                            fill="#171A21"
                          >
                            {lbl.title}
                          </text>
                          <text
                            x={lbl.x + 6}
                            y={lbl.y + 23}
                            fontSize="8.5"
                            fontFamily="'IBM Plex Mono', monospace"
                            fill="#525B6B"
                          >
                            {lbl.subtitle}
                          </text>
                        </g>
                      );
                    })}

                    {/* Scale Bar (shown only when room dimensions are provided) */}
                    {isMetric ? (
                      <g transform={`translate(${padL}, ${mapY0 + mapH + 22})`}>
                        <line
                          x1={0}
                          y1={0}
                          x2={Math.min(scale, 160)}
                          y2={0}
                          stroke="#171A21"
                          strokeWidth="2.5"
                        />
                        <line x1={0} y1={-4} x2={0} y2={4} stroke="#171A21" strokeWidth="1.5" />
                        <line
                          x1={Math.min(scale, 160)}
                          y1={-4}
                          x2={Math.min(scale, 160)}
                          y2={4}
                          stroke="#171A21"
                          strokeWidth="1.5"
                        />
                        <text
                          x={0}
                          y={14}
                          fontSize="9"
                          fontFamily="'IBM Plex Mono', monospace"
                          fill="#525B6B"
                        >
                          0 m
                        </text>
                        <text
                          x={Math.min(scale, 160)}
                          y={14}
                          textAnchor="middle"
                          fontSize="9"
                          fontFamily="'IBM Plex Mono', monospace"
                          fill="#171A21"
                        >
                          {(Math.min(scale, 160) / scale).toFixed(2)} m
                        </text>
                        <text
                          x={availW}
                          y={14}
                          textAnchor="end"
                          fontSize="9"
                          fontFamily="'IBM Plex Mono', monospace"
                          fill="#525B6B"
                        >
                          {planeW.toFixed(2)} m × {planeL.toFixed(2)} m
                        </text>
                      </g>
                    ) : (
                      <text
                        x={mapX0}
                        y={mapY0 + mapH + 28}
                        fontSize="9.5"
                        fontFamily="'IBM Plex Mono', monospace"
                        fill="#92400E"
                      >
                        Unscaled — enter room width &amp; length above to estimate distances
                      </text>
                    )}
                  </svg>
                </div>

                {/* Single concise, honest limitation line */}
                <div className="px-4 py-2.5 border-t border-[#E2DFD7] text-xs text-[#525B6B]">
                  {isMetric
                    ? "Estimated 2D floor distances from a single photograph — verify critical measurements on site."
                    : "Relative 2D floor layout from a single photograph — elevated items are listed separately."}
                </div>
              </div>

              {/* Right Sidebar: Source Photo + Elevated Items */}
              <div className="xl:col-span-4 space-y-4">
                <div className="bg-white border border-[#E2DFD7] flex flex-col">
                  <div className="px-4 py-2.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between text-xs">
                    <span className="font-medium text-[#171A21]">
                      Source Photo{" "}
                      {activePhoto && <RefLink refId={activePhoto.ref} onInspect={onInspectRef} />}
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[#525B6B] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showMasks}
                        onChange={(e) => setShowMasks(e.target.checked)}
                      />
                      Boxes
                    </label>
                  </div>
                  <div className="p-2.5 bg-[#F2EFE9]">
                    <canvas
                      ref={canvasRef}
                      onMouseDown={handleCanvasMouseDown}
                      onMouseMove={handleCanvasMouseMove}
                      onMouseUp={handleCanvasMouseUp}
                      onMouseLeave={handleCanvasMouseUp}
                      className={`w-full h-auto max-h-[280px] object-contain border border-[#D7D2C7] bg-white ${
                        showManualPanel ? "cursor-crosshair" : "cursor-default"
                      }`}
                    />
                  </div>
                  <div className="px-3.5 py-2 border-t border-[#E2DFD7] text-[11px] text-[#525B6B]">
                    Blue outline shows the detected floor area.
                  </div>
                </div>

                {offPlanePositions.length > 0 && (
                  <div className="bg-[#FCF8EE] border border-[#92400E]/30 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-[#92400E] text-xs font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Elevated / Off-Floor Items ({offPlanePositions.length})
                    </div>
                    <p className="text-[11.5px] text-[#5A2D0C]">
                      Excluded from floor distances because they are not resting on the floor.
                    </p>
                    <div className="space-y-1.5 text-xs text-[#5A2D0C] pt-1">
                      {offPlanePositions.map((p) => (
                        <div
                          key={p.posRevId}
                          className="border-t border-[#92400E]/15 pt-1.5 first:border-t-0 first:pt-0"
                        >
                          <div className="font-medium">
                            <RefLink refId={p.evidenceRef} onInspect={onInspectRef} /> · {p.label}
                          </div>
                          {p.offPlaneReason && (
                            <p className="text-[11px] text-[#78350F] mt-0.5">{p.offPlaneReason}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white border border-[#E2DFD7] p-8 text-center space-y-2">
              <p className="font-serif text-lg text-[#171A21]">Ready to generate floorplan</p>
              <p className="text-xs text-[#525B6B] max-w-md mx-auto">
                Click <strong>Generate Floorplan</strong> above to map confirmed floor exhibits from
                your scene photograph.
              </p>
            </div>
          )}

          {/* Exhibits & Estimated Distances Tables */}
          {activePlane && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-[#E2DFD7]">
                <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
                    Mapped Exhibits ({planePositions.length})
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E2DFD7] text-[11px] text-[#525B6B] bg-[#FAF9F6]">
                        <th className="py-2.5 px-4 font-medium">Exhibit</th>
                        <th className="py-2.5 px-3 font-medium">
                          Position {isMetric ? "(m)" : ""}
                        </th>
                        <th className="py-2.5 px-4 font-medium">Placement</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE9E2] text-xs">
                      {planePositions.length === 0 ? (
                        <tr>
                          <td colSpan={3} className="py-6 px-4 text-center text-[#525B6B]">
                            Add exhibits in Photos &amp; Evidence, then click Update Floorplan.
                          </td>
                        </tr>
                      ) : (
                        planePositions.map((p) => (
                          <tr key={p.posRevId}>
                            <td className="py-2.5 px-4">
                              <RefLink refId={p.evidenceRef} onInspect={onInspectRef} />{" "}
                              <span className="text-[#171A21] font-medium">{p.label}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-[#171A21]">
                              {p.offPlane ? "—" : `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`}
                            </td>
                            <td className="py-2.5 px-4">
                              {p.offPlane ? (
                                <span className="text-[#92400E] font-medium">Off floor</span>
                              ) : (
                                <span className="text-[#2E5E4E] font-medium">On floor</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-[#E2DFD7]">
                <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
                    Estimated Distances ({planeMeasurements.length})
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E2DFD7] text-[11px] text-[#525B6B] bg-[#FAF9F6]">
                        <th className="py-2.5 px-4 font-medium">Between</th>
                        <th className="py-2.5 px-3 font-medium">Distance</th>
                        <th className="py-2.5 px-4 font-medium">Est. Range</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE9E2] text-xs">
                      {!isMetric ? (
                        <tr>
                          <td colSpan={3} className="py-6 px-4 text-center text-[#525B6B]">
                            Enter room width and length above to estimate distances.
                          </td>
                        </tr>
                      ) : planeMeasurements.length === 0 ? (
                        <tr>
                          <td colSpan={3} className="py-6 px-4 text-center text-[#525B6B]">
                            Map at least two floor exhibits to see distances.
                          </td>
                        </tr>
                      ) : (
                        planeMeasurements.map((m) => {
                          const u = m.measurement.uncertainty;
                          const pa = planePositions.find(
                            (p) => p.posRevId === m.measurement.position_revision_id_a
                          );
                          const pb = planePositions.find(
                            (p) => p.posRevId === m.measurement.position_revision_id_b
                          );
                          return (
                            <tr key={m.measurement.measurement_id}>
                              <td className="py-2.5 px-4 text-[#171A21]">
                                {pa ? pa.label : m.measurement.position_revision_id_a} ↔{" "}
                                {pb ? pb.label : m.measurement.position_revision_id_b}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold tabular-nums text-[#171A21]">
                                {m.measurement.distance_m.toFixed(2)} m
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums text-[#525B6B]">
                                {u && u.lower_p2_5 != null && u.upper_p97_5 != null
                                  ? `${u.lower_p2_5.toFixed(2)}–${u.upper_p97_5.toFixed(2)} m`
                                  : "—"}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Optional Manual Adjustments Drawer (collapsed by default) */}
          <div className="bg-white border border-[#E2DFD7]">
            <button
              type="button"
              onClick={() => setShowManualPanel((s) => !s)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left bg-[#FAF9F6] hover:bg-[#F5F3EE] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-[#171A21]">
                {showManualPanel ? (
                  <ChevronDown className="w-4 h-4 text-[#1E3A5F]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[#525B6B]" />
                )}
                <Sliders className="w-3.5 h-3.5 text-[#1E3A5F]" />
                <span>Adjust Floorplan &amp; Exhibits Manually</span>
                <span className="text-[#525B6B] font-normal hidden sm:inline">
                  — fine-tune corners, move an exhibit, or mark items off the floor
                </span>
              </div>
              <span className="text-xs text-[#1E3A5F]">{showManualPanel ? "Hide" : "Open"}</span>
            </button>

            {showManualPanel && (
              <div className="p-5 border-t border-[#E2DFD7] space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-[#525B6B] mr-1">Photo click mode:</span>
                    {(
                      [
                        ["calibrate", "Drag floor corners"],
                        ["position", "Place an exhibit"],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMode(m)}
                        className={`px-2.5 py-1 text-xs rounded-[2px] border cursor-pointer ${
                          mode === m
                            ? "bg-[#1E3A5F] text-white border-[#1E3A5F]"
                            : "bg-white text-[#525B6B] border-[#D4D0C5]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCreatePlane((s) => !s)}
                    className="inline-flex items-center gap-1 px-3 py-1 text-xs bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Custom Surface
                  </button>
                </div>

                {showCreatePlane && (
                  <form
                    onSubmit={handleCreatePlane}
                    className="bg-[#FAF9F6] border border-[#E2DFD7] p-4 space-y-3"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                      <input
                        value={newPlaneName}
                        onChange={(e) => setNewPlaneName(e.target.value)}
                        placeholder="Surface name (e.g., Desk top)"
                        required
                        className="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                      />
                      <select
                        value={newPlaneSurface}
                        onChange={(e) => setNewPlaneSurface(e.target.value)}
                        className="px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                      >
                        <option value="floor">Floor</option>
                        <option value="tabletop">Table / Desk</option>
                        <option value="wall">Wall</option>
                        <option value="courtyard">Outdoor Ground</option>
                      </select>
                      <select
                        value={newPlaneMode}
                        onChange={(e) =>
                          setNewPlaneMode(
                            e.target.value as "metric_calibrated" | "rectified_unscaled"
                          )
                        }
                        className="px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                      >
                        <option value="metric_calibrated">Scaled (meters)</option>
                        <option value="rectified_unscaled">Unscaled</option>
                      </select>
                      {newPlaneMode === "metric_calibrated" ? (
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="number"
                            step="0.05"
                            min="0.1"
                            value={newPlaneW}
                            onChange={(e) => setNewPlaneW(e.target.value)}
                            placeholder="W (m)"
                            className="px-2 py-1.5 text-xs font-mono bg-white border border-[#D4D0C5]"
                          />
                          <input
                            type="number"
                            step="0.05"
                            min="0.1"
                            value={newPlaneL}
                            onChange={(e) => setNewPlaneL(e.target.value)}
                            placeholder="L (m)"
                            className="px-2 py-1.5 text-xs font-mono bg-white border border-[#D4D0C5]"
                          />
                        </div>
                      ) : (
                        <input
                          type="number"
                          step="0.05"
                          min="0.2"
                          value={newPlaneAspect}
                          onChange={(e) => setNewPlaneAspect(e.target.value)}
                          placeholder="Aspect ratio"
                          className="px-2 py-1.5 text-xs font-mono bg-white border border-[#D4D0C5]"
                        />
                      )}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCreatePlane(false)}
                        className="px-3 py-1 text-xs text-[#525B6B] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                      >
                        Add Surface
                      </button>
                    </div>
                  </form>
                )}

                {activePlane && (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {/* Adjust Floor Corners */}
                    <div className="border border-[#E2DFD7] p-4 space-y-3">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#171A21]">
                        <Layers className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        Floor Corners
                      </div>
                      <p className="text-xs text-[#525B6B]">
                        Drag the 4 blue dots on the source photo above to adjust the floor area,
                        then apply.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleUpdateCorners}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Apply Corners
                      </button>
                    </div>

                    {/* Reposition Exhibit or Mark Off-Floor */}
                    <div className="border border-[#E2DFD7] p-4 space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#171A21]">
                        <Crosshair className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        Move or Exclude Exhibit
                      </div>
                      {workspace.evidence.length === 0 ? (
                        <p className="text-xs text-[#525B6B]">No confirmed exhibits yet.</p>
                      ) : (
                        <>
                          <select
                            value={posEvidenceRef}
                            onChange={(e) => setPosEvidenceRef(e.target.value)}
                            className="w-full px-2 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                          >
                            {workspace.evidence.map((e) => (
                              <option key={e.ref} value={e.ref}>
                                {e.ref.replace("evidence.", "")} · {e.label}
                              </option>
                            ))}
                          </select>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busy || !activeCalRev || !posUv}
                              onClick={handleCreateAndConfirmPosition}
                              className="px-2.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white disabled:opacity-45 cursor-pointer rounded-[2px]"
                            >
                              {posUv ? "Save New Position" : "Click photo to place"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowOffPlane((s) => !s)}
                              className="px-2.5 py-1.5 text-xs border border-[#92400E]/40 text-[#92400E] bg-[#FCF8EE] cursor-pointer rounded-[2px]"
                            >
                              Mark Off Floor
                            </button>
                          </div>
                          {showOffPlane && (
                            <div className="p-2.5 bg-[#FCF8EE] border border-[#92400E]/30 space-y-2">
                              <input
                                value={offPlaneReason}
                                onChange={(e) => setOffPlaneReason(e.target.value)}
                                placeholder="Where is it? (e.g., Mounted on wall)"
                                className="w-full px-2 py-1 text-xs bg-white border border-[#D4D0C5]"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={handleMarkOffPlane}
                                className="px-2.5 py-1 text-xs font-medium bg-[#92400E] text-white cursor-pointer rounded-[2px]"
                              >
                                Confirm Off Floor
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {/* Measure Specific Pair */}
                    <div className="border border-[#E2DFD7] p-4 space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#171A21]">
                        <Ruler className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        Measure Between Exhibits
                      </div>
                      {!isMetric ? (
                        <p className="text-xs text-[#525B6B]">
                          Enter room width &amp; length above to measure distances.
                        </p>
                      ) : confirmedOnPlanePositions.length < 2 ? (
                        <p className="text-xs text-[#525B6B]">
                          Needs at least 2 floor exhibits.
                        </p>
                      ) : (
                        <form onSubmit={handleMeasure} className="space-y-2">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={measurePosA}
                              onChange={(e) => setMeasurePosA(e.target.value)}
                              className="px-2 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                            >
                              {confirmedOnPlanePositions.map((p) => (
                                <option key={p.posRevId} value={p.posRevId}>
                                  {p.evidenceRef.replace("evidence.", "")} · {p.label}
                                </option>
                              ))}
                            </select>
                            <select
                              value={measurePosB}
                              onChange={(e) => setMeasurePosB(e.target.value)}
                              className="px-2 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                            >
                              {confirmedOnPlanePositions.map((p) => (
                                <option key={p.posRevId} value={p.posRevId}>
                                  {p.evidenceRef.replace("evidence.", "")} · {p.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full py-1.5 text-xs font-medium bg-[#1E3A5F] text-white disabled:opacity-50 cursor-pointer rounded-[2px]"
                          >
                            Calculate Distance
                          </button>
                        </form>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
