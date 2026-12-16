import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Crosshair,
  Edit3,
  Eye,
  Plus,
  ScanSearch,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { api } from "../api.ts";
import type {
  CaseWorkspacePayload,
  Sam3RunSummaryDTO,
  WorkspaceActionCue,
  WorkspaceTab,
} from "../types.ts";
import { RefLink } from "./RefLink.tsx";

interface PlatesEvidenceViewProps {
  workspace: CaseWorkspacePayload;
  actionCue?: WorkspaceActionCue;
  onConsumeActionCue?: () => void;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (refId: string) => void;
  onError: (msg: string) => void;
  onNotify?: (msg: string) => void;
}

export const PlatesEvidenceView: React.FC<PlatesEvidenceViewProps> = ({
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
  const [overlayMode, setOverlayMode] = useState<"confirmed" | "all">("confirmed");
  const [dismissTarget, setDismissTarget] = useState<string | null>(null);
  const [dismissReason, setDismissReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Roboflow SAM 3 controls
  const [showSam3Panel, setShowSam3Panel] = useState(false);
  const [sam3Contextual, setSam3Contextual] = useState(false);
  const [sam3CustomPrompts, setSam3CustomPrompts] = useState("");
  const [sam3Threshold, setSam3Threshold] = useState("0.25");
  const [sam3Summary, setSam3Summary] = useState<Sam3RunSummaryDTO | null>(null);

  // Manual visual box drawing state
  const [drawMode, setDrawMode] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftBox, setDraftBox] = useState<[number, number, number, number] | null>(null);
  const [boxLabel, setBoxLabel] = useState("");
  const [boxAutoConfirm, setBoxAutoConfirm] = useState(true);
  const annotatedImgRef = useRef<HTMLImageElement | null>(null);

  // Manual evidence form
  const [showManualForm, setShowManualForm] = useState(false);
  const [manLabel, setManLabel] = useState("");
  const [manDesc, setManDesc] = useState("");
  const [manPhotoRef, setManPhotoRef] = useState("");

  // Edit evidence inline state
  const [editingEvRef, setEditingEvRef] = useState<string | null>(null);
  const [editEvLabel, setEditEvLabel] = useState("");
  const [editEvDesc, setEditEvDesc] = useState("");
  const [editEvPhotos, setEditEvPhotos] = useState<string[]>([]);

  // Photo upload form — zero hardcoded room names
  const [showUpload, setShowUpload] = useState(workspace.photos.length === 0);
  const [upRoom, setUpRoom] = useState("");
  const [upStandpoint, setUpStandpoint] = useState("");

  const roboflowConfigured = Boolean(workspace.integrations?.roboflow_configured);

  // Sync selected photo & zero-state upload visibility when case or photos change
  useEffect(() => {
    setSelectedPhotoId((prev) =>
      workspace.photos.some((p) => p.photo_id === prev)
        ? prev
        : workspace.photos[0]?.photo_id ?? ""
    );
    if (workspace.photos.length === 0) {
      setShowUpload(true);
    }
  }, [workspace.case.case_id, workspace.photos]);

  // Honor contextual action cues from Overview / Progression Rail
  useEffect(() => {
    if (!actionCue) return;
    if (actionCue === "upload-photo") {
      setShowUpload(true);
      setShowSam3Panel(false);
      onConsumeActionCue?.();
    } else if (actionCue === "run-sam3") {
      setShowSam3Panel(true);
      setShowUpload(false);
      onConsumeActionCue?.();
    } else if (actionCue === "draw-region") {
      setDrawMode(true);
      setOverlayMode("all");
      onConsumeActionCue?.();
    }
  }, [actionCue, onConsumeActionCue]);

  const activePhoto =
    workspace.photos.find((p) => p.photo_id === selectedPhotoId) ?? workspace.photos[0] ?? null;

  const photoDetections = activePhoto
    ? workspace.detections.filter((d) => d.photo_id === activePhoto.photo_id)
    : [];

  const unreviewedOnPlate = photoDetections.filter((d) => d.disposition === "unreviewed").length;
  const unpromotedConfirmedOnPlate = photoDetections.filter(
    (d) => d.disposition === "confirmed" && !d.evidence_ref
  ).length;

  const handleConfirmDetection = async (detRef: string) => {
    setBusy(true);
    try {
      await api.reviewDetection(workspace.case.case_id, detRef, { disposition: "confirmed" });
      await onRefresh();
      onNotify?.(`${detRef} confirmed by investigator. Promote it to add it to the Evidence Catalog.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to confirm detection.");
    } finally {
      setBusy(false);
    }
  };

  const handleDismissDetection = async (detRef: string) => {
    if (!dismissReason.trim()) {
      onError("A mandatory non-empty forensic rationale is required to dismiss a candidate detection.");
      return;
    }
    setBusy(true);
    try {
      await api.reviewDetection(workspace.case.case_id, detRef, {
        disposition: "dismissed",
        reason: dismissReason.trim(),
      });
      setDismissTarget(null);
      setDismissReason("");
      await onRefresh();
      onNotify?.(`${detRef} dismissed with logged rationale.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to dismiss detection.");
    } finally {
      setBusy(false);
    }
  };

  const handlePromoteDetection = async (detRef: string, label: string) => {
    setBusy(true);
    try {
      await api.promoteDetection(workspace.case.case_id, detRef, { label });
      await onRefresh();
      onNotify?.(`Promoted ${detRef} (${label}) to the Confirmed Evidence Catalog.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to promote detection.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateManualEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manLabel.trim()) return;
    setBusy(true);
    try {
      await api.createManualEvidence(workspace.case.case_id, {
        label: manLabel.trim(),
        description: manDesc.trim(),
        photo_ref: manPhotoRef || null,
      });
      setManLabel("");
      setManDesc("");
      setShowManualForm(false);
      await onRefresh();
      onNotify?.("Manual evidence record added to catalog.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to create manual evidence.");
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setBusy(true);
      try {
        const res = await api.uploadPhoto(workspace.case.case_id, {
          filename: file.name,
          room: upRoom.trim() || "scene",
          standpoint: upStandpoint.trim() || `Uploaded capture (${file.name})`,
          data_base64: String(reader.result || ""),
        });
        setShowUpload(false);
        setUpRoom("");
        setUpStandpoint("");
        await onRefresh();
        const uploadedId = (res as { photo?: { photo_id?: string } }).photo?.photo_id;
        if (uploadedId) setSelectedPhotoId(uploadedId);
        onNotify?.(`Photograph ${uploadedId ?? file.name} ingested and SHA-256 checksummed.`);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Photo upload failed.");
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRunSam3 = async () => {
    if (!activePhoto) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const customList = sam3CustomPrompts
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.runSam3Detection(workspace.case.case_id, activePhoto.photo_id, {
        include_contextual: sam3Contextual,
        custom_prompts: customList,
        confidence_threshold: Number(sam3Threshold) || 0.25,
      });
      setSam3Summary(res.run_summary);
      setOverlayMode("all");
      await onRefresh();
      setStatusMsg(
        `Roboflow SAM 3 staged ${res.run_summary.retained_count} unreviewed candidate(s) (${res.run_summary.suppressed_count} suppressed across ${res.run_summary.batch_count} batch(es), ${res.run_summary.latency_ms} ms).`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Roboflow SAM 3 detection failed.");
    } finally {
      setBusy(false);
    }
  };

  const getImageLayoutMetrics = () => {
    const img = annotatedImgRef.current;
    if (!img || !activePhoto) return null;
    const rect = img.getBoundingClientRect();
    const cw = activePhoto.canonical_width || activePhoto.width;
    const ch = activePhoto.canonical_height || activePhoto.height;
    const scale = Math.min(rect.width / cw, rect.height / ch);
    const renderedW = cw * scale;
    const renderedH = ch * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;
    return { rect, cw, ch, scale, offsetX, offsetY };
  };

  const getImagePixelCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const m = getImageLayoutMetrics();
    if (!m) return null;
    const px = (e.clientX - m.rect.left - m.offsetX) / m.scale;
    const py = (e.clientY - m.rect.top - m.offsetY) / m.scale;
    return {
      x: Math.max(0, Math.min(m.cw, Math.round(px))),
      y: Math.max(0, Math.min(m.ch, Math.round(py))),
    };
  };

  const handleBoxMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drawMode) return;
    const pt = getImagePixelCoords(e);
    if (!pt) return;
    setDragStart(pt);
    setDraftBox([pt.x, pt.y, pt.x, pt.y]);
  };

  const handleBoxMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drawMode || !dragStart) return;
    const pt = getImagePixelCoords(e);
    if (!pt) return;
    setDraftBox([
      Math.min(dragStart.x, pt.x),
      Math.min(dragStart.y, pt.y),
      Math.max(dragStart.x, pt.x),
      Math.max(dragStart.y, pt.y),
    ]);
  };

  const handleBoxMouseUp = () => {
    if (!drawMode) return;
    setDragStart(null);
  };

  const handleSaveManualBox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePhoto || !draftBox || !boxLabel.trim()) return;
    if (draftBox[2] - draftBox[0] < 6 || draftBox[3] - draftBox[1] < 6) {
      onError("Drawn region is too small (minimum 6×6 px). Drag a larger box over the item.");
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      await api.createManualDetection(workspace.case.case_id, activePhoto.photo_id, {
        label: boxLabel.trim(),
        bbox_xyxy: draftBox,
        auto_confirm: boxAutoConfirm,
      });
      setDraftBox(null);
      setBoxLabel("");
      setDrawMode(false);
      await onRefresh();
      setStatusMsg(
        `Manual visual region recorded on ${activePhoto.ref} (${boxAutoConfirm ? "confirmed — ready to promote to evidence" : "unreviewed"}).`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save manual visual region.");
    } finally {
      setBusy(false);
    }
  };

  const startEditEvidence = (ev: CaseWorkspacePayload["evidence"][number]) => {
    setEditingEvRef(ev.ref);
    setEditEvLabel(ev.label);
    setEditEvDesc(ev.description);
    setEditEvPhotos([...ev.photo_refs]);
  };

  const toggleEditEvPhoto = (photoRef: string) => {
    setEditEvPhotos((prev) =>
      prev.includes(photoRef) ? prev.filter((p) => p !== photoRef) : [...prev, photoRef]
    );
  };

  const handleSaveEditEvidence = async (evRef: string) => {
    if (!editEvLabel.trim()) return;
    setBusy(true);
    try {
      await api.updateEvidence(workspace.case.case_id, evRef, {
        label: editEvLabel.trim(),
        description: editEvDesc.trim(),
        photo_refs: editEvPhotos,
      });
      setEditingEvRef(null);
      await onRefresh();
      setStatusMsg(`Updated evidence record ${evRef} and linked photographs.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update evidence record.");
    } finally {
      setBusy(false);
    }
  };

  // Compute live visual overlay box in rendered CSS coordinates while drawing
  const liveBoxStyle = (() => {
    if (!drawMode || !draftBox) return null;
    const m = getImageLayoutMetrics();
    if (!m) return null;
    const left = m.offsetX + draftBox[0] * m.scale;
    const top = m.offsetY + draftBox[1] * m.scale;
    const width = Math.max(2, (draftBox[2] - draftBox[0]) * m.scale);
    const height = Math.max(2, (draftBox[3] - draftBox[1]) * m.scale);
    return { left, top, width, height };
  })();

  const renderUploadPanel = (isZeroState: boolean) => (
    <div
      className={`p-5 border space-y-3 ${
        isZeroState
          ? "bg-[#FAF9F6] border-[#1E3A5F]"
          : "bg-[#FAF9F6] border-[#E2DFD7]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
            {isZeroState
              ? "Step 1 · Ingest Your First Scene Photograph (PNG / JPEG · SHA-256 Protected)"
              : "Ingest Immutable Original Photograph (PNG / JPEG · SHA-256 Protected)"}
          </p>
          <p className="text-xs text-[#525B6B] mt-0.5">
            Original pixels are archived untouched; annotations, crops, and detections stay strictly on derivative layers.
          </p>
        </div>
        {!isZeroState && (
          <button
            type="button"
            onClick={() => setShowUpload(false)}
            className="text-xs text-[#5B616E] cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label
            htmlFor="plate-room-input"
            className="block font-mono text-[10.5px] uppercase text-[#525B6B] mb-1"
          >
            Room / Area
          </label>
          <input
            id="plate-room-input"
            type="text"
            placeholder="e.g., Entry hallway, Storage Unit 12"
            value={upRoom}
            onChange={(e) => setUpRoom(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
          />
        </div>
        <div>
          <label
            htmlFor="plate-standpoint-input"
            className="block font-mono text-[10.5px] uppercase text-[#525B6B] mb-1"
          >
            Camera Standpoint / Direction
          </label>
          <input
            id="plate-standpoint-input"
            type="text"
            placeholder="e.g., Threshold looking north across floor"
            value={upStandpoint}
            onChange={(e) => setUpStandpoint(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
          />
        </div>
        <div className="flex items-end">
          <label className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {busy ? "Ingesting Photograph…" : "Choose PNG / JPEG File"}
            <input
              type="file"
              accept="image/png,image/jpeg"
              disabled={busy}
              onChange={handleFileUpload}
              className="sr-only"
            />
          </label>
        </div>
      </div>
    </div>
  );

  return (
    <div className="max-w-[1220px] mx-auto px-4 py-2 space-y-8">
      {/* Section 02 — Side-by-Side Scene Documentation Plates */}
      <section className="bg-white border border-[#E2DFD7] p-8 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#171A21]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Section 02 · Visual Intelligence &amp; Immutability
            </p>
            <h1 className="font-serif text-2xl font-semibold text-[#171A21] mt-1">
              Scene Documentation Plates &amp; Candidate Review
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activePhoto && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setShowSam3Panel((v) => !v);
                    setShowUpload(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F]/5 cursor-pointer"
                >
                  <ScanSearch className="w-3.5 h-3.5" />
                  Roboflow SAM 3
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawMode((v) => !v);
                    setDraftBox(null);
                    setOverlayMode("all");
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border cursor-pointer ${
                    drawMode
                      ? "bg-[#991B1B] text-white border-[#991B1B]"
                      : "bg-white text-[#171A21] border-[#D4D0C5] hover:border-[#1E3A5F]"
                  }`}
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  {drawMode ? "Exit Draw Region" : "Draw Visual Region"}
                </button>
              </>
            )}
            {workspace.photos.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowUpload((v) => !v);
                  setShowSam3Panel(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Ingest Scene Photo
              </button>
            )}
          </div>
        </div>

        {statusMsg && (
          <div className="px-4 py-2.5 bg-[#EFF6F3] border border-[#2E5E4E]/30 text-xs font-mono text-[#2E5E4E] flex items-center justify-between gap-2">
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-[11px] underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Roboflow SAM 3 Concept Segmentation Panel */}
        {showSam3Panel && activePhoto && (
          <div className="p-5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                  Module 2 · Roboflow Serverless SAM 3 Concept Segmentation ({activePhoto.ref})
                </p>
                <p className="text-[11.5px] text-[#5B616E] mt-0.5">
                  3-Layer Forensic Vocabulary (18 core default concepts + 12 contextual + custom prompts).
                  All detections begin strictly as <span className="font-mono text-[#92400E]">unreviewed</span> candidates.
                </p>
              </div>
              <span className="font-mono text-[10px] uppercase px-2 py-0.5 bg-white border border-[#D4D0C5] text-[#5B616E]">
                {roboflowConfigured ? "Roboflow API Ready" : "ROBOFLOW_API_KEY not set on server"}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
              <label className="md:col-span-4 inline-flex items-center gap-2 text-xs text-[#171A21] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sam3Contextual}
                  onChange={(e) => setSam3Contextual(e.target.checked)}
                />
                <span>Include Layer 2 Contextual (+12 concepts)</span>
              </label>
              <input
                type="text"
                placeholder="Layer 3 custom prompts (comma-separated, e.g. crowbar, keycard)"
                value={sam3CustomPrompts}
                onChange={(e) => setSam3CustomPrompts(e.target.value)}
                className="md:col-span-5 px-3 py-1.5 text-xs bg-white border border-[#D4D0C5]"
              />
              <div className="md:col-span-3 flex items-center gap-2">
                <label className="text-[11px] font-mono text-[#5B616E] shrink-0">Min Conf</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.05"
                  max="0.95"
                  value={sam3Threshold}
                  onChange={(e) => setSam3Threshold(e.target.value)}
                  className="w-20 px-2 py-1.5 text-xs font-mono bg-white border border-[#D4D0C5]"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {sam3Summary ? (
                <span className="font-mono text-[11px] text-[#2E5E4E]">
                  Last Run: {sam3Summary.prompts_sent} concepts ({sam3Summary.batch_count} batches) ·
                  raw {sam3Summary.raw_count} → retained {sam3Summary.retained_count} (suppressed{" "}
                  {sam3Summary.suppressed_count}) · {sam3Summary.latency_ms} ms
                </span>
              ) : (
                <span className="text-[11px] text-[#5B616E]">
                  8-step post-processing enforces “Suspected bloodstain” safeguard &amp; IoU ≥ 0.50 same-class NMS.
                </span>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSam3Panel(false)}
                  className="px-2.5 py-1.5 text-xs text-[#5B616E] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={busy || !roboflowConfigured}
                  onClick={handleRunSam3}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer"
                >
                  <ScanSearch className="w-3.5 h-3.5" />
                  {busy ? "Segmenting…" : "Run Roboflow SAM 3"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Upload Original Photo Form (open directly on zero photos) */}
        {(showUpload || workspace.photos.length === 0) &&
          renderUploadPanel(workspace.photos.length === 0)}

        {workspace.photos.length > 0 && (
          <>
            {/* Contextual Guidance Banner inside Plates */}
            {activePhoto && photoDetections.length === 0 && !showSam3Panel && !drawMode && (
              <div className="px-4 py-3 bg-[#FAF9F6] border border-[#E2DFD7] flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#374151]">
                  <strong className="text-[#171A21]">Next on {activePhoto.ref}:</strong> Initiate automated
                  object detection with Roboflow SAM 3 or draw a manual visual region directly on the right-hand plate.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSam3Panel(true)}
                    className="px-2.5 py-1 text-xs font-medium bg-[#1E3A5F] text-white cursor-pointer"
                  >
                    Open SAM 3 Detection
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawMode(true);
                      setOverlayMode("all");
                    }}
                    className="px-2.5 py-1 text-xs font-medium bg-white border border-[#D4D0C5] text-[#171A21] cursor-pointer"
                  >
                    Draw Region
                  </button>
                </div>
              </div>
            )}

            {/* Plate Switcher + Overlay Layer Control */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2">
                {workspace.photos.map((p, idx) => (
                  <button
                    key={p.photo_id}
                    type="button"
                    onClick={() => setSelectedPhotoId(p.photo_id)}
                    className={`px-3 py-1.5 text-xs font-mono border transition-colors cursor-pointer ${
                      activePhoto?.photo_id === p.photo_id
                        ? "bg-[#1E3A5F] text-white border-[#1E3A5F]"
                        : "bg-white text-[#374151] border-[#D4D0C5] hover:border-[#1E3A5F]"
                    }`}
                  >
                    Plate {String(idx + 1).padStart(2, "0")} · {p.photo_id} ({p.room})
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-[#5B616E]">Right Plate Overlay:</span>
                <button
                  type="button"
                  onClick={() => setOverlayMode("confirmed")}
                  className={`px-2.5 py-1 border text-xs cursor-pointer ${
                    overlayMode === "confirmed"
                      ? "bg-[#171A21] text-white border-[#171A21]"
                      : "bg-white text-[#5B616E] border-[#D4D0C5]"
                  }`}
                >
                  Confirmed Only
                </button>
                <button
                  type="button"
                  onClick={() => setOverlayMode("all")}
                  className={`px-2.5 py-1 border text-xs cursor-pointer ${
                    overlayMode === "all"
                      ? "bg-[#171A21] text-white border-[#171A21]"
                      : "bg-white text-[#5B616E] border-[#D4D0C5]"
                  }`}
                >
                  All Candidates
                </button>
              </div>
            </div>

            {/* Side-by-Side Unmodified Original vs Annotated Reproduction */}
            {activePhoto && (
              <>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider">
                      <span className="text-[#171A21]">Original Record · Unmodified</span>
                      <span className="font-mono text-[#166534] inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {activePhoto.integrity_ok ? "SHA-256 Verified" : "Tamper Alert"}
                      </span>
                    </div>
                    <div className="bg-[#F2F0EB] border border-[#E2DFD7]">
                      <img
                        src={activePhoto.image_url}
                        alt={`Unmodified original ${activePhoto.ref}`}
                        className="w-full h-[300px] object-contain"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider">
                      <span className="text-[#1E3A5F]">
                        {drawMode
                          ? "Draw Manual Region · Click & Drag on Plate"
                          : `Annotated Reproduction · ${
                              overlayMode === "confirmed" ? "Confirmed Overlay Only" : "All Machine Candidates"
                            }`}
                      </span>
                      <span className="font-mono text-[#5B616E] inline-flex items-center gap-1">
                        <Eye className="w-3.5 h-3.5" />
                        Separate Derivative Layer
                      </span>
                    </div>
                    <div
                      data-testid="annotated-plate-surface"
                      onMouseDown={handleBoxMouseDown}
                      onMouseMove={handleBoxMouseMove}
                      onMouseUp={handleBoxMouseUp}
                      onMouseLeave={handleBoxMouseUp}
                      className={`relative bg-[#F2F0EB] border select-none ${
                        drawMode ? "border-[#991B1B] cursor-crosshair" : "border-[#E2DFD7]"
                      }`}
                    >
                      <img
                        ref={annotatedImgRef}
                        src={`${
                          overlayMode === "confirmed"
                            ? activePhoto.annotated_confirmed_url
                            : activePhoto.annotated_all_url
                        }&v=${workspace.case.source_fingerprint_sha256.slice(0, 8)}`}
                        alt={`Annotated overlay ${activePhoto.ref}`}
                        draggable={false}
                        className="w-full h-[300px] object-contain pointer-events-none"
                      />
                      {/* Live visual dashed rectangle overlay while drawing */}
                      {liveBoxStyle && (
                        <div
                          className="absolute pointer-events-none border-2 border-dashed border-[#991B1B] bg-[#991B1B]/12"
                          style={{
                            left: `${liveBoxStyle.left}px`,
                            top: `${liveBoxStyle.top}px`,
                            width: `${liveBoxStyle.width}px`,
                            height: `${liveBoxStyle.height}px`,
                          }}
                        />
                      )}
                      {drawMode && draftBox && (
                        <div className="absolute bottom-2 left-2 right-2 bg-[#171A21]/90 text-white px-2.5 py-1 font-mono text-[10.5px] flex items-center justify-between pointer-events-none">
                          <span>
                            Selected BBox: [{draftBox[0]}, {draftBox[1]}, {draftBox[2]}, {draftBox[3]}] px
                          </span>
                          <span>
                            {draftBox[2] - draftBox[0]}×{draftBox[3] - draftBox[1]} px
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Manual Drawn Box Save Bar */}
                {drawMode && (
                  <form
                    onSubmit={handleSaveManualBox}
                    className="p-4 bg-[#FDF2F2] border border-[#991B1B]/30 flex flex-wrap items-center gap-3"
                  >
                    <span className="font-mono text-[11px] font-semibold text-[#991B1B]">
                      {draftBox
                        ? `Region [${draftBox.join(", ")}] px`
                        : "Drag a rectangle on the right-hand plate to mark an item"}
                    </span>
                    <input
                      type="text"
                      required
                      placeholder="Region label (e.g. Pried Door Latch, Steel Crowbar)"
                      value={boxLabel}
                      onChange={(e) => setBoxLabel(e.target.value)}
                      className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                    />
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#171A21] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={boxAutoConfirm}
                        onChange={(e) => setBoxAutoConfirm(e.target.checked)}
                      />
                      <span>Confirm immediately</span>
                    </label>
                    <button
                      type="submit"
                      disabled={busy || !draftBox}
                      className="px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white disabled:opacity-50 cursor-pointer"
                    >
                      Save Region
                    </button>
                  </form>
                )}

                {/* Camera Standpoint & Cryptographic Metadata Strip */}
                <div className="bg-[#FAF9F6] border border-[#E2DFD7] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[#374151]">
                    <strong className="text-[#171A21]">Standpoint:</strong> {activePhoto.standpoint}
                  </span>
                  <span className="font-mono text-[11px] text-[#5B616E]">
                    {activePhoto.canonical_width}×{activePhoto.canonical_height} px (raw{" "}
                    {activePhoto.width}×{activePhoto.height}) · EXIF {activePhoto.exif_orientation} ·
                    SHA-256 {activePhoto.sha256.slice(0, 20)}…
                  </span>
                </div>

                {/* Candidate Detection Review Table for Active Plate */}
                <div className="space-y-3 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                      Detection Candidates on {activePhoto.ref} ({photoDetections.length})
                    </h2>
                    <span className="text-[11px] text-[#5B616E]">
                      {unreviewedOnPlate > 0
                        ? `${unreviewedOnPlate} unreviewed — confirm or dismiss before promotion`
                        : unpromotedConfirmedOnPlate > 0
                        ? `${unpromotedConfirmedOnPlate} confirmed — click Promote to Evidence to catalog`
                        : "Detection candidate ≠ confirmed evidence · Human disposition required"}
                    </span>
                  </div>

                  {photoDetections.length === 0 ? (
                    <p className="text-xs text-[#5B616E] py-3">
                      No visual detection candidates recorded on this plate yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7]">
                      {photoDetections.map((det) => (
                        <div key={det.ref} className="py-3.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <RefLink refId={det.ref} onInspect={onInspectRef} />
                                <span className="font-semibold text-[#171A21]">{det.label}</span>
                                <span className="text-[#D4D0C5]">·</span>
                                <span className="font-mono text-[#5B616E]">
                                  conf {(det.confidence * 100).toFixed(0)}%
                                </span>
                                <span className="text-[#D4D0C5]">·</span>
                                <span
                                  className={`font-mono text-[11px] font-semibold uppercase ${
                                    det.disposition === "confirmed"
                                      ? "text-[#1E3A5F]"
                                      : det.disposition === "unreviewed"
                                      ? "text-[#92400E]"
                                      : "text-[#5B616E]"
                                  }`}
                                >
                                  {det.disposition === "confirmed"
                                    ? "■ Confirmed"
                                    : det.disposition === "unreviewed"
                                    ? "○ Unreviewed"
                                    : "× Dismissed"}
                                </span>
                                {det.evidence_ref && (
                                  <>
                                    <span className="text-[#D4D0C5]">·</span>
                                    <span className="text-[#5B616E]">Promoted to</span>
                                    <RefLink refId={det.evidence_ref} onInspect={onInspectRef} />
                                  </>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-[#5B616E]">
                                Model: {det.source_model} · BBox [{det.bbox_xyxy.join(", ")}]
                                {det.dismissal_reason ? ` · Dismissal reason: "${det.dismissal_reason}"` : ""}
                              </p>
                            </div>

                            <div className="flex items-center gap-2">
                              {det.disposition !== "confirmed" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleConfirmDetection(det.ref)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  Confirm
                                </button>
                              )}
                              {det.disposition === "confirmed" && !det.evidence_ref && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handlePromoteDetection(det.ref, det.label)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#2E5E4E] text-white hover:bg-[#234A3D] cursor-pointer"
                                >
                                  Promote to Evidence
                                </button>
                              )}
                              {det.disposition !== "dismissed" && !det.evidence_ref && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    setDismissTarget(det.ref);
                                    setDismissReason("");
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border border-[#D4D0C5] text-[#5B616E] hover:border-[#991B1B] hover:text-[#991B1B] cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  Dismiss
                                </button>
                              )}
                            </div>
                          </div>

                          {dismissTarget === det.ref && (
                            <div className="flex flex-wrap items-center gap-2 pt-2 bg-[#FDF2F2] border border-[#E6B8B8] p-3">
                              <input
                                type="text"
                                placeholder="Mandatory dismissal reason (e.g. architectural shadow, responder equipment)..."
                                value={dismissReason}
                                onChange={(e) => setDismissReason(e.target.value)}
                                className="flex-1 min-w-[240px] px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDismissDetection(det.ref)}
                                className="px-3 py-1.5 text-xs font-medium bg-[#991B1B] text-white hover:bg-[#7F1D1D] cursor-pointer"
                              >
                                Record Dismissal
                              </button>
                              <button
                                type="button"
                                onClick={() => setDismissTarget(null)}
                                className="px-2 py-1.5 text-xs text-[#5B616E] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </section>

      {/* Section 04 — Confirmed Evidence Profiles */}
      <section className="bg-white border border-[#E2DFD7] p-8 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#171A21]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Section 04 · Authoritative Evidence Catalog
            </p>
            <h2 className="font-serif text-2xl font-semibold text-[#171A21] mt-1">
              Confirmed Evidence Profiles ({workspace.evidence.length})
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {workspace.evidence.length > 0 && workspace.photos.length > 0 && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate("spatial", workspace.planes.length === 0 ? "new-plane" : null)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F]/5 cursor-pointer"
              >
                Map Exhibits Spatially
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#D4D0C5] text-[#171A21] hover:border-[#1E3A5F] hover:text-[#1E3A5F] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Manual Evidence
            </button>
          </div>
        </div>

        {showManualForm && (
          <form onSubmit={handleCreateManualEvidence} className="p-5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
              Create First-Class Manual Evidence Record (No Detector Required)
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Evidence label (e.g. Footwear Impression, Swabbed Residue)"
                value={manLabel}
                onChange={(e) => setManLabel(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              />
              <select
                value={manPhotoRef}
                onChange={(e) => setManPhotoRef(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              >
                <option value="">No linked photograph (field observation only)</option>
                {workspace.photos.map((p) => (
                  <option key={p.ref} value={p.ref}>
                    Link to {p.ref} ({p.room})
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={2}
              placeholder="Factual physical description and collection notes (avoid unverified chemical claims)..."
              value={manDesc}
              onChange={(e) => setManDesc(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="px-3 py-1.5 text-xs text-[#5B616E] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
              >
                Save Evidence Record
              </button>
            </div>
          </form>
        )}

        {workspace.evidence.length === 0 ? (
          <p className="text-sm text-[#5B616E]">
            No confirmed evidence records yet. Confirm and promote a detection candidate above, or log a manual physical exhibit directly.
          </p>
        ) : (
          <div className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7]">
            {workspace.evidence.map((ev) => {
              const posRev = workspace.positions
                .flatMap((p) => p.revisions)
                .find(
                  (r) =>
                    r.revision.evidence_id === ev.ref &&
                    r.revision.confirmation_status === "confirmed" &&
                    r.status.is_current
                )?.revision;

              return (
                <article key={ev.ref} className="py-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
                  <div className="md:col-span-3">
                    {ev.crop_url ? (
                      <div className="bg-[#F2F0EB] border border-[#E2DFD7] p-1">
                        <img
                          src={ev.crop_url}
                          alt={`Cropped exhibit ${ev.label}`}
                          className="w-full h-32 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="h-32 bg-[#FAF9F6] border border-[#E2DFD7] flex items-center justify-center text-center px-3">
                        <span className="font-mono text-[11px] text-[#5B616E]">
                          Manual Catalog Entry<br />(No Detector Crop)
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="md:col-span-9 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="font-serif text-lg font-semibold text-[#171A21]">
                        <RefLink refId={ev.ref} onInspect={onInspectRef} className="mr-2 text-xs" />
                        {ev.label}
                      </h3>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[11px] font-semibold text-[#1E3A5F]">
                          ■ {ev.creation_source === "manual" ? "Manual Record · Investigator" : "Confirmed by Investigator"}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            editingEvRef === ev.ref ? setEditingEvRef(null) : startEditEvidence(ev)
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-[#5B616E] hover:text-[#1E3A5F] cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          {editingEvRef === ev.ref ? "Close" : "Edit"}
                        </button>
                      </div>
                    </div>

                    {editingEvRef === ev.ref ? (
                      <div className="p-3.5 bg-[#FAF9F6] border border-[#D4D0C5] space-y-2.5">
                        <input
                          type="text"
                          value={editEvLabel}
                          onChange={(e) => setEditEvLabel(e.target.value)}
                          placeholder="Evidence label"
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                        />
                        <textarea
                          rows={2}
                          value={editEvDesc}
                          onChange={(e) => setEditEvDesc(e.target.value)}
                          placeholder="Factual description..."
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                        />
                        {workspace.photos.length > 0 && (
                          <div className="space-y-1">
                            <span className="font-mono text-[10px] uppercase text-[#5B616E]">
                              Linked Scene Photographs (Multi-Photo Evidence):
                            </span>
                            <div className="flex flex-wrap gap-3 text-xs">
                              {workspace.photos.map((ph) => (
                                <label key={ph.ref} className="inline-flex items-center gap-1.5 font-mono cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={editEvPhotos.includes(ph.ref)}
                                    onChange={() => toggleEditEvPhoto(ph.ref)}
                                  />
                                  <span>{ph.ref} ({ph.room})</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingEvRef(null)}
                            className="px-2.5 py-1 text-xs text-[#5B616E] cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSaveEditEvidence(ev.ref)}
                            className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white cursor-pointer"
                          >
                            Save Changes
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#5B616E]">
                          <span>Source:</span>
                          {ev.source_det_ref ? (
                            <RefLink refId={ev.source_det_ref} onInspect={onInspectRef} />
                          ) : (
                            <span>Manual entry</span>
                          )}
                          <span className="text-[#D4D0C5]">·</span>
                          <span>Photos:</span>
                          {ev.photo_refs.length > 0 ? (
                            ev.photo_refs.map((pr) => <RefLink key={pr} refId={pr} onInspect={onInspectRef} />)
                          ) : (
                            <span>None linked</span>
                          )}
                          <span className="text-[#D4D0C5]">·</span>
                          <span>Spatial Coordinate:</span>
                          {posRev ? (
                            posRev.off_plane_flag ? (
                              <span className="text-[#92400E]">Off-plane ({posRev.off_plane_reason})</span>
                            ) : (
                              <span className="text-[#171A21] font-semibold">
                                ({posRev.plane_x.toFixed(2)}, {posRev.plane_y.toFixed(2)} {posRev.unit === "meters" ? "m" : "rel"})
                              </span>
                            )
                          ) : (
                            <span>Not yet projected</span>
                          )}
                        </div>
                        {ev.description && (
                          <p className="text-xs text-[#374151] leading-relaxed">{ev.description}</p>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
