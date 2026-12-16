import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckSquare,
  Edit3,
  Plus,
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
  onNavigate: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onLeaveCase: () => void;
  onInspectRef: (refId: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  workspace,
  onRefresh,
  onNavigate,
  onLeaveCase,
  onInspectRef,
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
  const witnessCount = workspace.confirmed_context.filter(
    (x) => x.status === "active" && x.category === "witness_statement"
  ).length;
  const entityCount = workspace.entities?.length ?? 0;
  const assistantTurns = Math.ceil((workspace.agent_messages?.length ?? 0) / 2);
  const openQCount = workspace.open_questions.filter((q) => !q.resolved).length;

  const unreviewedCount = workspace.detections.filter((d) => d.disposition === "unreviewed").length;
  const dismissedCount = workspace.detections.filter((d) => d.disposition === "dismissed").length;
  const pendingExtCount = workspace.extraction_candidates.filter((x) => x.status === "pending").length;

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
      onError(err instanceof Error ? err.message : "Failed to update verification item.");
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
      onNotify("Open field question logged to case verification ledger.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to add open question.");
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
      onNotify("Case metadata saved.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update case details.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-[1220px] mx-auto px-4 py-2 space-y-8">
      {/* Editorial Cover Masthead */}
      <section className="bg-white border border-[#E2DFD7] p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[#171A21]">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#1E3A5F]">
            Investigative Matter Brief · Official Case File
          </p>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <button
              type="button"
              onClick={openEditCaseForm}
              className="inline-flex items-center gap-1.5 text-[#171A21] hover:text-[#1E3A5F] font-medium cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit Case Details
            </button>
            <span className="text-[#D4D0C5]">·</span>
            <button
              type="button"
              onClick={onLeaveCase}
              className="inline-flex items-center gap-1.5 text-[#525B6B] hover:text-[#171A21] font-medium cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Leave &amp; Return to Casebook
            </button>
          </div>
        </div>

        {/* Inline Edit Case Metadata Form */}
        {showEditCase && (
          <form onSubmit={handleSaveCaseMetadata} className="mt-5 p-5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                Edit Case Metadata &amp; Status ({c.case_id})
              </h3>
              <button
                type="button"
                onClick={() => setShowEditCase(false)}
                className="text-xs text-[#5B616E] hover:text-[#171A21] cursor-pointer"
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
                placeholder="Subtitle / classification"
                value={editSubtitle}
                onChange={(e) => setEditSubtitle(e.target.value)}
                className="px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value)}
                className="px-3 py-2 text-sm font-mono bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              >
                <option value="open">Status: OPEN</option>
                <option value="under_review">Status: UNDER REVIEW</option>
                <option value="closed">Status: CLOSED</option>
              </select>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <input
                type="text"
                placeholder="Scene location"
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
                placeholder="Window start (e.g. 2026-12-14 21:00)"
                value={editWinStart}
                onChange={(e) => setEditWinStart(e.target.value)}
                className="px-3 py-2 text-xs font-mono bg-white border border-[#D4D0C5]"
              />
              <input
                type="text"
                placeholder="Window end (e.g. 2026-12-14 23:30)"
                value={editWinEnd}
                onChange={(e) => setEditWinEnd(e.target.value)}
                className="px-3 py-2 text-xs font-mono bg-white border border-[#D4D0C5]"
              />
            </div>
            <textarea
              rows={2}
              placeholder="Factual matter summary..."
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEditCase(false)}
                className="px-3 py-1.5 text-xs text-[#5B616E] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] disabled:opacity-50 cursor-pointer"
              >
                Save Case Metadata
              </button>
            </div>
          </form>
        )}

        {/* Two-column Cover Header: Title + Metadata Table */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-6">
          <div className="lg:col-span-7 space-y-3">
            <h1 className="font-serif text-3xl sm:text-[34px] font-semibold tracking-tight text-[#171A21] leading-tight">
              {c.title}
            </h1>
            {c.subtitle && (
              <p className="font-serif italic text-base text-[#5B616E]">{c.subtitle}</p>
            )}
            <p className="text-sm leading-relaxed text-[#374151] pt-2 max-w-prose">
              {c.description}
            </p>
          </div>

          <div className="lg:col-span-5">
            <dl className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7] text-xs">
              <div className="py-2 flex justify-between gap-4">
                <dt className="uppercase tracking-wider text-[#5B616E] font-medium">Case Reference</dt>
                <dd className="font-mono font-semibold text-[#171A21]">{c.case_id}</dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="uppercase tracking-wider text-[#5B616E] font-medium">Lead Investigator</dt>
                <dd className="text-[#171A21] font-medium">{c.investigator}</dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="uppercase tracking-wider text-[#5B616E] font-medium">Location</dt>
                <dd className="text-[#171A21] text-right">{c.location}</dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="uppercase tracking-wider text-[#5B616E] font-medium">Incident Window</dt>
                <dd className="font-mono text-[#171A21] text-right">
                  {c.incident_window_start && c.incident_window_end
                    ? `${c.incident_window_start} – ${c.incident_window_end}`
                    : "Not bounded"}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="uppercase tracking-wider text-[#5B616E] font-medium">State Fingerprint</dt>
                <dd className="font-mono text-[#5B616E]">{c.source_fingerprint_sha256.slice(0, 16)}…</dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Unboxed Typographic KPI Strip */}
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
              Confirmed Exhibits
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#5B616E] mt-0.5">
              {workspace.photos.length} scene plate(s) · {unreviewedCount} unreviewed candidate(s)
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("chronology")}
            className="text-left group lg:border-l lg:border-[#E2DFD7] lg:pl-6 cursor-pointer"
          >
            <div className="font-serif text-4xl font-semibold tabular-nums text-[#171A21]">
              {witnessCount}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              Attributed Statements
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#5B616E] mt-0.5">
              {workspace.notes.length} versioned note(s) · {workspace.timeline.length} timeline entry(s)
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("consistency")}
            className="text-left group lg:border-l lg:border-[#E2DFD7] lg:pl-6 cursor-pointer"
          >
            <div className="font-serif text-4xl font-semibold tabular-nums text-[#171A21]">
              {entityCount}
            </div>
            <div className="mt-1 flex items-center gap-1 text-xs font-semibold text-[#171A21] group-hover:text-[#1E3A5F]">
              Involved Individuals
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#5B616E] mt-0.5">
              {assistantTurns > 0
                ? `${assistantTurns} Assistant exchange(s) logged`
                : "Case-aware Assistant ready"}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("dossier")}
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
              Open Field Questions
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-[#5B616E] mt-0.5">
              {workspace.reports.reduce((acc, r) => acc + r.revisions.length, 0)} immutable dossier revision(s)
            </p>
          </button>
        </div>
      </section>

      {/* Contextual Next Steps & Non-Linear Investigation Roadmap */}
      <section className="bg-white border border-[#E2DFD7] p-8 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#171A21]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Investigative Progression · {progression.completedCount} of {progression.totalStages} Milestones Populated
            </p>
            <h2 className="font-serif text-2xl font-semibold text-[#171A21] mt-1">
              {progression.headline}
            </h2>
            <p className="text-xs text-[#525B6B] mt-1 max-w-2xl leading-relaxed">
              {progression.subline}
            </p>
          </div>
        </div>

        {/* 1–3 Recommended Next Actions */}
        {progression.recommendedActions.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {progression.recommendedActions.map((act, idx) => (
              <div
                key={act.id}
                className={`p-5 border flex flex-col justify-between gap-4 ${
                  idx === 0
                    ? "bg-[#FAF9F6] border-[#1E3A5F]"
                    : "bg-white border-[#E2DFD7]"
                }`}
              >
                <div className="space-y-1.5">
                  <p className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-[#1E3A5F] font-semibold">
                    {act.stageLabel}
                  </p>
                  <h3 className="font-serif text-[17px] font-semibold text-[#171A21] leading-snug">
                    {act.title}
                  </h3>
                  <p className="text-xs text-[#525B6B] leading-relaxed">{act.rationale}</p>
                </div>
                <div>
                  <button
                    type="button"
                    onClick={() => onNavigate(act.tab, act.actionCue)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium cursor-pointer ${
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
          </div>
        )}

        {/* Complete 6-Stage Interactive Roadmap (Non-Linear Overview) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2 border-t border-[#ECE9E2]">
          {progression.stages.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => onNavigate(st.tab)}
              className="text-left p-3.5 border border-[#E2DFD7] hover:border-[#1E3A5F] bg-white transition-colors cursor-pointer space-y-1"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                <span className="font-semibold text-[#171A21]">
                  {st.index} · {st.label}
                </span>
                <span
                  className={
                    st.status === "complete"
                      ? "text-[#2E5E4E] inline-flex items-center gap-1 font-semibold"
                      : st.status === "attention"
                      ? "text-[#92400E] font-semibold"
                      : st.status === "in_progress"
                      ? "text-[#1E3A5F]"
                      : "text-[#525B6B]"
                  }
                >
                  {st.status === "complete" ? (
                    <>
                      <Check className="w-3 h-3" /> Complete
                    </>
                  ) : st.status === "attention" ? (
                    st.attentionBadge || "Needs Review"
                  ) : st.status === "in_progress" ? (
                    "In Progress"
                  ) : (
                    "Not Started"
                  )}
                </span>
              </div>
              <p className="text-xs text-[#525B6B]">{st.summary}</p>
              {st.prerequisiteHint && (
                <p className="text-[11px] text-[#5B616E] italic">{st.prerequisiteHint}</p>
              )}
            </button>
          ))}
        </div>
      </section>

      {/* Primary Unmodified Plate + Evidentiary Separation Notice */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-7 bg-white border border-[#E2DFD7] p-6 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Primary Scene Plate · Unmodified Original
            </span>
            <button
              type="button"
              onClick={() => onNavigate("plates", primaryPhoto ? null : "upload-photo")}
              className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
            >
              {primaryPhoto ? "Open Plate Review →" : "Upload First Plate →"}
            </button>
          </div>
          {primaryPhoto ? (
            <>
              <div className="bg-[#F2F0EB] border border-[#E2DFD7] overflow-hidden">
                <img
                  src={primaryPhoto.image_url}
                  alt={`Primary unmodified scene plate ${primaryPhoto.ref}`}
                  className="w-full h-[310px] object-contain"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5B616E] font-mono">
                <span>
                  <RefLink refId={primaryPhoto.ref} onInspect={onInspectRef} /> · {primaryPhoto.room} ·{" "}
                  {primaryPhoto.width}×{primaryPhoto.height} px · EXIF {primaryPhoto.exif_orientation}
                </span>
                <span className={primaryPhoto.integrity_ok ? "text-[#166534]" : "text-[#991B1B]"}>
                  SHA-256 {primaryPhoto.sha256.slice(0, 12)}… · {primaryPhoto.integrity_ok ? "VERIFIED" : "MISMATCH"}
                </span>
              </div>
              <p className="text-xs text-[#5B616E] font-serif italic">{primaryPhoto.standpoint}</p>
            </>
          ) : (
            <div className="h-[260px] bg-[#FAF9F6] border border-dashed border-[#D4D0C5] flex flex-col items-center justify-center text-center p-6 space-y-3">
              <Upload className="w-6 h-6 text-[#5B616E]" />
              <div>
                <p className="text-sm font-medium text-[#171A21]">No scene photographs ingested yet</p>
                <p className="text-xs text-[#5B616E] mt-1 max-w-sm">
                  Upload unmodified PNG or JPEG photographs to begin visual review, exhibit cataloging, and planar spatial calibration.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("plates", "upload-photo")}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
              >
                Upload Scene Photograph
              </button>
            </div>
          )}
        </div>

        {/* Right Column: Evidentiary Separation Notice & Active Spatial Summary */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-[#F7F6F2] border border-[#D4D0C5] p-6 space-y-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Evidentiary Separation Protocol
            </h2>
            <p className="text-xs leading-relaxed text-[#374151]">
              Investigator authority governs every record. Visual detections stay{" "}
              <span className="font-mono text-[#92400E]">unreviewed</span> until confirmed, note
              extraction clearly separates{" "}
              <span className="font-mono text-[#1E3A5F]">auto_extracted</span> facts from{" "}
              <span className="font-mono text-[#2E5E4E]">investigator_reviewed</span> records, and
              the Assistant remains strictly read-only.
            </p>
            <div className="pt-2 border-t border-[#E2DFD7] grid grid-cols-3 gap-3 text-xs">
              <div>
                <div className="font-mono text-base font-semibold text-[#92400E] tabular-nums">{unreviewedCount}</div>
                <div className="text-[11px] text-[#5B616E]">Unreviewed Dets</div>
              </div>
              <div>
                <div className="font-mono text-base font-semibold text-[#5B616E] tabular-nums">{dismissedCount}</div>
                <div className="text-[11px] text-[#5B616E]">Dismissed Dets</div>
              </div>
              <div>
                <div className="font-mono text-base font-semibold text-[#92400E] tabular-nums">{pendingExtCount}</div>
                <div className="text-[11px] text-[#5B616E]">Flagged Context</div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#E2DFD7] p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
                Spatial Reconstruction Status
              </h2>
              <button
                type="button"
                onClick={() => onNavigate("spatial", workspace.planes.length === 0 ? "new-plane" : null)}
                className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
              >
                Open Spatial Studio →
              </button>
            </div>
            {workspace.planes.length === 0 ? (
              <p className="text-xs text-[#5B616E] leading-relaxed">
                No calibrated planes defined yet. Planar coordinates and metric distances are omitted until a surface is defined and calibrated.
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {workspace.planes.map((pl) => {
                  const rev = pl.revisions[pl.revisions.length - 1];
                  const cal = workspace.calibrations
                    .find((x) => x.calibration.plane_id === pl.plane.plane_id)
                    ?.revisions.slice(-1)[0];
                  return (
                    <div key={pl.plane.plane_id} className="pb-2.5 border-b border-[#E2DFD7] last:border-b-0 last:pb-0">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[#171A21]">
                          <RefLink refId={pl.plane.plane_id} onInspect={onInspectRef} /> · {pl.plane.name}
                        </span>
                        <span className="font-mono text-[11px] text-[#1E3A5F]">
                          {cal?.revision.quality_state ?? "uncalibrated"}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[#5B616E] mt-1">
                        {rev.calibration_state === "metric_calibrated"
                          ? `${rev.width_m?.toFixed(2)} m × ${rev.length_m?.toFixed(2)} m · ${workspace.measurements.length} saved measurement(s)`
                          : `Rectified Unscaled (aspect ${rev.aspect_ratio?.toFixed(2)}) · metrics suppressed`}
                      </p>
                    </div>
                  );
                })}
                <p className="text-[11px] text-[#92400E] bg-[#FCF8EE] border border-[#E6D3A3] px-3 py-2">
                  Synthetically verified via pinhole suite · Module 3 Phase S10 physical tape-measure validation remains PENDING.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Priority Open Questions & Field Verification Ledger */}
      <section className="bg-white border border-[#E2DFD7] p-8 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b border-[#171A21]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#1E3A5F]">
              Section 07 · Active Investigation Ledger
            </p>
            <h2 className="font-serif text-xl font-semibold text-[#171A21] mt-1">
              What Remains Unknown &amp; Field Verification Checklist
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setShowAddQuestion((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-[#D4D0C5] text-[#171A21] hover:border-[#1E3A5F] hover:text-[#1E3A5F] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Log Open Question
          </button>
        </div>

        {showAddQuestion && (
          <form onSubmit={handleAddQuestion} className="p-4 bg-[#FAF9F6] border border-[#E2DFD7] space-y-3">
            <input
              type="text"
              required
              placeholder="Open question title (e.g. Confirm hallway CCTV clock offset)"
              value={qTitle}
              onChange={(e) => setQTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                type="text"
                placeholder="Current evidentiary gap"
                value={qGap}
                onChange={(e) => setQGap(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
              <input
                type="text"
                placeholder="Recommended verification step"
                value={qStep}
                onChange={(e) => setQStep(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddQuestion(false)}
                className="px-3 py-1.5 text-xs text-[#5B616E] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
              >
                Save Open Question
              </button>
            </div>
          </form>
        )}

        {workspace.open_questions.length === 0 ? (
          <p className="text-sm text-[#5B616E]">
            No open field questions logged yet. Record unknowns or pending forensic follow-ups above so they are tracked in the dossier.
          </p>
        ) : (
          <div className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7]">
            {workspace.open_questions.map((q) => (
              <div key={q.question_id} className="py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-9 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#1E3A5F]">{q.question_id}</span>
                    <h3 className={`text-sm font-semibold ${q.resolved ? "line-through text-[#5B616E]" : "text-[#171A21]"}`}>
                      {q.title}
                    </h3>
                  </div>
                  <p className="text-xs text-[#374151]">
                    <span className="font-semibold text-[#171A21]">Current Gap:</span> {q.current_gap}
                  </p>
                  <p className="text-xs text-[#374151]">
                    <span className="font-semibold text-[#1E3A5F]">Recommended Step:</span> {q.recommended_step}
                  </p>
                  {q.related_refs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[#5B616E]">
                      <span>Sources:</span>
                      {q.related_refs.map((r) => (
                        <RefLink key={r} refId={r} onInspect={onInspectRef} />
                      ))}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-3 bg-[#FAF9F6] border border-[#E2DFD7] p-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleToggleQuestion(q.question_id, q.resolved)}
                    className="w-full flex items-center gap-2 text-left text-xs font-mono font-semibold cursor-pointer"
                  >
                    {q.resolved ? (
                      <CheckSquare className="w-4 h-4 text-[#166534] shrink-0" />
                    ) : (
                      <Square className="w-4 h-4 text-[#92400E] shrink-0" />
                    )}
                    <span className={q.resolved ? "text-[#166534]" : "text-[#92400E]"}>
                      {q.resolved ? "FOLLOW-UP COMPLETED" : "FOLLOW-UP OPEN"}
                    </span>
                  </button>
                  <div className="mt-2 pt-2 border-t border-[#E2DFD7] flex justify-between text-[11px] font-mono text-[#5B616E]">
                    <span>Date: {q.resolved_date ?? "____-__-__"}</span>
                    <span>Init: {q.resolved_initials ?? "____"}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
