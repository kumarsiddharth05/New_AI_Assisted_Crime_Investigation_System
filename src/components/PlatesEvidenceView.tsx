import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Crosshair,
  Edit3,
  Loader2,
  Plus,
  ScanSearch,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../api.ts";
import type {
  CaseWorkspacePayload,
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

const QUICK_DISMISS_REASONS = [
  "Not relevant",
  "Background object",
  "False detection",
];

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
  const [confirmRemovePhotoId, setConfirmRemovePhotoId] = useState<string | null>(null);
  const [confirmRemoveEvRef, setConfirmRemoveEvRef] = useState<string | null>(null);
  const [dismissTarget, setDismissTarget] = useState<string | null>(null);
  const [dismissReason, setDismissReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);

  // Optional custom item search
  const [showCustomSearch, setShowCustomSearch] = useState(false);
  const [customPrompts, setCustomPrompts] = useState("");

  // Manual visual box drawing state
  const [drawMode, setDrawMode] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [draftBox, setDraftBox] = useState<[number, number, number, number] | null>(null);
  const [boxLabel, setBoxLabel] = useState("");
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

  // Photo upload panel
  const [showUpload, setShowUpload] = useState(workspace.photos.length === 0);
  const [upRoom, setUpRoom] = useState("");
  const [upStandpoint, setUpStandpoint] = useState("");

  const roboflowConfigured = Boolean(workspace.integrations?.roboflow_configured);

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

  useEffect(() => {
    if (!actionCue) return;
    if (actionCue === "upload-photo") {
      setShowUpload(true);
      onConsumeActionCue?.();
    } else if (actionCue === "run-sam3") {
      setShowCustomSearch(false);
      setShowUpload(false);
      onConsumeActionCue?.();
    } else if (actionCue === "draw-region") {
      setDrawMode(true);
      onConsumeActionCue?.();
    }
  }, [actionCue, onConsumeActionCue]);

  const activePhoto =
    workspace.photos.find((p) => p.photo_id === selectedPhotoId) ?? workspace.photos[0] ?? null;

  const photoDetections = activePhoto
    ? workspace.detections.filter((d) => d.photo_id === activePhoto.photo_id)
    : [];

  const pendingDetections = photoDetections.filter(
    (d) => d.disposition === "unreviewed" || (d.disposition === "confirmed" && !d.evidence_ref)
  );
  const catalogedDetections = photoDetections.filter((d) => Boolean(d.evidence_ref));
  const dismissedDetections = photoDetections.filter((d) => d.disposition === "dismissed");
  const [showDismissed, setShowDismissed] = useState(false);

  // One-click Add to Evidence (combines confirm + promote while preserving explicit human approval)
  const handleAddDetectionToEvidence = async (
    detRef: string,
    label: string,
    alreadyConfirmed: boolean
  ) => {
    setBusy(true);
    try {
      if (!alreadyConfirmed) {
        await api.reviewDetection(workspace.case.case_id, detRef, {
          disposition: "confirmed",
        });
      }
      await api.promoteDetection(workspace.case.case_id, detRef, { label });
      await onRefresh();
      onNotify?.(`Added “${label}” to confirmed evidence.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to add item to evidence.");
    } finally {
      setBusy(false);
    }
  };

  const handleDismissDetection = async (detRef: string, reasonText?: string) => {
    const finalReason = (reasonText ?? dismissReason).trim();
    if (!finalReason) {
      onError("Please choose or enter a short reason to dismiss this item.");
      return;
    }
    setBusy(true);
    try {
      await api.reviewDetection(workspace.case.case_id, detRef, {
        disposition: "dismissed",
        reason: finalReason,
      });
      setDismissTarget(null);
      setDismissReason("");
      await onRefresh();
      onNotify?.("Item dismissed.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to dismiss item.");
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
      onNotify?.("Exhibit added to evidence.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to add exhibit.");
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setBusy(true);
      try {
        const res = (await api.uploadPhoto(workspace.case.case_id, {
          filename: file.name,
          room: upRoom.trim() || "Scene",
          standpoint: upStandpoint.trim() || "",
          data_base64: String(reader.result || ""),
        })) as { photo?: { photo_id?: string } };
        setShowUpload(false);
        setUpRoom("");
        setUpStandpoint("");
        const uploadedId = res?.photo?.photo_id;
        if (uploadedId) setSelectedPhotoId(uploadedId);
        await onRefresh();

        if (uploadedId) {
          setDetecting(true);
          try {
            const detRes = await api.runSam3Detection(workspace.case.case_id, uploadedId, {
              include_contextual: true,
              confidence_threshold: 0.25,
            });
            await onRefresh();
            const count = detRes.run_summary.retained_count;
            onNotify?.(
              count > 0
                ? `Photo added (${uploadedId}) — detected ${count} item${count === 1 ? "" : "s"} to review.`
                : `Photo added (${uploadedId}) — automatic scan found no new items. You can mark items manually.`
            );
          } catch (detErr) {
            const msg = detErr instanceof Error ? detErr.message : "";
            if (!roboflowConfigured || /not configured|api key|roboflow/i.test(msg)) {
              onNotify?.(
                `Photo added (${uploadedId}). Connect Roboflow for automatic detection, or click Mark Item to box evidence manually.`
              );
            } else {
              onNotify?.(
                `Photo added (${uploadedId}). Auto-detection could not complete; you can retry or click Mark Item.`
              );
            }
          } finally {
            setDetecting(false);
          }
        } else {
          onNotify?.(`Photo added (${file.name}).`);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : "Photo upload failed.");
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = async (photoId: string) => {
    setBusy(true);
    try {
      await api.deletePhoto(workspace.case.case_id, photoId);
      setConfirmRemovePhotoId(null);
      setDrawMode(false);
      setDraftBox(null);
      await onRefresh();
      onNotify?.(`Photo ${photoId} removed.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to remove photo.");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveEvidence = async (evRef: string) => {
    setBusy(true);
    try {
      await api.deleteEvidence(workspace.case.case_id, evRef);
      setConfirmRemoveEvRef(null);
      if (editingEvRef === evRef) setEditingEvRef(null);
      await onRefresh();
      onNotify?.("Confirmed exhibit removed.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to remove exhibit.");
    } finally {
      setBusy(false);
    }
  };

  const handleDetectObjects = async () => {
    if (!activePhoto) return;
    setBusy(true);
    setDetecting(true);
    try {
      const customList = customPrompts
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.runSam3Detection(workspace.case.case_id, activePhoto.photo_id, {
        include_contextual: true,
        custom_prompts: customList,
        confidence_threshold: 0.25,
      });
      setShowCustomSearch(false);
      setCustomPrompts("");
      await onRefresh();
      const count = res.run_summary.retained_count;
      onNotify?.(
        count > 0
          ? `Found ${count} item${count === 1 ? "" : "s"} to review on ${activePhoto.photo_id}.`
          : `No new items detected on ${activePhoto.photo_id}. Try searching for specific items or marking them manually.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Object detection failed.");
    } finally {
      setBusy(false);
      setDetecting(false);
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

  // One-step manual mark: saves region and adds directly as confirmed evidence
  const handleSaveManualBox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePhoto || !draftBox || !boxLabel.trim()) return;
    if (draftBox[2] - draftBox[0] < 6 || draftBox[3] - draftBox[1] < 6) {
      onError("Please drag a slightly larger box around the item.");
      return;
    }
    setBusy(true);
    try {
      const label = boxLabel.trim();
      const created = (await api.createManualDetection(
        workspace.case.case_id,
        activePhoto.photo_id,
        {
          label,
          bbox_xyxy: draftBox,
          auto_confirm: true,
        }
      )) as { detection?: { ref?: string } };
      if (created?.detection?.ref) {
        await api.promoteDetection(workspace.case.case_id, created.detection.ref, { label });
      }
      setDraftBox(null);
      setBoxLabel("");
      setDrawMode(false);
      await onRefresh();
      onNotify?.(`Marked and added “${label}” to evidence.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save marked item.");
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
      onNotify?.("Exhibit updated.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update exhibit.");
    } finally {
      setBusy(false);
    }
  };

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
        isZeroState ? "bg-[#FAF9F6] border-[#1E3A5F]" : "bg-[#FAF9F6] border-[#E2DFD7]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-[#171A21]">
          {isZeroState ? "Upload your first scene photograph" : "Upload a scene photograph"}
        </p>
        {!isZeroState && (
          <button
            type="button"
            onClick={() => setShowUpload(false)}
            className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
        <div>
          <label
            htmlFor="plate-room-input"
            className="block text-xs text-[#525B6B] mb-1"
          >
            Room / Area <span className="text-[#7A8291]">(optional)</span>
          </label>
          <input
            id="plate-room-input"
            type="text"
            placeholder="e.g., Harbor Room"
            value={upRoom}
            onChange={(e) => setUpRoom(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
          />
        </div>
        <div>
          <label
            htmlFor="plate-standpoint-input"
            className="block text-xs text-[#525B6B] mb-1"
          >
            Camera Viewpoint <span className="text-[#7A8291]">(optional)</span>
          </label>
          <input
            id="plate-standpoint-input"
            type="text"
            placeholder="e.g., Doorway looking north"
            value={upStandpoint}
            onChange={(e) => setUpStandpoint(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
          />
        </div>
        <div>
          <label className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]">
            <Upload className="w-3.5 h-3.5" />
            {busy ? "Uploading…" : "Choose Photo (PNG / JPG)"}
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
    <div className="max-w-[1160px] mx-auto space-y-7">
      {/* Scene Photographs & Detection Review */}
      <section className="bg-white border border-[#E2DFD7] p-7 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#E2DFD7]">
          <div>
            <h1 className="font-serif text-[26px] font-semibold text-[#171A21]">
              Photos &amp; Evidence
            </h1>
            <p className="text-xs text-[#525B6B] mt-0.5">
              Upload scene photographs, detect or mark items, and add relevant items to your
              evidence list.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activePhoto && (
              <>
                <button
                  type="button"
                  disabled={busy || !roboflowConfigured}
                  onClick={handleDetectObjects}
                  title={!roboflowConfigured ? "Object detection is not configured on the server" : undefined}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer rounded-[2px]"
                >
                  {detecting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ScanSearch className="w-3.5 h-3.5" />
                  )}
                  {detecting ? "Detecting…" : "Detect Objects"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCustomSearch((v) => !v);
                    setShowUpload(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] cursor-pointer rounded-[2px]"
                >
                  <Search className="w-3.5 h-3.5" />
                  Find Specific Item
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDrawMode((v) => !v);
                    setDraftBox(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border cursor-pointer rounded-[2px] ${
                    drawMode
                      ? "bg-[#991B1B] text-white border-[#991B1B]"
                      : "bg-white text-[#171A21] border-[#D4D0C5] hover:border-[#1E3A5F]"
                  }`}
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  {drawMode ? "Done Marking" : "Mark Item"}
                </button>
              </>
            )}
            {workspace.photos.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowUpload((v) => !v);
                  setShowCustomSearch(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] cursor-pointer rounded-[2px]"
              >
                <Upload className="w-3.5 h-3.5" />
                Add Photo
              </button>
            )}
          </div>
        </div>

        {/* Optional Custom Search Bar */}
        {showCustomSearch && activePhoto && (
          <div className="p-4 bg-[#FAF9F6] border border-[#E2DFD7] flex flex-wrap items-center gap-3">
            <input
              type="text"
              placeholder="Items to look for (comma-separated, e.g. crowbar, keycard, shattered glass)"
              value={customPrompts}
              onChange={(e) => setCustomPrompts(e.target.value)}
              className="flex-1 min-w-[240px] px-3 py-1.5 text-xs bg-white border border-[#D4D0C5]"
            />
            <button
              type="button"
              disabled={busy || !roboflowConfigured}
              onClick={handleDetectObjects}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer rounded-[2px]"
            >
              {detecting ? "Searching…" : "Search Photo"}
            </button>
            <button
              type="button"
              onClick={() => setShowCustomSearch(false)}
              className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {(showUpload || workspace.photos.length === 0) &&
          renderUploadPanel(workspace.photos.length === 0)}

        {workspace.photos.length > 0 && activePhoto && (
          <>
            {detecting && (
              <div className="px-4 py-2.5 bg-[#FAF9F6] border border-[#1E3A5F]/30 flex items-center gap-2 text-xs text-[#1E3A5F]">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Scanning {activePhoto.photo_id} for objects…</span>
              </div>
            )}

            {/* Photo Selector & Remove Photo */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {workspace.photos.map((p, idx) => (
                  <button
                    key={p.photo_id}
                    type="button"
                    onClick={() => {
                      setSelectedPhotoId(p.photo_id);
                      setConfirmRemovePhotoId(null);
                    }}
                    className={`px-3 py-1.5 text-xs border transition-colors cursor-pointer rounded-[2px] ${
                      activePhoto.photo_id === p.photo_id
                        ? "bg-[#1E3A5F] text-white border-[#1E3A5F] font-medium"
                        : "bg-white text-[#374151] border-[#D4D0C5] hover:border-[#1E3A5F]"
                    }`}
                  >
                    Photo {idx + 1} · {p.room}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-xs">
                {confirmRemovePhotoId === activePhoto.photo_id ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRemovePhoto(activePhoto.photo_id)}
                      className="px-2.5 py-1 text-xs font-medium bg-[#991B1B] hover:bg-[#7F1D1D] text-white cursor-pointer rounded-[2px] disabled:opacity-50"
                    >
                      Confirm Remove
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmRemovePhotoId(null)}
                      className="px-2 py-1 text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmRemovePhotoId(activePhoto.photo_id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-[#525B6B] hover:text-[#991B1B] bg-white border border-[#D4D0C5] hover:border-[#991B1B]/40 cursor-pointer rounded-[2px] disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Photo
                  </button>
                )}
              </div>
            </div>

            {/* Side-by-Side Original vs Marked Photo */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[#525B6B]">
                  <span className="font-medium text-[#171A21]">Original Photo</span>
                  <RefLink refId={activePhoto.ref} onInspect={onInspectRef} />
                </div>
                <div className="bg-[#F2F0EB] border border-[#E2DFD7]">
                  <img
                    src={activePhoto.image_url}
                    alt={`Original ${activePhoto.ref}`}
                    className="w-full h-[310px] object-contain"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[#525B6B]">
                  <span className="font-medium text-[#1E3A5F]">
                    {drawMode
                      ? "Drag a box on the photo to mark an item"
                      : "Detected & Marked Items"}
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
                    src={`${activePhoto.annotated_all_url}&v=${workspace.case.source_fingerprint_sha256.slice(0, 8)}`}
                    alt={`Annotated ${activePhoto.ref}`}
                    draggable={false}
                    className="w-full h-[310px] object-contain pointer-events-none"
                  />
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
                </div>
              </div>
            </div>

            {activePhoto.standpoint && (
              <p className="text-xs text-[#525B6B] font-serif italic">{activePhoto.standpoint}</p>
            )}

            {/* Manual Draw Box Save Bar */}
            {drawMode && (
              <form
                onSubmit={handleSaveManualBox}
                className="p-4 bg-[#FDF2F2] border border-[#991B1B]/30 flex flex-wrap items-center gap-3"
              >
                <span className="text-xs font-medium text-[#991B1B]">
                  {draftBox ? "Box selected — name this item:" : "Click and drag on the right photo"}
                </span>
                <input
                  type="text"
                  required
                  placeholder="Item name (e.g., Broken glass, Crowbar)"
                  value={boxLabel}
                  onChange={(e) => setBoxLabel(e.target.value)}
                  className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                />
                <button
                  type="submit"
                  disabled={busy || !draftBox}
                  className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white disabled:opacity-50 cursor-pointer rounded-[2px]"
                >
                  Add to Evidence
                </button>
              </form>
            )}

            {/* Items Detected on Photo (Pending Review) */}
            {pendingDetections.length > 0 && (
              <div className="space-y-2.5 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#92400E]">
                    Detected Items to Review ({pendingDetections.length})
                  </h2>
                  <span className="text-xs text-[#525B6B]">
                    Items only become evidence when you add them
                  </span>
                </div>

                <div className="divide-y divide-[#ECE9E2] border-t border-b border-[#E2DFD7]">
                  {pendingDetections.map((det) => (
                    <div key={det.ref} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-[#171A21]">{det.label}</span>
                          <span className="font-mono text-[11px] text-[#525B6B]">
                            {Math.round(det.confidence * 100)}%
                          </span>
                          <RefLink refId={det.ref} onInspect={onInspectRef} />
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleAddDetectionToEvidence(
                                det.ref,
                                det.label,
                                det.disposition === "confirmed"
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer rounded-[2px]"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Add to Evidence
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDismissTarget(dismissTarget === det.ref ? null : det.ref);
                              setDismissReason("");
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#525B6B] border border-[#D4D0C5] hover:border-[#991B1B] hover:text-[#991B1B] cursor-pointer rounded-[2px]"
                          >
                            <X className="w-3.5 h-3.5" />
                            Dismiss
                          </button>
                        </div>
                      </div>

                      {dismissTarget === det.ref && (
                        <div className="flex flex-wrap items-center gap-2 bg-[#FAF9F6] border border-[#E2DFD7] p-3">
                          <span className="text-xs text-[#525B6B]">Quick reason:</span>
                          {QUICK_DISMISS_REASONS.map((r) => (
                            <button
                              key={r}
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDismissDetection(det.ref, r)}
                              className="px-2.5 py-1 text-xs bg-white border border-[#D4D0C5] hover:border-[#991B1B] hover:text-[#991B1B] cursor-pointer rounded-[2px]"
                            >
                              {r}
                            </button>
                          ))}
                          <input
                            type="text"
                            placeholder="Or enter another reason..."
                            value={dismissReason}
                            onChange={(e) => setDismissReason(e.target.value)}
                            className="flex-1 min-w-[160px] px-2.5 py-1 text-xs bg-white border border-[#D4D0C5]"
                          />
                          {dismissReason.trim() && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDismissDetection(det.ref)}
                              className="px-2.5 py-1 text-xs font-medium bg-[#991B1B] text-white cursor-pointer rounded-[2px]"
                            >
                              Dismiss
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Quiet Toggle for Already Reviewed / Dismissed Detections */}
            {(dismissedDetections.length > 0 || (pendingDetections.length === 0 && catalogedDetections.length > 0)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#525B6B] pt-1">
                <span>
                  {catalogedDetections.length} item{catalogedDetections.length === 1 ? "" : "s"}{" "}
                  added from this photo
                  {dismissedDetections.length > 0
                    ? ` · ${dismissedDetections.length} dismissed`
                    : ""}
                </span>
                {dismissedDetections.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowDismissed((v) => !v)}
                    className="text-[#1E3A5F] hover:underline cursor-pointer"
                  >
                    {showDismissed ? "Hide dismissed" : "Show dismissed"}
                  </button>
                )}
              </div>
            )}

            {showDismissed && dismissedDetections.length > 0 && (
              <div className="divide-y divide-[#ECE9E2] border-t border-b border-[#E2DFD7] text-xs">
                {dismissedDetections.map((det) => (
                  <div key={det.ref} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[#525B6B]">
                    <span>
                      <span className="line-through">{det.label}</span>
                      {det.dismissal_reason ? ` — ${det.dismissal_reason}` : ""}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleAddDetectionToEvidence(det.ref, det.label, false)}
                      className="text-[#1E3A5F] hover:underline cursor-pointer"
                    >
                      Restore &amp; Add
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* Confirmed Evidence Catalog */}
      <section className="bg-white border border-[#E2DFD7] p-7 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#E2DFD7]">
          <div>
            <h2 className="font-serif text-2xl font-semibold text-[#171A21]">
              Confirmed Evidence ({workspace.evidence.length})
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {workspace.evidence.length > 0 && workspace.photos.length > 0 && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate("spatial")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F]/5 cursor-pointer rounded-[2px]"
              >
                View on Floor Plan
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#D4D0C5] text-[#171A21] hover:border-[#1E3A5F] hover:text-[#1E3A5F] cursor-pointer rounded-[2px]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Manually
            </button>
          </div>
        </div>

        {showManualForm && (
          <form
            onSubmit={handleCreateManualEvidence}
            className="p-5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Exhibit name (e.g., Footwear impression, Broken glass)"
                value={manLabel}
                onChange={(e) => setManLabel(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              />
              <select
                value={manPhotoRef}
                onChange={(e) => setManPhotoRef(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              >
                <option value="">No linked photo</option>
                {workspace.photos.map((p) => (
                  <option key={p.ref} value={p.ref}>
                    {p.ref} ({p.room})
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={2}
              placeholder="Physical description or notes (optional)..."
              value={manDesc}
              onChange={(e) => setManDesc(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]"
              >
                Add Exhibit
              </button>
            </div>
          </form>
        )}

        {workspace.evidence.length === 0 ? (
          <p className="text-sm text-[#525B6B]">
            No confirmed evidence yet. Detect objects on a photo above, mark an item directly, or
            add an exhibit manually.
          </p>
        ) : (
          <div className="divide-y divide-[#ECE9E2]">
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
                <article
                  key={ev.ref}
                  className="py-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-start"
                >
                  <div className="md:col-span-3">
                    {ev.crop_url ? (
                      <div className="bg-[#F2F0EB] border border-[#E2DFD7] p-1">
                        <img
                          src={ev.crop_url}
                          alt={ev.label}
                          className="w-full h-28 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="h-28 bg-[#FAF9F6] border border-[#E2DFD7] flex items-center justify-center text-center px-3">
                        <span className="text-xs text-[#525B6B]">Manual entry</span>
                      </div>
                    )}
                  </div>

                  <div className="md:col-span-9 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="font-serif text-lg font-semibold text-[#171A21] flex items-baseline gap-2">
                        <RefLink refId={ev.ref} onInspect={onInspectRef} className="text-xs" />
                        <span>{ev.label}</span>
                      </h3>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRemoveEvRef(null);
                            if (editingEvRef === ev.ref) setEditingEvRef(null);
                            else startEditEvidence(ev);
                          }}
                          className="inline-flex items-center gap-1 text-xs text-[#525B6B] hover:text-[#1E3A5F] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          {editingEvRef === ev.ref ? "Close" : "Edit"}
                        </button>
                        {confirmRemoveEvRef === ev.ref ? (
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRemoveEvidence(ev.ref)}
                              className="px-2 py-0.5 text-xs font-medium bg-[#991B1B] hover:bg-[#7F1D1D] text-white cursor-pointer rounded-[2px] disabled:opacity-50"
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmRemoveEvRef(null)}
                              className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmRemoveEvRef(ev.ref)}
                            className="inline-flex items-center gap-1 text-xs text-[#525B6B] hover:text-[#991B1B] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    {editingEvRef === ev.ref ? (
                      <div className="p-3.5 bg-[#FAF9F6] border border-[#D4D0C5] space-y-2.5">
                        <input
                          type="text"
                          value={editEvLabel}
                          onChange={(e) => setEditEvLabel(e.target.value)}
                          placeholder="Exhibit name"
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                        />
                        <textarea
                          rows={2}
                          value={editEvDesc}
                          onChange={(e) => setEditEvDesc(e.target.value)}
                          placeholder="Description..."
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5]"
                        />
                        {workspace.photos.length > 0 && (
                          <div className="flex flex-wrap gap-3 text-xs">
                            {workspace.photos.map((ph) => (
                              <label
                                key={ph.ref}
                                className="inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={editEvPhotos.includes(ph.ref)}
                                  onChange={() => toggleEditEvPhoto(ph.ref)}
                                />
                                <span>
                                  {ph.ref} ({ph.room})
                                </span>
                              </label>
                            ))}
                          </div>
                        )}
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingEvRef(null)}
                            className="px-2.5 py-1 text-xs text-[#525B6B] cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSaveEditEvidence(ev.ref)}
                            className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white cursor-pointer rounded-[2px]"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#525B6B]">
                          {ev.photo_refs.length > 0 && (
                            <span className="inline-flex items-center gap-1">
                              Photo:{" "}
                              {ev.photo_refs.map((pr) => (
                                <RefLink key={pr} refId={pr} onInspect={onInspectRef} />
                              ))}
                            </span>
                          )}
                          <span>·</span>
                          {posRev ? (
                            posRev.off_plane_flag ? (
                              <span className="text-[#92400E]">
                                Off floor ({posRev.off_plane_reason ?? "elevated"})
                              </span>
                            ) : (
                              <span className="font-mono text-[#171A21]">
                                Floor Plan ({posRev.plane_x.toFixed(2)}, {posRev.plane_y.toFixed(2)}
                                {posRev.unit === "meters" ? " m" : ""})
                              </span>
                            )
                          ) : (
                            <span>Not yet on floor plan</span>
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
