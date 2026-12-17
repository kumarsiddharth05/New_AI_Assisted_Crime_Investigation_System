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
  ShieldCheck,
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

const CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "witness_statement", label: "Witness statement" },
  { value: "observation", label: "Observation" },
  { value: "temporal_information", label: "Time & sequence" },
  { value: "spatial_reference", label: "Location & layout" },
  { value: "physical_evidence_note", label: "Physical evidence" },
  { value: "access_and_entry", label: "Entry & access" },
  { value: "uncertainty", label: "Uncertainty / gap" },
  { value: "procedural_action", label: "Follow-up / action" },
];

function formatCategoryLabel(category: string): string {
  return (
    CATEGORY_OPTIONS.find((c) => c.value === category)?.label ??
    category.replace(/_/g, " ")
  );
}

type ContextFilter =
  | "all"
  | "witness_statement"
  | "observation"
  | "uncertainty"
  | "temporal_information"
  | "evidence_access";

type NoteTabType = "observation" | "witness_statement" | "general";

const NOTE_TYPE_TABS: Array<{ value: NoteTabType; label: string; placeholder: string }> = [
  {
    value: "observation",
    label: "Scene Observation",
    placeholder: "Record scene observations, room conditions, and physical layout...",
  },
  {
    value: "witness_statement",
    label: "Witness Statement",
    placeholder: "Record witness accounts, quotes, and reported times...",
  },
  {
    value: "general",
    label: "General Note",
    placeholder: "Record dispatch context, follow-ups, or general notes...",
  },
];

