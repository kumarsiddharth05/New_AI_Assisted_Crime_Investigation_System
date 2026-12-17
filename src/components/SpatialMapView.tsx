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
  Compass,
  Loader2,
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
  const [selectedPhotoId, setSelectedPhotoId] = useState<string>(
    workspace.photos[0]?.photo_id ?? ""
  );
  const [showRectifiedBg, setShowRectifiedBg] = useState(false);
  const [showMasks, setShowMasks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [generatingAutoMap, setGeneratingAutoMap] = useState(false);

  // Mandatory room dimensions (meters) for 2D plane scaling and distances
  const [autoKnownWidth, setAutoKnownWidth] = useState("");
  const [autoKnownLength, setAutoKnownLength] = useState("");

  // Canvas & image
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoImgRef = useRef<HTMLImageElement | null>(null);
  const [imgLoadedVersion, setImgLoadedVersion] = useState(0);

  useEffect(() => {
    setSelectedPhotoId((prev) =>
      workspace.photos.some((p) => p.photo_id === prev)
        ? prev
        : workspace.photos[0]?.photo_id ?? ""
    );
  }, [workspace.case.case_id, workspace.photos]);

  useEffect(() => {
    if (actionCue === "new-plane") {
      onConsumeActionCue?.();
    }
  }, [actionCue, onConsumeActionCue]);

  const activePhoto = useMemo(
    () =>
      workspace.photos.find((p) => p.photo_id === selectedPhotoId) ??
      workspace.photos[0] ??
      null,
    [workspace.photos, selectedPhotoId]
  );

  // Associate floorplan strictly with the currently selected Scene Photo
  const getPlaneSourcePhotoId = (planeId: string): string | null => {
    const metaPhoto = workspace.auto_spatial_metadata?.[planeId]?.photo_id;
    if (metaPhoto) return metaPhoto;
    const cal = workspace.calibrations.find((c) => c.calibration.plane_id === planeId);
    return cal?.calibration.photo_id ?? null;
  };

  const activePlane = useMemo(() => {
    if (!activePhoto) return null;
    const metaMatch = workspace.planes.find(
      (p) => workspace.auto_spatial_metadata?.[p.plane.plane_id]?.photo_id === activePhoto.photo_id
    );
    if (metaMatch) return metaMatch;
    return (
      workspace.planes.find((p) =>
        workspace.calibrations.some(
          (c) =>
            c.calibration.plane_id === p.plane.plane_id &&
            c.calibration.photo_id === activePhoto.photo_id
        )
      ) ?? null
    );
  }, [workspace.planes, workspace.auto_spatial_metadata, workspace.calibrations, activePhoto]);

  const activePlaneRev = useMemo(
    () =>
      activePlane?.revisions.find(
        (r) => r.plane_revision_id === activePlane.plane.current_revision_id
      ) ??
      activePlane?.revisions[activePlane.revisions.length - 1] ??
      null,
    [activePlane]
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

  // Sync dimension inputs when switching Scene Photo or floorplan
  useEffect(() => {
    if (activePlaneRev?.calibration_state === "metric_calibrated") {
      setAutoKnownWidth(activePlaneRev.width_m ? String(activePlaneRev.width_m) : "");
      setAutoKnownLength(activePlaneRev.length_m ? String(activePlaneRev.length_m) : "");
    } else {
      setAutoKnownWidth("");
      setAutoKnownLength("");
    }
  }, [activePhoto?.photo_id, activePlaneRev?.plane_revision_id]);

  const controlPoints = useMemo(() => {
    if (activeCalRev && activeCalRev.control_points.length === 4) {
      return activeCalRev.control_points.map((cp) => ({
        label: cp.label,
        u: cp.image_u,
        v: cp.image_v,
      }));
    }
    return [];
  }, [activeCalRev?.revision.calibration_revision_id]);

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

  const offPlanePositions = useMemo(
    () => planePositions.filter((p) => p.offPlane),
    [planePositions]
  );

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
      const photoDets = workspace.detections.filter(
        (d) => d.photo_id === activePhoto.photo_id && d.disposition === "confirmed"
      );
      const boxStroke = Math.max(2.5, Math.round(Math.max(w, h) / 300));
      for (const det of photoDets) {
        const [x1, y1, x2, y2] = det.bbox_xyxy;
        ctx.save();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = boxStroke + 2;
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        ctx.strokeStyle = "#0EA5E9";
        ctx.lineWidth = boxStroke;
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
  }, [activePhoto, imgLoadedVersion, controlPoints, showMasks, planePositions, workspace.detections]);

  const handleGenerateFloorPlan = async () => {
    if (!activePhoto) {
      onError("Upload a scene photo first.");
      return;
    }
    const wNum = autoKnownWidth.trim() ? Number(autoKnownWidth) : NaN;
    const lNum = autoKnownLength.trim() ? Number(autoKnownLength) : NaN;
    if (!Number.isFinite(wNum) || wNum <= 0 || !Number.isFinite(lNum) || lNum <= 0) {
      onError("Enter both room width and length in meters (positive numbers) before generating the floor plan.");
      return;
    }

    setBusy(true);
    setGeneratingAutoMap(true);
    try {
      const res = await api.generateAutoSpatialMap(workspace.case.case_id, {
        photo_id: activePhoto.photo_id,
        known_width_m: wNum,
        known_length_m: lNum,
        require_dimensions: true,
      });
      await onRefresh();
      const mappedArr = res.mapped_exhibits as Array<{ placement_status?: string }>;
      const onPlaneCount = mappedArr.filter((m) => m.placement_status === "mapped").length;
      const offPlaneCount = mappedArr.filter((m) => m.placement_status !== "mapped").length;
      const distCount = Array.isArray(res.auto_measurements) ? res.auto_measurements.length : 0;
      const offText = offPlaneCount > 0 ? ` · ${offPlaneCount} elevated item(s) listed separately` : "";
      onNotify(
        `Floor Plan ready (${wNum.toFixed(2)} m × ${lNum.toFixed(2)} m) · ${onPlaneCount} exhibit(s) mapped · ${distCount} distance(s) estimated${offText}.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setGeneratingAutoMap(false);
    }
  };

  // Floor Plan SVG layout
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

  const placedDistancePills = useMemo(() => {
    if (!isMetric) return [];
    const pillW = 56;
    const pillH = 16;
    const placed: Array<{
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      px: number;
      py: number;
      label: string;
    }> = [];
    const dots = planePositions
      .filter((p) => !p.offPlane)
      .map((p) => ({ x: toSvgX(p.x), y: toSvgY(p.y) }));

    for (const m of planeMeasurements) {
      const pa = planePositions.find((p) => p.posRevId === m.measurement.position_revision_id_a);
      const pb = planePositions.find((p) => p.posRevId === m.measurement.position_revision_id_b);
      if (!pa || !pb) continue;
      const x1 = toSvgX(pa.x);
      const y1 = toSvgY(pa.y);
      const x2 = toSvgX(pb.x);
      const y2 = toSvgY(pb.y);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;

      const tCands = [0.5, 0.36, 0.64, 0.25, 0.75];
      const nOffsets = [0, 14, -14, 26, -26, 36, -36];
      let bestX = (x1 + x2) / 2 - pillW / 2;
      let bestY = (y1 + y2) / 2 - pillH / 2;
      let bestScore = Infinity;

      for (const t of tCands) {
        for (const off of nOffsets) {
          const cx = Math.max(8, Math.min(svgW - pillW - 8, x1 + dx * t + nx * off - pillW / 2));
          const cy = Math.max(8, Math.min(svgH - pillH - 36, y1 + dy * t + ny * off - pillH / 2));
          let score = Math.abs(t - 0.5) * 18 + Math.abs(off) * 0.45;
          for (const prev of placed) {
            if (
              cx - 3 < prev.px + pillW + 3 &&
              cx + pillW + 3 > prev.px - 3 &&
              cy - 3 < prev.py + pillH + 3 &&
              cy + pillH + 3 > prev.py - 3
            ) {
              score += 140;
            }
          }
          for (const d of dots) {
            if (d.x >= cx - 12 && d.x <= cx + pillW + 12 && d.y >= cy - 12 && d.y <= cy + pillH + 12) {
              score += 150;
            }
          }
          if (score < bestScore) {
            bestScore = score;
            bestX = cx;
            bestY = cy;
            if (score < 1) break;
          }
        }
        if (bestScore < 1) break;
      }

      placed.push({
        id: m.measurement.measurement_id,
        x1,
        y1,
        x2,
        y2,
        px: bestX,
        py: bestY,
        label: `${m.measurement.distance_m.toFixed(2)} m`,
      });
    }
    return placed;
  }, [isMetric, planeMeasurements, planePositions, planeW, planeL]);

  const placedExhibitLabels = useMemo(() => {
    const items: SvgLabelItem[] = planePositions
      .filter((p) => !p.offPlane)
      .map((p) => {
        const tag = p.evidenceRef.replace("evidence.", "");
        const trimmedLabel = p.label.length > 26 ? `${p.label.slice(0, 24)}…` : p.label;
        const title = `${tag} · ${trimmedLabel}`;
        const subtitle = isMetric ? `(${p.x.toFixed(2)}, ${p.y.toFixed(2)} m)` : "On floor";
        const width = Math.max(88, Math.max(title.length * 6.1, subtitle.length * 5.6) + 14);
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
            Floor Plan
          </h1>
          <p className="text-xs text-[#525B6B] mt-0.5">
            Select a scene photo, enter room dimensions, and map confirmed evidence onto a 2D floor plan with estimated distances.
          </p>
        </div>

        {workspace.planes.length > 1 && (
          <select
            aria-label="Select floor plan"
            value={activePlane?.plane.plane_id ?? ""}
            onChange={(e) => {
              const targetPhoto = getPlaneSourcePhotoId(e.target.value);
              if (targetPhoto) setSelectedPhotoId(targetPhoto);
            }}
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
            Once you add a scene photo and confirm evidence, you can generate a 2D floor plan here.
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
                Width (m) <span className="text-[#991B1B]">*</span>
              </label>
              <input
                type="number"
                step="0.05"
                min="0.2"
                required
                value={autoKnownWidth}
                onChange={(e) => setAutoKnownWidth(e.target.value)}
                placeholder="e.g., 5.0"
                className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs text-[#525B6B] mb-1">
                Length (m) <span className="text-[#991B1B]">*</span>
              </label>
              <input
                type="number"
                step="0.05"
                min="0.2"
                required
                value={autoKnownLength}
                onChange={(e) => setAutoKnownLength(e.target.value)}
                placeholder="e.g., 4.0"
                className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
              />
            </div>
            <div className="md:col-span-4">
              <button
                type="button"
                disabled={busy || !activePhoto}
                onClick={handleGenerateFloorPlan}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
              >
                {generatingAutoMap ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {generatingAutoMap
                  ? "Generating Floor Plan…"
                  : activePlane
                  ? "Update Floor Plan"
                  : "Generate Floor Plan"}
              </button>
            </div>
          </div>

          {/* 2D Floor Plan + Source Photo Sidebar */}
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

                    {/* Clean room floor canvas without warped background polygons */}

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

                    {/* Confirmed Evidence Only — No Background Architectural Clutter */}

                    {/* Estimated pairwise distances */}
                    {placedDistancePills.map((dp) => (
                      <g key={dp.id}>
                        <line
                          x1={dp.x1}
                          y1={dp.y1}
                          x2={dp.x2}
                          y2={dp.y2}
                          stroke="#1E3A5F"
                          strokeWidth="1.4"
                          strokeDasharray="4 3"
                        />
                        <rect
                          x={dp.px}
                          y={dp.py}
                          width={56}
                          height={16}
                          fill="#FFFFFF"
                          stroke="#1E3A5F"
                          strokeWidth="0.8"
                        />
                        <text
                          x={dp.px + 28}
                          y={dp.py + 11}
                          textAnchor="middle"
                          fontSize="8.5"
                          fontWeight="600"
                          fontFamily="'IBM Plex Mono', monospace"
                          fill="#1E3A5F"
                        >
                          {dp.label}
                        </text>
                      </g>
                    ))}

                    {/* Floor exhibits (confirmed evidence markers only) */}
                    {planePositions
                      .filter((p) => !p.offPlane)
                      .map((p) => {
                        const sx = toSvgX(p.x);
                        const sy = toSvgY(p.y);
                        return (
                          <g
                            key={`geom-${p.posRevId}`}
                            onClick={() => onInspectRef(p.evidenceRef)}
                            className="cursor-pointer"
                          >
                            <circle
                              cx={sx}
                              cy={sy}
                              r={5.8}
                              fill="#991B1B"
                              stroke="#FFFFFF"
                              strokeWidth="1.9"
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
                      className="w-full h-auto max-h-[280px] object-contain border border-[#D7D2C7] bg-white"
                    />
                  </div>
                  <div className="px-3.5 py-2 border-t border-[#E2DFD7] text-[11px] text-[#525B6B]">
                    Blue outline shows the detected floor area and confirmed items.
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
              <p className="font-serif text-lg text-[#171A21]">Ready to generate floor plan</p>
              <p className="text-xs text-[#525B6B] max-w-md mx-auto">
                Enter room width and length above, then click <strong>Generate Floor Plan</strong> to map
                confirmed exhibits from <strong>{activePhoto?.photo_id ?? "the selected photo"}</strong> and
                estimate distances.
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
                            Add exhibits in Photos &amp; Evidence, then click Update Floor Plan.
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
        </>
      )}
    </div>
  );
};
