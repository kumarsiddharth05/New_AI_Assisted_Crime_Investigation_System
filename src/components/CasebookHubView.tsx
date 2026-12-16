import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FilePlus2,
  FlaskConical,
  FolderDown,
  FolderOpen,
  Layers,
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

const WORKFLOW_CHAPTERS = [
  {
    idx: "01",
    title: "Matter Brief & Scene Plates",
    body: "Open a case file and ingest unmodified PNG or JPEG photographs. Each original file is SHA-256 checksummed and preserved untouched.",
  },
  {
    idx: "02",
    title: "Visual Detection & Evidence Catalog",
    body: "Run Roboflow SAM 3 concept segmentation or draw manual regions on plates. Confirm, dismiss with rationale, and promote verified exhibits.",
  },
  {
    idx: "03",
    title: "Calibrated Spatial Reconstruction",
    body: "Define a floor or surface plane, compute a 4-point homography, project confirmed exhibits, and measure metric distances with 95% Monte Carlo intervals.",
  },
  {
    idx: "04",
    title: "Field Notes, Chronology & Review",
    body: "Log versioned observations and witness statements, review verbatim-grounded claims into a deterministic timeline, run consistency checks, and publish a PDF dossier.",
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
  const [showDemoFacility, setShowDemoFacility] = useState(false);
  const [busy, setBusy] = useState(false);

  // Clean intake form — zero hardcoded fake investigator or room defaults
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [investigator, setInvestigator] = useState("");
  const [caseType, setCaseType] = useState("general_investigation");
  const [windowStart, setWindowStart] = useState("");
  const [windowEnd, setWindowEnd] = useState("");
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
        incident_window_end: windowEnd.trim() || null,
        description: description.trim() || undefined,
      });
      setTitle("");
      setLocation("");
      setInvestigator("");
      setWindowStart("");
      setWindowEnd("");
      setDescription("");
      setShowCreateForm(false);
      await onRefreshCases();
      await onOpenCase(created.case_id);
      onNotify(`Investigation ${created.case_id} opened and persisted to SQLite.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to open new investigation.");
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
        onNotify(
          `Loaded synthetic demonstration case(s): ${res.loaded_case_ids.join(", ")}.`
        );
      } else {
        onNotify("Synthetic demonstration cases are already present in the Testing Facility.");
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load demonstration cases.");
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
      onNotify(`Imported benchmark fixture ${fixtureId} as ${res.case_id}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to import benchmark fixture.");
    } finally {
      setBusy(false);
    }
  };

  const renderIntakeForm = (standalone: boolean) => (
    <form
      onSubmit={handleCreateCase}
      className={`${
        standalone ? "bg-white border border-[#E2DFD7] p-7" : "bg-[#FAF9F6] border border-[#E2DFD7] p-6"
      } space-y-5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2DFD7]">
        <div>
          <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#1E3A5F] font-semibold">
            Case Intake · SQLite Persisted
          </p>
          <h2 className="font-serif text-[20px] font-semibold text-[#171A21] mt-0.5">
            {standalone ? "Open Your First Investigation" : "Open New Investigation Record"}
          </h2>
        </div>
        {!standalone && (
          <button
            type="button"
            onClick={() => setShowCreateForm(false)}
            className="text-xs font-mono text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <label
            htmlFor="intake-title"
            className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
          >
            Investigation Title *
          </label>
          <input
            id="intake-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Harbor Storage Unit 12 Forced Entry"
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>

        <div>
          <label
            htmlFor="intake-location"
            className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
          >
            Scene Location
          </label>
          <input
            id="intake-location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g., Pier 7, North Corridor, Unit 12"
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>

        <div>
          <label
            htmlFor="intake-investigator"
            className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
          >
            Lead Investigator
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

        <div>
          <label
            htmlFor="intake-type"
            className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
          >
            Matter Classification
          </label>
          <select
            id="intake-type"
            value={caseType}
            onChange={(e) => setCaseType(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          >
            <option value="general_investigation">General Scene Investigation</option>
            <option value="burglary">Burglary / Forced Entry</option>
            <option value="assault">Violent Scene / Assault</option>
            <option value="property_damage">Property Damage / Arson</option>
            <option value="vehicle_incident">Vehicle / Traffic Scene</option>
            <option value="preliminary_intake">Preliminary Intake</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="intake-win-start"
              className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
            >
              Window Start (Opt.)
            </label>
            <input
              id="intake-win-start"
              type="text"
              value={windowStart}
              onChange={(e) => setWindowStart(e.target.value)}
              placeholder="2026-12-14 21:00"
              className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
          </div>
          <div>
            <label
              htmlFor="intake-win-end"
              className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
            >
              Window End (Opt.)
            </label>
            <input
              id="intake-win-end"
              type="text"
              value={windowEnd}
              onChange={(e) => setWindowEnd(e.target.value)}
              placeholder="2026-12-14 23:30"
              className="w-full px-2.5 py-2 text-xs font-mono bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
            />
          </div>
        </div>

        <div className="md:col-span-2">
          <label
            htmlFor="intake-description"
            className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[#525B6B] mb-1.5"
          >
            Preliminary Matter Summary (Factual Observations Only)
          </label>
          <textarea
            id="intake-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Summarize initial dispatch context, entry condition, or scope of examination. You can revise this brief as the investigation develops."
            className="w-full px-3 py-2 text-sm bg-white border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#ECE9E2]">
        <p className="text-xs text-[#525B6B]">
          All fields can be updated later. Unfinished investigations save automatically and can be resumed anytime.
        </p>
        <button
          type="submit"
          disabled={busy || !title.trim()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white disabled:opacity-50 cursor-pointer"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          {busy ? "Opening Case File…" : "Open Case File & Begin"}
        </button>
      </div>
    </form>
  );

  const renderCaseRow = (item: CaseListItem) => {
    const progress = summarizeHubCaseProgress(item);
    return (
      <article
        key={item.case_id}
        className="py-5 px-6 hover:bg-[#FAF9F6]/80 transition-colors grid grid-cols-1 lg:grid-cols-12 gap-5 items-center"
      >
        <div className="lg:col-span-6 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono">
            <span className="font-semibold text-[#1E3A5F]">{item.case_id}</span>
            <span className="text-[#D4D0C5]">·</span>
            <span className="uppercase text-[#525B6B]">{item.status.replace(/_/g, " ")}</span>
            <span className="text-[#D4D0C5]">·</span>
            <span
              className={`font-semibold ${
                progress.hasPendingReview ? "text-[#92400E]" : "text-[#2E5E4E]"
              }`}
            >
              {progress.stageLabel}
            </span>
          </div>
          <h3 className="font-serif text-xl font-semibold text-[#171A21] leading-snug">
            {item.title}
          </h3>
          <p className="text-xs text-[#525B6B]">
            {item.location} · Lead: {item.investigator}
          </p>
          <p className="text-xs text-[#374151] pt-0.5">
            <span className="font-mono text-[11px] uppercase tracking-wider text-[#525B6B] mr-1.5">
              Next:
            </span>
            {progress.nextStepHint}
          </p>
        </div>

        <div className="lg:col-span-4 space-y-2.5">
          {/* 6-segment editorial progress hairline */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-[#525B6B] tabular-nums">
              <span>Milestones populated</span>
              <span className="font-semibold text-[#171A21]">
                {progress.completedStages} / {progress.totalStages}
              </span>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {Array.from({ length: progress.totalStages }).map((_, i) => (
                <div
                  key={i}
                  className={`h-1.5 ${
                    i < progress.completedStages ? "bg-[#1E3A5F]" : "bg-[#E2DFD7]"
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-[#525B6B] tabular-nums">
            <span>{item.photo_count} plate{item.photo_count === 1 ? "" : "s"}</span>
            <span>{item.evidence_count} exhibit{item.evidence_count === 1 ? "" : "s"}</span>
            <span>{item.note_count} note{item.note_count === 1 ? "" : "s"}</span>
            <span>{item.timeline_count} timeline</span>
            <span>{item.report_count} dossier{item.report_count === 1 ? "" : "s"}</span>
          </div>
        </div>

        <div className="lg:col-span-2 flex lg:justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onOpenCase(item.case_id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white cursor-pointer"
          >
            Resume
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="max-w-[1220px] mx-auto px-4 py-4 space-y-8">
      {isEmpty ? (
        /* Genuine Empty Workspace Landing — Start From Zero */
        <>
          <section className="border-b border-[#171A21] pb-6 space-y-2.5">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1E3A5F] font-semibold">
              Forensic Investigation Casebook · Empty Workspace
            </p>
            <h1 className="font-serif text-3xl sm:text-[38px] font-semibold tracking-tight text-[#171A21] leading-tight">
              Begin Your First Investigation
            </h1>
            <p className="text-sm text-[#374151] max-w-2xl leading-relaxed">
              This workspace contains no preloaded records. Open a case file below to document a scene
              from scratch—photographs, visual detection review, calibrated planar measurements,
              versioned notes, consistency checks, and immutable PDF dossiers develop progressively as
              you add material.
            </p>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-7">{renderIntakeForm(true)}</div>

            <aside className="lg:col-span-5 bg-white border border-[#E2DFD7] p-7 space-y-5">
              <div className="pb-3 border-b border-[#E2DFD7]">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#525B6B]">
                  Investigative Progression
                </p>
                <h2 className="font-serif text-[20px] font-semibold text-[#171A21] mt-0.5">
                  How a Case File Develops
                </h2>
              </div>
              <ol className="divide-y divide-[#ECE9E2]">
                {WORKFLOW_CHAPTERS.map((step) => (
                  <li key={step.idx} className="py-3.5 first:pt-0 last:pb-0 flex gap-3.5">
                    <span className="font-mono text-xs font-semibold text-[#1E3A5F] shrink-0 pt-0.5">
                      {step.idx}
                    </span>
                    <div className="space-y-1">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
                        {step.title}
                      </h3>
                      <p className="text-xs text-[#525B6B] leading-relaxed">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <p className="text-[11.5px] text-[#525B6B] pt-3 border-t border-[#ECE9E2] leading-relaxed">
                Work in any order: start with field notes before photographs arrive, revisit earlier
                detections, or generate interim dossiers while questions remain open.
              </p>
            </aside>
          </div>
        </>
      ) : (
        /* Returning Investigator Casebook Ledger */
        <>
          <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#171A21] pb-5">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#1E3A5F] font-semibold">
                Forensic Investigation Casebook · Saved Records
              </p>
              <h1 className="font-serif text-3xl font-semibold tracking-tight text-[#171A21] mt-1">
                Active &amp; Saved Investigations
              </h1>
              <p className="text-xs text-[#525B6B] mt-1">
                Resume any unfinished investigation where you left off, or open a new case file from scratch.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white cursor-pointer"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              {showCreateForm ? "Close Intake Form" : "Start New Investigation"}
            </button>
          </section>

          {showCreateForm && renderIntakeForm(false)}

          {/* User-Created Investigations */}
          <section className="bg-white border border-[#E2DFD7]">
            <div className="px-6 py-3.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-[#1E3A5F]" />
                <h2 className="font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[#171A21]">
                  Your Investigations ({realCases.length})
                </h2>
              </div>
              <span className="font-mono text-[11px] text-[#525B6B]">
                SQLite Persisted · SHA-256 Protected
              </span>
            </div>

            {realCases.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <p className="text-sm font-medium text-[#171A21]">
                  No investigator-created case files yet.
                </p>
                <p className="text-xs text-[#525B6B] max-w-md mx-auto">
                  Only synthetic demonstration or benchmark cases are currently loaded below. Click
                  “Start New Investigation” above to build a real case from zero.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#E2DFD7]">{realCases.map(renderCaseRow)}</div>
            )}
          </section>

          {/* Loaded Synthetic / Benchmark Cases (visually segregated) */}
          {demoCases.length > 0 && (
            <section className="bg-white border border-[#D4D0C5]">
              <div className="px-6 py-3 border-b border-[#E2DFD7] bg-[#F7F6F2] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FlaskConical className="w-3.5 h-3.5 text-[#525B6B]" />
                  <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525B6B]">
                    Loaded Synthetic Demonstration &amp; Benchmark Cases ({demoCases.length})
                  </h2>
                </div>
                <span className="font-mono text-[10.5px] text-[#525B6B]">
                  Non-evidentiary reference material
                </span>
              </div>
              <div className="divide-y divide-[#ECE9E2]">{demoCases.map(renderCaseRow)}</div>
            </section>
          )}
        </>
      )}

      {/* Explicitly Separated Demonstration & Testing Facility */}
      <section className="bg-[#F7F6F2] border border-[#D4D0C5]">
        <button
          type="button"
          onClick={() => setShowDemoFacility((v) => !v)}
          className="w-full px-6 py-4 flex flex-wrap items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#F2EFE9]/70 transition-colors"
        >
          <div className="flex items-center gap-3">
            <FlaskConical className="w-4 h-4 text-[#525B6B] shrink-0" />
            <div>
              <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[#171A21]">
                Demonstration &amp; Testing Facility (Optional Synthetic Data)
              </p>
              <p className="text-xs text-[#525B6B] mt-0.5">
                Separated from real investigations. Load synthetic sample cases or Module 1 benchmark
                fixtures ({fixtures.length} available) only when evaluating system capabilities.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#1E3A5F]">
            {showDemoFacility ? "Hide Facility" : "Open Facility"}
            {showDemoFacility ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
        </button>

        {showDemoFacility && (
          <div className="px-6 pb-6 pt-4 border-t border-[#E2DFD7] space-y-6">
            <div className="bg-white border border-[#E2DFD7] p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#171A21]">
                  <Layers className="w-3.5 h-3.5 text-[#1E3A5F]" />
                  Synthetic Sample Investigations (CASE-RPT-001 &amp; CASE-MIN-001)
                </div>
                <p className="text-xs text-[#525B6B] leading-relaxed">
                  Loads a complete 5-module synthetic study (two rendered plates, calibrated floorplan,
                  evidence coordinates, timeline overlap, and sample advisory note) plus a minimal
                  preliminary intake case. Does not modify or overwrite any of your real cases.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleLoadDemoSamples}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#1E3A5F] text-[#1E3A5F] hover:bg-[#1E3A5F] hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
              >
                <FolderDown className="w-3.5 h-3.5" />
                Load Synthetic Sample Cases
              </button>
            </div>

            {fixtures.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525B6B]">
                    Module 1 Analytical Benchmark Fixtures (cases/C0–C14.json)
                  </h3>
                  <span className="font-mono text-[10.5px] text-[#525B6B]">
                    Imported as FIX-C#
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto pr-1">
                  {fixtures.map((f) => (
                    <button
                      key={f.fixture_id}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleImportFixture(f.fixture_id)}
                      className="text-left p-3 bg-white border border-[#E2DFD7] hover:border-[#1E3A5F] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-[#1E3A5F]">
                          {f.fixture_id}
                        </span>
                        <span className="font-mono text-[10.5px] text-[#525B6B]">
                          {f.imported ? "Open Imported" : "Import"}
                        </span>
                      </div>
                      <p className="text-xs text-[#171A21] mt-1 line-clamp-1">{f.title}</p>
                      <p className="text-[11px] text-[#525B6B] mt-0.5 capitalize">
                        {f.case_type.replace(/_/g, " ")}
                      </p>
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
