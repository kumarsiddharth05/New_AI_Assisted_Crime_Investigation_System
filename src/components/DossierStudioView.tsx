import React, { useEffect, useState } from "react";
import { api } from "../api.ts";
import type { CaseWorkspacePayload, WorkspaceActionCue, WorkspaceTab } from "../types.ts";
import { RefLink } from "./RefLink.tsx";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FileJson,
  Lock,
  Printer,
  ShieldCheck,
} from "lucide-react";

interface DossierStudioViewProps {
  workspace: CaseWorkspacePayload;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

export const DossierStudioView: React.FC<DossierStudioViewProps> = ({
  workspace,
  onNavigate,
  onRefresh,
  onInspectRef,
  onError,
  onNotify,
}) => {
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(
    `${workspace.case.title} — Forensic Investigation Dossier`
  );
  const [sections, setSections] = useState({
    include_notes: true,
    include_photos: true,
    include_spatial: true,
    include_timeline: true,
    include_analysis: true,
  });
  const [verifiedMap, setVerifiedMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setTitle(`${workspace.case.title} — Forensic Investigation Dossier`);
  }, [workspace.case.case_id, workspace.case.title]);

  const allRevisions = workspace.reports.flatMap((r) => r.revisions).reverse();

  const handleGenerate = async () => {
    setBusy(true);
    try {
      const res = await api.generateReport(workspace.case.case_id, {
        title: title.trim() || `${workspace.case.title} — Forensic Investigation Dossier`,
        ...sections,
      });
      await onRefresh();
      onNotify(
        `Immutable PDF dossier ${res.revision.report_revision_id} generated and SHA-256 archived.`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyRevision = async (revId: string) => {
    setBusy(true);
    try {
      const res = await api.verifyReportIntegrity(workspace.case.case_id, revId);
      setVerifiedMap((m) => ({ ...m, [revId]: res.ok }));
      onNotify(
        res.ok
          ? `${revId} verified intact against archived SHA-256 digest.`
          : `${revId} integrity mismatch detected!`
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmedDets = workspace.detections.filter((d) => d.disposition === "confirmed").length;
  const openQCount = workspace.open_questions.filter((q) => !q.resolved).length;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#525B6B]">
            07 · Module 6 Persistent PDF Publication & Archival Provenance
          </p>
          <h2 className="font-serif text-[24px] font-semibold tracking-tight text-[#171A21] mt-1">
            Forensic Dossier Publication Studio
          </h2>
        </div>
        <div className="font-mono text-[11px] text-[#525B6B] tabular-nums">
          Live Case Fingerprint: {workspace.case.source_fingerprint_sha256.slice(0, 16)}…
        </div>
      </div>

      {/* Honest Chapter Readiness Overview (Drafts permitted at any stage) */}
      <div className="bg-white border border-[#E2DFD7] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-mono uppercase tracking-[0.08em] font-semibold text-[#1E3A5F]">
            Dossier Content Readiness (Interim Dossiers Allowed at Any Stage)
          </h3>
          <span className="font-mono text-[10.5px] text-[#525B6B]">
            Empty chapters are disclosed honestly without fabricated placeholder data
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
          {(
            [
              {
                label: "Scene Plates",
                populated: workspace.photos.length > 0,
                detail: `${workspace.photos.length} plate(s)`,
                tab: "plates" as WorkspaceTab,
              },
              {
                label: "Confirmed Exhibits",
                populated: workspace.evidence.length > 0,
                detail: `${workspace.evidence.length} exhibit(s)`,
                tab: "plates" as WorkspaceTab,
              },
              {
                label: "Spatial Map",
                populated: workspace.calibrations.some((c) =>
                  c.revisions.some((r) => r.revision.confirmation_status === "confirmed")
                ),
                detail: `${workspace.planes.length} plane(s) · ${workspace.measurements.length} dist`,
                tab: "spatial" as WorkspaceTab,
              },
              {
                label: "Notes & Timeline",
                populated: workspace.notes.length > 0 || workspace.timeline.length > 0,
                detail: `${workspace.notes.length} note(s) · ${workspace.timeline.length} event(s)`,
                tab: "chronology" as WorkspaceTab,
              },
              {
                label: "Consistency Audit",
                populated: Boolean(workspace.analysis.latest?.is_current_state),
                statusLabel: workspace.analysis.latest
                  ? workspace.analysis.latest.is_current_state
                    ? "Ready"
                    : "Stale"
                  : "Empty",
                detail: workspace.analysis.latest
                  ? workspace.analysis.latest.is_current_state
                    ? "Current snapshot"
                    : "Stale — refresh recommended"
                  : "Not yet run",
                tab: "consistency" as WorkspaceTab,
              },
            ]
          ).map((ch) => (
            <button
              key={ch.label}
              type="button"
              onClick={() => onNavigate?.(ch.tab)}
              className="text-left p-3 bg-[#FAF9F6] border border-[#E2DFD7] hover:border-[#1E3A5F] transition-colors cursor-pointer space-y-0.5"
            >
              <div className="flex items-center justify-between gap-1 font-mono text-[10.5px]">
                <span className="font-semibold text-[#171A21]">{ch.label}</span>
                <span className={ch.populated ? "text-[#2E5E4E]" : "text-[#92400E]"}>
                  {"statusLabel" in ch && ch.statusLabel ? ch.statusLabel : ch.populated ? "Ready" : "Empty"}
                </span>
              </div>
              <p className="font-mono text-[11px] text-[#525B6B]">{ch.detail}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Generation Controls & Read-Only Guarantee */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-[#E2DFD7] p-5 space-y-5">
          <div className="border-b border-[#ECE9E2] pb-3">
            <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
              Configure Immutable Dossier Revision
            </h3>
            <p className="text-[12px] text-[#525B6B] mt-1">
              Report generation is strictly read-only over confirmed records and performs zero AI
              inference.
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-mono uppercase text-[#525B6B] mb-1">
              Dossier Title
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-1.5 text-[13px] border border-[#E2DFD7] rounded-[2px]"
            />
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-mono uppercase text-[#525B6B]">Included Sections</div>
            {(
              [
                ["include_photos", "01–02 · Unmodified & Annotated Photographic Plates"],
                ["include_spatial", "03 · Calibrated 2D Floorplan, Coordinates & Distances"],
                ["include_notes", "04 · Confirmed Evidence Profiles & Versioned Field Notes"],
                ["include_timeline", "05 · Vector Chronology & Witness Statements"],
                ["include_analysis", "06A/06B · Segregated Deterministic & Advisory Analysis"],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center gap-2.5 text-[12.5px] text-[#171A21] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={sections[key]}
                  onChange={(e) => setSections((s) => ({ ...s, [key]: e.target.checked }))}
                />
                <span>{label}</span>
              </label>
            ))}

            <div className="flex items-center gap-2.5 text-[12.5px] text-[#525B6B] pt-1">
              <Lock className="w-3.5 h-3.5 text-[#1E3A5F]" />
              <span>07 & Appendix A1 · Limitations, Open Questions & SHA-256 Register (Mandatory)</span>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleGenerate}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-[13px] font-medium bg-[#1E3A5F] hover:bg-[#162C49] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            {busy ? "Rendering Vector PDF Dossier…" : "Generate Immutable PDF Dossier"}
          </button>

          <div className="pt-3 border-t border-[#ECE9E2] space-y-2">
            <div className="text-[11px] font-mono uppercase text-[#525B6B]">
              Structured Machine Exchange (Draft-07)
            </div>
            <p className="text-[11.5px] text-[#525B6B] leading-relaxed">
              Exports confirmed evidence, active context, timeline, and selected spatial coordinates
              only. Strictly excludes unreviewed detections, pending candidates, and raw mask arrays.
            </p>
            <a
              href={api.getExportCaseContextUrl(workspace.case.case_id, true)}
              download={`${workspace.case.case_id}_case_context.json`}
              className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 text-[12px] font-mono bg-[#FAF9F6] hover:bg-[#F2F0EB] border border-[#D4D0C5] text-[#171A21] rounded-[2px]"
            >
              <FileJson className="w-3.5 h-3.5 text-[#1E3A5F]" />
              Export Draft-07 case_context.json
            </a>
          </div>
        </div>

        {/* Immutable Revision Ledger */}
        <div className="lg:col-span-7 bg-white border border-[#E2DFD7] flex flex-col">
          <div className="px-5 py-3 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between">
            <h3 className="text-[12px] font-mono uppercase tracking-[0.08em] font-semibold text-[#171A21]">
              Archived Dossier Revisions ({allRevisions.length})
            </h3>
            <span className="font-mono text-[10px] text-[#525B6B]">
              Historical revisions remain permanently verifiable
            </span>
          </div>

          <div className="divide-y divide-[#ECE9E2] flex-1">
            {allRevisions.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[#525B6B]">
                No PDF dossier revisions have been published for this case yet. Click{" "}
                <strong>Generate Immutable PDF Dossier</strong> to produce Revision 1.
              </div>
            ) : (
              allRevisions.map((rev) => (
                <div key={rev.report_revision_id} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-[13px] font-semibold text-[#171A21]">
                        {rev.report_revision_id}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 font-mono text-[10px] uppercase border rounded-[2px] ${
                          rev.is_current_state
                            ? "bg-[#EFF6F3] text-[#2E5E4E] border-[#2E5E4E]/30"
                            : "bg-[#FCF8EE] text-[#92400E] border-[#92400E]/30"
                        }`}
                      >
                        {rev.is_current_state ? "Current Case State" : "Historical Snapshot"}
                      </span>
                      {verifiedMap[rev.report_revision_id] === true && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#2E5E4E]">
                          <CheckCircle2 className="w-3 h-3" /> SHA-256 Verified
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleVerifyRevision(rev.report_revision_id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] hover:border-[#2E5E4E] text-[#171A21] rounded-[2px] cursor-pointer"
                      >
                        <ShieldCheck className="w-3 h-3" /> Verify
                      </button>
                      <a
                        href={rev.preview_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono bg-white border border-[#E2DFD7] hover:border-[#1E3A5F] text-[#1E3A5F] rounded-[2px]"
                      >
                        <ExternalLink className="w-3 h-3" /> Open PDF
                      </a>
                      <a
                        href={rev.download_url}
                        download={`${rev.report_revision_id}.pdf`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-[#1E3A5F] text-white rounded-[2px]"
                      >
                        <Download className="w-3 h-3" /> Download
                      </a>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 font-mono text-[11px] text-[#525B6B] tabular-nums">
                    <span>{rev.page_count} pages</span>
                    <span>{(rev.pdf_size_bytes / 1024).toFixed(1)} KB</span>
                    <span>PDF SHA-256: {rev.pdf_sha256.slice(0, 16)}…</span>
                    <span>{rev.created_at.slice(0, 19)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Live Archival Print-Dossier Preview Sheet */}
      <div className="bg-white border border-[#D7D2C7] p-8 max-w-[920px] mx-auto shadow-[0_1px_2px_rgba(23,26,33,0.04)] space-y-6">
        <div className="flex items-center justify-between border-b-2 border-[#171A21] pb-4">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#525B6B]">
              FORENSIC INVESTIGATION DOSSIER · LIVE PRINT PREVIEW
            </p>
            <h3 className="font-serif text-[26px] font-semibold text-[#171A21] mt-1">
              {workspace.case.title}
            </h3>
            <p className="text-[13px] text-[#525B6B] mt-0.5">{workspace.case.subtitle}</p>
          </div>
          <div className="text-right font-mono text-[11px] text-[#525B6B] tabular-nums">
            <div className="font-semibold text-[#171A21]">{workspace.case.case_id}</div>
            <div>{workspace.case.investigator}</div>
            <div className="text-[10px] mt-1">
              FP: {workspace.case.source_fingerprint_sha256.slice(0, 12)}…
            </div>
          </div>
        </div>

        {/* Summary Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 border-b border-[#E2DFD7] pb-5">
          {[
            ["Scene Plates", workspace.photos.length],
            ["Confirmed Exhibits", workspace.evidence.length],
            ["Confirmed Masks", confirmedDets],
            ["Timeline Events", workspace.timeline.length],
            ["Open Questions", openQCount],
          ].map(([label, val]) => (
            <div key={String(label)}>
              <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#525B6B]">
                {label}
              </div>
              <div className="font-serif text-[22px] font-semibold tabular-nums text-[#171A21]">
                {val}
              </div>
            </div>
          ))}
        </div>

        {/* Evidentiary Separation Summary */}
        <div className="p-4 bg-[#FAF9F6] border border-[#E2DFD7] text-[12px] text-[#171A21] leading-relaxed">
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#1E3A5F] font-semibold mb-1.5">
            <FileCheck2 className="w-3.5 h-3.5" />
            Evidentiary Separation Notice Included in Published PDF
          </div>
          Unmodified scene photographs, investigator-confirmed evidence profiles, calibrated planar
          measurements, deterministic Tier A cross-checks, and non-evidentiary advisory notes are
          structurally segregated into distinct dossier chapters. Pending extractions, unreviewed
          machine detections, and dismissed items are excluded from confirmed inventories.
        </div>

        {/* Confirmed Exhibits & Provenance Snapshot */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
          <div>
            <h4 className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#525B6B] border-b border-[#E2DFD7] pb-1.5 mb-2.5">
              Confirmed Exhibits Included ({workspace.evidence.length})
            </h4>
            {workspace.evidence.length === 0 ? (
              <p className="text-[12px] text-[#525B6B]">
                None confirmed — PDF explicitly records empty inventory without fabrication.
              </p>
            ) : (
              <ul className="space-y-1.5 text-[12.5px]">
                {workspace.evidence.map((ev) => (
                  <li key={ev.ref} className="flex items-baseline justify-between gap-2">
                    <span>
                      <RefLink refId={ev.ref} onInspect={onInspectRef} />{" "}
                      <span className="text-[#171A21]">{ev.label}</span>
                    </span>
                    <span className="font-mono text-[10px] text-[#525B6B]">
                      {ev.creation_source === "promoted_detection" ? "Promoted" : "Manual"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#525B6B] border-b border-[#E2DFD7] pb-1.5 mb-2.5">
              Mandatory Limitations Disclosed
            </h4>
            <ul className="space-y-1.5 text-[12px] text-[#525B6B] list-disc pl-4">
              <li>Module 3 spatial accuracy is synthetically verified; Phase S10 physical mock-scene validation remains PENDING.</li>
              <li>Unverified homographies or unscaled planes prohibit metric distances and scale bars.</li>
              <li>Advisory AI findings are non-evidentiary leads requiring independent human verification.</li>
              <li>Original photographs and note revisions are SHA-256 checksummed for immutability.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
