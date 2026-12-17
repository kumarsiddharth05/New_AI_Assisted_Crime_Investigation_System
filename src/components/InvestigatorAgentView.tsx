import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  AgentMessageDTO,
  CaseWorkspacePayload,
  WorkspaceActionCue,
  WorkspaceTab,
} from "../types.ts";
import { parseMarkdownBlocks } from "../utils/markdownParser.ts";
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
  /\b((?:photo|evidence|det|detection|note|context|timeline|plane|meas|measurement|calibration|entity)\.[A-Za-z0-9_-]+|CTX\d+|C\d+|E\d+|T\d+|N\d+|D\d+|P\d+|M\d+)\b/g;

function formatToolLabel(tool: string): string {
  const labels: Record<string, string> = {
    get_full_case_records: "Full case records",
    get_person_profile: "Person profile",
    compare_accounts: "Statement comparison",
    query_timeline: "Chronology & timing",
    query_spatial_evidence: "Floor Plan & physical evidence",
    search_field_notes: "Field notes",
    check_internal_validations: "Gaps & verification checks",
    get_case_overview: "Case summary",
    get_entity_profile: "Person details",
    list_entities: "People directory",
    search_notes: "Field notes",
    get_timeline: "Timeline",
    compare_statements: "Witness statements",
    get_evidence_and_spatial: "Evidence & floor plan",
    get_open_questions: "Open questions",
  };
  return labels[tool] ?? tool.replace(/_/g, " ");
}

function renderRefsInSingleSegment(
  text: string,
  refAliasMap: Map<string, string>,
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
      nodes.push(text.slice(lastIdx, start));
    }
    const resolved = refAliasMap.get(raw);
    if (resolved) {
      nodes.push(
        <RefLink
          key={`${keyPrefix}-r-${idx++}`}
          refId={resolved}
          onInspect={onInspectRef}
          className="mx-0.5"
        />
      );
    } else {
      nodes.push(text.slice(start, start + raw.length));
    }
    lastIdx = start + raw.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }

  return nodes;
}

function renderRefsInPlainText(
  text: string,
  refAliasMap: Map<string, string>,
  onInspectRef: (ref: string) => void,
  keyPrefix: string
): React.ReactNode[] {
  const segments = text.split(/<br\s*\/?>/gi);
  const out: React.ReactNode[] = [];
  segments.forEach((seg, sIdx) => {
    if (sIdx > 0) {
      out.push(<br key={`${keyPrefix}-br-${sIdx}`} />);
    }
    out.push(...renderRefsInSingleSegment(seg, refAliasMap, onInspectRef, `${keyPrefix}-s${sIdx}`));
  });
  return out;
}

function renderTextWithRefs(
  text: string,
  refAliasMap: Map<string, string>,
  onInspectRef: (ref: string) => void,
  keyPrefix: string
): React.ReactNode {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g);
  if (parts.length === 1) {
    return <>{renderRefsInPlainText(text, refAliasMap, onInspectRef, keyPrefix)}</>;
  }
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          const inner = part.slice(1, -1);
          const resolved = refAliasMap.get(inner);
          if (resolved) {
            return (
              <RefLink
                key={`${keyPrefix}-cr-${i}`}
                refId={resolved}
                onInspect={onInspectRef}
                className="mx-0.5"
              />
            );
          }
          return (
            <code
              key={`${keyPrefix}-c-${i}`}
              className="font-mono text-[12px] bg-[#F5F3EE] border border-[#E2DFD7] px-1 py-0.5 rounded-[2px] text-[#171A21]"
            >
              {inner}
            </code>
          );
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={`${keyPrefix}-b-${i}`} className="font-semibold text-[#171A21]">
              {renderRefsInPlainText(part.slice(2, -2), refAliasMap, onInspectRef, `${keyPrefix}-b-${i}`)}
            </strong>
          );
        }
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
          return (
            <em key={`${keyPrefix}-i-${i}`} className="italic text-[#2B3340]">
              {renderRefsInPlainText(part.slice(1, -1), refAliasMap, onInspectRef, `${keyPrefix}-i-${i}`)}
            </em>
          );
        }
        return (
          <React.Fragment key={`${keyPrefix}-p-${i}`}>
            {renderRefsInPlainText(part, refAliasMap, onInspectRef, `${keyPrefix}-p-${i}`)}
          </React.Fragment>
        );
      })}
    </>
  );
}

