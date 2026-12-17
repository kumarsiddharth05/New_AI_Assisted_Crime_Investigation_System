import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FilePlus2,
  FlaskConical,
  FolderDown,
  Trash2,
} from "lucide-react";
import { api } from "../api.ts";
import type { CaseListItem, FixtureSummary } from "../types.ts";
import { summarizeHubCaseProgress } from "../utils/progression.ts";

interface CasebookHubViewProps {
  cases: CaseListItem[];
  fixtures: FixtureSummary[];
  onOpenCase: (caseId: string) => Promise<void>;
  onRefreshCases: () => Promise<void>;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

const SIMPLE_STEPS = [
  {
    idx: "01",
    title: "Add Photos & Mark Evidence",
    body: "Upload scene photos, detect items automatically or draw boxes, and add relevant items to your evidence list.",
  },
  {
    idx: "02",
    title: "Generate a 2D Floor Plan",
    body: "Turn a scene photo into a top-down layout of floor-level evidence, with room dimensions for distances.",
  },
  {
    idx: "03",
    title: "Record Notes & Build the Timeline",
    body: "Save field notes and witness statements to automatically organize involved people, facts, and a chronological timeline.",
  },
  {
    idx: "04",
    title: "Review & Export Report",
    body: "Ask the Assistant questions about the case and generate a clean PDF report at any stage.",
  },
];

export const CasebookHubView: React.FC<CasebookHubViewProps> = ({
  cases,
  fixtures,
  onOpenCase,
  onRefreshCases,
  onError,
  onNotify,
}) => {
  const isEmpty = cases.length === 0;
  const [showCreateForm, setShowCreateForm] = useState(isEmpty);
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [showSampleCases, setShowSampleCases] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveCaseId, setConfirmRemoveCaseId] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [investigator, setInvestigator] = useState("");
  const [caseType, setCaseType] = useState("general_investigation");
  const [windowStart, setWindowStart] = useState("");
  const [description, setDescription] = useState("");

  const realCases = useMemo(() => cases.filter((c) => !c.is_demo_case), [cases]);
  const demoCases = useMemo(() => cases.filter((c) => c.is_demo_case), [cases]);

