import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  AgentMessageDTO,
  CaseWorkspacePayload,
  WorkspaceActionCue,
  WorkspaceTab,
} from "../types.ts";
import { RefLink } from "./RefLink.tsx";
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Send,
} from "lucide-react";

interface InvestigatorAgentViewProps {
  workspace: CaseWorkspacePayload;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

const REF_PATTERN =
  /\b((?:photo|evidence|det|detection|note|context|timeline|plane|meas|measurement|calibration|entity)\.[A-Za-z0-9_-]+|CTX\d+|P\d+|M\d+)\b/g;

function formatToolLabel(tool: string): string {
  const labels: Record<string, string> = {
    get_case_overview: "Case summary",
    get_entity_profile: "Person details",
    list_entities: "People directory",
    search_notes: "Field notes",
    get_timeline: "Timeline",
    compare_statements: "Witness statements",
    get_evidence_and_spatial: "Evidence & floorplan",
    get_open_questions: "Open questions",
  };
  return labels[tool] ?? tool.replace(/_/g, " ");
}

function renderTextWithRefs(
  text: string,
  validRefSet: Set<string>,
  onInspectRef: (ref: string) => void,
  keyPrefix: string
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(REF_PATTERN.source, "g");
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    const raw = match[1];
    if (start > lastIdx) {
      nodes.push(renderInlineFormatting(text.slice(lastIdx, start), `${keyPrefix}-t-${idx++}`));
    }
    if (validRefSet.has(raw)) {
      nodes.push(
        <RefLink
          key={`${keyPrefix}-r-${idx++}`}
          refId={raw}
          onInspect={onInspectRef}
          className="mx-0.5"
        />
      );
    } else {
      nodes.push(
        <span key={`${keyPrefix}-m-${idx++}`} className="font-mono text-[12px] text-[#171A21]">
          {raw}
        </span>
      );
    }
    lastIdx = start + raw.length;
  }

  if (lastIdx < text.length) {
    nodes.push(renderInlineFormatting(text.slice(lastIdx), `${keyPrefix}-end`));
  }

  return nodes;
}

