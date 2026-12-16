import React, { useEffect, useState } from "react";
import { api } from "../api.ts";
import type { CaseWorkspacePayload, WorkspaceActionCue, WorkspaceTab } from "../types.ts";
import { RefLink } from "./RefLink.tsx";
import {
  Download,
  ExternalLink,
  FileJson,
  Printer,
  ShieldCheck,
} from "lucide-react";

interface DossierStudioViewProps {
  workspace: CaseWorkspacePayload;
  onNavigate?: (tab: WorkspaceTab, cue?: WorkspaceActionCue) => void;
  onRefresh: () => Promise<void>;
  onInspectRef: (ref: string) => void;
  onOpenIntegrity?: () => void;
  onError: (msg: string) => void;
  onNotify: (msg: string) => void;
}

export const DossierStudioView: React.FC<DossierStudioViewProps> = ({
  workspace,
  onNavigate,
  onRefresh,
  onInspectRef,
  onOpenIntegrity,
  onError,
  onNotify,
}) => {
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(`${workspace.case.title} — Investigation Report`);
  const [sections, setSections] = useState({
    include_notes: true,
    include_photos: true,
    include_spatial: true,
    include_timeline: true,
    include_analysis: true,
  });

  useEffect(() => {
    setTitle(`${workspace.case.title} — Investigation Report`);
  }, [workspace.case.case_id, workspace.case.title]);

  const allRevisions = workspace.reports.flatMap((r) => r.revisions).reverse();

  const handleGenerate = async () => {
    setBusy(true);
    try {
      const res = await api.generateReport(workspace.case.case_id, {
        title: title.trim() || `${workspace.case.title} — Investigation Report`,
        ...sections,
      });
      await onRefresh();
      onNotify(`PDF report ${res.revision.report_revision_id} generated.`);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const hasFloorplan = workspace.calibrations.some((c) =>
    c.revisions.some((r) => r.revision.confirmation_status === "confirmed")
  );

  const readinessItems: Array<{
    label: string;
    detail: string;
    ready: boolean;
    tab: WorkspaceTab;
  }> = [
    {
      label: "Photos",
      detail: `${workspace.photos.length} added`,
      ready: workspace.photos.length > 0,
      tab: "plates",
    },
    {
      label: "Evidence",
      detail: `${workspace.evidence.length} confirmed`,
      ready: workspace.evidence.length > 0,
      tab: "plates",
    },
    {
      label: "Floorplan",
      detail: hasFloorplan ? "Ready" : "Not generated",
      ready: hasFloorplan,
      tab: "spatial",
    },
    {
      label: "Notes & Timeline",
      detail: `${workspace.notes.length} note(s) · ${workspace.timeline.length} event(s)`,
      ready: workspace.notes.length > 0 || workspace.timeline.length > 0,
      tab: "chronology",
    },
  ];

  const openQCount = workspace.open_questions.filter((q) => !q.resolved).length;

  return (
    <div className="max-w-[1160px] mx-auto space-y-7">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E2DFD7] pb-4">
        <div>
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-[#171A21]">
            Investigation Report
          </h1>
          <p className="text-xs text-[#525B6B] mt-1">
            Generate a formatted PDF report from your confirmed case records at any point in the
            investigation.
          </p>
        </div>
        {onOpenIntegrity && (
          <button
            type="button"
            onClick={onOpenIntegrity}
            className="inline-flex items-center gap-1.5 text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#2E5E4E]" />
            Activity &amp; File Integrity
          </button>
        )}
      </div>

      {/* Compact Section Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {readinessItems.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => onNavigate?.(item.tab)}
            className="text-left p-3.5 bg-white border border-[#E2DFD7] hover:border-[#1E3A5F] transition-colors cursor-pointer space-y-0.5"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#171A21]">{item.label}</span>
              <span className={item.ready ? "text-[#2E5E4E]" : "text-[#92400E]"}>
                {item.ready ? "Included" : "Empty"}
              </span>
            </div>
            <p className="text-xs text-[#525B6B]">{item.detail}</p>
          </button>
        ))}
      </div>

      {/* 2-Column Controls & Generated Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-[#E2DFD7] p-6 space-y-5">
          <h2 className="font-serif text-lg font-semibold text-[#171A21] pb-2.5 border-b border-[#ECE9E2]">
            Create PDF Report
          </h2>

          <div>
            <label className="block text-xs font-medium text-[#374151] mb-1.5">
              Report Title
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-[#D4D0C5] focus:outline-none focus:border-[#1E3A5F] rounded-[2px]"
            />
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[#374151]">Sections to include</div>
            {(
              [
                ["include_photos", "Scene photographs"],
                ["include_spatial", "2D floorplan & estimated distances"],
                ["include_notes", "Confirmed evidence & field notes"],
                ["include_timeline", "Timeline & witness statements"],
                ["include_analysis", "Review notes & open questions"],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center gap-2.5 text-[13px] text-[#171A21] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={sections[key]}
                  onChange={(e) => setSections((s) => ({ ...s, [key]: e.target.checked }))}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleGenerate}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-[13px] font-medium bg-[#1E3A5F] hover:bg-[#162C49] text-white rounded-[2px] disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            {busy ? "Generating PDF…" : "Generate PDF Report"}
          </button>

          <p className="text-[11.5px] text-[#525B6B] leading-relaxed">
            Unreviewed detections and unconfirmed items are automatically excluded. Empty sections
            are clearly noted in the PDF.
          </p>

          <div className="pt-3 border-t border-[#ECE9E2]">
            <a
              href={api.getExportCaseContextUrl(workspace.case.case_id, true)}
              download={`${workspace.case.case_id}_case_data.json`}
              className="inline-flex items-center gap-1.5 text-xs text-[#525B6B] hover:text-[#1E3A5F]"
            >
              <FileJson className="w-3.5 h-3.5" />
              Export structured case data (JSON)
            </a>
          </div>
        </div>

        {/* Saved PDF Reports */}
        <div className="lg:col-span-7 bg-white border border-[#E2DFD7] flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#E2DFD7] bg-[#F5F3EE]/60 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#171A21]">
              Saved Reports ({allRevisions.length})
            </h2>
          </div>

          <div className="divide-y divide-[#ECE9E2] flex-1">
            {allRevisions.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#525B6B]">
                No reports generated yet. Click <strong>Generate PDF Report</strong> to create your
                first PDF.
              </div>
            ) : (
              allRevisions.map((rev, idx) => (
                <div key={rev.report_revision_id} className="p-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#171A21]">
                        Version {allRevisions.length - idx}
                      </span>
                      <span className="font-mono text-[11px] text-[#525B6B]">
                        {rev.report_revision_id}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          rev.is_current_state ? "text-[#2E5E4E]" : "text-[#92400E]"
                        }`}
                      >
                        · {rev.is_current_state ? "Up to date" : "Case updated since generated"}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs text-[#525B6B] tabular-nums">
                      <span>{rev.created_at.replace("T", " ").slice(0, 16)}</span>
                      <span>·</span>
                      <span>{rev.page_count} pages</span>
                      <span>·</span>
                      <span>{(rev.pdf_size_bytes / 1024).toFixed(0)} KB</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={rev.preview_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-[#D4D0C5] hover:border-[#1E3A5F] text-[#171A21] rounded-[2px]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open
                    </a>
                    <a
                      href={rev.download_url}
                      download={`${rev.report_revision_id}.pdf`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1E3A5F] hover:bg-[#152B47] text-white rounded-[2px]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Concise Report Summary Preview */}
      <div className="bg-white border border-[#E2DFD7] p-7 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#E2DFD7] pb-3">
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-[#525B6B]">Report Summary</p>
            <h3 className="font-serif text-xl font-semibold text-[#171A21] mt-0.5">
              {workspace.case.title}
            </h3>
          </div>
          <span className="font-mono text-xs text-[#525B6B]">
            {workspace.case.case_id} · {workspace.case.investigator}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          <div>
            <h4 className="font-semibold text-[#171A21] mb-2">
              Confirmed Evidence ({workspace.evidence.length})
            </h4>
            {workspace.evidence.length === 0 ? (
              <p className="text-[#525B6B]">No confirmed exhibits yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {workspace.evidence.map((ev) => (
                  <li key={ev.ref} className="flex items-baseline gap-2">
                    <RefLink refId={ev.ref} onInspect={onInspectRef} />
                    <span className="text-[#171A21]">{ev.label}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 className="font-semibold text-[#171A21] mb-2">
              Included Details
            </h4>
            <ul className="space-y-1.5 text-[#525B6B]">
              <li>
                {workspace.photos.length} scene photo{workspace.photos.length === 1 ? "" : "s"}
              </li>
              <li>
                {workspace.timeline.length} timeline event{workspace.timeline.length === 1 ? "" : "s"}
                {workspace.entities?.length ? ` · ${workspace.entities.length} people` : ""}
              </li>
              <li>
                {openQCount} open follow-up question{openQCount === 1 ? "" : "s"}
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