const ALIGN_CLASS: Record<"left" | "center" | "right", string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function FormattedAssistantBody({
  content,
  refAliasMap,
  onInspectRef,
}: {
  content: string;
  refAliasMap: Map<string, string>;
  onInspectRef: (ref: string) => void;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className="space-y-3.5 text-[14px] leading-[1.68] text-[#171A21] break-words overflow-hidden">
      {blocks.map((block, bIdx) => {
        if (block.type === "heading") {
          const cls =
            block.level <= 2
              ? "font-serif text-[17px] font-semibold text-[#171A21] pt-1.5"
              : block.level === 3
                ? "text-[14.5px] font-semibold text-[#1E3A5F] pt-1"
                : "text-[14px] font-semibold text-[#171A21] pt-0.5";
          return (
            <h4 key={bIdx} className={cls}>
              {renderTextWithRefs(block.text, refAliasMap, onInspectRef, `b${bIdx}-h`)}
            </h4>
          );
        }

        if (block.type === "table") {
          return (
            <div key={bIdx} className="overflow-x-auto border border-[#E2DFD7] bg-white my-1">
              <table className="w-full text-[13px] text-left border-collapse">
                <thead className="bg-[#F5F3EE] border-b border-[#E2DFD7]">
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th
                        key={hi}
                        className={`px-3 py-2 text-[12px] text-[#171A21] font-semibold ${ALIGN_CLASS[block.alignments[hi] ?? "left"]}`}
                      >
                        {renderTextWithRefs(h, refAliasMap, onInspectRef, `b${bIdx}-th${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECE9E2]">
                  {block.rows.map((row, ri) => (
                    <tr key={ri} className="bg-white hover:bg-[#FAF9F6] transition-colors">
                      {row.map((cell, ci) => (
                        <td
                          key={ci}
                          className={`px-3 py-2 align-top leading-relaxed tabular-nums ${ALIGN_CLASS[block.alignments[ci] ?? "left"]}`}
                        >
                          {renderTextWithRefs(
                            cell,
                            refAliasMap,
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

        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={bIdx}
              className={`space-y-1.5 pl-5 ${block.ordered ? "list-decimal" : "list-disc"} marker:text-[#525B6B] leading-[1.65]`}
            >
              {block.items.map((item, lIdx) => (
                <li key={lIdx} className="pl-1">
                  {renderTextWithRefs(item.text, refAliasMap, onInspectRef, `b${bIdx}-l${lIdx}`)}
                  {item.children && item.children.length > 0 && (
                    <ul className="mt-1 space-y-1 pl-4 list-[circle] marker:text-[#6B7280]">
                      {item.children.map((child, cIdx) => (
                        <li key={cIdx} className="pl-1">
                          {renderTextWithRefs(
                            child,
                            refAliasMap,
                            onInspectRef,
                            `b${bIdx}-l${lIdx}-c${cIdx}`
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ListTag>
          );
        }

        if (block.type === "blockquote") {
          return (
            <blockquote
              key={bIdx}
              className="border-l-2 border-[#D4D0C5] pl-3.5 py-0.5 text-[13.5px] italic text-[#374151] space-y-1"
            >
              {block.lines.map((line, lIdx) => (
                <p key={lIdx}>
                  {renderTextWithRefs(line, refAliasMap, onInspectRef, `b${bIdx}-q${lIdx}`)}
                </p>
              ))}
            </blockquote>
          );
        }

        if (block.type === "code") {
          return (
            <pre
              key={bIdx}
              className="bg-[#F5F3EE] border border-[#E2DFD7] p-3 text-[12px] font-mono overflow-x-auto text-[#171A21]"
            >
              <code>{block.code}</code>
            </pre>
          );
        }

        if (block.type === "hr") {
          return <hr key={bIdx} className="border-t border-[#E2DFD7] my-2" />;
        }

        return (
          <p key={bIdx}>
            {renderTextWithRefs(block.text, refAliasMap, onInspectRef, `b${bIdx}-p`)}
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
  const [streamStatus, setStreamStatus] = useState<string>("Reviewing case records…");
  const [streamText, setStreamText] = useState<string>("");
  const [clearing, setClearing] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setMessages(workspace.agent_messages ?? []);
  }, [workspace.case.case_id, workspace.agent_messages]);

  useEffect(() => {
    let cancelled = false;
    api
      .getAgentMessages(workspace.case.case_id)
      .then((res) => {
        if (!cancelled && Array.isArray(res.messages)) {
          setMessages((prev) => {
            const pending = prev.filter((m) => m.message_id.startsWith("pending-"));
            return pending.length > 0 ? [...res.messages, ...pending] : res.messages;
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspace.case.case_id]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, sending, streamText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  const refAliasMap = useMemo(() => {
    const map = new Map<string, string>();
    const add = (canonical: string) => {
      map.set(canonical, canonical);
      if (canonical.includes(".")) {
        const short = canonical.split(".")[1];
        if (short && !map.has(short)) map.set(short, canonical);
      }
    };
    for (const p of workspace.photos) {
      add(p.ref);
      map.set(p.photo_id, p.ref);
    }
    for (const e of workspace.evidence) add(e.ref);
    for (const d of workspace.detections) add(d.ref);
    for (const n of workspace.notes) add(n.ref);
    for (const c of workspace.confirmed_context) {
      const canonical = c.context_id.startsWith("context.") ? c.context_id : `context.${c.context_id}`;
      add(canonical);
      map.set(c.context_id, canonical);
    }
    for (const t of workspace.timeline) add(t.ref);
    for (const pl of workspace.planes) {
      const canonical = `plane.${pl.plane.plane_id}`;
      map.set(canonical, canonical);
      map.set(pl.plane.plane_id, canonical);
    }
    for (const m of workspace.measurements) {
      const canonical = `measurement.${m.measurement.measurement_id}`;
      map.set(canonical, canonical);
      map.set(m.measurement.measurement_id, canonical);
    }
    return map;
  }, [workspace]);

  const activeContext = useMemo(
    () => workspace.confirmed_context.filter((c) => c.status === "active"),
    [workspace.confirmed_context]
  );

  const entities = workspace.entities ?? [];

  const suggestedPrompts = useMemo(() => {
    const prompts: string[] = [
      "What do you think happened here, and where do the records still leave room for doubt?",
    ];

    const witnessSpeakers = Array.from(
      new Set(
        activeContext
          .filter((c) => c.category === "witness_statement" && c.attribution)
          .map((c) => c.attribution)
      )
    );
    if (witnessSpeakers.length >= 2) {
      prompts.push(
        `Do ${witnessSpeakers[0]}'s and ${witnessSpeakers[1]}'s accounts contradict each other?`
      );
    } else if (entities.length >= 2) {
      prompts.push(
        `Compare what we know about ${entities[0].canonical_name} and ${entities[1].canonical_name}.`
      );
    } else {
      prompts.push("Are there any conflicting claims or unverified details in the notes?");
    }

    prompts.push("Where should we investigate further? Is there anything we might have overlooked?");

    if (workspace.evidence.length > 0 || workspace.planes.length > 0) {
      prompts.push(
        "How do the physical evidence and floor plan positions line up with the witness accounts?"
      );
    } else {
      prompts.push("What key follow-up questions or evidence checks should we prioritize next?");
    }

    return prompts;
  }, [entities, activeContext, workspace.evidence.length, workspace.planes.length]);

  const handleSend = async (textOverride?: string) => {
    const question = (textOverride ?? draft).trim();
    if (!question || sending) return;

    setSending(true);
    setStreamText("");
    setStreamStatus("Reviewing case records…");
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
      const res = await api.sendAgentMessageStream(workspace.case.case_id, question, {
        onStatus: (_stage, label) => {
          if (label) setStreamStatus(label);
        },
        onToken: (delta) => {
          setStreamText((prev) => prev + delta);
        },
      });
      setMessages((prev) => [
        ...prev.filter((m) => m.message_id !== optimisticUser.message_id),
        res.user_message,
        res.assistant_message,
      ]);
      setStreamText("");
      await onRefresh();
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.message_id !== optimisticUser.message_id));
      setStreamText("");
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
    <div className="max-w-[1000px] mx-auto space-y-5">
      {/* Clean Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-[#171A21]">
            Assistant
          </h1>
          <p className="text-xs text-[#525B6B] mt-0.5 tabular-nums">
            Investigative partner grounded in {workspace.case.title} · {workspace.notes.length} note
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
      <div className="bg-white border border-[#E2DFD7] flex flex-col min-h-[560px]">
        <div className="flex-1 p-6 space-y-5 overflow-y-auto max-h-[calc(100vh-280px)] min-h-[420px]">
          {messages.length === 0 ? (
            <div className="py-10 max-w-2xl mx-auto space-y-6">
              <div className="space-y-1.5">
                <h2 className="font-serif text-[22px] font-semibold text-[#171A21]">
                  Work through {workspace.case.title} together
                </h2>
                <p className="text-[13px] text-[#525B6B] leading-relaxed">
                  Test hypotheses, spot overlooked links across notes and witness accounts, examine
                  physical evidence and spatial measurements, or plan next steps. Every reference
                  opens the underlying record.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {suggestedPrompts.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={sending}
                    onClick={() => void handleSend(prompt)}
                    className="text-left p-3.5 bg-[#FAF9F6] border border-[#E2DFD7] hover:border-[#1E3A5F] hover:bg-white transition-colors text-[13px] text-[#171A21] leading-snug cursor-pointer disabled:opacity-50"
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
                    <div className="max-w-[76%] bg-[#F5F3EE] border border-[#D7D2C7] px-4 py-2.5">
                      <p className="text-[14px] text-[#171A21] leading-relaxed whitespace-pre-wrap">
                        {msg.content}
                      </p>
                    </div>
                  ) : (
                    <div className="w-full max-w-[96%] bg-white border border-[#E2DFD7] px-6 py-5 space-y-3.5">
                      <FormattedAssistantBody
                        content={msg.content}
                        refAliasMap={refAliasMap}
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
              {streamText.trim().length > 0 ? (
                <div className="w-full max-w-[96%] bg-white border border-[#E2DFD7] px-6 py-5 space-y-3">
                  <FormattedAssistantBody
                    content={streamText}
                    refAliasMap={refAliasMap}
                    onInspectRef={onInspectRef}
                  />
                  <div className="pt-2 border-t border-[#ECE9E2] inline-flex items-center gap-2 text-[11px] text-[#525B6B]">
                    <Loader2 className="w-3 h-3 animate-spin text-[#1E3A5F]" />
                    <span>{streamStatus}</span>
                  </div>
                </div>
              ) : (
                <div className="bg-[#FAF9F6] border border-[#E2DFD7] px-4 py-2.5 inline-flex items-center gap-2 text-xs text-[#1E3A5F]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{streamStatus}</span>
                </div>
              )}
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
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              disabled={sending}
              placeholder="Ask what might be missing, compare witness accounts, test a theory, or follow up…"
              className="flex-1 min-h-[44px] max-h-[160px] px-3.5 py-2.5 text-[14px] bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F] rounded-[2px] resize-none leading-snug"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="inline-flex items-center gap-1.5 px-4 h-[44px] text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-45 cursor-pointer shrink-0"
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
