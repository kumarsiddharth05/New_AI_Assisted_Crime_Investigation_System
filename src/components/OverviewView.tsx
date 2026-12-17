import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CheckSquare,
  Edit3,
  MessageSquare,
  Plus,
  ShieldCheck,
  Square,
  Upload,
} from "lucide-react";
import { api } from "../api.ts";
import type { CaseWorkspacePayload, WorkspaceActionCue, WorkspaceTab } from "../types.ts";
import { computeInvestigationProgression } from "../utils/progression.ts";
import { RefLink } from "./RefLink.tsx";

interface OverviewViewProps {
  workspace: CaseWorkspacePayload;
  onRefresh: () => Promise<void>;
  onCloseCase: () => void;
  onNavigate: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onInspectRef: (refId: string) => void;
  onOpenIntegrity: () => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  workspace,
  onRefresh,
  onCloseCase,
  onNavigate,
  onInspectRef,
  onOpenIntegrity,
  onError,
  onNotify,
}) => {
  const [showAddQuestion, setShowAddQuestion] = useState(false);
  const [qTitle, setQTitle] = useState("");
  const [qGap, setQGap] = useState("");
  const [qStep, setQStep] = useState("");
  const [busy, setBusy] = useState(false);

  const [showEditCase, setShowEditCase] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSubtitle, setEditSubtitle] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editStatus, setEditStatus] = useState("open");
  const [editInvestigator, setEditInvestigator] = useState("");
  const [editWinStart, setEditWinStart] = useState("");
  const [editWinEnd, setEditWinEnd] = useState("");
  const [editDesc, setEditDesc] = useState("");

  const c = workspace.case;
  const progression = useMemo(() => computeInvestigationProgression(workspace), [workspace]);

  const primaryPhoto = workspace.photos[0] ?? null;
  const entityCount = workspace.entities?.length ?? 0;
  const openQCount = workspace.open_questions.filter((q) => !q.resolved).length;
  const unreviewedCount = workspace.detections.filter((d) => d.disposition === "unreviewed").length;
  const onPlaneCount = workspace.positions.filter((p) =>
    p.revisions.some(
      (r) =>
        r.status.is_current &&
        r.revision.confirmation_status === "confirmed" &&
        !r.revision.off_plane_flag
    )
  ).length;
  const offPlaneCount = workspace.positions.filter((p) =>
    p.revisions.some((r) => r.status.is_current && r.revision.off_plane_flag)
  ).length;

  const handleToggleQuestion = async (questionId: string, currentlyResolved: boolean) => {
    setBusy(true);
    try {
      const initials = c.investigator
        .split(/\s+/)
        .map((w) => w[0])
        .join("")
        .toUpperCase()
        .slice(0, 4);
      await api.toggleQuestion(c.case_id, questionId, {
        resolved: !currentlyResolved,
        initials: initials || "INV",
      });
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update item.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qTitle.trim()) return;
    setBusy(true);
    try {
      await api.addQuestion(c.case_id, {
        title: qTitle.trim(),
        current_gap: qGap.trim(),
        recommended_step: qStep.trim(),
      });
      setQTitle("");
      setQGap("");
      setQStep("");
      setShowAddQuestion(false);
      await onRefresh();
      onNotify("Follow-up question added.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to add question.");
    } finally {
      setBusy(false);
    }
  };

  const openEditCaseForm = () => {
    setEditTitle(c.title);
    setEditSubtitle(c.subtitle || "");
    setEditLocation(c.location || "");
    setEditStatus(c.status || "open");
    setEditInvestigator(c.investigator || "");
    setEditWinStart(c.incident_window_start || "");
    setEditWinEnd(c.incident_window_end || "");
    setEditDesc(c.description || "");
    setShowEditCase((v) => !v);
  };

  const handleSaveCaseMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTitle.trim()) return;
    setBusy(true);
    try {
      await api.updateCase(c.case_id, {
        title: editTitle.trim(),
        subtitle: editSubtitle.trim(),
        location: editLocation.trim(),
        status: editStatus,
        investigator: editInvestigator.trim() || c.investigator,
        incident_window_start: editWinStart.trim() || null,
        incident_window_end: editWinEnd.trim() || null,
        description: editDesc.trim(),
      });
      setShowEditCase(false);
      await onRefresh();
      onNotify("Case details updated.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update case details.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAndCloseCase = async () => {
    if (showEditCase && !editTitle.trim()) {
      onError("Case title cannot be empty.");
      return;
    }
    setBusy(true);
    try {
      const payload = showEditCase
        ? {
            title: editTitle.trim(),
            subtitle: editSubtitle.trim(),
            location: editLocation.trim(),
            status: "closed",
            investigator: editInvestigator.trim() || c.investigator,
            incident_window_start: editWinStart.trim() || null,
            incident_window_end: editWinEnd.trim() || null,
            description: editDesc.trim(),
          }
        : { status: "closed" };
      await api.updateCase(c.case_id, payload);
      setShowEditCase(false);
      await onRefresh();
      onNotify("Case saved and closed.");
      onCloseCase();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save and close case.");
    } finally {
      setBusy(false);
    }
  };

  const handleReopenCase = async () => {
    setBusy(true);
    try {
      await api.updateCase(c.case_id, { status: "open" });
      await onRefresh();
      onNotify("Case reopened.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to reopen case.");
    } finally {
      setBusy(false);
    }
  };

  const topActions = progression.recommendedActions.slice(0, 2);

  return (
    <div className="max-w-[1160px] mx-auto space-y-7">
      {/* Case Brief Header & Key Counts */}
      <section className="bg-white border border-[#E2DFD7] p-7 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#171A21]">
          <div className="flex items-center gap-2.5 text-xs text-[#525B6B]">
            <span className="font-mono font-semibold text-[#1E3A5F]">{c.case_id}</span>
            <span>·</span>
            <span className="capitalize">{c.status.replace(/_/g, " ")}</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <button
              type="button"
              onClick={openEditCaseForm}
              className="inline-flex items-center gap-1.5 text-[#171A21] hover:text-[#1E3A5F] font-medium cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit Details
            </button>
            <button
              type="button"
              onClick={onOpenIntegrity}
              className="inline-flex items-center gap-1.5 text-[#525B6B] hover:text-[#171A21] cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#2E5E4E]" />
              Activity Log
            </button>
            {c.status === "closed" ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleReopenCase}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] disabled:opacity-50 cursor-pointer"
              >
                Reopen Case
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveAndCloseCase}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Save &amp; Close Case
              </button>
            )}
          </div>
        </div>

        {/* Inline Edit Form */}
        {showEditCase && (
          <form
            onSubmit={handleSaveCaseMetadata}
            className="mt-5 p-5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#1E3A5F]">Edit Case Details</h3>
              <button
                type="button"
                onClick={() => setShowEditCase(false)}
                className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                required
                placeholder="Case title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
              <input
                type="text"
                placeholder="Subtitle (optional)"
                value={editSubtitle}
                onChange={(e) => setEditSubtitle(e.target.value)}
                className="px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
                className="px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              >
                <option value="open">Open</option>
                <option value="under_review">Under Review</option>
                <option value="closed">Closed</option>
              </select>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="Location"
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              />
              <input
                type="text"
                placeholder="Lead investigator"
                value={editInvestigator}
                onChange={(e) => setEditInvestigator(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5]"
              />
              <input
                type="text"
                placeholder="Incident report time (optional)"
                value={editWinStart}
                onChange={(e) => setEditWinStart(e.target.value)}
                className="px-3 py-2 text-xs font-mono bg-white border border-[#D4D0C5]"
              />
            </div>
            <textarea
              rows={2}
              placeholder="Case summary..."
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEditCase(false)}
                className="px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer rounded-[2px]"
              >
                Save Changes
              </button>
            </div>
          </form>
        )}

        {/* Title & Compact Case Details */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-6">
          <div className="lg:col-span-7 space-y-2.5">
            <h1 className="font-serif text-3xl sm:text-[34px] font-semibold tracking-tight text-[#171A21] leading-tight">
              {c.title}
            </h1>
            {c.subtitle && (
              <p className="font-serif italic text-base text-[#525B6B]">{c.subtitle}</p>
            )}
            {c.description && (
              <p className="text-sm leading-relaxed text-[#374151] pt-1 max-w-prose">
                {c.description}
              </p>
            )}
          </div>

          <div className="lg:col-span-5">
            <dl className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7] text-xs">
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-[#525B6B]">Lead Investigator</dt>
                <dd className="text-[#171A21] font-medium text-right">{c.investigator}</dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-[#525B6B]">Location</dt>
                <dd className="text-[#171A21] text-right">{c.location || "Not specified"}</dd>
              </div>
              {(c.incident_window_start || c.incident_window_end) && (
                <div className="py-2 flex justify-between gap-4">
                  <dt className="text-[#525B6B]">
                    {c.incident_window_start && c.incident_window_end
                      ? "Timeframe"
                      : "Incident Report Time"}
                  </dt>
                  <dd className="font-mono text-[#171A21] text-right">
                    {c.incident_window_start && c.incident_window_end
                      ? `${c.incident_window_start} – ${c.incident_window_end}`
                      : c.incident_window_start ?? c.incident_window_end}
                  </dd>
                </div>
              )}
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-[#525B6B]">Reports</dt>
                <dd className="text-[#171A21] text-right">
                  {workspace.reports.reduce((acc, r) => acc + r.revisions.length, 0)} saved
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* 4 Unboxed Typographic Summary Counts */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 mt-8 pt-6 border-t border-[#E2DFD7]">
          <button
            type="button"
            onClick={() => onNavigate("plates")}
            className="text-left group cursor-pointer"
          >
            <div className="font-serif text-4xl font-semibold tabular-nums text-[#1E3A5F]">
              {workspace.evidence.length}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              Confirmed Evidence
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#525B6B] mt-0.5">
              {workspace.photos.length} photo{workspace.photos.length === 1 ? "" : "s"}
              {unreviewedCount > 0 ? ` · ${unreviewedCount} to review` : ""}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("chronology")}
            className="text-left group lg:border-l lg:border-[#E2DFD7] lg:pl-6 cursor-pointer"
          >
            <div className="font-serif text-4xl font-semibold tabular-nums text-[#171A21]">
              {workspace.timeline.length}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              Timeline Events
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#525B6B] mt-0.5">
              {workspace.notes.length} field note{workspace.notes.length === 1 ? "" : "s"}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("chronology")}
            className="text-left group lg:border-l lg:border-[#E2DFD7] lg:pl-6 cursor-pointer"
          >
            <div className="font-serif text-4xl font-semibold tabular-nums text-[#171A21]">
              {entityCount}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              People Involved
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#525B6B] mt-0.5">
              {workspace.confirmed_context.filter((x) => x.status === "active").length} key facts
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              const el = document.getElementById("open-questions-section");
              el?.scrollIntoView({ behavior: "smooth" });
            }}
            className="text-left group lg:border-l lg:border-[#E2DFD7] lg:pl-6 cursor-pointer"
          >
            <div
              className={`font-serif text-4xl font-semibold tabular-nums ${
                openQCount > 0 ? "text-[#92400E]" : "text-[#171A21]"
              }`}
            >
              {openQCount}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              Open Questions
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#525B6B] mt-0.5">
              {openQCount === 0 ? "None pending" : "Follow-up items"}
            </p>
          </button>
        </div>
      </section>

      {/* Suggested Next Steps (compact, only 1–2 relevant actions) */}
      {topActions.length === 1 && (
        <section className="p-5 bg-white border border-[#1E3A5F] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#1E3A5F]">
              Suggested Next Step
            </p>
            <h2 className="font-serif text-[18px] font-semibold text-[#171A21] leading-snug">
              {topActions[0].title}
            </h2>
            <p className="text-xs text-[#525B6B] leading-relaxed">{topActions[0].rationale}</p>
          </div>
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onNavigate(topActions[0].tab, topActions[0].actionCue)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white cursor-pointer rounded-[2px]"
            >
              {topActions[0].ctaLabel}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
      )}
      {topActions.length > 1 && (
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {topActions.map((act, idx) => (
            <div
              key={act.id}
              className={`p-5 border flex flex-col justify-between gap-4 ${
                idx === 0
                  ? "bg-white border-[#1E3A5F]"
                  : "bg-white border-[#E2DFD7]"
              }`}
            >
              <div className="space-y-1">
                <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#1E3A5F]">
                  {idx === 0 ? "Suggested Next Step" : act.stageLabel}
                </p>
                <h2 className="font-serif text-[18px] font-semibold text-[#171A21] leading-snug">
                  {act.title}
                </h2>
                <p className="text-xs text-[#525B6B] leading-relaxed">{act.rationale}</p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => onNavigate(act.tab, act.actionCue)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium cursor-pointer rounded-[2px] ${
                    idx === 0
                      ? "bg-[#1E3A5F] hover:bg-[#152B47] text-white"
                      : "bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F]/5"
                  }`}
                >
                  {act.ctaLabel}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Scene Photo + Floorplan & Assistant Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-7">
        <div className="lg:col-span-7 bg-white border border-[#E2DFD7] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-lg font-semibold text-[#171A21]">Scene Photograph</h2>
            <button
              type="button"
              onClick={() => onNavigate("plates", primaryPhoto ? null : "upload-photo")}
              className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
            >
              {primaryPhoto ? "Photos & Evidence →" : "Upload Photo →"}
            </button>
          </div>

          {primaryPhoto ? (
            <>
              <div className="bg-[#F2F0EB] border border-[#E2DFD7] overflow-hidden">
                <img
                  src={primaryPhoto.image_url}
                  alt={`Scene photograph ${primaryPhoto.ref}`}
                  className="w-full h-[300px] object-contain"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#525B6B]">
                <span>
                  <RefLink refId={primaryPhoto.ref} onInspect={onInspectRef} />
                  {primaryPhoto.room ? ` · ${primaryPhoto.room}` : ""}
                </span>
                {workspace.photos.length > 1 && (
                  <span>+{workspace.photos.length - 1} more photo(s)</span>
                )}
              </div>
              {primaryPhoto.standpoint && (
                <p className="text-xs text-[#525B6B] font-serif italic">
                  {primaryPhoto.standpoint}
                </p>
              )}
            </>
          ) : (
            <div className="h-[240px] bg-[#FAF9F6] border border-dashed border-[#D4D0C5] flex flex-col items-center justify-center text-center p-6 space-y-3">
              <Upload className="w-6 h-6 text-[#525B6B]" />
              <div>
                <p className="text-sm font-medium text-[#171A21]">No scene photos yet</p>
                <p className="text-xs text-[#525B6B] mt-1 max-w-sm">
                  Upload photos of the scene to detect items, log evidence, and generate a 2D floor
                  plan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("plates", "upload-photo")}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]"
              >
                Upload Photo
              </button>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-6">
          {/* Floor Plan Summary */}
          <div className="bg-white border border-[#E2DFD7] p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-lg font-semibold text-[#171A21]">Floor Plan</h2>
              <button
                type="button"
                onClick={() => onNavigate("spatial")}
                className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
              >
                Open Floor Plan →
              </button>
            </div>
            {workspace.planes.length === 0 ? (
              <p className="text-xs text-[#525B6B] leading-relaxed">
                No 2D floor plan generated yet.
                {workspace.photos.length > 0
                  ? " Generate one automatically from your scene photograph."
                  : " Upload a scene photo first."}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {workspace.planes.map((pl) => {
                  const rev = pl.revisions[pl.revisions.length - 1];
                  const isScaled = rev.calibration_state === "metric_calibrated";
                  return (
                    <div
                      key={pl.plane.plane_id}
                      className="pb-2.5 border-b border-[#ECE9E2] last:border-b-0 last:pb-0 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#171A21]">{pl.plane.name}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            isScaled ? "text-[#2E5E4E]" : "text-[#92400E]"
                          }`}
                        >
                          {isScaled
                            ? `${rev.width_m?.toFixed(2)} m × ${rev.length_m?.toFixed(2)} m`
                            : "Unscaled"}
                        </span>
                      </div>
                      <p className="text-[#525B6B]">
                        {onPlaneCount} floor item{onPlaneCount === 1 ? "" : "s"} mapped
                        {offPlaneCount > 0 ? ` · ${offPlaneCount} elevated` : ""}
                        {isScaled && workspace.measurements.length > 0
                          ? ` · ${workspace.measurements.length} distance(s)`
                          : ""}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Case Assistant Card */}
          <div className="bg-white border border-[#E2DFD7] p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-lg font-semibold text-[#171A21] inline-flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#1E3A5F]" />
                Case Assistant
              </h2>
              <button
                type="button"
                onClick={() => onNavigate("consistency")}
                className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
              >
                Ask a Question →
              </button>
            </div>
            <p className="text-xs text-[#525B6B] leading-relaxed">
              Ask about people involved, compare witness accounts, check timeline gaps, or review
              evidence across this case.
            </p>
          </div>
        </div>
      </div>

      {/* Open Questions & Follow-ups */}
      <section
        id="open-questions-section"
        className="bg-white border border-[#E2DFD7] p-7 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[#E2DFD7]">
          <h2 className="font-serif text-xl font-semibold text-[#171A21]">
            Open Questions &amp; Follow-ups
          </h2>
          <button
            type="button"
            onClick={() => setShowAddQuestion((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#D4D0C5] text-[#171A21] hover:border-[#1E3A5F] hover:text-[#1E3A5F] cursor-pointer rounded-[2px]"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Question
          </button>
        </div>

        {showAddQuestion && (
          <form
            onSubmit={handleAddQuestion}
            className="p-4 bg-[#FAF9F6] border border-[#E2DFD7] space-y-3"
          >
            <input
              type="text"
              required
              placeholder="What needs to be checked or confirmed?"
              value={qTitle}
              onChange={(e) => setQTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                placeholder="What is currently missing? (optional)"
                value={qGap}
                onChange={(e) => setQGap(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
              <input
                type="text"
                placeholder="Next step to resolve (optional)"
                value={qStep}
                onChange={(e) => setQStep(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddQuestion(false)}
                className="px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]"
              >
                Save
              </button>
            </div>
          </form>
        )}

        {workspace.open_questions.length === 0 ? (
          <p className="text-xs text-[#525B6B]">
            No open questions logged yet. Track follow-ups here so they appear in your report.
          </p>
        ) : (
          <div className="divide-y divide-[#ECE9E2]">
            {workspace.open_questions.map((q) => (
              <div key={q.question_id} className="py-3.5 flex items-start gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleToggleQuestion(q.question_id, q.resolved)}
                  className="mt-0.5 cursor-pointer shrink-0"
                  aria-label={q.resolved ? "Mark open" : "Mark resolved"}
                >
                  {q.resolved ? (
                    <CheckSquare className="w-4 h-4 text-[#2E5E4E]" />
                  ) : (
                    <Square className="w-4 h-4 text-[#92400E]" />
                  )}
                </button>
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3
                      className={`text-sm font-medium ${
                        q.resolved ? "line-through text-[#7A8291]" : "text-[#171A21]"
                      }`}
                    >
                      {q.title}
                    </h3>
                    {q.resolved && q.resolved_date && (
                      <span className="font-mono text-[11px] text-[#525B6B]">
                        Completed {q.resolved_date}
                      </span>
                    )}
                  </div>
                  {q.current_gap && (
                    <p className="text-xs text-[#525B6B]">{q.current_gap}</p>
                  )}
                  {q.recommended_step && (
                    <p className="text-xs text-[#1E3A5F]">Next step: {q.recommended_step}</p>
                  )}
                  {q.related_refs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[#525B6B]">
                      {q.related_refs.map((r) => (
                        <RefLink key={r} refId={r} onInspect={onInspectRef} />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
