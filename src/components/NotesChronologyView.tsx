import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import type {
  CaseWorkspacePayload,
  ConfirmedContextDTO,
  WorkspaceActionCue,
} from "../types.ts";
import { RefLink } from "./RefLink.tsx";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Users,
  X,
} from "lucide-react";

interface NotesChronologyViewProps {
  workspace: CaseWorkspacePayload;
  actionCue?: WorkspaceActionCue;
  onConsumeActionCue?: () => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

const CONTEXT_CATEGORIES = [
  "witness_statement",
  "observation",
  "temporal_information",
  "spatial_reference",
  "physical_evidence_note",
  "access_and_entry",
  "uncertainty",
  "procedural_action",
];

type ContextFilter =
  | "all"
  | "witness_statement"
  | "observation"
  | "uncertainty"
  | "temporal_information"
  | "evidence_access";

function formatRoleBadge(role?: string): string {
  switch (role) {
    case "interview":
      return "Interview";
    case "documentation":
      return "Documentation";
    case "reference_to_earlier_event":
      return "Prior Ref";
    default:
      return "Occurrence";
  }
}

function formatVerificationLabel(status?: string): {
  label: string;
  className: string;
} {
  if (status === "corroborated") {
    return {
      label: "Corroborated",
      className: "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/35",
    };
  }
  if (status === "investigator_reviewed") {
    return {
      label: "Verified",
      className: "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/35",
    };
  }
  return {
    label: "Auto-Extracted",
    className: "bg-[#F3F6FA] text-[#1E3A5F] border-[#1E3A5F]/25",
  };
}

export const NotesChronologyView: React.FC<NotesChronologyViewProps> = ({
  workspace,
  actionCue,
  onConsumeActionCue,
  onRefresh,
  onInspectRef,
  onError,
  onNotify,
}) => {
  const [busy, setBusy] = useState(false);
  const [extractingRef, setExtractingRef] = useState<string | null>(null);

  // New note form — open automatically when case has 0 notes
  const [showNewNote, setShowNewNote] = useState(workspace.notes.length === 0);
  const [newNoteType, setNewNoteType] = useState("observation");
  const [newNoteAuthor, setNewNoteAuthor] = useState(workspace.case.investigator);
  const [newNoteText, setNewNoteText] = useState("");

  // Edit note state
  const [editingNoteRef, setEditingNoteRef] = useState<string | null>(null);
  const [editNoteText, setEditNoteText] = useState("");
  const [expandedHistoryRef, setExpandedHistoryRef] = useState<string | null>(null);

  // Flagged candidate review inline forms (only when ungrounded/ambiguous items exist)
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctedText, setCorrectedText] = useState("");
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");

  // Inline edit state for auto-populated/active context entries
  const [editingCtxId, setEditingCtxId] = useState<string | null>(null);
  const [editCtxContent, setEditCtxContent] = useState("");
  const [editCtxCategory, setEditCtxCategory] = useState("observation");
  const [editCtxAttribution, setEditCtxAttribution] = useState("");
  const [editCtxTemporal, setEditCtxTemporal] = useState("");
  const [contextFilter, setContextFilter] = useState<ContextFilter>("all");

  const groqAvailable = Boolean(
    workspace.integrations?.groq_configured ?? workspace.analysis.groq_configured
  );
  const [useGroqExtract, setUseGroqExtract] = useState(true);

  // Manual confirmed context form
  const [showManualCtx, setShowManualCtx] = useState(false);
  const [manualCategory, setManualCategory] = useState("observation");
  const [manualSourceRef, setManualSourceRef] = useState(workspace.notes[0]?.ref ?? "");
  const [manualAttribution, setManualAttribution] = useState(workspace.case.investigator);
  const [manualTemporal, setManualTemporal] = useState("");
  const [manualContent, setManualContent] = useState("");

  useEffect(() => {
    setNewNoteAuthor(workspace.case.investigator);
    setManualAttribution(workspace.case.investigator);
    if (workspace.notes.length === 0) {
      setShowNewNote(true);
      setManualSourceRef("");
    } else if (!manualSourceRef || !workspace.notes.some((n) => n.ref === manualSourceRef)) {
      setManualSourceRef(workspace.notes[0].ref);
    }
  }, [workspace.case.case_id, workspace.case.investigator, workspace.notes]);

  useEffect(() => {
    if (actionCue === "new-note") {
      setShowNewNote(true);
      onConsumeActionCue?.();
    }
  }, [actionCue, onConsumeActionCue]);

  const pendingCandidates = useMemo(
    () => workspace.extraction_candidates.filter((c) => c.status === "pending"),
    [workspace.extraction_candidates]
  );

  const activeContext = useMemo(
    () => workspace.confirmed_context.filter((c) => c.status === "active"),
    [workspace.confirmed_context]
  );