function renderInlineFormatting(segment: string, keyPrefix: string): React.ReactNode {
  const parts = segment.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*)/g);
  if (parts.length === 1) return segment;
  return (
    <React.Fragment key={keyPrefix}>
      {parts.map((part, i) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={i} className="font-semibold text-[#171A21]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
          return (
            <em key={i} className="italic text-[#2B3340]">
              {part.slice(1, -1)}
            </em>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </React.Fragment>
  );
}

function FormattedAssistantBody({
  content,
  validRefSet,
  onInspectRef,
}: {
  content: string;
  validRefSet: Set<string>;
  onInspectRef: (ref: string) => void;
}) {
  const blocks = useMemo(
    () => content.split(/\n{2,}/).filter((b) => b.trim().length > 0),
    [content]
  );

  return (
    <div className="space-y-3 text-[13.5px] leading-relaxed text-[#171A21] break-words overflow-hidden">
      {blocks.map((block, bIdx) => {
        const lines = block.split("\n").filter((l) => l.trim().length > 0);
        if (lines.length === 0) return null;

        if (/^#{1,4}\s+/.test(lines[0])) {
          const headingText = lines[0].replace(/^#{1,4}\s+/, "").trim();
          const restLines = lines.slice(1);
          const restIsList =
            restLines.length > 0 && restLines.every((l) => /^\s*(?:[-*•]|\d+\.)\s+/.test(l));
          return (
            <div key={bIdx} className="space-y-1.5 pt-1">
              <h4 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#1E3A5F] border-b border-[#ECE9E2] pb-1">
                {renderTextWithRefs(headingText, validRefSet, onInspectRef, `b${bIdx}-h`)}
              </h4>
              {restIsList ? (
                <ul className="space-y-1.5 pl-4 list-disc marker:text-[#525B6B]">
                  {restLines.map((line, lIdx) => (
                    <li key={lIdx} className="pl-1">
                      {renderTextWithRefs(
                        line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, ""),
                        validRefSet,
                        onInspectRef,
                        `b${bIdx}-hl${lIdx}`
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                restLines.length > 0 && (
                  <p>
                    {restLines.map((line, lIdx) => (
                      <React.Fragment key={lIdx}>
                        {lIdx > 0 && <br />}
                        {renderTextWithRefs(line, validRefSet, onInspectRef, `b${bIdx}-hp${lIdx}`)}
                      </React.Fragment>
                    ))}
                  </p>
                )
              )}
            </div>
          );
        }

        if (lines.length >= 2 && lines[0].trim().startsWith("|") && lines[1].includes("---")) {
          const parseRow = (row: string) =>
            row
              .trim()
              .replace(/^\|/, "")
              .replace(/\|$/, "")
              .split("|")
              .map((c) => c.trim());
          const headers = parseRow(lines[0]);
          const bodyRows = lines.slice(2).filter((l) => l.includes("|")).map(parseRow);
          return (
            <div key={bIdx} className="overflow-x-auto border border-[#E2DFD7]">
              <table className="w-full text-[12px] text-left border-collapse">
                <thead className="bg-[#F5F3EE] border-b border-[#E2DFD7]">
                  <tr>
                    {headers.map((h, hi) => (
                      <th
                        key={hi}
                        className="px-2.5 py-1.5 text-[11px] text-[#525B6B] font-semibold"
                      >
                        {renderTextWithRefs(h, validRefSet, onInspectRef, `b${bIdx}-th${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECE9E2]">
                  {bodyRows.map((row, ri) => (
                    <tr key={ri} className="bg-white">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-2.5 py-1.5 align-top">
                          {renderTextWithRefs(
                            cell,
                            validRefSet,
                            onInspectRef,
                            `b${bIdx}-td${ri}-${ci}`
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        const isList = lines.every((l) => /^\s*(?:[-*•]|\d+\.)\s+/.test(l));
        if (isList) {
          return (
            <ul key={bIdx} className="space-y-1.5 pl-4 list-disc marker:text-[#525B6B]">
              {lines.map((line, lIdx) => {
                const cleaned = line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, "");
                return (
                  <li key={lIdx} className="pl-1">
                    {renderTextWithRefs(cleaned, validRefSet, onInspectRef, `b${bIdx}-l${lIdx}`)}
                  </li>
                );
              })}
            </ul>
          );
        }
        return (
          <p key={bIdx}>
            {lines.map((line, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderTextWithRefs(line, validRefSet, onInspectRef, `b${bIdx}-p${lIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export const InvestigatorAgentView: React.FC<InvestigatorAgentViewProps> = ({
  workspace,
  onRefresh,
  onInspectRef,
  onError,
  onNotify,
}) => {
  const [messages, setMessages] = useState<AgentMessageDTO[]>(workspace.agent_messages ?? []);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMessages(workspace.agent_messages ?? []);
  }, [workspace.case.case_id, workspace.agent_messages]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, sending]);

  const validRefSet = useMemo(() => {
    const s = new Set<string>();
    for (const p of workspace.photos) s.add(p.ref);
    for (const e of workspace.evidence) s.add(e.ref);
    for (const d of workspace.detections) s.add(d.ref);
    for (const n of workspace.notes) s.add(n.ref);
    for (const c of workspace.confirmed_context) {
      s.add(c.context_id);
      s.add(`context.${c.context_id}`);
    }
    for (const t of workspace.timeline) s.add(t.ref);
    for (const pl of workspace.planes) {
      s.add(pl.plane.plane_id);
      s.add(`plane.${pl.plane.plane_id}`);
    }
    for (const m of workspace.measurements) {
      s.add(m.measurement.measurement_id);
      s.add(`measurement.${m.measurement.measurement_id}`);
    }
    return s;
  }, [workspace]);

  const activeContext = useMemo(
    () => workspace.confirmed_context.filter((c) => c.status === "active"),
    [workspace.confirmed_context]
  );

  const entities = workspace.entities ?? [];

  const suggestedPrompts = useMemo(() => {
    const prompts: string[] = [];

    const personWithAttrs =
      entities.find((e) => e.attributes.length > 0) ?? entities[0] ?? null;
    if (personWithAttrs) {
      const hasInjuryAttr = personWithAttrs.attributes.some((a) =>
        /injur|lacerat|bruis|wound|hospital|bleed|wrist|head/i.test(a)
      );
      prompts.push(
        hasInjuryAttr
          ? `What do we know about ${personWithAttrs.canonical_name}'s injuries and status?`
          : `What do the case records show about ${personWithAttrs.canonical_name}?`
      );
    } else {
      prompts.push("Summarize the documented facts and open questions in this case.");
    }

    const witnessSpeakers = Array.from(
      new Set(
        activeContext
          .filter((c) => c.category === "witness_statement" && c.attribution)
          .map((c) => c.attribution)
      )
    );
    if (witnessSpeakers.length >= 2) {
      prompts.push(`Compare ${witnessSpeakers[0]}'s and ${witnessSpeakers[1]}'s accounts.`);
    } else if (entities.length >= 2) {
      prompts.push(
        `Compare what we know about ${entities[0].canonical_name} and ${entities[1].canonical_name}.`
      );
    } else {
      prompts.push("Are there any conflicting statements or unverified claims so far?");
    }

    if (workspace.timeline.length > 0) {
      prompts.push("How reliable is our current timeline of events?");
    } else {
      prompts.push("What times have been noted so far, and what is still missing?");
    }

    if (workspace.evidence.length > 0 || workspace.planes.length > 0) {
      prompts.push("Review the physical evidence and floorplan — what is mapped and what is off the floor?");
    } else {
      prompts.push("What key gaps or follow-up steps should I check next?");
    }

    return prompts;
  }, [
    entities,
    activeContext,
    workspace.timeline.length,
    workspace.evidence.length,
    workspace.planes.length,
  ]);

  const handleSend = async (textOverride?: string) => {
    const question = (textOverride ?? draft).trim();
    if (!question || sending) return;

    setSending(true);
    if (!textOverride) setDraft("");

    const optimisticUser: AgentMessageDTO = {
      message_id: `pending-${Date.now()}`,
      case_id: workspace.case.case_id,
      role: "user",
      content: question,
      cited_refs: [],
      tool_traces: [],
      model: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      const res = await api.sendAgentMessage(workspace.case.case_id, question);
      setMessages((prev) => [
        ...prev.filter((m) => m.message_id !== optimisticUser.message_id),
        res.user_message,
        res.assistant_message,
      ]);
      await onRefresh();
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.message_id !== optimisticUser.message_id));
      onError(err instanceof Error ? err.message : "Could not get an answer right now.");
    } finally {
      setSending(false);
    }
  };

  const handleClearConversation = async () => {
    if (clearing || messages.length === 0) return;
    setClearing(true);
    try {
      await api.clearAgentMessages(workspace.case.case_id);
      setMessages([]);
      setExpandedTraces({});
      await onRefresh();
      onNotify("Conversation cleared.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to clear conversation.");
    } finally {
      setClearing(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className="max-w-[1040px] mx-auto space-y-5">
      {/* Clean Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-[#171A21]">
            Assistant
          </h1>
          <p className="text-xs text-[#525B6B] mt-0.5 tabular-nums">
            Answers grounded in this case · {workspace.notes.length} note
            {workspace.notes.length === 1 ? "" : "s"} · {entities.length} people ·{" "}
            {workspace.timeline.length} events · {workspace.evidence.length} exhibit
            {workspace.evidence.length === 1 ? "" : "s"}
          </p>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            disabled={clearing || sending}
            onClick={handleClearConversation}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Chat
          </button>
        )}
      </div>

      {/* Conversational Workspace */}
      <div className="bg-white border border-[#E2DFD7] flex flex-col min-h-[540px]">
        <div className="flex-1 p-6 space-y-5 overflow-y-auto max-h-[620px]">
          {messages.length === 0 ? (
            <div className="py-8 max-w-2xl mx-auto space-y-6">
              <div className="space-y-1.5">
                <h2 className="font-serif text-[22px] font-semibold text-[#171A21]">
                  Ask anything about {workspace.case.title}
                </h2>
                <p className="text-xs text-[#525B6B] leading-relaxed">
                  Compare witness statements, check timeline gaps, or review people, evidence, and
                  floorplan details. Every answer links back to the source records.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {suggestedPrompts.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSend(prompt)}
                    className="text-left p-3.5 bg-[#FAF9F6] border border-[#E2DFD7] hover:border-[#1E3A5F] hover:bg-white transition-colors text-[12.5px] text-[#171A21] leading-snug cursor-pointer disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === "user";
              const traceOpen = Boolean(expandedTraces[msg.message_id]);
              return (
                <div
                  key={msg.message_id}
                  className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                >
                  {isUser ? (
                    <div className="max-w-[78%] bg-[#F5F3EE] border border-[#D7D2C7] px-4 py-3 space-y-1">
                      <p className="text-[13.5px] text-[#171A21] leading-relaxed whitespace-pre-wrap">
                        {msg.content}
                      </p>
                    </div>
                  ) : (
                    <div className="w-full max-w-[92%] bg-white border border-[#E2DFD7] border-l-[3px] border-l-[#1E3A5F] p-5 space-y-3">
                      <FormattedAssistantBody
                        content={msg.content}
                        validRefSet={validRefSet}
                        onInspectRef={onInspectRef}
                      />

                      {msg.cited_refs.length > 0 && (
                        <div className="pt-2.5 border-t border-[#ECE9E2] flex flex-wrap items-center gap-2 text-[11px] text-[#525B6B]">
                          <span>Sources:</span>
                          {msg.cited_refs.map((ref) => (
                            <RefLink key={ref} refId={ref} onInspect={onInspectRef} />
                          ))}
                        </div>
                      )}

                      {msg.tool_traces.length > 0 && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTraces((prev) => ({
                                ...prev,
                                [msg.message_id]: !prev[msg.message_id],
                              }))
                            }
                            className="inline-flex items-center gap-1 text-[11px] text-[#525B6B] hover:text-[#171A21] cursor-pointer"
                          >
                            {traceOpen ? (
                              <ChevronDown className="w-3 h-3" />
                            ) : (
                              <ChevronRight className="w-3 h-3" />
                            )}
                            Records checked ({msg.tool_traces.length})
                          </button>
                          {traceOpen && (
                            <div className="mt-2 bg-[#FAF9F6] border border-[#ECE9E2] p-3 space-y-1 text-xs text-[#525B6B]">
                              {msg.tool_traces.map((tr, i) => (
                                <div key={i} className="flex flex-wrap items-baseline gap-2">
                                  <span className="font-medium text-[#1E3A5F]">
                                    {formatToolLabel(tr.tool)}:
                                  </span>
                                  <span className="text-[#374151]">{tr.summary}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {sending && (
            <div className="flex justify-start">
              <div className="bg-[#FAF9F6] border border-[#E2DFD7] px-4 py-3 inline-flex items-center gap-2 text-xs text-[#1E3A5F]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Reviewing case records…
              </div>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Clean Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="border-t border-[#E2DFD7] bg-[#FAF9F6] p-4"
        >
          <div className="flex items-end gap-2.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
              disabled={sending}
              placeholder="Ask about a person, compare witness accounts, check the timeline, or review evidence…"
              className="flex-1 px-3.5 py-2.5 text-[13.5px] bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F] rounded-[2px] resize-none"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 h-[42px] text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-45 cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              Ask
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