  const handleCreateCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const created = await api.createCase({
        title: title.trim(),
        location: location.trim() || undefined,
        investigator: investigator.trim() || undefined,
        case_type: caseType,
        incident_window_start: windowStart.trim() || null,
        incident_window_end: null,
        description: description.trim() || undefined,
      });
      setTitle("");
      setLocation("");
      setInvestigator("");
      setWindowStart("");
      setDescription("");
      setShowOptionalFields(false);
      setShowCreateForm(false);
      await onRefreshCases();
      await onOpenCase(created.case_id);
      onNotify(`Case ${created.case_id} created.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to create case.");
    } finally {
      setBusy(false);
    }
  };

  const handleLoadDemoSamples = async () => {
    setBusy(true);
    try {
      const res = await api.loadDemoSamples();
      await onRefreshCases();
      if (res.loaded_case_ids.length > 0) {
        onNotify(`Loaded sample case(s): ${res.loaded_case_ids.join(", ")}.`);
      } else {
        onNotify("Sample cases are already loaded.");
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load sample cases.");
    } finally {
      setBusy(false);
    }
  };

  const handleImportFixture = async (fixtureId: string) => {
    setBusy(true);
    try {
      const res = await api.importFixture(fixtureId);
      await onRefreshCases();
      await onOpenCase(res.case_id);
      onNotify(`Opened sample case ${res.case_id}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to open sample case.");
    } finally {
      setBusy(false);
    }
  };

  const renderIntakeForm = (standalone: boolean) => (
    <form
      onSubmit={handleCreateCase}
      className={`${
        standalone ? "bg-white border border-[#E2DFD7] p-7" : "bg-white border border-[#1E3A5F]/40 p-6"
      } space-y-5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2DFD7]">
        <h2 className="font-serif text-[20px] font-semibold text-[#171A21]">
          {standalone ? "Start a New Investigation" : "New Investigation"}
        </h2>
        {!standalone && (
          <button
            type="button"
            onClick={() => setShowCreateForm(false)}
            className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <label
            htmlFor="intake-title"
            className="block text-xs font-medium text-[#374151] mb-1.5"
          >
            Case Title *
          </label>
          <input
            id="intake-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Harbor Room Assault Investigation"
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>

        <div>
          <label
            htmlFor="intake-location"
            className="block text-xs font-medium text-[#374151] mb-1.5"
          >
            Location <span className="text-[#7A8291] font-normal">(optional)</span>
          </label>
          <input
            id="intake-location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g., Pier 7, Unit 12"
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>

        <div>
          <label
            htmlFor="intake-investigator"
            className="block text-xs font-medium text-[#374151] mb-1.5"
          >
            Lead Investigator <span className="text-[#7A8291] font-normal">(optional)</span>
          </label>
          <input
            id="intake-investigator"
            type="text"
            value={investigator}
            onChange={(e) => setInvestigator(e.target.value)}
            placeholder="e.g., Det. M. Alvarez"
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>
      </div>

      {/* Collapsible Optional Details */}
      <div>
        <button
          type="button"
          onClick={() => setShowOptionalFields((v) => !v)}
          className="inline-flex items-center gap-1 text-xs text-[#1E3A5F] hover:underline cursor-pointer"
        >
          {showOptionalFields ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
          {showOptionalFields ? "Hide additional details" : "Add summary, category, or incident time"}
        </button>

        {showOptionalFields && (
          <div className="mt-4 pt-4 border-t border-[#ECE9E2] grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="intake-type"
                className="block text-xs font-medium text-[#374151] mb-1.5"
              >
                Category
              </label>
              <select
                id="intake-type"
                value={caseType}
                onChange={(e) => setCaseType(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              >
                <option value="general_investigation">General Investigation</option>
                <option value="burglary">Burglary / Forced Entry</option>
                <option value="assault">Assault / Violent Incident</option>
                <option value="property_damage">Property Damage / Arson</option>
                <option value="vehicle_incident">Vehicle Incident</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="intake-win-start"
                className="block text-xs font-medium text-[#374151] mb-1.5"
              >
                Incident Report Time <span className="text-[#7A8291] font-normal">(optional)</span>
              </label>
              <input
                id="intake-win-start"
                type="text"
                value={windowStart}
                onChange={(e) => setWindowStart(e.target.value)}
                placeholder="e.g., 2026-12-14 21:00"
                className="w-full px-3 py-2 text-xs font-mono bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>

            <div className="md:col-span-2">
              <label
                htmlFor="intake-description"
                className="block text-xs font-medium text-[#374151] mb-1.5"
              >
                Brief Summary
              </label>
              <textarea
                id="intake-description"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Initial dispatch details or summary of the scene..."
                className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#ECE9E2]">
        <p className="text-xs text-[#525B6B]">
          Everything saves automatically and can be edited anytime.
        </p>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white disabled:opacity-50 cursor-pointer rounded-[2px]"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          {busy ? "Creating…" : "Create Case"}
        </button>
      </div>
    </form>
  );

  const renderCaseRow = (item: CaseListItem) => {
    const progress = summarizeHubCaseProgress(item);
    return (
      <article
        key={item.case_id}
        onClick={() => void onOpenCase(item.case_id)}
        className="py-5 px-6 hover:bg-[#FAF9F6] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer group"
      >
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#525B6B]">
            <span className="font-mono font-semibold text-[#1E3A5F]">{item.case_id}</span>
            <span>·</span>
            <span className="capitalize">{item.status.replace(/_/g, " ")}</span>
            {progress.hasPendingReview && (
              <>
                <span>·</span>
                <span className="font-medium text-[#92400E]">{progress.nextStepHint}</span>
              </>
            )}
          </div>
          <h3 className="font-serif text-[21px] font-semibold text-[#171A21] group-hover:text-[#1E3A5F] transition-colors leading-snug">
            {item.title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#525B6B]">
            {item.location && <span>{item.location}</span>}
            {item.location && item.investigator && <span>·</span>}
            {item.investigator && <span>{item.investigator}</span>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 font-mono text-[11px] text-[#525B6B] tabular-nums">
            <span>
              {item.photo_count} photo{item.photo_count === 1 ? "" : "s"}
            </span>
            <span>
              {item.evidence_count} exhibit{item.evidence_count === 1 ? "" : "s"}
            </span>
            <span>
              {item.note_count} note{item.note_count === 1 ? "" : "s"}
            </span>
            <span>
              {item.timeline_count} event{item.timeline_count === 1 ? "" : "s"}
            </span>
            {item.report_count > 0 && (
              <span>
                {item.report_count} report{item.report_count === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>

        <div
          className="shrink-0 flex items-center gap-2"
          onClick={(e) => e.stopPropagation()}
        >
          {confirmRemoveCaseId === item.case_id ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={async (e) => {
                  e.stopPropagation();
                  setBusy(true);
                  try {
                    await api.deleteCase(item.case_id);
                    setConfirmRemoveCaseId(null);
                    await onRefreshCases();
                    onNotify(`Case ${item.case_id} removed.`);
                  } catch (err) {
                    onError(err instanceof Error ? err.message : "Failed to remove case.");
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-3 py-2 text-xs font-medium bg-[#991B1B] hover:bg-[#7F1D1D] text-white cursor-pointer rounded-[2px] disabled:opacity-50"
              >
                Confirm Remove
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmRemoveCaseId(null);
                }}
                className="px-2.5 py-2 text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmRemoveCaseId(item.case_id);
                }}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs text-[#525B6B] hover:text-[#991B1B] border border-[#D4D0C5] hover:border-[#991B1B]/40 bg-white cursor-pointer rounded-[2px]"
                title={`Remove ${item.case_id}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void onOpenCase(item.case_id);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white cursor-pointer rounded-[2px]"
              >
                Open
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="max-w-[1080px] mx-auto px-2 py-3 space-y-8">
      {isEmpty ? (
        <>
          <section className="border-b border-[#171A21] pb-5 space-y-2">
            <h1 className="font-serif text-3xl sm:text-[36px] font-semibold tracking-tight text-[#171A21] leading-tight">
              Investigations
            </h1>
            <p className="text-sm text-[#525B6B] max-w-xl leading-relaxed">
              Open a new case file to organize scene photographs, evidence, floor plans, notes, and
              timelines in one place.
            </p>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-7">{renderIntakeForm(true)}</div>

            <aside className="lg:col-span-5 bg-white border border-[#E2DFD7] p-6 space-y-4">
              <h2 className="font-serif text-[19px] font-semibold text-[#171A21] pb-3 border-b border-[#E2DFD7]">
                How It Works
              </h2>
              <ol className="divide-y divide-[#ECE9E2]">
                {SIMPLE_STEPS.map((step) => (
                  <li key={step.idx} className="py-3.5 first:pt-0 last:pb-0 flex gap-3">
                    <span className="font-mono text-xs font-semibold text-[#1E3A5F] shrink-0 pt-0.5">
                      {step.idx}
                    </span>
                    <div className="space-y-0.5">
                      <h3 className="text-xs font-semibold text-[#171A21]">{step.title}</h3>
                      <p className="text-xs text-[#525B6B] leading-relaxed">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </aside>
          </div>
        </>
      ) : (
        <>
          <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#171A21] pb-5">
            <div>
              <h1 className="font-serif text-3xl font-semibold tracking-tight text-[#171A21]">
                Investigations
              </h1>
              <p className="text-xs text-[#525B6B] mt-1">
                Resume a saved case or start a new investigation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white cursor-pointer rounded-[2px]"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              {showCreateForm ? "Close" : "New Case"}
            </button>
          </section>

          {showCreateForm && renderIntakeForm(false)}

          {/* User Investigations */}
          <section className="bg-white border border-[#E2DFD7]">
            {realCases.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-[#171A21]">No cases created yet.</p>
                <p className="text-xs text-[#525B6B]">
                  Click <strong>New Case</strong> above to begin an investigation.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E2DFD7]">{realCases.map(renderCaseRow)}</div>
            )}
          </section>

          {/* Loaded Sample Cases (only if loaded) */}
          {demoCases.length > 0 && (
            <section className="bg-white border border-[#E2DFD7]">
              <div className="px-6 py-3 border-b border-[#E2DFD7] bg-[#F7F6F2] flex items-center justify-between">
                <h2 className="text-xs font-medium text-[#525B6B]">
                  Sample Cases ({demoCases.length})
                </h2>
              </div>
              <div className="divide-y divide-[#ECE9E2]">{demoCases.map(renderCaseRow)}</div>
            </section>
          )}
        </>
      )}

      {/* Tucked-away Sample Cases Drawer */}
      <section className="border-t border-[#E2DFD7] pt-4">
        <button
          type="button"
          onClick={() => setShowSampleCases((v) => !v)}
          className="inline-flex items-center gap-2 text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
        >
          <FlaskConical className="w-3.5 h-3.5" />
          <span>Sample &amp; demo cases</span>
          {showSampleCases ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>

        {showSampleCases && (
          <div className="mt-4 bg-white border border-[#E2DFD7] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5 max-w-lg">
                <p className="text-xs font-semibold text-[#171A21]">Load Example Cases</p>
                <p className="text-xs text-[#525B6B]">
                  Adds pre-built sample cases so you can explore the workspace without modifying your
                  own cases.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleLoadDemoSamples}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F] hover:text-white transition-colors disabled:opacity-50 cursor-pointer rounded-[2px]"
              >
                <FolderDown className="w-3.5 h-3.5" />
                Load Sample Cases
              </button>
            </div>

            {fixtures.length > 0 && (
              <div className="space-y-2.5 pt-4 border-t border-[#ECE9E2]">
                <p className="text-xs font-medium text-[#525B6B]">
                  Additional Test Scenarios ({fixtures.length})
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-1">
                  {fixtures.map((f) => (
                    <button
                      key={f.fixture_id}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleImportFixture(f.fixture_id)}
                      className="text-left p-2.5 bg-[#FAF9F6] border border-[#E2DFD7] hover:border-[#1E3A5F] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono font-semibold text-[#1E3A5F]">
                          {f.fixture_id}
                        </span>
                        <span className="text-[#525B6B]">{f.imported ? "Open" : "Load"}</span>
                      </div>
                      <p className="text-xs text-[#171A21] mt-0.5 line-clamp-1">{f.title}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
