import React, { useMemo, useState } from "react";
import { api } from "../api.ts";
import type { CaseWorkspacePayload, WorkspaceActionCue, WorkspaceTab } from "../types.ts";
import { computeInvestigationProgression } from "../utils/progression.ts";
import { RefLink } from "./RefLink.tsx";
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, Sparkles } from "lucide-react";

interface ConsistencyViewProps {
  workspace: CaseWorkspacePayload;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

const TIER_B_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "spatial_inconsistency", label: "Spatial Inconsistency" },
  { id: "timeline_contradiction", label: "Timeline Contradiction" },
  { id: "contextual_contradiction", label: "Contextual Contradiction" },
];

export const ConsistencyView: React.FC<ConsistencyViewProps> = ({
  workspace,
  onNavigate,
  onRefresh,
  onInspectRef,
  onError,
  onNotify,
}) => {
  const [busy, setBusy] = useState(false);
  const [busyMode, setBusyMode] = useState<"tier_a" | "tier_b" | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([
    "spatial_inconsistency",
    "timeline_contradiction",
    "contextual_contradiction",
  ]);
  const [commentMap, setCommentMap] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  const latest = workspace.analysis.latest;
  const groqConfigured = workspace.analysis.groq_configured;
  const groqModel = workspace.analysis.groq_model || workspace.integrations?.groq_model || "openai/gpt-oss-120b";
  const progression = useMemo(() => computeInvestigationProgression(workspace), [workspace]);

  const toggleCategory = (catId: string) => {
    setSelectedCategories((prev) =>
      prev.includes(catId) ? prev.filter((c) => c !== catId) : [...prev, catId]
    );
  };

  const handleRunAnalysis = async (runTierB: boolean) => {
    if (runTierB && selectedCategories.length === 0) {
      onError("Select at least one Tier B analytical category before running Groq analysis.");
      return;
    }
    setBusy(true);
    setBusyMode(runTierB ? "tier_b" : "tier_a");
    try {
      const res = await api.runAnalysis(workspace.case.case_id, {
        run_tier_b: runTierB,
        categories: runTierB ? selectedCategories : undefined,
      });
      await onRefresh();
      onNotify(
        runTierB && res.snapshot.tier_b_mode === "live_groq"
          ? `Tier A + Live Groq Tier B (${groqModel}) audit completed (${res.snapshot.advisory_findings.length} validated advisory note(s)).`
          : "Deterministic Tier A cross-check audit completed and snapshot stored."
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
      setBusyMode(null);
    }
  };

  const handleReviewAdvisory = async (
    suggestionId: string,
    review_status: "acknowledged" | "not_relevant" | "deferred"
  ) => {
    const comment = (commentMap[suggestionId] ?? "").trim();
    if (review_status === "not_relevant" && !comment) {
      onError("A mandatory comment is required when marking an advisory note Not Relevant.");
      return;
    }
    setBusy(true);
    try {
      await api.reviewAdvisory(workspace.case.case_id, suggestionId, {
        review_status,
        comment: comment || undefined,
      });
      setRejectingId(null);
      await onRefresh();
      onNotify(
        review_status === "acknowledged"
          ? "Advisory note acknowledged (acknowledgement does not establish factual truth)."
          : `Advisory note marked ${review_status.replace("_", " ")}.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header & Audit Action Bar */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#525B6B]">
            06 · Segregated Analytical Review
          </p>
          <h2 className="font-serif text-[24px] font-semibold tracking-tight text-[#171A21] mt-1">
            Deterministic Cross-Checks & Advisory Notes
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {latest && (
            <div className="font-mono text-[11px] text-[#525B6B] flex items-center gap-2 mr-1">
              <span>{latest.analysis_id}</span>
              <span
                className={`px-1.5 py-0.5 text-[10px] uppercase border rounded-[2px] ${
                  latest.is_current_state
                    ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                    : "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                }`}
              >
                {latest.is_current_state ? "Current State" : "Historical / Stale"}
              </span>
            </div>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRunAnalysis(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {busyMode === "tier_a" ? "Running Tier A…" : "Run Tier A Only"}
          </button>
          <button
            type="button"
            disabled={busy || !groqConfigured}
            onClick={() => handleRunAnalysis(true)}
            title={
              groqConfigured
                ? `Run deterministic Tier A + Live Groq ${groqModel} Tier B (1-category-per-call + 7-stage validator)`
                : "Set GROQ_API_KEY in server environment to enable live Tier B analysis"
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {busyMode === "tier_b" ? "Running Groq Tier B…" : "Run Tier A + Live Groq Tier B"}
          </button>
        </div>
      </div>

      {/* Tier B Category Isolation & Semantic Gate Readiness Bar */}
      <div className="bg-white border border-[#E2DFD7] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-[12px]">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#525B6B] font-semibold">
              Tier B Isolated Categories:
            </span>
            {TIER_B_CATEGORIES.map((cat) => (
              <label key={cat.id} className="inline-flex items-center gap-1.5 text-[#171A21] cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedCategories.includes(cat.id)}
                  onChange={() => toggleCategory(cat.id)}
                />
                <span>{cat.label}</span>
              </label>
            ))}
          </div>
          <span className="font-mono text-[10px] text-[#525B6B]">
            1-category-per-call isolation · Semantic Gate + 7-Stage Validator
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-[#ECE9E2] text-[11.5px]">
          {(
            [
              ["Spatial Gate", progression.semanticGateReadiness.spatial, "spatial"],
              ["Timeline Gate", progression.semanticGateReadiness.timeline, "chronology"],
              ["Contextual Gate", progression.semanticGateReadiness.contextual, "chronology"],
            ] as const
          ).map(([label, gate, targetTab]) => (
            <div
              key={label}
              className="px-3 py-2 bg-[#FAF9F6] border border-[#ECE9E2] flex items-start justify-between gap-2"
            >
              <div className="space-y-0.5">
                <div className="font-mono text-[10.5px] font-semibold flex items-center gap-2">
                  <span className="text-[#171A21]">{label}</span>
                  <span className={gate.ready ? "text-[#2E5E4E]" : "text-[#92400E]"}>
                    {gate.ready ? "ELIGIBLE" : "NEEDS INPUT"}
                  </span>
                </div>
                <p className="text-[#525B6B]">{gate.detail}</p>
              </div>
              {!gate.ready && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate(targetTab)}
                  className="font-mono text-[10px] text-[#1E3A5F] hover:underline shrink-0 cursor-pointer"
                >
                  Add →
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Stale warning if case mutated since last analysis */}
      {latest && !latest.is_current_state && (
        <div className="bg-[#FCF8EE] border border-[#92400E]/30 p-3.5 flex items-center justify-between gap-3 text-[12px] text-[#5A2D0C]">
          <span>
            <strong>Snapshot Drift Detected:</strong> Case records have changed since{" "}
            <span className="font-mono">{latest.analysis_id}</span> was run. Re-run the audit to
            refresh deterministic flags against the live SHA-256 case state.
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRunAnalysis(groqConfigured)}
            className="px-2.5 py-1 font-mono text-[11px] bg-[#92400E] text-white rounded-[2px] shrink-0 cursor-pointer"
          >
            Refresh Now
          </button>
        </div>
      )}

      {/* SECTION 06A — DETERMINISTIC CONSISTENCY FINDINGS (CRIMSON TINT) */}
      <section className="space-y-4">
        <div className="bg-[#FDF2F2] border border-[#991B1B]/25 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-4 h-4 text-[#991B1B]" />
            <div>
              <h3 className="font-mono text-[12px] font-semibold uppercase tracking-[0.08em] text-[#991B1B]">
                06A · Deterministic Consistency Findings (Tier A Rules A1–A8 & Temporal Overlap)
              </h3>
              <p className="text-[12px] text-[#5C1A1A] mt-0.5">
                Rule-based programmatic cross-checks over confirmed evidence, spatial calibrations,
                and timeline records. Zero LLM inference.
              </p>
            </div>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-[#991B1B] font-semibold">
            {latest?.tier_a_flags.length ?? 0} Active Flag(s)
          </span>
        </div>

        {!latest ? (
          <div className="bg-white border border-[#E2DFD7] p-6 text-[13px] text-[#525B6B]">
            No consistency audit has been executed for this investigation yet. Click{" "}
            <strong>Run Tier A Only</strong> or <strong>Run Tier A + Live Groq Tier B</strong> above
            when you are ready to cross-check your records.
          </div>
        ) : latest.tier_a_flags.length === 0 ? (
          <div className="bg-white border border-[#E2DFD7] p-6 flex items-center gap-3 text-[13px] text-[#2E5E4E]">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              No deterministic Tier A contradictions detected in the latest audit snapshot.
            </span>
          </div>
        ) : (
          <div className="bg-white border border-[#E2DFD7] overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2DFD7] bg-[#FAF9F6] font-mono text-[10px] uppercase tracking-[0.06em] text-[#525B6B]">
                  <th className="py-3 px-4 w-28">Rule & Sev</th>
                  <th className="py-3 px-4">Deterministic Finding</th>
                  <th className="py-3 px-4 w-56">Supporting References</th>
                  <th className="py-3 px-4 w-64">Clarification Required</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECE9E2] text-[12.5px]">
                {latest.tier_a_flags.map((flag) => (
                  <tr key={flag.flag_id} className="align-top hover:bg-[#FDF2F2]/40">
                    <td className="py-3.5 px-4 font-mono">
                      <div className="font-semibold text-[#991B1B]">{flag.rule}</div>
                      <span className="inline-block mt-1 px-1.5 py-0.5 text-[10px] uppercase bg-[#FDF2F2] text-[#991B1B] border border-[#991B1B]/30 rounded-[2px]">
                        {flag.severity}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 space-y-1">
                      <div className="font-semibold text-[#171A21]">{flag.title}</div>
                      <p className="text-[#525B6B] leading-relaxed">{flag.summary}</p>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-2">
                        {flag.evidence_refs.map((r) => (
                          <RefLink key={r} refId={r} onInspect={onInspectRef} />
                        ))}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-[#171A21] leading-relaxed">
                      {flag.clarification_required}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Crisp Double Hairline Structural Divider */}
      <div className="border-t-2 border-b border-[#D7D2C7] h-1.5" />

      {/* SECTION 06B — ADVISORY ANALYTICAL NOTES (OCHRE TINT) */}
      <section className="space-y-4">
        <div className="bg-[#FCF8EE] border border-[#92400E]/30 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#92400E]" />
            <div>
              <h3 className="font-mono text-[12px] font-semibold uppercase tracking-[0.08em] text-[#92400E]">
                06B · Advisory Analytical Notes (Non-Evidentiary · Requires Independent Human Review)
              </h3>
              <p className="text-[12px] text-[#5A2D0C] mt-0.5">
                Methodological Notice: Advisory hypotheses are non-probative leads only. They are
                never conclusions of fact, and investigator acknowledgement does not establish
                factual truth.
              </p>
            </div>
          </div>
          <span className="font-mono text-[10px] uppercase px-2 py-1 bg-white border border-[#92400E]/30 text-[#92400E] rounded-[2px]">
            {groqConfigured
              ? `Live Groq Ready (${groqModel})`
              : "Offline Reference Mode (GROQ_API_KEY not set)"}
          </span>
        </div>

        {/* Semantic Gate & 7-Stage Validator Diagnostics */}
        {latest?.tier_b_diagnostics && (
          <div className="bg-[#FAF9F6] border border-[#E2DFD7] px-4 py-3 text-[11.5px] font-mono space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[#171A21]">
              <span>
                <strong>Tier B Run Diagnostics:</strong> Model {latest.tier_b_diagnostics.model} · Mode{" "}
                {latest.tier_b_mode}
              </span>
              <span className="text-[#525B6B]">
                Completed: {latest.tier_b_diagnostics.completed_categories.length} · Validator Blocked:{" "}
                {latest.tier_b_diagnostics.rejected_by_validator}
              </span>
            </div>
            {latest.tier_b_diagnostics.completed_categories.length > 0 && (
              <div className="text-[#2E5E4E]">
                Executed Categories: {latest.tier_b_diagnostics.completed_categories.join(", ")}
              </div>
            )}
            {latest.tier_b_diagnostics.ineligible_categories.length > 0 && (
              <div className="text-[#92400E]">
                Semantic Gate Skipped:{" "}
                {latest.tier_b_diagnostics.ineligible_categories
                  .map((x) => `${x.category} (${x.reason})`)
                  .join(" · ")}
              </div>
            )}
            {latest.tier_b_diagnostics.failed_categories.length > 0 && (
              <div className="text-[#991B1B]">
                Category Errors:{" "}
                {latest.tier_b_diagnostics.failed_categories
                  .map((x) => `${x.category}: ${x.error}`)
                  .join(" · ")}
              </div>
            )}
          </div>
        )}

        {!latest || latest.advisory_findings.length === 0 ? (
          <div className="bg-white border border-[#E2DFD7] p-6 text-[13px] text-[#525B6B]">
            No advisory analytical notes recorded for this case.
          </div>
        ) : (
          <div className="space-y-4">
            {latest.advisory_findings.map((finding) => (
              <div
                key={finding.suggestion_id}
                className="bg-white border border-[#E2DFD7] overflow-hidden"
              >
                <div className="px-5 py-3 bg-[#FCF8EE]/60 border-b border-[#E2DFD7] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px]">
                    <span className="font-semibold text-[#92400E]">{finding.suggestion_id}</span>
                    <span className="uppercase text-[#525B6B]">
                      {finding.type.replace(/_/g, " ")}
                    </span>
                    <span className="px-1.5 py-0.5 text-[10px] uppercase bg-white border border-[#92400E]/30 text-[#92400E]">
                      {finding.severity}
                    </span>
                    <span className="text-[#525B6B]">· {finding.source_engine}</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 font-mono text-[10px] uppercase border rounded-[2px] ${
                      finding.review_status === "acknowledged"
                        ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                        : finding.review_status === "not_relevant"
                        ? "bg-[#F5F3EE] text-[#525B6B] border-[#E2DFD7]"
                        : "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                    }`}
                  >
                    {finding.review_status.replace("_", " ")}
                  </span>
                </div>

                <div className="p-5 space-y-4">
                  <div>
                    <h4 className="font-serif text-[17px] font-semibold text-[#171A21]">
                      {finding.title}
                    </h4>
                    <p className="text-[13px] text-[#171A21] leading-relaxed mt-1.5">
                      {finding.summary}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                    <div className="p-3.5 bg-[#FAF9F6] border border-[#ECE9E2]">
                      <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#525B6B] mb-1">
                        Alternative / Benign Explanation
                      </div>
                      <p className="text-[12.5px] text-[#171A21] leading-relaxed">
                        {finding.alternative_explanation}
                      </p>
                    </div>
                    <div className="p-3.5 bg-[#FAF9F6] border border-[#ECE9E2]">
                      <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#525B6B] mb-1">
                        Human Verification Needed
                      </div>
                      <p className="text-[12.5px] text-[#171A21] leading-relaxed">
                        {finding.human_verification_needed}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#ECE9E2]">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#525B6B]">
                      <span>Referenced Records:</span>
                      {finding.evidence_refs.map((r) => (
                        <RefLink key={r} refId={r} onInspect={onInspectRef} />
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewAdvisory(finding.suggestion_id, "acknowledged")}
                        className="px-2.5 py-1 text-[11px] font-mono bg-[#1E3A5F] text-white rounded-[2px] cursor-pointer disabled:opacity-50"
                      >
                        Acknowledge
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setRejectingId(finding.suggestion_id)}
                        className="px-2.5 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] text-[#171A21] rounded-[2px] cursor-pointer"
                      >
                        Not Relevant
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewAdvisory(finding.suggestion_id, "deferred")}
                        className="px-2.5 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] text-[#525B6B] rounded-[2px] cursor-pointer"
                      >
                        Defer
                      </button>
                    </div>
                  </div>

                  {finding.review_status === "acknowledged" && (
                    <p className="text-[11px] font-mono text-[#2E5E4E] bg-[#EFF6F3] px-3 py-1.5 border border-[#2E5E4E]/25">
                      Reviewed by {finding.reviewed_by ?? "Investigator"} — Acknowledgement does not
                      establish factual truth.
                    </p>
                  )}

                  {finding.review_comment && (
                    <p className="text-[11.5px] font-mono text-[#525B6B] bg-[#FAF9F6] px-3 py-1.5 border border-[#ECE9E2]">
                      Investigator Note: {finding.review_comment}
                    </p>
                  )}

                  {rejectingId === finding.suggestion_id && (
                    <div className="flex gap-2 pt-1">
                      <input
                        value={commentMap[finding.suggestion_id] ?? ""}
                        onChange={(e) =>
                          setCommentMap((m) => ({ ...m, [finding.suggestion_id]: e.target.value }))
                        }
                        placeholder="Mandatory rationale for marking Not Relevant..."
                        className="flex-1 px-2.5 py-1 text-[12px] border border-[#92400E]/40 rounded-[2px]"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewAdvisory(finding.suggestion_id, "not_relevant")}
                        className="px-3 py-1 text-[11px] font-mono bg-[#92400E] text-white rounded-[2px] cursor-pointer"
                      >
                        Confirm Not Relevant
                      </button>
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