function isCaseInvestigatorName(name: string, investigator: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/^(det\.?|detective|sgt\.?|sergeant|lt\.?|lieutenant|capt\.?|captain|ofc\.?|officer|insp\.?|inspector|investigator|dr\.?)\s+/i, "")
      .replace(/[^a-z\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const a = norm(name);
  const b = norm(investigator);
  if (!a || !b) return false;
  return a === b;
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
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [extractingRef, setExtractingRef] = useState<string | null>(null);

  // New note form — open automatically when case has 0 notes
  const [showNewNote, setShowNewNote] = useState(workspace.notes.length === 0);
  const [activeNoteTab, setActiveNoteTab] = useState<NoteTabType>("observation");
  const [newNoteAuthor, setNewNoteAuthor] = useState(workspace.case.investigator);
  const [noteDrafts, setNoteDrafts] = useState<Record<NoteTabType, string>>({
    observation: "",
    witness_statement: "",
    general: "",
  });

  // Edit note state
  const [editingNoteRef, setEditingNoteRef] = useState<string | null>(null);
  const [editNoteText, setEditNoteText] = useState("");
  const [expandedHistoryRef, setExpandedHistoryRef] = useState<string | null>(null);

  // Flagged candidate review inline forms (only shown when flagged items exist)
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctedText, setCorrectedText] = useState("");
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");

  // Inline edit state for context entries
  const [editingCtxId, setEditingCtxId] = useState<string | null>(null);
  const [editCtxContent, setEditCtxContent] = useState("");
  const [editCtxCategory, setEditCtxCategory] = useState("observation");
  const [editCtxAttribution, setEditCtxAttribution] = useState("");
  const [editCtxTemporal, setEditCtxTemporal] = useState("");
  const [contextFilter, setContextFilter] = useState<ContextFilter>("all");

  const groqAvailable = Boolean(
    workspace.integrations?.groq_configured ?? workspace.analysis.groq_configured
  );

  // Manual fact form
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

  const unverifiedContextCount = useMemo(
    () =>
      activeContext.filter(
        (c) =>
          c.verification_status !== "investigator_reviewed" &&
          c.verification_status !== "corroborated"
      ).length,
    [activeContext]
  );

  const filteredContext = useMemo(() => {
    if (contextFilter === "all") return activeContext;
    if (contextFilter === "evidence_access") {
      return activeContext.filter((c) =>
        [
          "physical_evidence_note",
          "access_and_entry",
          "spatial_reference",
          "procedural_action",
        ].includes(c.category)
      );
    }
    return activeContext.filter((c) => c.category === contextFilter);
  }, [activeContext, contextFilter]);

  const entities = useMemo(
    () =>
      (workspace.entities ?? []).filter(
        (ent) => !isCaseInvestigatorName(ent.canonical_name, workspace.case.investigator)
      ),
    [workspace.entities, workspace.case.investigator]
  );

  const orderedNotes = useMemo(() => [...workspace.notes].reverse(), [workspace.notes]);
  const hasAnyNoteDraft = NOTE_TYPE_TABS.some((t) => noteDrafts[t.value].trim().length > 0);
  const activeTabMeta = NOTE_TYPE_TABS.find((t) => t.value === activeNoteTab) ?? NOTE_TYPE_TABS[0];

  // Save note AND automatically extract people, key facts, and timeline in one step
  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const filledTabs = NOTE_TYPE_TABS.filter((t) => noteDrafts[t.value].trim().length > 0);
    if (filledTabs.length === 0) return;

    const combinedText =
      filledTabs.length === 1
        ? noteDrafts[filledTabs[0].value].trim()
        : filledTabs
            .map((t) => `## ${t.label}\n${noteDrafts[t.value].trim()}`)
            .join("\n\n");
    const submitType: NoteTabType = noteDrafts[activeNoteTab].trim()
      ? activeNoteTab
      : filledTabs[0].value;

    setBusy(true);
    setBusyLabel("Saving & verifying case notes…");
    try {
      const created = (await api.createNote(workspace.case.case_id, {
        text: combinedText,
        note_type: submitType,
        author: newNoteAuthor.trim() || workspace.case.investigator,
      })) as { note?: { ref?: string } };
      setNoteDrafts({ observation: "", witness_statement: "", general: "" });
      setShowNewNote(false);

      const noteRef = created?.note?.ref;
      if (noteRef) {
        try {
          const res = await api.extractFromNote(workspace.case.case_id, noteRef, {
            use_groq: groqAvailable,
          });
          await onRefresh();
          const peopleCount = res.entities?.length ?? 0;
          const eventCount = res.timeline?.length ?? 0;
          const factCount = res.auto_populated_count ?? res.confirmed_context?.length ?? 0;
          onNotify(
            `Note saved — found ${peopleCount} people, ${eventCount} timeline event(s), and ${factCount} key fact(s).`
          );
          return;
        } catch {
          await onRefresh();
          onNotify("Note saved. Click Re-analyze on the note if you want to retry extraction.");
          return;
        }
      }
      await onRefresh();
      onNotify("Note saved.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setBusyLabel(null);
    }
  };

  // Save note edit AND automatically refresh extracted people/timeline
  const handleSaveNoteEdit = async (noteRef: string) => {
    if (!editNoteText.trim()) return;
    setBusy(true);
    setBusyLabel("Updating & verifying case notes…");
    try {
      await api.editNote(workspace.case.case_id, noteRef, {
        text: editNoteText.trim(),
        author: workspace.case.investigator,
      });
      setEditingNoteRef(null);
      try {
        await api.extractFromNote(workspace.case.case_id, noteRef, {
          use_groq: groqAvailable,
        });
        await onRefresh();
        onNotify("Note updated and timeline refreshed.");
      } catch {
        await onRefresh();
        onNotify("Note updated.");
      }
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setBusyLabel(null);
    }
  };

  const handleReanalyzeNote = async (noteRef: string) => {
    setBusy(true);
    setBusyLabel(`Verifying & analyzing ${noteRef}…`);
    setExtractingRef(noteRef);
    try {
      const res = await api.extractFromNote(workspace.case.case_id, noteRef, {
        use_groq: groqAvailable,
      });
      await onRefresh();
      const peopleCount = res.entities?.length ?? 0;
      const eventCount = res.timeline?.length ?? 0;
      const factCount = res.auto_populated_count ?? res.confirmed_context?.length ?? 0;
      onNotify(
        `Updated from ${noteRef}: ${peopleCount} people, ${eventCount} timeline event(s), and ${factCount} key fact(s).`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setBusyLabel(null);
      setExtractingRef(null);
    }
  };

  const handleVerifyContext = async (ctx: ConfirmedContextDTO) => {
    setBusy(true);
    try {
      await api.updateContext(workspace.case.case_id, ctx.context_id, {
        verification_status: "investigator_reviewed",
      });
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAllContext = async () => {
    setBusy(true);
    try {
      const res = await api.verifyAllContext(workspace.case.case_id);
      await onRefresh();
      onNotify(`Verified ${res.verified_count} key fact${res.verified_count === 1 ? "" : "s"}.`);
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
      onNotify("Entry updated.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveContext = async (contextId: string) => {
    setBusy(true);
    try {
      await api.withdrawContext(workspace.case.case_id, contextId, {
        reason: "Removed by investigator",
      });
      await onRefresh();
      onNotify("Entry removed.");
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
      await api.reviewCandidate(workspace.case.case_id, candidateId, {
        decision,
        corrected_content: decision === "correct" ? correctedText.trim() : undefined,
        rejection_reason:
          decision === "reject" ? rejectionReason.trim() || "Dismissed by investigator" : undefined,
      });
      setCorrectingId(null);
      setRejectingId(null);
      setRejectionReason("");
      await onRefresh();
      onNotify(decision === "reject" ? "Item dismissed." : "Item added to case facts.");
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
      onNotify("Entry added.");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const renderFieldNotesSection = () => (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-serif text-xl font-semibold text-[#171A21] flex items-center gap-2">
          <FileText className="w-4 h-4 text-[#1E3A5F]" />
          Field Notes ({workspace.notes.length})
        </h2>
      </div>

      {showNewNote && (
        <form
          onSubmit={handleCreateNote}
          className={`bg-white border p-5 space-y-3.5 ${
            workspace.notes.length === 0 ? "border-[#1E3A5F]" : "border-[#E2DFD7]"
          }`}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#171A21]">
              {workspace.notes.length === 0 ? "Add your first field note" : "New Field Note"}
            </h3>
            {workspace.notes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowNewNote(false)}
                className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <span className="block text-xs text-[#525B6B]">Note Type</span>
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Note type">
                {NOTE_TYPE_TABS.map((tab) => {
                  const isActive = activeNoteTab === tab.value;
                  const hasContent = noteDrafts[tab.value].trim().length > 0;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveNoteTab(tab.value)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border rounded-[2px] transition-colors cursor-pointer ${
                        isActive
                          ? "bg-[#1E3A5F] text-white border-[#1E3A5F] font-medium"
                          : "bg-[#FAF9F6] text-[#374151] border-[#D4D0C5] hover:border-[#1E3A5F]"
                      }`}
                    >
                      <span>{tab.label}</span>
                      {hasContent && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isActive ? "bg-white" : "bg-[#1E3A5F]"
                          }`}
                          title="Has draft content"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="w-full sm:w-56">
              <label className="block text-xs text-[#525B6B] mb-1">Author</label>
              <input
                value={newNoteAuthor}
                onChange={(e) => setNewNoteAuthor(e.target.value)}
                placeholder="Investigator name"
                className="w-full px-2.5 py-1.5 text-xs border border-[#D4D0C5] rounded-[2px]"
              />
            </div>
          </div>
          <textarea
            value={noteDrafts[activeNoteTab]}
            onChange={(e) =>
              setNoteDrafts((prev) => ({
                ...prev,
                [activeNoteTab]: e.target.value,
              }))
            }
            rows={5}
            placeholder={activeTabMeta.placeholder}
            className="w-full px-3 py-2 text-[13px] border border-[#D4D0C5] rounded-[2px] leading-relaxed focus:outline-none focus:border-[#1E3A5F]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[#525B6B]">
              Each note type keeps its own draft. Saving automatically updates people, key facts, and the timeline.
            </span>
            <button
              type="submit"
              disabled={busy || !hasAnyNoteDraft}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {busyLabel ?? "Save Note"}
            </button>
          </div>
        </form>
      )}

      {orderedNotes.length > 0 && (
        <div className="grid grid-cols-1 gap-4">
          {orderedNotes.map((note) => {
            const isExtracting = extractingRef === note.ref;
            return (
              <div key={note.ref} className="bg-white border border-[#E2DFD7] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE9E2] pb-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#525B6B]">
                    <RefLink refId={note.ref} onInspect={onInspectRef} />
                    <span>·</span>
                    <span className="capitalize text-[#171A21] font-medium">
                      {note.note_type.replace(/_/g, " ")}
                    </span>
                    <span>·</span>
                    <span>{note.author}</span>
                    {note.revision > 1 && (
                      <>
                        <span>·</span>
                        <span className="font-mono text-[11px]">Edited ({note.revision})</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReanalyzeNote(note.ref)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] disabled:opacity-50 cursor-pointer"
                    >
                      {isExtracting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      {isExtracting ? "Verifying…" : "Re-analyze"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteRef(note.ref);
                        setEditNoteText(note.text);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] cursor-pointer"
                    >
                      <Edit3 className="w-3 h-3" /> Edit
                    </button>
                    {note.revisions.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHistoryRef((cur) => (cur === note.ref ? null : note.ref))
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
                      >
                        <History className="w-3 h-3" /> History ({note.revisions.length})
                      </button>
                    )}
                  </div>
                </div>

                {editingNoteRef === note.ref ? (
                  <div className="space-y-2.5">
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
                        className="px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveNoteEdit(note.ref)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                      >
                        {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                        Save Update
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
                    <p className="text-xs font-medium text-[#525B6B]">Previous Versions</p>
                    {note.revisions.map((r) => (
                      <div
                        key={r.revision}
                        className="p-3 bg-[#FAF9F6] border border-[#ECE9E2] text-xs space-y-1"
                      >
                        <div className="flex justify-between font-mono text-[11px] text-[#525B6B]">
                          <span>
                            Version {r.revision} · {r.edited_by}
                          </span>
                          <span>{r.edited_at.replace("T", " ").slice(0, 16)}</span>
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

  // Only shown if any items were genuinely flagged for review
  const renderFlaggedQueue = () => {
    if (pendingCandidates.length === 0) return null;
    return (
      <div className="bg-white border border-[#92400E]/40">
        <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#FCF8EE] flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-[#92400E] shrink-0" />
          <p className="text-xs text-[#5A2D0C]">
            <strong className="text-[#92400E]">
              {pendingCandidates.length} item{pendingCandidates.length === 1 ? "" : "s"} need a
              quick check
            </strong>{" "}
            before joining the timeline.
          </p>
        </div>
        <div className="divide-y divide-[#ECE9E2]">
          {pendingCandidates.map((cand) => (
            <div key={cand.candidate_id} className="p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#525B6B]">
                <span>{formatCategoryLabel(cand.category)}</span>
                <RefLink refId={cand.note_ref} onInspect={onInspectRef} />
              </div>
              <p className="text-[13px] text-[#171A21]">{cand.content}</p>
              {cand.source_excerpt && (
                <p className="text-xs italic text-[#525B6B]">“{cand.source_excerpt}”</p>
              )}
              <div className="pt-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReviewCandidate(cand.candidate_id, "accept")}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                  >
                    <Check className="w-3 h-3" /> Keep
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCorrectingId(cand.candidate_id);
                      setCorrectedText(cand.content);
                      setRejectingId(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-white border border-[#D4D0C5] text-[#171A21] rounded-[2px] cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleReviewCandidate(cand.candidate_id, "reject")}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-white border border-[#D4D0C5] text-[#525B6B] hover:text-[#991B1B] rounded-[2px] cursor-pointer"
                  >
                    <X className="w-3 h-3" /> Dismiss
                  </button>
                </div>

                {correctingId === cand.candidate_id && (
                  <div className="flex gap-2">
                    <input
                      value={correctedText}
                      onChange={(e) => setCorrectedText(e.target.value)}
                      className="flex-1 px-2.5 py-1 text-xs border border-[#D4D0C5] rounded-[2px]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewCandidate(cand.candidate_id, "correct")}
                      className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                )}

                {rejectingId === cand.candidate_id && (
                  <div className="flex gap-2">
                    <input
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      placeholder="Optional note..."
                      className="flex-1 px-2.5 py-1 text-xs border border-[#D4D0C5] rounded-[2px]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReviewCandidate(cand.candidate_id, "reject")}
                      className="px-3 py-1 text-xs font-medium bg-[#991B1B] text-white rounded-[2px] cursor-pointer"
                    >
                      Dismiss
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
    <div className="max-w-[1160px] mx-auto space-y-7">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-[#171A21]">
            Notes &amp; Timeline
          </h1>
          <p className="text-xs text-[#525B6B] mt-0.5">
            Write field notes and witness accounts to build the people directory, key facts, and
            chronological timeline.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNewNote((s) => !s)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Note
        </button>
      </div>

      {/* Live Case Notes Verification Progress */}
      {(busyLabel || extractingRef) && (
        <div
          role="status"
          aria-live="polite"
          className="bg-white border border-[#1E3A5F] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-8 h-8 rounded-[2px] bg-[#1E3A5F]/10 text-[#1E3A5F] flex items-center justify-center shrink-0">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#171A21]">
                {busyLabel ?? "Verifying & Analyzing Case Notes…"}
              </p>
              <p className="text-[11px] text-[#525B6B]">
                Verifying note statements against verbatim source text, identifying people involved,
                and checking timeline sequences…
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-medium text-[#1E3A5F] shrink-0">
            <span className="inline-block w-2 h-2 rounded-full bg-[#1E3A5F] animate-pulse" />
            <span>Verification in progress</span>
          </div>
        </div>
      )}

      {/* Case Notes Always on Top */}
      {renderFlaggedQueue()}
      {renderFieldNotesSection()}

      {/* People Involved */}
      {entities.length > 0 && (
        <div className="bg-white border border-[#E2DFD7]">
          <div className="px-5 py-3.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#1E3A5F]" />
            <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
              People Involved ({entities.length})
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 divide-y md:divide-y-0 md:gap-px bg-[#ECE9E2]">
            {entities.map((ent) => {
              const distinctAliases = ent.aliases.filter(
                (a) => a.trim().toLowerCase() !== ent.canonical_name.trim().toLowerCase()
              );
              return (
              <div key={ent.entity_id} className="bg-white p-4 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[#171A21]">
                      {ent.canonical_name}
                    </div>
                    {distinctAliases.length > 0 && (
                      <div className="text-[11px] text-[#525B6B]">
                        Also: {distinctAliases.join(", ")}
                      </div>
                    )}
                  </div>
                  <span className="text-[11px] font-medium text-[#1E3A5F] capitalize shrink-0">
                    {ent.role}
                  </span>
                </div>
                {ent.attributes.length > 0 && (
                  <ul className="text-xs text-[#374151] space-y-0.5 pt-0.5">
                    {ent.attributes.slice(0, 3).map((attr, idx) => (
                      <li key={idx} className="leading-snug">
                        • {attr}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Single Vertical Chronological Timeline */}
      {!isEmptyChronology && (
        <div className="bg-white border border-[#E2DFD7]">
          <div className="px-5 py-3.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#1E3A5F]" />
              <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
                Chronological Timeline ({workspace.timeline.length})
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#525B6B]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#1E3A5F] inline-block" /> Exact time
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-white border-2 border-[#92400E] inline-block" />{" "}
                Approximate
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-3.5 rounded-[1px] bg-[#92400E] inline-block" />{" "}
                Time window
              </span>
            </div>
          </div>

          {workspace.timeline.length === 0 ? (
            <div className="p-6 text-xs text-[#525B6B]">No dated events found yet.</div>
          ) : (
            <div className="p-5 sm:p-6">
              {workspace.timeline.map((ev, idx) => {
                const isLast = idx === workspace.timeline.length - 1;
                const isApprox = ev.precision === "approximate";
                const isWindow = ev.is_unresolved_window || ev.precision === "interval";
                return (
                  <div key={ev.ref} className="flex items-stretch">
                    {/* Left timestamp column */}
                    <div className="w-32 sm:w-36 shrink-0 pr-4 pt-0.5 text-right">
                      <div className="font-mono text-xs font-semibold tabular-nums text-[#171A21]">
                        {isApprox && !ev.time_label.startsWith("~")
                          ? `~ ${ev.time_label}`
                          : ev.time_label}
                      </div>
                      <div className="text-[11px] text-[#525B6B]">
                        {isApprox ? (
                          <span className="text-[#92400E]">Approximate</span>
                        ) : isWindow ? (
                          <span>Time window</span>
                        ) : (
                          <span>Exact</span>
                        )}
                      </div>
                    </div>

                    {/* Vertical timeline spine & marker */}
                    <div className="relative w-6 shrink-0 flex flex-col items-center">
                      <div
                        className={`w-px h-1.5 ${idx === 0 ? "bg-transparent" : "bg-[#D4D0C5]"}`}
                      />
                      {isWindow ? (
                        <span className="w-2.5 h-3.5 rounded-[1px] bg-[#92400E] border border-white shrink-0 z-10" />
                      ) : isApprox ? (
                        <span className="w-3 h-3 rounded-full bg-white border-2 border-[#92400E] shrink-0 z-10" />
                      ) : (
                        <span className="w-3 h-3 rounded-full bg-[#1E3A5F] border-2 border-white ring-1 ring-[#1E3A5F]/20 shrink-0 z-10" />
                      )}
                      {!isLast && <div className="w-px flex-1 bg-[#D4D0C5]" />}
                    </div>

                    {/* Right event body */}
                    <div
                      className={`flex-1 min-w-0 pl-4 ${isLast ? "pb-1" : "pb-5"}`}
                    >
                      <div
                        className={`p-3.5 border border-[#E2DFD7] ${
                          ev.is_unresolved_window ? "hatch-unresolved" : "bg-[#FAF9F6]/60"
                        }`}
                      >
                        <p className="text-[13px] text-[#171A21] leading-relaxed">
                          {ev.description}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[#525B6B]">
                          {ev.attribution && <span>{ev.attribution}</span>}
                          {ev.attribution && ev.source_ref && <span>·</span>}
                          {ev.source_ref && (
                            <RefLink refId={ev.source_ref} onInspect={onInspectRef} />
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Full-Width Key Facts & Statements Below Timeline */}
      {!isEmptyChronology && (
        <div className="w-full bg-white border border-[#E2DFD7]">
          <div className="px-5 py-3.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
                Key Facts &amp; Statements ({activeContext.length})
              </h2>
              {unverifiedContextCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#92400E] bg-[#FCF8EE] border border-[#92400E]/30 px-2 py-0.5 rounded-[2px]">
                  {unverifiedContextCount} pending verification
                </span>
              ) : (
                activeContext.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2E5E4E]">
                    <CheckCircle2 className="w-3 h-3" /> All verified
                  </span>
                )
              )}
            </div>
            <div className="flex items-center gap-3">
              {unverifiedContextCount > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleVerifyAllContext}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#2E5E4E] hover:bg-[#244B3E] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verify All ({unverifiedContextCount})
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowManualCtx((s) => !s)}
                className="text-xs text-[#1E3A5F] hover:underline cursor-pointer"
              >
                + Add
              </button>
            </div>
          </div>

          {unverifiedContextCount > 0 && (
            <div className="px-5 py-2.5 border-b border-[#E2DFD7] bg-[#FCF8EE] flex items-center gap-2 text-xs text-[#5A2D0C]">
              <AlertTriangle className="w-3.5 h-3.5 text-[#92400E] shrink-0" />
              <span>
                Verify extracted key facts below to mark Notes &amp; Timeline complete.
              </span>
            </div>
          )}

            {activeContext.length > 0 && (
              <div className="px-4 py-2 border-b border-[#ECE9E2] bg-[#FAF9F6] flex flex-wrap gap-1">
                {(
                  [
                    ["all", `All (${activeContext.length})`],
                    [
                      "witness_statement",
                      `Witness (${activeContext.filter((c) => c.category === "witness_statement").length})`,
                    ],
                    [
                      "observation",
                      `Observed (${activeContext.filter((c) => c.category === "observation").length})`,
                    ],
                    [
                      "uncertainty",
                      `Uncertain (${activeContext.filter((c) => c.category === "uncertainty").length})`,
                    ],
                    [
                      "evidence_access",
                      `Scene (${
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
                    className={`px-2 py-0.5 text-[10.5px] border cursor-pointer transition-colors rounded-[2px] ${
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
                    className="px-2 py-1.5 text-xs bg-white border border-[#D4D0C5] rounded-[2px]"
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={manualTemporal}
                    onChange={(e) => setManualTemporal(e.target.value)}
                    placeholder="Time (optional)"
                    className="px-2 py-1.5 text-xs font-mono bg-white border border-[#D4D0C5] rounded-[2px]"
                  />
                </div>
                <input
                  value={manualAttribution}
                  onChange={(e) => setManualAttribution(e.target.value)}
                  placeholder="Source / speaker"
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5] rounded-[2px]"
                />
                <textarea
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  rows={2}
                  required
                  placeholder="Fact, witness statement, or open uncertainty..."
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#D4D0C5] rounded-[2px]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowManualCtx(false)}
                    className="px-2.5 py-1 text-xs text-[#525B6B] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-3 py-1 text-xs font-medium bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-[#ECE9E2] max-h-[540px] overflow-y-auto">
              {filteredContext.length === 0 ? (
                <div className="p-5 text-xs text-[#525B6B]">No entries match this filter.</div>
              ) : (
                filteredContext.map((ctx) => {
                  const isVerified =
                    ctx.verification_status === "investigator_reviewed" ||
                    ctx.verification_status === "corroborated";
                  const isEditing = editingCtxId === ctx.context_id;
                  return (
                    <div key={ctx.context_id} className="p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-medium ${
                              ctx.category === "uncertainty"
                                ? "text-[#92400E]"
                                : "text-[#1E3A5F]"
                            }`}
                          >
                            {formatCategoryLabel(ctx.category)}
                          </span>
                          {isVerified ? (
                            <span className="inline-flex items-center gap-0.5 text-[#2E5E4E]">
                              <CheckCircle2 className="w-3 h-3" /> Verified
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#92400E] font-medium">
                              Pending verification
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 text-[#525B6B]">
                          {!isVerified && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleVerifyContext(ctx)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 font-medium bg-[#EFF6F3] border border-[#2E5E4E]/30 text-[#2E5E4E] hover:bg-[#2E5E4E] hover:text-white rounded-[2px] transition-colors cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              Verify
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              isEditing ? setEditingCtxId(null) : startEditContext(ctx)
                            }
                            className="hover:text-[#1E3A5F] cursor-pointer"
                          >
                            {isEditing ? "Close" : "Edit"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRemoveContext(ctx.context_id)}
                            className="hover:text-[#991B1B] cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="p-2.5 bg-[#FAF9F6] border border-[#E2DFD7] space-y-2 mt-1">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={editCtxCategory}
                              onChange={(e) => setEditCtxCategory(e.target.value)}
                              className="px-2 py-1 text-xs bg-white border border-[#D4D0C5]"
                            >
                              {CATEGORY_OPTIONS.map((cat) => (
                                <option key={cat.value} value={cat.value}>
                                  {cat.label}
                                </option>
                              ))}
                            </select>
                            <input
                              value={editCtxTemporal}
                              onChange={(e) => setEditCtxTemporal(e.target.value)}
                              placeholder="Time"
                              className="px-2 py-1 text-xs font-mono bg-white border border-[#D4D0C5]"
                            />
                          </div>
                          <input
                            value={editCtxAttribution}
                            onChange={(e) => setEditCtxAttribution(e.target.value)}
                            placeholder="Speaker / source"
                            className="w-full px-2 py-1 text-xs bg-white border border-[#D4D0C5]"
                          />
                          <textarea
                            value={editCtxContent}
                            onChange={(e) => setEditCtxContent(e.target.value)}
                            rows={2}
                            className="w-full px-2 py-1 text-xs bg-white border border-[#D4D0C5]"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingCtxId(null)}
                              className="px-2 py-1 text-xs text-[#525B6B] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleSaveContextEdit(ctx.context_id)}
                              className="px-2.5 py-1 text-xs font-medium bg-[#1E3A5F] text-white cursor-pointer rounded-[2px]"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-[12.5px] text-[#171A21] leading-relaxed">
                            {ctx.content}
                          </p>
                          <div className="text-[11px] text-[#525B6B] flex flex-wrap items-center gap-2">
                            <span>{ctx.attribution}</span>
                            {ctx.temporal_expression && (
                              <>
                                <span>·</span>
                                <span className="font-mono">
                                  {ctx.temporal_precision === "approximate" ? "~ " : ""}
                                  {ctx.temporal_expression.replace("T", " ")}
                                </span>
                              </>
                            )}
                            <span>·</span>
                            <RefLink refId={ctx.source_ref} onInspect={onInspectRef} />
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
        </div>
      )}
    </div>
  );
};
