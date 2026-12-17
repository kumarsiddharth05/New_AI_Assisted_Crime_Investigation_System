import React, { useEffect } from "react";
import { ArrowRight, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { CaseWorkspacePayload, ResolvedRefDTO, WorkspaceTab } from "../types.ts";

function formatAuthority(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("immutable") && lower.includes("revision")) return "Field Note";
  if (lower.includes("human-approved")) return "Confirmed Evidence";
  if (lower.includes("unreviewed")) return "Detected Item (Not Confirmed)";
  return raw;
}

function formatAuditAction(raw: string): string {
  const map: Record<string, string> = {
    executed_tier_a_and_live_groq_tier_b: "ran case analysis",
    executed_tier_a_deterministic: "ran case analysis",
    review_acknowledged: "reviewed finding",
    accept: "verified fact",
    correct: "edited fact",
    reject: "dismissed item",
    auto_extracted: "extracted from note",
    promoted_to_evidence: "added to evidence",
    manual_box_created: "marked item on photo",
    auto_spatial_generated: "generated floor plan",
    homography_calibrated: "updated floor plan scale",
  };
  return map[raw] ?? raw.replace(/_/g, " ");
}

interface SourceInspectorDrawerProps {
  resolvedRef: ResolvedRefDTO | null;
  loading: boolean;
  onClose: () => void;
  onJumpToTab: (tab: WorkspaceTab) => void;
}

export const SourceInspectorDrawer: React.FC<SourceInspectorDrawerProps> = ({
  resolvedRef,
  loading,
  onClose,
  onJumpToTab,
}) => {
  const visible = Boolean(resolvedRef || loading);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClose]);

  if (!visible) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#171A21]/25"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border-l border-[#D4D0C5] h-full flex flex-col shadow-xl">
        <div className="px-6 py-4 border-b border-[#E2DFD7] flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-[#1E3A5F]">Record Details</p>
            <p className="font-mono text-xs text-[#525B6B] mt-0.5">
              {resolvedRef?.ref ?? "Loading…"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close record details"
            className="p-1.5 text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {loading ? (
            <p className="text-xs text-[#525B6B]">Loading record details…</p>
          ) : (
            resolvedRef && (
              <>
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-[#1E3A5F]">
                    {formatAuthority(resolvedRef.authority)}
                  </p>
                  <h2 className="font-serif text-xl font-semibold text-[#171A21]">
                    {resolvedRef.title}
                  </h2>
                </div>

                {resolvedRef.image_url && (
                  <div className="bg-[#F2F0EB] border border-[#E2DFD7] p-2">
                    <img
                      src={resolvedRef.image_url}
                      alt={resolvedRef.title}
                      className="w-full h-48 object-contain"
                    />
                  </div>
                )}

                {resolvedRef.summary && (
                  <div className="bg-[#FAF9F6] border border-[#E2DFD7] p-4">
                    <p className="text-xs leading-relaxed text-[#374151]">{resolvedRef.summary}</p>
                  </div>
                )}

                <dl className="divide-y divide-[#ECE9E2] border-t border-b border-[#E2DFD7] text-xs">
                  {Object.entries(resolvedRef.fields).map(([k, v]) => (
                    <div key={k} className="py-2.5 flex justify-between gap-4">
                      <dt className="text-[#525B6B] shrink-0">{k}</dt>
                      <dd className="font-mono text-[#171A21] text-right break-all">{v}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )
          )}
        </div>

        {resolvedRef && (
          <div className="px-6 py-4 border-t border-[#E2DFD7] bg-[#FAF9F6] flex items-center justify-between">
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-[#525B6B] hover:text-[#171A21] cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                onJumpToTab(resolvedRef.tab);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer rounded-[2px]"
            >
              Go to Section
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

interface IntegrityModalProps {
  open: boolean;
  workspace: CaseWorkspacePayload;
  onClose: () => void;
}

export const IntegrityModal: React.FC<IntegrityModalProps> = ({ open, workspace, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const ig = workspace.integrity;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#171A21]/30 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-white border border-[#D4D0C5] shadow-xl max-h-[85vh] flex flex-col">
        <div className="px-6 py-4 border-b border-[#E2DFD7] flex items-center justify-between">
          <div className="flex items-center gap-2">
            {ig.ok ? (
              <ShieldCheck className="w-4 h-4 text-[#2E5E4E]" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-[#991B1B]" />
            )}
            <h2 className="font-serif text-lg font-semibold text-[#171A21]">
              Case Activity &amp; File Integrity
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close activity log"
            className="p-1 text-[#525B6B] hover:text-[#171A21] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          <dl className="divide-y divide-[#ECE9E2] border-t border-b border-[#E2DFD7]">
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-[#525B6B]">File Verification</dt>
              <dd className={`font-medium ${ig.ok ? "text-[#2E5E4E]" : "text-[#991B1B]"}`}>
                {ig.ok ? "All files intact" : `${ig.issues.length} issue(s) found`}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-[#525B6B]">Files Checked</dt>
              <dd className="text-[#171A21] tabular-nums">
                {ig.photos_checked} photo(s) · {ig.spatial_assets_checked} floor plan(s) ·{" "}
                {ig.reports_checked} report(s)
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-[#525B6B]">Case Checksum (SHA-256)</dt>
              <dd className="font-mono text-[#525B6B] text-right break-all">
                {ig.live_source_fingerprint_sha256.slice(0, 24)}…
              </dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#171A21]">
              Recent Activity ({workspace.audit_events.length})
            </h3>
            {workspace.audit_events.length === 0 ? (
              <p className="text-[#525B6B]">No activity logged yet.</p>
            ) : (
              <div className="divide-y divide-[#ECE9E2] border border-[#E2DFD7] max-h-60 overflow-y-auto">
                {workspace.audit_events.map((ev) => (
                  <div key={ev.event_id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-mono text-[#1E3A5F]">{ev.entity_ref}</span>
                      <span className="text-[#525B6B] mx-1.5">·</span>
                      <span className="text-[#171A21]">{formatAuditAction(ev.action)}</span>
                      <span className="text-[#525B6B] ml-2">by {ev.actor}</span>
                    </div>
                    <span className="font-mono text-[10.5px] text-[#525B6B] shrink-0">
                      {ev.created_at.replace("T", " ").slice(0, 16)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
