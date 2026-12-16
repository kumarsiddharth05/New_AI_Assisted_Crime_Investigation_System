import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  CaseWorkspacePayload,
  MultiphotoSummaryDTO,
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
  ShieldAlert,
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

/**
 * Deterministic collision-free label placement for the 2D architectural floorplan.
 * Ensures exhibit markers and coordinate tags never overlap each other or clip outside bounds.
 */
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

      let penalty = Math.hypot(cx + item.width / 2 - item.anchorX, cy + item.height / 2 - item.anchorY) * 0.2;
      if (Math.abs(cx - candX) > 2 || Math.abs(cy - candY) > 2) penalty += 25;

      for (const prev of placed) {
        if (overlaps(cx, cy, item.width, item.height, prev.x, prev.y, prev.width, prev.height)) {
          penalty += 1000;
        }
      }
      // Avoid sitting directly on top of another exhibit anchor point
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

    const dist = Math.hypot(bestX + item.width / 2 - item.anchorX, bestY + item.height / 2 - item.anchorY);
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

  // One-click Automatic 2D Map optional scale inputs (empty = honest unscaled)
  const [autoKnownWidth, setAutoKnownWidth] = useState("");
  const [autoKnownLength, setAutoKnownLength] = useState("");

  // Optional Manual Adjustments accordion (collapsed by default for clean primary workflow)
  const [showManualPanel, setShowManualPanel] = useState(false);

  // Create manual plane form (inside manual adjustments)
  const [showCreatePlane, setShowCreatePlane] = useState(false);
  const [newPlaneName, setNewPlaneName] = useState("");
  const [newPlaneSurface, setNewPlaneSurface] = useState("floor");
  const [newPlaneMode, setNewPlaneMode] = useState<"metric_calibrated" | "rectified_unscaled">(
    "metric_calibrated"
  );
  const [newPlaneW, setNewPlaneW] = useState("4.0");
  const [newPlaneL, setNewPlaneL] = useState("3.0");
  const [newPlaneAspect, setNewPlaneAspect] = useState("1.33");

  // Interactive 4-point control points on source photo canvas
  const [controlPoints, setControlPoints] = useState<
    Array<{ label: string; u: number; v: number }>
  >([
    { label: "TL", u: 132, v: 136 },
    { label: "TR", u: 508, v: 136 },
    { label: "BR", u: 598, v: 428 },
    { label: "BL", u: 42, v: 428 },
  ]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [hoverPhotoUv, setHoverPhotoUv] = useState<{ u: number; v: number } | null>(null);

  // Checkpoint draft point
  const [cpUv, setCpUv] = useState<{ u: number; v: number } | null>(null);
  const [cpX, setCpX] = useState("2.0");
  const [cpY, setCpY] = useState("1.5");
  const [cpLabel, setCpLabel] = useState("CP-1");

  // Position evidence form
  const [posEvidenceRef, setPosEvidenceRef] = useState<string>(workspace.evidence[0]?.ref ?? "");
  const [posMethod, setPosMethod] = useState<"contact_point" | "mask_centroid" | "manual">(
    "contact_point"
  );
  const [posUv, setPosUv] = useState<{ u: number; v: number } | null>(null);
  const [posPlaneConfirmed, setPosPlaneConfirmed] = useState(true);
  const [offPlaneReason, setOffPlaneReason] = useState("");
  const [showOffPlane, setShowOffPlane] = useState(false);

  // Measure form
  const [measurePosA, setMeasurePosA] = useState("");
  const [measurePosB, setMeasurePosB] = useState("");
  const [sigmaCtrl, setSigmaCtrl] = useState("2.0");
  const [sigmaPos, setSigmaPos] = useState("2.5");
  const [mcSamples, setMcSamples] = useState("1000");

  // Canvas & image loading
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoImgRef = useRef<HTMLImageElement | null>(null);
  const [imgLoadedVersion, setImgLoadedVersion] = useState(0);
  const [multiphoto, setMultiphoto] = useState<MultiphotoSummaryDTO | null>(null);

  // Sync defaults when switching cases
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

  // Sync control points from calibration when switching plane/photo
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

  // Fetch multi-photo reconciliation summary for active plane
  useEffect(() => {
    if (!activePlane) {
      setMultiphoto(null);
      return;
    }
    let cancelled = false;
    api
      .getPlaneMultiphoto(workspace.case.case_id, activePlane.plane.plane_id)
      .then((res) => {
        if (!cancelled) setMultiphoto(res);
      })
      .catch(() => {
        if (!cancelled) setMultiphoto(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    workspace.case.case_id,
    activePlane?.plane.plane_id,
    workspace.calibrations.length,
    workspace.positions.length,
    workspace.case.source_fingerprint_sha256,
  ]);

  // Positions on this plane (including geometry_type and footprint polygon)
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
      method: string;
      geometryType: "point" | "line" | "polygon" | "footprint";
      footprintPolygon: Array<[number, number]>;
      offPlane: boolean;
      offPlaneReason: string | null;
      isExported: boolean;
    }> = [];
    for (const p of workspace.positions) {
      const cur = p.revisions.find((r) => r.status.is_current);
      if (!cur || cur.revision.plane_id !== activePlane.plane.plane_id) continue;
      const ev = workspace.evidence.find((e) => e.ref === cur.revision.evidence_id);
      const exported =
        workspace.export_selections[cur.revision.evidence_id]?.position_revision_id ===
        cur.revision.position_revision_id;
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
        method: cur.revision.positioning_method,
        geometryType: cur.revision.geometry_type ?? "point",
        footprintPolygon: cur.revision.plane_geometry ?? [],
        offPlane: cur.revision.off_plane_flag,
        offPlaneReason: cur.revision.off_plane_reason,
        isExported: exported,
      });
    }
    return list;
  }, [workspace.positions, workspace.evidence, workspace.export_selections, activePlane]);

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

  // Deduplicated pairwise measurements for active plane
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

  // Load source image into HTMLImageElement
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

  // Draw interactive source photo canvas (when manual adjustments are open or always in side panel)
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

    // Horizon line indicator when auto-map estimated a horizon
    if (activeAutoMeta && Number.isFinite(activeAutoMeta.horizon_v)) {
      const hy = Math.round(activeAutoMeta.horizon_v);
      ctx.save();
      ctx.strokeStyle = "rgba(146, 64, 14, 0.55)";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, hy);
      ctx.lineTo(w, hy);
      ctx.stroke();
      ctx.restore();
    }

    // Draw detection boxes if enabled
    if (showMasks) {
      const photoDets = workspace.detections.filter((d) => d.photo_id === activePhoto.photo_id);
      for (const det of photoDets) {
        if (det.disposition === "dismissed") continue;
        const [x1, y1, x2, y2] = det.bbox_xyxy;
        ctx.save();
        ctx.strokeStyle = det.disposition === "confirmed" ? "#1E3A5F" : "#92400E";
        ctx.lineWidth = 1.6;
        if (det.disposition !== "confirmed") ctx.setLineDash([4, 3]);
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        ctx.restore();
      }
    }

    // Draw calibration floor quad
    if (controlPoints.length === 4) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(controlPoints[0].u, controlPoints[0].v);
      for (let i = 1; i < 4; i++) ctx.lineTo(controlPoints[i].u, controlPoints[i].v);
      ctx.closePath();
      ctx.fillStyle = "rgba(30, 58, 95, 0.11)";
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

          ctx.font = "600 11px 'IBM Plex Mono', monospace";
          const lx = pt.u > w - 42 ? pt.u - 30 : pt.u + 10;
          const ly = pt.v < 24 ? pt.v + 16 : pt.v - 8;
          ctx.fillStyle = "rgba(23,26,33,0.86)";
          ctx.fillRect(lx - 3, ly - 11, 24, 14);
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(pt.label, lx, ly);
        });
      }
      ctx.restore();
    }

    // Existing checkpoints
    if (activeCalRev) {
      for (const cp of activeCalRev.checkpoints) {
        ctx.save();
        ctx.translate(cp.image_u, cp.image_v);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = "#2E5E4E";
        ctx.fillRect(-5, -5, 10, 10);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(-5, -5, 10, 10);
        ctx.restore();
      }
    }

    if (mode === "checkpoint" && cpUv && showManualPanel) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cpUv.u, cpUv.v, 6, 0, Math.PI * 2);
      ctx.fillStyle = "#2E5E4E";
      ctx.fill();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Draw positioned evidence anchors on this photo
    for (const pos of planePositions.filter((p) => p.photoId === activePhoto.photo_id)) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.u, pos.v, 6, 0, Math.PI * 2);
      ctx.fillStyle = pos.offPlane ? "#92400E" : pos.status === "confirmed" ? "#991B1B" : "#1E3A5F";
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

    // 2.5x magnifier loupe while dragging
    if (dragIdx !== null && img && showManualPanel) {
      const pt = controlPoints[dragIdx];
      const r = 46;
      const cx = pt.u < w / 2 ? w - r - 14 : r + 14;
      const cy = r + 14;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();
      const zoom = 2.5;
      const srcSize = (r * 2) / zoom;
      ctx.drawImage(
        img,
        pt.u - srcSize / 2,
        pt.v - srcSize / 2,
        srcSize,
        srcSize,
        cx - r,
        cy - r,
        r * 2,
        r * 2
      );
      ctx.strokeStyle = "#991B1B";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy);
      ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx, cy + r);
      ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = "#171A21";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [
    activePhoto,
    imgLoadedVersion,
    controlPoints,
    dragIdx,
    mode,
    cpUv,
    posUv,
    showMasks,
    showManualPanel,
    planePositions,
    activeCalRev,
    activeAutoMeta,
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
    } else if (mode === "checkpoint") {
      setCpUv(pt);
    } else if (mode === "position") {
      setPosUv(pt);
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = toPhotoCoords(e);
    setHoverPhotoUv(pt);
    if (dragIdx !== null && mode === "calibrate" && showManualPanel) {
      setControlPoints((prev) =>
        prev.map((cp, i) => (i === dragIdx ? { ...cp, u: pt.u, v: pt.v } : cp))
      );
    }
  };

  const handleCanvasMouseUp = () => {
    setDragIdx(null);
  };

  // PRIMARY WORKFLOW: One-click Automatic 2D Floorplan Generation
  const handleGenerateAutoMap = async () => {
    if (!activePhoto) {
      onError("Upload a scene photograph first before generating a 2D map.");
      return;
    }
    const wNum = autoKnownWidth.trim() ? Number(autoKnownWidth) : null;
    const lNum = autoKnownLength.trim() ? Number(autoKnownLength) : null;
    if ((wNum !== null && (!Number.isFinite(wNum) || wNum <= 0)) || (lNum !== null && (!Number.isFinite(lNum) || lNum <= 0))) {
      onError("Optional room dimensions must be positive numbers in meters.");
      return;
    }
    if ((wNum !== null && lNum === null) || (wNum === null && lNum !== null)) {
      onError("Enter both width and length in meters for metric scale, or leave both blank for an unscaled map.");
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
      const scaleDesc =
        res.calibration_state === "metric_calibrated"
          ? `Metric (${wNum?.toFixed(2)} m × ${lNum?.toFixed(2)} m)`
          : "Unscaled (relative proportions)";
      const mappedArr = res.mapped_exhibits as Array<{ placement_status?: string }>;
      const onPlaneCount = mappedArr.filter((m) => m.placement_status === "mapped").length;
      const offPlaneCount = mappedArr.filter((m) => m.placement_status !== "mapped").length;
      const offNote =
        offPlaneCount > 0 ? ` · ${offPlaneCount} elevated/off-plane exhibit(s) flagged` : "";
      const measNote =
        res.auto_measurements.length > 0
          ? ` · ${res.auto_measurements.length} pairwise distance(s) computed`
          : "";
      onNotify(
        `Generated 2D floorplan from ${activePhoto.ref} (${scaleDesc}) · ${onPlaneCount} floor-resting exhibit(s) projected${offNote}${measNote}.`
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
      onNotify("Manual reference plane registered.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDraftCalibration = async () => {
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
      await api.createCalibrationDraft(workspace.case.case_id, {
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
      });
      await onRefresh();
      onNotify("Draft homography computed.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCalRev || !cpUv) return;
    setBusy(true);
    try {
      await api.addCheckpoint(workspace.case.case_id, activeCalRev.revision.calibration_revision_id, {
        u: cpUv.u,
        v: cpUv.v,
        x: Number(cpX),
        y: Number(cpY),
        label: cpLabel.trim() || "CP",
      });
      setCpUv(null);
      await onRefresh();
      onNotify("Independent checkpoint recorded and RMSE updated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCalibration = async () => {
    if (!activeCalRev) return;
    setBusy(true);
    try {
      await api.confirmCalibration(
        workspace.case.case_id,
        activeCalRev.revision.calibration_revision_id,
        { allow_unverified: true }
      );
      await onRefresh();
      onNotify("Calibration confirmed.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSuggestAnchor = async () => {
    if (!activePhoto || !activeCalRev || !posEvidenceRef) {
      onError("Generate or confirm a calibration for this photograph first.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.suggestPosition(workspace.case.case_id, {
        evidence_id: posEvidenceRef,
        photo_id: activePhoto.photo_id,
        calibration_revision_id: activeCalRev.revision.calibration_revision_id,
        method: posMethod === "manual" ? "contact_point" : posMethod,
      });
      const sug = res.suggestion;
      setPosUv({ u: sug.u, v: sug.v });
      setMode("position");
      onNotify(`Suggested ${sug.method} anchor at (${sug.u.toFixed(1)}, ${sug.v.toFixed(1)}) px.`);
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
        positioning_method: posMethod,
        plane_membership_confirmed: posPlaneConfirmed,
      })) as { revision: { position_revision_id: string } };
      if (posPlaneConfirmed && draft?.revision?.position_revision_id) {
        await api.confirmPosition(workspace.case.case_id, draft.revision.position_revision_id, true);
      }
      setPosUv(null);
      await onRefresh();
      onNotify(`Evidence ${posEvidenceRef} projected onto floorplan.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleMarkOffPlane = async () => {
    if (!activePhoto || !activeCalRev || !posEvidenceRef || !offPlaneReason.trim()) {
      onError("Specify an off-plane justification (e.g., elevated on desk or wall).");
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
      onNotify(`${posEvidenceRef} recorded as off-plane (excluded from floor projection).`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleMeasure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!measurePosA || !measurePosB || measurePosA === measurePosB) {
      onError("Select two distinct confirmed on-plane evidence positions.");
      return;
    }
    setBusy(true);
    try {
      await api.measurePositions(workspace.case.case_id, {
        position_revision_id_a: measurePosA,
        position_revision_id_b: measurePosB,
        include_uncertainty: true,
        save: true,
        uncertainty_config: {
          sigma_control_px: Number(sigmaCtrl),
          sigma_position_px: Number(sigmaPos),
          n_samples: Number(mcSamples),
          seed: 42,
        },
      });
      await onRefresh();
      onNotify("Pairwise metric measurement and Monte Carlo 95% CI updated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSelectExport = async (evidenceId: string, posRevId: string) => {
    setBusy(true);
    try {
      await api.selectExportPosition(workspace.case.case_id, {
        evidence_id: evidenceId,
        position_revision_id: posRevId,
      });
      await onRefresh();
      onNotify(`Selected ${posRevId} as authoritative export position for ${evidenceId}.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Floorplan SVG coordinate mapping
  const planeW = activePlaneRev?.width_m ?? activePlaneRev?.aspect_ratio ?? 1.4;
  const planeL = activePlaneRev?.length_m ?? 1.0;
  const isMetric = activePlaneRev?.calibration_state === "metric_calibrated";
  const unitLabel = isMetric ? "m" : "rel";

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

  // Collision-free label placement for on-plane exhibits
  const placedExhibitLabels = useMemo(() => {
    const items: SvgLabelItem[] = planePositions
      .filter((p) => !p.offPlane)
      .map((p) => {
        const tag = p.evidenceRef.replace("evidence.", "");
        const title = `${tag} · ${p.label.slice(0, 18)}`;
        const subtitle = isMetric
          ? `(${p.x.toFixed(2)}, ${p.y.toFixed(2)} m)`
          : `${p.geometryType}`;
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
    <div className="space-y-6">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#525B6B]">
            03 · Automatic 2D Floorplan &amp; Spatial Reconstruction
          </p>
          <h2 className="font-serif text-[24px] font-semibold tracking-tight text-[#171A21] mt-1">
            2D Architectural Spatial Map
          </h2>
        </div>

        {workspace.planes.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Active spatial map"
              value={activePlane?.plane.plane_id ?? ""}
              onChange={(e) => setSelectedPlaneId(e.target.value)}
              className="px-2.5 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] rounded-[2px] text-[#171A21]"
            >
              {workspace.planes.map((p) => (
                <option key={p.plane.plane_id} value={p.plane.plane_id}>
                  {p.plane.name} (
                  {p.revisions[p.revisions.length - 1]?.calibration_state === "metric_calibrated"
                    ? "Metric"
                    : "Unscaled"}
                  )
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Honest Empty State if No Photos Uploaded */}
      {workspace.photos.length === 0 ? (
        <div className="bg-white border border-[#E2DFD7] p-8 text-center space-y-4">
          <Compass className="w-6 h-6 mx-auto text-[#525B6B]" />
          <h3 className="font-serif text-[18px] text-[#171A21]">
            Scene Photograph Required Before Generating a 2D Map
          </h3>
          <p className="text-[13px] text-[#525B6B] max-w-xl mx-auto leading-relaxed">
            Upload at least one unmodified scene photograph in Plates &amp; Evidence first. Once
            uploaded, you can generate an automatic 2D architectural floorplan in one click.
          </p>
          {onNavigate && (
            <div>
              <button
                type="button"
                onClick={() => onNavigate("plates", "upload-photo")}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
              >
                Upload Scene Photograph
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* STREAMLINED PRIMARY WORKFLOW BAR: Select Photo -> Optional Scale -> Click Generate 2D Map */}
          <div className="bg-white border border-[#1E3A5F]/40 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#1E3A5F] font-semibold">
                  One-Click Automatic Floorplan Generator
                </p>
                <p className="text-[12.5px] text-[#525B6B] mt-0.5">
                  Automatically identifies the floor surface, estimates perspective geometry, and
                  projects confirmed floor-resting exhibits onto a clean 2D map. Leave room
                  dimensions blank for an honest unscaled map, or enter known width &amp; length to
                  unlock metric distances.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                  Scene Photograph
                </label>
                <select
                  value={activePhoto?.photo_id ?? ""}
                  onChange={(e) => setSelectedPhotoId(e.target.value)}
                  className="w-full px-2.5 py-2 text-[12px] font-mono bg-white border border-[#D4D0C5] rounded-[2px] text-[#171A21]"
                >
                  {workspace.photos.map((p) => (
                    <option key={p.photo_id} value={p.photo_id}>
                      {p.ref} · {p.room} ({p.width}×{p.height})
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                  Room Width (m, opt.)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.2"
                  value={autoKnownWidth}
                  onChange={(e) => setAutoKnownWidth(e.target.value)}
                  placeholder="Unscaled"
                  className="w-full px-2.5 py-2 text-[12px] font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                  Room Length (m, opt.)
                </label>
                <input
                  type="number"
                  step="0.05"
                  min="0.2"
                  value={autoKnownLength}
                  onChange={(e) => setAutoKnownLength(e.target.value)}
                  placeholder="Unscaled"
                  className="w-full px-2.5 py-2 text-[12px] font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
                />
              </div>
              <div className="md:col-span-4 flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !activePhoto}
                  onClick={handleGenerateAutoMap}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-[12.5px] font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
                >
                  {generatingAutoMap ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  {generatingAutoMap ? "Generating 2D Map…" : "Generate 2D Map"}
                </button>
              </div>
            </div>
          </div>

          {/* PRIMARY OUTPUT: Clean 2D Architectural Floorplan + Source Reference & Limitations */}
          {activePlane ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              {/* MAIN 2D ARCHITECTURAL FLOORPLAN (8 cols) */}
              <div className="xl:col-span-8 bg-white border border-[#E2DFD7] flex flex-col">
                <div className="px-4 py-3 border-b border-[#E2DFD7] flex flex-wrap items-center justify-between gap-2 bg-[#F5F3EE]/60">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#171A21] font-semibold">
                      2D Floorplan · {activePlane.plane.name}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono uppercase border ${
                        isMetric
                          ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                          : "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                      }`}
                    >
                      {isMetric
                        ? `Metric · ${planeW.toFixed(2)}m × ${planeL.toFixed(2)}m`
                        : "Unscaled · Relative Proportions"}
                    </span>
                    {activeAutoMeta && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono uppercase border bg-white text-[#525B6B] border-[#E2DFD7]">
                        {activeAutoMeta.confidence_level.replace(/_/g, " ")}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-[11px] font-mono text-[#525B6B]">
                    {rectBgUrl && (
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={showRectifiedBg}
                          onChange={(e) => setShowRectifiedBg(e.target.checked)}
                        />
                        Photo Underlay
                      </label>
                    )}
                  </div>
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

                    {/* Optional orthorectified photographic surface under CAD plan */}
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

                    {/* Architectural outer boundary */}
                    <rect
                      x={mapX0}
                      y={mapY0}
                      width={mapW}
                      height={mapH}
                      fill={showRectifiedBg && rectBgUrl ? "none" : "#FAF9F6"}
                      stroke="#171A21"
                      strokeWidth="1.6"
                    />

                    {/* Observed floor polygon boundary (if distinct from full rect) */}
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

                    {/* Subtle architectural gridlines */}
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

                    {/* Architectural context features (furniture footprints, rugs, doorways) */}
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
                            fill={feat.role === "rug" ? "rgba(180,165,140,0.12)" : "rgba(100,116,139,0.12)"}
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

                    {/* Deduplicated pairwise metric distance lines (metric planes only) */}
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
                        const ci = m.measurement.uncertainty;
                        const halfWidth =
                          ci && ci.lower_p2_5 != null && ci.upper_p97_5 != null
                            ? (ci.upper_p97_5 - ci.lower_p2_5) / 2
                            : null;
                        const label =
                          halfWidth !== null && Number.isFinite(halfWidth)
                            ? `${m.measurement.distance_m.toFixed(2)}m ±${halfWidth.toFixed(2)}`
                            : `${m.measurement.distance_m.toFixed(2)}m`;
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
                              x={mx - 46}
                              y={my - 9}
                              width={92}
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

                    {/* Exhibit physical geometry primitives (point / line / polygon / footprint) */}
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
                              fill={p.status === "confirmed" ? "#991B1B" : "#1E3A5F"}
                              stroke="#FFFFFF"
                              strokeWidth="1.8"
                            />
                          </g>
                        );
                      })}

                    {/* Collision-free Exhibit Labels with crisp leader lines */}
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

                    {/* Proportional Scale Bar — STRICTLY OMITTED when unscaled */}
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
                          {planeW.toFixed(2)} m × {planeL.toFixed(2)} m · Ground-Contact Projection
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
                        UNSCALED MAP — Relative proportions only · Enter known room dimensions above for metric distances
                      </text>
                    )}
                  </svg>
                </div>

                {/* Compact Diagnostics Footer */}
                <div className="px-4 py-2.5 border-t border-[#E2DFD7] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#525B6B] tabular-nums">
                  <span>
                    Mapped On-Plane: <strong className="text-[#171A21]">{confirmedOnPlanePositions.length}</strong>
                    {" · "}
                    Off-Plane Flagged: <strong className="text-[#92400E]">{offPlanePositions.length}</strong>
                    {activeAutoMeta && (
                      <>
                        {" · "}Surface: <strong className="text-[#171A21]">{activeAutoMeta.surface_source}</strong>
                      </>
                    )}
                  </span>
                  {activeCalRev && (
                    <span>
                      Quality: <strong className="text-[#171A21]">{activeCalRev.revision.quality_state}</strong>
                    </span>
                  )}
                </div>
              </div>

              {/* RIGHT SIDEBAR: Source Plate Preview + Off-Plane Limitations (4 cols) */}
              <div className="xl:col-span-4 space-y-4">
                <div className="bg-white border border-[#E2DFD7] flex flex-col">
                  <div className="px-4 py-2.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between">
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#525B6B]">
                      Source Perspective ·{" "}
                      {activePhoto && <RefLink refId={activePhoto.ref} onInspect={onInspectRef} />}
                    </span>
                    <label className="inline-flex items-center gap-1 text-[10.5px] font-mono text-[#525B6B] cursor-pointer">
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
                  <div className="px-3.5 py-2 border-t border-[#E2DFD7] text-[10.5px] font-mono text-[#525B6B] flex justify-between">
                    <span>Blue quad: detected floor plane</span>
                    {hoverPhotoUv && (
                      <span className="tabular-nums">
                        ({hoverPhotoUv.u}, {hoverPhotoUv.v})
                      </span>
                    )}
                  </div>
                </div>

                {/* Explicit Off-Plane / Limitations Disclosure */}
                {offPlanePositions.length > 0 && (
                  <div className="bg-[#FCF8EE] border border-[#92400E]/35 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-[#92400E] font-mono text-[11px] uppercase font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Off-Plane Exhibits Excluded From Floor ({offPlanePositions.length})
                    </div>
                    <div className="space-y-1.5 text-[12px] text-[#5A2D0C]">
                      {offPlanePositions.map((p) => (
                        <div key={p.posRevId} className="border-t border-[#92400E]/15 pt-1.5 first:border-t-0 first:pt-0">
                          <div className="font-mono text-[11px] font-semibold">
                            <RefLink refId={p.evidenceRef} onInspect={onInspectRef} /> · {p.label}
                          </div>
                          <p className="text-[11.5px] leading-snug mt-0.5">
                            {p.offPlaneReason ?? "Elevated off the floor plane — excluded from planar floor distances."}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeAutoMeta && activeAutoMeta.limitations.length > 0 && (
                  <div className="bg-white border border-[#E2DFD7] p-4 space-y-1.5">
                    <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#525B6B] font-semibold">
                      Map Geometry &amp; Limitations
                    </div>
                    <ul className="space-y-1 text-[11.5px] text-[#374151] leading-snug">
                      {activeAutoMeta.limitations.map((lim, i) => (
                        <li key={i}>• {lim}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white border border-[#E2DFD7] p-8 text-center space-y-2">
              <p className="font-serif text-[17px] text-[#171A21]">
                Ready to generate your 2D floorplan
              </p>
              <p className="text-[13px] text-[#525B6B] max-w-xl mx-auto">
                Click <strong>Generate 2D Map</strong> above to automatically detect the floor
                surface and map confirmed exhibits from {activePhoto?.ref}.
              </p>
            </div>
          )}

          {/* Structured Coordinate & Deduplicated Pairwise Distance Registers */}
          {activePlane && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-[#E2DFD7]">
                <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60">
                  <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
                    Mapped Evidence Coordinates ({planePositions.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E2DFD7] font-mono text-[10px] uppercase text-[#525B6B] bg-[#FAF9F6]">
                        <th className="py-2.5 px-4">Exhibit</th>
                        <th className="py-2.5 px-3">Coords ({unitLabel})</th>
                        <th className="py-2.5 px-3">Geometry</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-4 text-right">Export</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE9E2] text-[12px]">
                      {planePositions.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 px-4 text-center text-[#525B6B]">
                            No confirmed exhibits mapped on this plane yet. Promote exhibits in
                            Plates &amp; Evidence, then click Generate 2D Map.
                          </td>
                        </tr>
                      ) : (
                        planePositions.map((p) => (
                          <tr key={p.posRevId} className="hover:bg-[#FAF9F6]">
                            <td className="py-2.5 px-4">
                              <RefLink refId={p.evidenceRef} onInspect={onInspectRef} />
                              <div className="text-[11px] text-[#525B6B]">{p.label}</div>
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-[#171A21]">
                              {p.offPlane ? (
                                <span className="text-[#92400E]">Off-Plane</span>
                              ) : (
                                `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-[#525B6B] uppercase">
                              {p.geometryType}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-1.5 py-0.5 font-mono text-[10px] uppercase border rounded-[2px] ${
                                  p.offPlane
                                    ? "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                                    : p.status === "confirmed"
                                    ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                                    : "bg-[#FAF9F6] text-[#525B6B] border-[#E2DFD7]"
                                }`}
                              >
                                {p.offPlane ? "off-plane" : p.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              {p.status === "confirmed" && !p.offPlane && (
                                <button
                                  type="button"
                                  disabled={busy || p.isExported}
                                  onClick={() => handleSelectExport(p.evidenceRef, p.posRevId)}
                                  className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-[2px] border cursor-pointer ${
                                    p.isExported
                                      ? "bg-[#1E3A5F] text-white border-[#1E3A5F]"
                                      : "bg-white text-[#525B6B] border-[#E2DFD7] hover:border-[#1E3A5F]"
                                  }`}
                                >
                                  {p.isExported ? "Primary" : "Set Primary"}
                                </button>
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
                <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between">
                  <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
                    Pairwise Metric Distances ({planeMeasurements.length})
                  </h3>
                  <span className="font-mono text-[10px] text-[#525B6B]">
                    Deduplicated · 95% Monte Carlo CI
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#E2DFD7] font-mono text-[10px] uppercase text-[#525B6B] bg-[#FAF9F6]">
                        <th className="py-2.5 px-4">Pair</th>
                        <th className="py-2.5 px-3">Distance</th>
                        <th className="py-2.5 px-3">95% CI</th>
                        <th className="py-2.5 px-4">Reliability</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE9E2] text-[12px]">
                      {!isMetric ? (
                        <tr>
                          <td colSpan={4} className="py-6 px-4 text-center text-[#92400E] bg-[#FCF8EE]/60">
                            Map is currently unscaled. Enter known room width &amp; length above and
                            click Generate 2D Map to unlock metric distances.
                          </td>
                        </tr>
                      ) : planeMeasurements.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="py-6 px-4 text-center text-[#525B6B]">
                            Confirm at least two floor-resting exhibits to compute metric distances.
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
                            <tr key={m.measurement.measurement_id} className="hover:bg-[#FAF9F6]">
                              <td className="py-2.5 px-4">
                                <RefLink
                                  refId={m.measurement.measurement_id}
                                  onInspect={onInspectRef}
                                />
                                <div className="font-mono text-[10.5px] text-[#525B6B]">
                                  {pa ? pa.evidenceRef.replace("evidence.", "") : m.measurement.position_revision_id_a}{" "}
                                  ↔{" "}
                                  {pb ? pb.evidenceRef.replace("evidence.", "") : m.measurement.position_revision_id_b}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 font-mono font-semibold tabular-nums text-[#171A21]">
                                {m.measurement.distance_m.toFixed(3)} m
                                <div className="text-[10px] font-normal text-[#525B6B]">
                                  {m.measurement.axis_direction_label}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-[#171A21]">
                                {u && u.lower_p2_5 != null && u.upper_p97_5 != null
                                  ? `[${u.lower_p2_5.toFixed(3)}, ${u.upper_p97_5.toFixed(3)}] m`
                                  : "n/a"}
                              </td>
                              <td className="py-2.5 px-4">
                                <span className="px-1.5 py-0.5 font-mono text-[10px] uppercase bg-[#EFF6F3] text-[#2E5E4E] border border-[#2E5E4E]/30 rounded-[2px]">
                                  {u?.reliability_state ?? "nominal"}
                                </span>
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

          {/* COLLAPSIBLE OPTIONAL MANUAL ADJUSTMENTS ACCORDION */}
          <div className="bg-white border border-[#E2DFD7]">
            <button
              type="button"
              onClick={() => setShowManualPanel((s) => !s)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left bg-[#FAF9F6] hover:bg-[#F5F3EE] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                {showManualPanel ? (
                  <ChevronDown className="w-4 h-4 text-[#1E3A5F]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[#525B6B]" />
                )}
                <Sliders className="w-4 h-4 text-[#1E3A5F]" />
                <div>
                  <span className="font-mono text-[11.5px] uppercase tracking-[0.08em] font-semibold text-[#171A21]">
                    Optional Scale &amp; Manual Calibration Adjustments
                  </span>
                  <span className="ml-2.5 text-[11.5px] text-[#525B6B]">
                    Manual 4-corner fine-tuning, custom planes, checkpoints, exhibit repositioning &amp; custom distance checks
                  </span>
                </div>
              </div>
              <span className="font-mono text-[10.5px] text-[#1E3A5F]">
                {showManualPanel ? "Hide" : "Expand"}
              </span>
            </button>

            {showManualPanel && (
              <div className="p-5 border-t border-[#E2DFD7] space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-[#525B6B] mr-1">
                      Source Photo Interaction Mode:
                    </span>
                    {(
                      [
                        ["calibrate", "1. Drag Corners"],
                        ["checkpoint", "2. Checkpoint"],
                        ["position", "3. Place Exhibit"],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMode(m)}
                        className={`px-2.5 py-1 text-[11px] font-mono rounded-[2px] border cursor-pointer transition-colors ${
                          mode === m
                            ? "bg-[#1E3A5F] text-white border-[#1E3A5F]"
                            : "bg-white text-[#525B6B] border-[#E2DFD7] hover:text-[#171A21]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCreatePlane((s) => !s)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-[11.5px] font-medium bg-white border border-[#E2DFD7] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Define Custom Plane
                  </button>
                </div>

                {showCreatePlane && (
                  <form
                    onSubmit={handleCreatePlane}
                    className="bg-[#FAF9F6] border border-[#E2DFD7] p-4 space-y-3"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                      <div className="md:col-span-2">
                        <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                          Plane Name
                        </label>
                        <input
                          value={newPlaneName}
                          onChange={(e) => setNewPlaneName(e.target.value)}
                          placeholder="e.g. Harbor Room Floor"
                          required
                          className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-[#E2DFD7] rounded-[2px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                          Surface
                        </label>
                        <select
                          value={newPlaneSurface}
                          onChange={(e) => setNewPlaneSurface(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-[#E2DFD7] rounded-[2px]"
                        >
                          <option value="floor">Floor</option>
                          <option value="tabletop">Tabletop / Desk</option>
                          <option value="wall">Wall</option>
                          <option value="courtyard">Exterior Ground</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-mono uppercase text-[#525B6B] mb-1">
                          Scale Mode
                        </label>
                        <select
                          value={newPlaneMode}
                          onChange={(e) =>
                            setNewPlaneMode(
                              e.target.value as "metric_calibrated" | "rectified_unscaled"
                            )
                          }
                          className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-[#E2DFD7] rounded-[2px]"
                        >
                          <option value="metric_calibrated">Metric (m)</option>
                          <option value="rectified_unscaled">Unscaled</option>
                        </select>
                      </div>
                      {newPlaneMode === "metric_calibrated" ? (
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="number"
                            step="0.01"
                            min="0.1"
                            value={newPlaneW}
                            onChange={(e) => setNewPlaneW(e.target.value)}
                            placeholder="W (m)"
                            className="w-full px-2 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                          />
                          <input
                            type="number"
                            step="0.01"
                            min="0.1"
                            value={newPlaneL}
                            onChange={(e) => setNewPlaneL(e.target.value)}
                            placeholder="L (m)"
                            className="w-full px-2 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                          />
                        </div>
                      ) : (
                        <input
                          type="number"
                          step="0.05"
                          min="0.2"
                          value={newPlaneAspect}
                          onChange={(e) => setNewPlaneAspect(e.target.value)}
                          placeholder="Aspect"
                          className="w-full px-2 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                        />
                      )}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCreatePlane(false)}
                        className="px-3 py-1 text-[11.5px] border border-[#E2DFD7] bg-white rounded-[2px] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="px-3 py-1 text-[11.5px] font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                      >
                        Create Plane
                      </button>
                    </div>
                  </form>
                )}

                {activePlane && (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                    {/* Panel 1: Manual Corners & Checkpoints */}
                    <div className="border border-[#E2DFD7] p-4 space-y-3">
                      <div className="flex items-center gap-2 border-b border-[#ECE9E2] pb-2">
                        <Layers className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        <h4 className="text-[11px] font-mono uppercase tracking-[0.08em] font-semibold">
                          Corner Fine-Tuning &amp; Checkpoints
                        </h4>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[10.5px] font-mono tabular-nums">
                        {controlPoints.map((cp) => (
                          <div
                            key={cp.label}
                            className="px-2 py-1 bg-[#FAF9F6] border border-[#E2DFD7] flex justify-between"
                          >
                            <span className="font-semibold text-[#1E3A5F]">{cp.label}</span>
                            <span>
                              {cp.u}, {cp.v}
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleDraftCalibration}
                          className="px-2.5 py-1.5 text-[11.5px] font-medium bg-[#1E3A5F] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
                        >
                          Recompute Homography
                        </button>
                        {activeCalRev && activeCalRev.revision.confirmation_status !== "confirmed" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleConfirmCalibration}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium bg-[#2E5E4E] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Confirm
                          </button>
                        )}
                      </div>

                      {activeCalRev && (
                        <form onSubmit={handleAddCheckpoint} className="pt-2 border-t border-[#ECE9E2] space-y-2">
                          <div className="flex justify-between text-[10.5px] font-mono text-[#525B6B]">
                            <span>Checkpoints ({activeCalRev.checkpoints.length})</span>
                            <button
                              type="button"
                              onClick={() => setMode("checkpoint")}
                              className="text-[#1E3A5F] underline cursor-pointer"
                            >
                              Pick on photo
                            </button>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            <input
                              value={cpLabel}
                              onChange={(e) => setCpLabel(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                            <input
                              type="number"
                              step="0.01"
                              value={cpX}
                              onChange={(e) => setCpX(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                            <input
                              type="number"
                              step="0.01"
                              value={cpY}
                              onChange={(e) => setCpY(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={busy || !cpUv}
                            className="w-full py-1 text-[10.5px] font-mono uppercase bg-[#FAF9F6] border border-[#E2DFD7] disabled:opacity-45 cursor-pointer"
                          >
                            {cpUv ? `Record at (${cpUv.u}, ${cpUv.v})` : "Click photo in Checkpoint mode"}
                          </button>
                        </form>
                      )}
                    </div>

                    {/* Panel 2: Manual Exhibit Repositioning / Off-Plane Override */}
                    <div className="border border-[#E2DFD7] p-4 space-y-3">
                      <div className="flex items-center gap-2 border-b border-[#ECE9E2] pb-2">
                        <Crosshair className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        <h4 className="text-[11px] font-mono uppercase tracking-[0.08em] font-semibold">
                          Reposition Exhibit / Off-Plane
                        </h4>
                      </div>
                      {workspace.evidence.length === 0 ? (
                        <p className="text-[12px] text-[#525B6B]">
                          Promote exhibits in Plates &amp; Evidence first.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          <select
                            value={posEvidenceRef}
                            onChange={(e) => setPosEvidenceRef(e.target.value)}
                            className="w-full px-2 py-1.5 text-[11.5px] font-mono bg-white border border-[#E2DFD7]"
                          >
                            {workspace.evidence.map((e) => (
                              <option key={e.ref} value={e.ref}>
                                {e.ref} · {e.label}
                              </option>
                            ))}
                          </select>
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={posMethod}
                              onChange={(e) =>
                                setPosMethod(
                                  e.target.value as "contact_point" | "mask_centroid" | "manual"
                                )
                              }
                              className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7]"
                            >
                              <option value="contact_point">Contact Point</option>
                              <option value="mask_centroid">Mask Centroid</option>
                              <option value="manual">Manual Click</option>
                            </select>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={handleSuggestAnchor}
                              className="px-2 py-1 text-[11px] font-mono bg-[#FAF9F6] border border-[#E2DFD7] hover:border-[#1E3A5F] cursor-pointer"
                            >
                              Suggest Anchor
                            </button>
                          </div>
                          <label className="flex items-start gap-2 text-[11.5px] text-[#171A21] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={posPlaneConfirmed}
                              onChange={(e) => setPosPlaneConfirmed(e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>Confirm object rests directly on floor plane</span>
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busy || !activeCalRev || !posUv}
                              onClick={handleCreateAndConfirmPosition}
                              className="px-2.5 py-1 text-[11.5px] font-medium bg-[#1E3A5F] text-white disabled:opacity-45 cursor-pointer"
                            >
                              {posUv ? `Place (${posUv.u}, ${posUv.v})` : "Pick / Suggest"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowOffPlane((s) => !s)}
                              className="px-2.5 py-1 text-[11px] font-mono border border-[#92400E]/40 text-[#92400E] bg-[#FCF8EE] cursor-pointer"
                            >
                              Mark Off-Plane
                            </button>
                          </div>
                          {showOffPlane && (
                            <div className="p-2.5 bg-[#FCF8EE] border border-[#92400E]/30 space-y-2">
                              <input
                                value={offPlaneReason}
                                onChange={(e) => setOffPlaneReason(e.target.value)}
                                placeholder="Reason (e.g. elevated on desk)"
                                className="w-full px-2 py-1 text-[11.5px] bg-white border border-[#E2DFD7]"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={handleMarkOffPlane}
                                className="px-2.5 py-1 text-[10.5px] font-mono bg-[#92400E] text-white cursor-pointer"
                              >
                                Confirm Off-Plane
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Panel 3: Manual Pairwise Distance */}
                    <div className="border border-[#E2DFD7] p-4 space-y-3">
                      <div className="flex items-center gap-2 border-b border-[#ECE9E2] pb-2">
                        <Ruler className="w-3.5 h-3.5 text-[#1E3A5F]" />
                        <h4 className="text-[11px] font-mono uppercase tracking-[0.08em] font-semibold">
                          Custom Pairwise Measurement
                        </h4>
                      </div>
                      {!isMetric ? (
                        <p className="text-[12px] text-[#92400E]">
                          Requires metric room dimensions (width &amp; length in meters).
                        </p>
                      ) : confirmedOnPlanePositions.length < 2 ? (
                        <p className="text-[12px] text-[#525B6B]">
                          Needs at least 2 confirmed on-plane exhibits.
                        </p>
                      ) : (
                        <form onSubmit={handleMeasure} className="space-y-2.5">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={measurePosA}
                              onChange={(e) => setMeasurePosA(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7]"
                            >
                              {confirmedOnPlanePositions.map((p) => (
                                <option key={p.posRevId} value={p.posRevId}>
                                  {p.evidenceRef.replace("evidence.", "")}
                                </option>
                              ))}
                            </select>
                            <select
                              value={measurePosB}
                              onChange={(e) => setMeasurePosB(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7]"
                            >
                              {confirmedOnPlanePositions.map((p) => (
                                <option key={p.posRevId} value={p.posRevId}>
                                  {p.evidenceRef.replace("evidence.", "")}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            <input
                              type="number"
                              step="0.5"
                              value={sigmaCtrl}
                              onChange={(e) => setSigmaCtrl(e.target.value)}
                              title="Control point sigma (px)"
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                            <input
                              type="number"
                              step="0.5"
                              value={sigmaPos}
                              onChange={(e) => setSigmaPos(e.target.value)}
                              title="Position sigma (px)"
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                            <input
                              type="number"
                              step="100"
                              min="100"
                              max="5000"
                              value={mcSamples}
                              onChange={(e) => setMcSamples(e.target.value)}
                              title="Monte Carlo samples"
                              className="px-2 py-1 text-[11px] font-mono border border-[#E2DFD7]"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full py-1.5 text-[11.5px] font-medium bg-[#1E3A5F] text-white disabled:opacity-50 cursor-pointer"
                          >
                            Compute Pairwise Distance
                          </button>
                        </form>
                      )}
                    </div>
                  </div>
                )}

                {/* Multi-Photo Spatial Reconciliation */}
                {multiphoto &&
                  (multiphoto.calibrated_photos.length > 1 ||
                    Object.values(multiphoto.evidence_observations).some((obs) => obs.length > 1)) && (
                    <div className="border border-[#E2DFD7]">
                      <div className="px-4 py-2.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-[11px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
                          Multi-Photo Reconciliation ({multiphoto.calibrated_photos.length} Viewpoints)
                        </h4>
                        <span className="font-mono text-[10px] text-[#525B6B]">
                          Never auto-averaged · Explicit primary selection required
                        </span>
                      </div>
                      <div className="divide-y divide-[#ECE9E2]">
                        {Object.entries(multiphoto.evidence_observations).map(([evId, obs]) => {
                          const res = multiphoto.export_resolutions[evId];
                          const evLabel =
                            workspace.evidence.find((e) => e.ref === evId)?.label ?? evId;
                          return (
                            <div
                              key={evId}
                              className="p-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <RefLink refId={evId} onInspect={onInspectRef} />
                                <span className="font-medium text-[#171A21]">{evLabel}</span>
                                <span className="font-mono text-[#525B6B]">
                                  ({obs.length} viewpoint(s))
                                </span>
                              </div>
                              <span className="font-mono text-[10px] uppercase text-[#525B6B]">
                                {res?.status ?? "single"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
              </div>
            )}
          </div>

          {/* Explicit Phase S10 Physical Validation Disclosure */}
          <div className="bg-[#FCF8EE] border border-[#92400E]/30 p-4 flex items-start gap-3">
            <ShieldAlert className="w-4 h-4 text-[#92400E] shrink-0 mt-0.5" />
            <div className="text-[12px] text-[#5A2D0C] leading-relaxed">
              <strong className="font-semibold text-[#92400E]">
                Spatial Validation Boundary (Phase S10 Pending):
              </strong>{" "}
              Planar homography and correlated Monte Carlo uncertainty propagation are verified on
              synthetic calibrated scenes only. Physical mock-scene validation against tape-measured
              ground truth remains <strong>PENDING</strong>; lens distortion, unmodelled camera
              intrinsics, and non-planar elevation parallax are not compensated.
            </div>
          </div>
        </>
      )}
    </div>
  );
};