  const filteredContext = useMemo(() => {
    if (contextFilter === "all") return activeContext;
    if (contextFilter === "evidence_access") {
      return activeContext.filter((c) =>
        ["physical_evidence_note", "access_and_entry", "spatial_reference", "procedural_action"].includes(
          c.category
        )
      );
    }
    return activeContext.filter((c) => c.category === contextFilter);
  }, [activeContext, contextFilter]);

  const entities = workspace.entities ?? [];
  const coverageMap = workspace.extraction_coverage ?? {};

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteText.trim()) return;
    setBusy(true);
    try {
      await api.createNote(workspace.case.case_id, {
        text: newNoteText.trim(),
        note_type: newNoteType,
        author: newNoteAuthor.trim() || workspace.case.investigator,
      });
      setNewNoteText("");
      setShowNewNote(false);
      await onRefresh();
      onNotify(
        "Field note saved (Revision 1). Click Extract Context & Timeline to automatically populate people, structured facts, and chronology."
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNoteEdit = async (noteRef: string) => {
    if (!editNoteText.trim()) return;
    setBusy(true);
    try {
      await api.editNote(workspace.case.case_id, noteRef, {
        text: editNoteText.trim(),
        author: workspace.case.investigator,
      });
      setEditingNoteRef(null);
      await onRefresh();
      onNotify(`${noteRef} appended as new immutable revision (prior revisions preserved).`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleExtractFromNote = async (noteRef: string) => {
    setBusy(true);
    setExtractingRef(noteRef);
    try {
      const res = await api.extractFromNote(workspace.case.case_id, noteRef, {
        use_groq: groqAvailable && useGroqExtract,
      });
      await onRefresh();
      const cov = res.coverage;
      const covNote =
        cov && cov.expected_temporal_count > 0
          ? ` · ${cov.covered_temporal_count}/${cov.expected_temporal_count} explicit timestamps covered`
          : "";
      const flaggedCount = res.flagged_count ?? res.candidates.length;
      const flaggedNote =
        flaggedCount > 0 ? ` · ${flaggedCount} item(s) flagged for review` : "";
      const populatedCount = res.auto_populated_count ?? res.confirmed_context?.length ?? 0;
      const entityCount = res.entities?.length ?? 0;
      const timelineCount = res.timeline?.length ?? 0;
      onNotify(
        `Extracted ${populatedCount} structured record(s), ${entityCount} individual(s), and ${timelineCount} chronological event(s) from ${noteRef}${covNote}${flaggedNote}.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setExtractingRef(null);
    }
  };

  const handleVerifyContext = async (ctx: ConfirmedContextDTO) => {
    setBusy(true);
    try {
      const nextStatus =
        ctx.verification_status === "investigator_reviewed"
          ? "corroborated"
          : "investigator_reviewed";
      await api.updateContext(workspace.case.case_id, ctx.context_id, {
        verification_status: nextStatus,
      });
      await onRefresh();
      onNotify(
        `${ctx.context_id} marked ${
          nextStatus === "corroborated" ? "corroborated" : "investigator verified"
        }.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startEditContext = (ctx: ConfirmedContextDTO) => {
    setEditingCtxId(ctx.context_id);
    setEditCtxContent(ctx.content);
    setEditCtxCategory(ctx.category);
    setEditCtxAttribution(ctx.attribution);
    setEditCtxTemporal(ctx.temporal_expression ?? "");
  };

  const handleSaveContextEdit = async (contextId: string) => {
    if (!editCtxContent.trim()) return;
    setBusy(true);
    try {
      await api.updateContext(workspace.case.case_id, contextId, {
        content: editCtxContent.trim(),
        category: editCtxCategory,
        attribution: editCtxAttribution.trim() || workspace.case.investigator,
        temporal_expression: editCtxTemporal.trim() || null,
        verification_status: "investigator_reviewed",
      });
      setEditingCtxId(null);
      await onRefresh();
      onNotify(`${contextId} updated and timeline synchronized.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawContext = async (contextId: string) => {
    setBusy(true);
    try {
      await api.withdrawContext(workspace.case.case_id, contextId, {
        reason: "Withdrawn by investigator during review",
      });
      await onRefresh();
      onNotify(`${contextId} withdrawn and chronology updated.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleReviewCandidate = async (
    candidateId: string,
    decision: "accept" | "correct" | "reject"
  ) => {
    setBusy(true);
    try {
      if (decision === "reject" && !rejectionReason.trim()) {
        onError("Provide a mandatory rejection reason.");
        setBusy(false);
        return;
      }
      await api.reviewCandidate(workspace.case.case_id, candidateId, {
        decision,
        corrected_content: decision === "correct" ? correctedText.trim() : undefined,
        rejection_reason: decision === "reject" ? rejectionReason.trim() : undefined,
      });
      setCorrectingId(null);
      setRejectingId(null);
      setRejectionReason("");
      await onRefresh();
      onNotify(
        decision === "reject"
          ? "Flagged item rejected and excluded from case records."
          : "Flagged item verified and added to case context and timeline."
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddManualContext = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualContent.trim()) return;
    setBusy(true);
    try {
      await api.addManualContext(workspace.case.case_id, {
        category: manualCategory,
        content: manualContent.trim(),
        source_ref: manualSourceRef.trim() || "investigator_entry",
        attribution: manualAttribution.trim() || workspace.case.investigator,
        temporal_expression: manualTemporal.trim() || undefined,
      });
      setManualContent("");
      setManualTemporal("");
      setShowManualCtx(false);
      await onRefresh();
      onNotify("Verified context entry added directly by investigator.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateTimeline = async () => {
    setBusy(true);
    try {
      await api.regenerateTimeline(workspace.case.case_id);
      await onRefresh();
      onNotify("Unified chronology refreshed from active case context.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Horizontal SVG Chronology Axis computation
  const timedEvents = useMemo(
    () => workspace.timeline.filter((t) => t.start_minutes !== null),
    [workspace.timeline]
  );

  const axisRange = useMemo(() => {
    if (timedEvents.length === 0) return { min: 1200, max: 1440 };
    const mins = timedEvents.map((e) => e.start_minutes!);
    const maxs = timedEvents.map((e) => e.end_minutes ?? e.start_minutes!);
    const lo = Math.min(...mins);
    const hi = Math.max(...maxs);
    const pad = Math.max(15, Math.round((hi - lo) * 0.1));
    return { min: Math.max(0, lo - pad), max: hi + pad };
  }, [timedEvents]);

  const toAxisX = (minute: number) => {
    const span = Math.max(1, axisRange.max - axisRange.min);
    return 58 + ((minute - axisRange.min) / span) * 764;
  };

  const fmtMin = (m: number) => {
    const wrapped = ((m % 1440) + 1440) % 1440;
    const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
    const mm = String(wrapped % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  };

  const renderFieldNotesSection = () => (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21] flex items-center gap-2">
          <FileText className="w-4 h-4 text-[#1E3A5F]" />
          Investigator Field Notes ({workspace.notes.length})
        </h3>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
          <label className="inline-flex items-center gap-1.5 text-[#171A21] cursor-pointer">
            <input
              type="checkbox"
              checked={groqAvailable && useGroqExtract}
              disabled={!groqAvailable}
              onChange={(e) => setUseGroqExtract(e.target.checked)}
            />
            <span>
              {groqAvailable
                ? "Holistic LLM + Deterministic Grounding"
                : "Deterministic NLP Extractor (Offline)"}
            </span>
          </label>
        </div>
      </div>

      {showNewNote && (
        <form
          onSubmit={handleCreateNote}
          className={`bg-white border p-5 space-y-3 ${
            workspace.notes.length === 0 ? "border-[#1E3A5F]" : "border-[#E2DFD7]"
          }`}
        >
          <div className="flex items-center justify-between">
            <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#1E3A5F] font-semibold">
              {workspace.notes.length === 0
                ? "Step 1 · Record Field Notes or Witness Statements"
                : "Record New Field Note (Immutable Revision 1)"}
            </p>
            {workspace.notes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowNewNote(false)}
                className="text-xs text-[#525B6B] cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-mono uppercase text-[#525B6B] mb-1">
                Note Type
              </label>
              <select
                value={newNoteType}
                onChange={(e) => setNewNoteType(e.target.value)}
                className="w-full px-2.5 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
              >
                <option value="observation">Scene Observation</option>
                <option value="witness_statement">Witness Statement</option>
                <option value="scene_log">Scene Log</option>
                <option value="general">General Note</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-mono uppercase text-[#525B6B] mb-1">
                Author
              </label>
              <input
                value={newNoteAuthor}
                onChange={(e) => setNewNoteAuthor(e.target.value)}
                placeholder="Investigator or officer name"
                className="w-full px-2.5 py-1.5 text-[12px] border border-[#E2DFD7] rounded-[2px]"
              />
            </div>
          </div>
          <textarea
            value={newNoteText}
            onChange={(e) => setNewNoteText(e.target.value)}
            rows={5}
            required
            placeholder="Write or paste full field notes, scene observations, witness statements, timestamps (exact or approximate), and open uncertainties..."
            className="w-full px-3 py-2 text-[13px] border border-[#E2DFD7] rounded-[2px] leading-relaxed"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[#525B6B]">
              After saving, click <strong>Extract Context &amp; Timeline</strong> to automatically populate Involved Individuals, Case Context, and the Chronological Timeline.
            </span>
            <button
              type="submit"
              disabled={busy}
              className="px-3.5 py-1.5 text-[12px] font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
            >
              Save Field Note
            </button>
          </div>
        </form>
      )}

      {workspace.notes.length > 0 && (
        <div className="grid grid-cols-1 gap-4">
          {workspace.notes.map((note) => {
            const cov = coverageMap[note.ref];
            const isExtracting = extractingRef === note.ref;
            return (
              <div key={note.ref} className="bg-white border border-[#E2DFD7] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE9E2] pb-2.5">
                  <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px]">
                    <RefLink refId={note.ref} onInspect={onInspectRef} />
                    <span className="px-1.5 py-0.5 bg-[#FAF9F6] border border-[#E2DFD7] text-[#171A21]">
                      Rev {note.revision}
                    </span>
                    <span className="uppercase text-[#525B6B]">
                      {note.note_type.replace(/_/g, " ")}
                    </span>
                    <span className="text-[#525B6B]">· {note.author}</span>
                    {cov && (
                      <span
                        className={`px-1.5 py-0.5 border text-[10px] ${
                          cov.is_complete
                            ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                            : "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                        }`}
                      >
                        {cov.expected_temporal_count > 0
                          ? `${cov.covered_temporal_count}/${cov.expected_temporal_count} timestamps captured`
                          : "Extracted"}
                        {cov.recovery_attempted ? " · recovery pass" : ""}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleExtractFromNote(note.ref)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-mono bg-[#1E3A5F] text-white hover:bg-[#152B47] rounded-[2px] disabled:opacity-50 cursor-pointer"
                    >
                      {isExtracting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      {isExtracting ? "Extracting…" : "Extract Context & Timeline"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteRef(note.ref);
                        setEditNoteText(note.text);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] hover:border-[#171A21] text-[#171A21] rounded-[2px] cursor-pointer"
                    >
                      <Edit3 className="w-3 h-3" /> Edit (New Rev)
                    </button>
                    {note.revisions.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistoryRef((cur) => (cur === note.ref ? null : note.ref))
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono text-[#525B6B] hover:text-[#171A21] cursor-pointer"
                      >
                        <History className="w-3 h-3" /> {note.revisions.length} Revs
                      </button>
                    )}
                  </div>
                </div>

                {editingNoteRef === note.ref ? (
                  <div className="space-y-2">
                    <textarea
                      value={editNoteText}
                      onChange={(e) => setEditNoteText(e.target.value)}
                      rows={5}
                      className="w-full px-3 py-2 text-[13px] border border-[#1E3A5F] rounded-[2px]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingNoteRef(null)}
                        className="px-3 py-1 text-[11px] border border-[#E2DFD7] rounded-[2px] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveNoteEdit(note.ref)}
                        className="px-3 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                      >
                        Append Rev {note.revision + 1}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[13px] text-[#171A21] leading-relaxed whitespace-pre-wrap max-h-[260px] overflow-y-auto pr-1">
                    {note.text}
                  </p>
                )}

                {expandedHistoryRef === note.ref && (
                  <div className="mt-3 pt-3 border-t border-[#ECE9E2] space-y-2">
                    <p className="font-mono text-[10px] uppercase text-[#525B6B]">
                      Immutable Revision History
                    </p>
                    {note.revisions.map((r) => (
                      <div
                        key={r.revision}
                        className="p-2.5 bg-[#FAF9F6] border border-[#ECE9E2] text-[12px] space-y-1"
                      >
                        <div className="flex justify-between font-mono text-[10px] text-[#525B6B] tabular-nums">
                          <span>
                            Rev {r.revision} · {r.edited_by} · {r.edited_at.slice(0, 19)}
                          </span>
                          <span>SHA-256: {r.sha256.slice(0, 12)}…</span>
                        </div>
                        <p className="text-[#171A21] whitespace-pre-wrap">{r.text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  // Only displayed when there are genuinely flagged/ungrounded items awaiting manual review
  const renderFlaggedQueue = () => {
    if (pendingCandidates.length === 0) return null;
    return (
      <div className="bg-white border border-[#92400E]/40">
        <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#FCF8EE] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#92400E] shrink-0 mt-0.5" />
            <div>
              <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#92400E]">
                Flagged Items Requiring Review ({pendingCandidates.length})
              </h3>
              <p className="text-[11.5px] text-[#5A2D0C] mt-0.5">
                Grounded records are already populated automatically. Only items that could not be
                strictly verified against source text appear here for optional review.
              </p>
            </div>
          </div>
        </div>
        <div className="divide-y divide-[#ECE9E2]">
          {pendingCandidates.map((cand) => (
            <div key={cand.candidate_id} className="p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span className="font-semibold text-[#171A21]">{cand.candidate_id}</span>
                  <span className="px-1.5 py-0.5 bg-[#FAF9F6] border border-[#E2DFD7] text-[#1E3A5F] uppercase text-[10px]">
                    {cand.category.replace(/_/g, " ")}
                  </span>
                  <RefLink refId={cand.note_ref} onInspect={onInspectRef} />
                  <span className="text-[#525B6B]">Rev {cand.note_revision}</span>
                </div>
                <span className="px-1.5 py-0.5 font-mono text-[10px] uppercase border rounded-[2px] bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30">
                  Flagged
                </span>
              </div>

              <p className="text-[13px] text-[#171A21]">{cand.content}</p>
              {cand.source_excerpt && (
                <blockquote className="text-[11.5px] font-mono text-[#525B6B] bg-[#FAF9F6] border border-[#ECE9E2] px-3 py-1.5">
                  Excerpt: “{cand.source_excerpt}”
                </blockquote>
              )}

              <div className="pt-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReviewCandidate(cand.candidate_id, "accept")}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-[#2E5E4E] text-white rounded-[2px] cursor-pointer"
                  >
                    <Check className="w-3 h-3" /> Accept
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCorrectingId(cand.candidate_id);
                      setCorrectedText(cand.content);
                      setRejectingId(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] text-[#171A21] rounded-[2px] cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" /> Correct &amp; Accept
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectingId(cand.candidate_id);
                      setCorrectingId(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-white border border-[#991B1B]/40 text-[#991B1B] rounded-[2px] cursor-pointer"
                  >
                    <X className="w-3 h-3" /> Dismiss
                  </button>
                </div>

                {correctingId === cand.candidate_id && (
                  <div className="flex gap-2">
                    <input
                      value={correctedText}
                      onChange={(e) => setCorrectedText(e.target.value)}
                      className="flex-1 px-2.5 py-1 text-[12px] border border-[#E2DFD7] rounded-[2px]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewCandidate(cand.candidate_id, "correct")}
                      className="px-3 py-1 text-[11px] font-mono bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                    >
                      Save Correction
                    </button>
                  </div>
                )}

                {rejectingId === cand.candidate_id && (
                  <div className="flex gap-2">
                    <input
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      placeholder="Mandatory dismissal reason..."
                      className="flex-1 px-2.5 py-1 text-[12px] border border-[#991B1B]/40 rounded-[2px]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewCandidate(cand.candidate_id, "reject")}
                      className="px-3 py-1 text-[11px] font-mono bg-[#991B1B] text-white rounded-[2px] cursor-pointer"
                    >
                      Confirm Dismiss
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const isEmptyChronology = workspace.timeline.length === 0 && activeContext.length === 0;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#525B6B]">
            04 · Field Notes, Structured Context &amp; Unified Chronology
          </p>
          <h2 className="font-serif text-[24px] font-semibold tracking-tight text-[#171A21] mt-1">
            Notes, Involved Individuals &amp; Timeline
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNewNote((s) => !s)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-[#E2DFD7] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Field Note
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleRegenerateTimeline}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-[#1E3A5F] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Timeline
          </button>
        </div>
      </div>

      {/* When empty, put Field Notes FIRST for natural zero-friction onboarding */}
      {isEmptyChronology && (
        <>
          {renderFlaggedQueue()}
          {renderFieldNotesSection()}
        </>
      )}

      {/* Involved Individuals Directory (auto-populated from holistic extraction) */}
      {entities.length > 0 && (
        <div className="bg-white border border-[#E2DFD7]">
          <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21] flex items-center gap-2">
              <Users className="w-4 h-4 text-[#1E3A5F]" />
              Involved Individuals ({entities.length})
            </h3>
            <span className="font-mono text-[10px] text-[#525B6B]">
              Canonicalized across notes &amp; linked to source provenance
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 divide-y md:divide-y-0 md:gap-px bg-[#ECE9E2]">
            {entities.map((ent) => (
              <div key={ent.entity_id} className="bg-white p-4 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[#171A21]">
                      {ent.canonical_name}
                    </div>
                    {ent.aliases.length > 0 && (
                      <div className="text-[11px] font-mono text-[#525B6B]">
                        Also referenced as: {ent.aliases.join(", ")}
                      </div>
                    )}
                  </div>
                  <span className="px-1.5 py-0.5 font-mono text-[10px] uppercase bg-[#FAF9F6] border border-[#E2DFD7] text-[#1E3A5F] shrink-0">
                    {ent.role}
                  </span>
                </div>
                {ent.attributes.length > 0 && (
                  <ul className="text-[12px] text-[#374151] space-y-0.5 pt-1">
                    {ent.attributes.slice(0, 3).map((attr, idx) => (
                      <li key={idx} className="leading-snug">
                        • {attr}
                      </li>
                    ))}
                  </ul>
                )}
                {ent.source_ref && (
                  <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono text-[#525B6B]">
                    <span>Source:</span>
                    <RefLink refId={ent.source_ref} onInspect={onInspectRef} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Flagged items banner (only shown if any items need review) */}
      {!isEmptyChronology && renderFlaggedQueue()}

      {/* Horizontal Vector Chronology Diagram */}
      <div className="bg-white border border-[#E2DFD7] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#1E3A5F]" />
            <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
              Unified Chronological Axis ({workspace.timeline.length} Events)
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono text-[10px] text-[#525B6B]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#1E3A5F] inline-block" /> Exact
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-white border-2 border-[#92400E] inline-block" />{" "}
              Approximate
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-2.5 hatch-unresolved border border-[#92400E]/50 inline-block" />{" "}
              Interval / Window
            </span>
          </div>
        </div>

        {timedEvents.length === 0 ? (
          <p className="text-[13px] text-[#525B6B] py-3">
            Record a field note above and click <strong>Extract Context &amp; Timeline</strong> to
            automatically populate the chronological sequence (interleaving exact, approximate, and
            interval timestamps strictly in chronological order).
          </p>
        ) : (
          <div className="overflow-x-auto">
            <svg viewBox="0 0 880 226" className="w-full min-w-[680px] h-auto">
              <defs>
                <pattern
                  id="ochreHatch"
                  width="8"
                  height="8"
                  patternTransform="rotate(45 0 0)"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="8" height="8" fill="#FCF8EE" />
                  <line
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="8"
                    stroke="#92400E"
                    strokeWidth="1.2"
                    strokeOpacity="0.35"
                  />
                </pattern>
              </defs>

              <line x1="54" y1="112" x2="826" y2="112" stroke="#171A21" strokeWidth="1.5" />

              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const m = Math.round(axisRange.min + frac * (axisRange.max - axisRange.min));
                const x = toAxisX(m);
                return (
                  <g key={frac}>
                    <line x1={x} y1="106" x2={x} y2="118" stroke="#525B6B" strokeWidth="1" />
                    <text
                      x={x}
                      y="132"
                      textAnchor="middle"
                      fontSize="9.5"
                      fontFamily="'IBM Plex Mono', monospace"
                      fill="#7A8291"
                    >
                      {fmtMin(m)}
                    </text>
                  </g>
                );
              })}

              {timedEvents.map((ev) => {
                if (ev.end_minutes === null || ev.end_minutes <= ev.start_minutes!) return null;
                const x1 = toAxisX(ev.start_minutes!);
                const x2 = toAxisX(ev.end_minutes);
                return (
                  <g
                    key={`win-${ev.ref}`}
                    onClick={() => onInspectRef(ev.ref)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={x1}
                      y="96"
                      width={Math.max(10, x2 - x1)}
                      height="16"
                      fill={ev.is_unresolved_window ? "url(#ochreHatch)" : "#E9EEF5"}
                      stroke={ev.is_unresolved_window ? "#92400E" : "#1E3A5F"}
                      strokeWidth="1"
                    />
                  </g>
                );
              })}

              {(() => {
                // 6 staggered tiers alternating above (82, 58, 34) and below (158, 182, 206) so dense clusters never collide
                const laneY = [82, 158, 58, 182, 34, 206];
                const lanesLastRight = laneY.map(() => -Infinity);
                return timedEvents.map((ev) => {
                  const x = toAxisX(ev.start_minutes!);
                  const shortTime =
                    ev.time_label.match(/\d{1,2}:\d{2}(?:\s*[–-]\s*\d{1,2}:\d{2})?/)?.[0] ??
                    ev.time_label.slice(0, 14);
                  const prefix = ev.precision === "approximate" ? "~" : "";
                  const text = `${ev.ref.replace("timeline.", "")} ${prefix}${shortTime}`;
                  const estHalfW = Math.max(36, text.length * 3.4);
                  let laneIdx = 0;
                  let placed = false;
                  for (let i = 0; i < lanesLastRight.length; i++) {
                    if (x - estHalfW > lanesLastRight[i] + 8) {
                      laneIdx = i;
                      placed = true;
                      break;
                    }
                  }
                  if (!placed) {
                    laneIdx = lanesLastRight.indexOf(Math.min(...lanesLastRight));
                  }
                  const labelX = Math.max(
                    estHalfW + 8,
                    Math.min(872 - estHalfW, Math.max(x, lanesLastRight[laneIdx] + estHalfW + 8))
                  );
                  lanesLastRight[laneIdx] = labelX + estHalfW;
                  const staggerY = laneY[laneIdx];
                  const isBelow = staggerY > 112;
                  const isApprox = ev.precision === "approximate";
                  return (
                    <g
                      key={ev.ref}
                      onClick={() => onInspectRef(ev.ref)}
                      className="cursor-pointer"
                    >
                      <line
                        x1={x}
                        y1="112"
                        x2={labelX}
                        y2={isBelow ? staggerY - 10 : staggerY + 4}
                        stroke={isApprox || ev.is_unresolved_window ? "#92400E" : "#1E3A5F"}
                        strokeWidth="1"
                        strokeDasharray={isApprox || ev.is_unresolved_window ? "2 2" : undefined}
                      />
                      <circle
                        cx={x}
                        cy="112"
                        r="4.5"
                        fill={isApprox ? "#FFFFFF" : ev.is_unresolved_window ? "#92400E" : "#1E3A5F"}
                        stroke={isApprox ? "#92400E" : "#FFFFFF"}
                        strokeWidth={isApprox ? "2" : "1.5"}
                      />
                      <text
                        x={labelX}
                        y={staggerY}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontWeight="600"
                        fontFamily="'IBM Plex Mono', monospace"
                        fill="#171A21"
                      >
                        {text}
                      </text>
                    </g>
                  );
                });
              })()}
            </svg>
          </div>
        )}
      </div>

      {/* 2-Column Editorial Split: Chronological Event Sequence + Structured Case Context */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-[#E2DFD7]">
          <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
              Chronological Event Sequence ({workspace.timeline.length})
            </h3>
            <span className="font-mono text-[10px] text-[#525B6B]">
              True chronological order (exact, approximate &amp; interval interleaved)
            </span>
          </div>
          <div className="divide-y divide-[#ECE9E2]">
            {workspace.timeline.length === 0 ? (
              <div className="p-6 text-[13px] text-[#525B6B]">
                No chronological events recorded yet.
              </div>
            ) : (
              workspace.timeline.map((ev) => (
                <div
                  key={ev.ref}
                  className={`p-4 flex items-start gap-4 ${
                    ev.is_unresolved_window ? "hatch-unresolved" : "bg-white"
                  }`}
                >
                  <div className="w-36 shrink-0 space-y-1">
                    <div className="font-mono text-[12px] font-semibold tabular-nums text-[#171A21]">
                      {ev.time_label}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RefLink refId={ev.ref} onInspect={onInspectRef} />
                      <span
                        className={`px-1 py-0.5 font-mono text-[9.5px] uppercase border ${
                          ev.precision === "approximate"
                            ? "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                            : ev.precision === "interval"
                            ? "bg-[#F5F3EE] text-[#525B6B] border-[#D4D0C5]"
                            : "bg-[#F3F6FA] text-[#1E3A5F] border-[#1E3A5F]/25"
                        }`}
                      >
                        {ev.precision}
                      </span>
                    </div>
                    <div className="font-mono text-[9.5px] uppercase tracking-[0.04em] text-[#525B6B]">
                      {formatRoleBadge(ev.event_time_role ?? undefined)}
                    </div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] text-[#171A21] leading-relaxed">{ev.description}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] font-mono text-[#525B6B]">
                      {ev.attribution && <span>Attribution: {ev.attribution}</span>}
                      {ev.source_ref && (
                        <span>
                          Source: <RefLink refId={ev.source_ref} onInspect={onInspectRef} />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Structured Case Context with inline Verify / Edit / Withdraw */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-[#E2DFD7]">
            <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
                Case Context ({activeContext.length})
              </h3>
              <button
                type="button"
                onClick={() => setShowManualCtx((s) => !s)}
                className="text-[11px] font-mono text-[#1E3A5F] hover:underline cursor-pointer"
              >
                + Add Entry
              </button>
            </div>

            {/* Category filter strip */}
            {activeContext.length > 0 && (
              <div className="px-4 py-2 border-b border-[#ECE9E2] bg-[#FAF9F6] flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", `All (${activeContext.length})`],
                    [
                      "witness_statement",
                      `Witness (${activeContext.filter((c) => c.category === "witness_statement").length})`,
                    ],
                    [
                      "observation",
                      `Obs (${activeContext.filter((c) => c.category === "observation").length})`,
                    ],
                    [
                      "uncertainty",
                      `Uncertainties (${activeContext.filter((c) => c.category === "uncertainty").length})`,
                    ],
                    [
                      "temporal_information",
                      `Temporal (${activeContext.filter((c) => c.category === "temporal_information").length})`,
                    ],
                    [
                      "evidence_access",
                      `Scene/Evid (${
                        activeContext.filter((c) =>
                          [
                            "physical_evidence_note",
                            "access_and_entry",
                            "spatial_reference",
                            "procedural_action",
                          ].includes(c.category)
                        ).length
                      })`,
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setContextFilter(key)}
                    className={`px-2 py-0.5 text-[10.5px] font-mono border cursor-pointer transition-colors ${
                      contextFilter === key
                        ? "bg-[#1E3A5F] text-white border-[#1E3A5F]"
                        : "bg-white text-[#525B6B] border-[#E2DFD7] hover:text-[#171A21]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {showManualCtx && (
              <form
                onSubmit={handleAddManualContext}
                className="p-4 bg-[#FAF9F6] border-b border-[#E2DFD7] space-y-2.5"
              >
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={manualCategory}
                    onChange={(e) => setManualCategory(e.target.value)}
                    className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                  >
                    {CONTEXT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                  {workspace.notes.length > 0 ? (
                    <select
                      value={manualSourceRef}
                      onChange={(e) => setManualSourceRef(e.target.value)}
                      className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                    >
                      {workspace.notes.map((n) => (
                        <option key={n.ref} value={n.ref}>
                          {n.ref}
                        </option>
                      ))}
                      <option value="investigator_entry">Direct investigator entry</option>
                    </select>
                  ) : (
                    <input
                      value={manualSourceRef}
                      onChange={(e) => setManualSourceRef(e.target.value)}
                      placeholder="Source ref (optional)"
                      className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                    />
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={manualAttribution}
                    onChange={(e) => setManualAttribution(e.target.value)}
                    placeholder="Attribution / Speaker"
                    className="px-2 py-1 text-[11px] bg-white border border-[#E2DFD7] rounded-[2px]"
                  />
                  <input
                    value={manualTemporal}
                    onChange={(e) => setManualTemporal(e.target.value)}
                    placeholder="Time expr (e.g. Approx. 20:50)"
                    className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] rounded-[2px]"
                  />
                </div>
                <textarea
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  rows={2}
                  required
                  placeholder="Verified investigative fact, witness statement, or open uncertainty..."
                  className="w-full px-2.5 py-1.5 text-[12px] bg-white border border-[#E2DFD7] rounded-[2px]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowManualCtx(false)}
                    className="px-2.5 py-1 text-[11px] border border-[#E2DFD7] bg-white rounded-[2px] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-3 py-1 text-[11px] font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                  >
                    Save Verified Entry
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-[#ECE9E2] max-h-[540px] overflow-y-auto">
              {filteredContext.length === 0 ? (
                <div className="p-5 text-[12px] text-[#525B6B]">
                  {activeContext.length === 0
                    ? "No structured case context yet. Click Extract Context & Timeline on any field note to auto-populate."
                    : "No entries match this category filter."}
                </div>
              ) : (
                filteredContext.map((ctx) => {
                  const ver = formatVerificationLabel(ctx.verification_status);
                  const isEditing = editingCtxId === ctx.context_id;
                  return (
                    <div key={ctx.context_id} className="p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`font-mono text-[9.5px] uppercase px-1.5 py-0.5 border ${
                              ctx.category === "uncertainty"
                                ? "bg-[#FCF8EE] border-[#92400E]/35 text-[#92400E]"
                                : "bg-[#FAF9F6] border-[#E2DFD7] text-[#1E3A5F]"
                            }`}
                          >
                            {ctx.category.replace(/_/g, " ")}
                          </span>
                          <span className={`font-mono text-[9.5px] uppercase px-1.5 py-0.5 border ${ver.className}`}>
                            {ver.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <RefLink refId={ctx.source_ref} onInspect={onInspectRef} />
                          {ctx.verification_status !== "corroborated" && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVerifyContext(ctx)}
                              title={
                                ctx.verification_status === "investigator_reviewed"
                                  ? "Mark corroborated"
                                  : "Verify extracted record"
                              }
                              className="inline-flex items-center gap-0.5 text-[10px] font-mono text-[#2E5E4E] hover:underline cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              {ctx.verification_status === "investigator_reviewed"
                                ? "Corroborate"
                                : "Verify"}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              isEditing ? setEditingCtxId(null) : startEditContext(ctx)
                            }
                            className="text-[10px] font-mono text-[#1E3A5F] hover:underline cursor-pointer disabled:opacity-50"
                          >
                            {isEditing ? "Close" : "Edit"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleWithdrawContext(ctx.context_id)}
                            className="text-[10px] font-mono text-[#991B1B] hover:underline cursor-pointer disabled:opacity-50"
                          >
                            Withdraw
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="p-2.5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-2 mt-1">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={editCtxCategory}
                              onChange={(e) => setEditCtxCategory(e.target.value)}
                              className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7]"
                            >
                              {CONTEXT_CATEGORIES.map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat.replace(/_/g, " ")}
                                </option>
                              ))}
                            </select>
                            <input
                              value={editCtxTemporal}
                              onChange={(e) => setEditCtxTemporal(e.target.value)}
                              placeholder="Temporal expression"
                              className="px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7]"
                            />
                          </div>
                          <input
                            value={editCtxAttribution}
                            onChange={(e) => setEditCtxAttribution(e.target.value)}
                            placeholder="Attribution / Speaker"
                            className="w-full px-2 py-1 text-[11px] bg-white border border-[#E2DFD7]"
                          />
                          <textarea
                            value={editCtxContent}
                            onChange={(e) => setEditCtxContent(e.target.value)}
                            rows={2}
                            className="w-full px-2 py-1 text-[12px] bg-white border border-[#E2DFD7]"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingCtxId(null)}
                              className="px-2 py-0.5 text-[10.5px] border border-[#E2DFD7] bg-white cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleSaveContextEdit(ctx.context_id)}
                              className="px-2.5 py-0.5 text-[10.5px] font-mono bg-[#1E3A5F] text-white cursor-pointer"
                            >
                              Save &amp; Verify
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-[12.5px] text-[#171A21] leading-relaxed">
                            {ctx.content}
                          </p>
                          <div className="text-[11px] font-mono text-[#525B6B] flex flex-wrap gap-3">
                            <span>{ctx.attribution}</span>
                            {ctx.temporal_expression && (
                              <span>
                                Time: {ctx.temporal_expression}
                                {ctx.temporal_precision === "approximate" ? " (approx)" : ""}
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* When timeline already exists, render Field Notes cleanly below */}
      {!isEmptyChronology && renderFieldNotesSection()}
    </div>
  );
};
