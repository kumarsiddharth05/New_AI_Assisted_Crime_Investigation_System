import React from "react";
import { ArrowRight, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { CaseWorkspacePayload, ResolvedRefDTO, WorkspaceTab } from "../types.ts";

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
  if (!resolvedRef && !loading) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#171A21]/25">
      <div className="w-full max-w-md bg-white border-l border-[#D4D0C5] h-full flex flex-col shadow-xl">
        <div className="px-6 py-4 border-b border-[#E2DFD7] flex items-center justify-between">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#1E3A5F]">
              Source Provenance Inspector
            </p>
            <p className="font-mono text-xs text-[#5B616E] mt-0.5">{resolvedRef?.ref ?? "Resolving…"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close source inspector"
            className="p-1.5 text-[#5B616E] hover:text-[#171A21] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {loading ? (
            <p className="text-xs font-mono text-[#5B616E]">Resolving dotted reference…</p>
          ) : (
            resolvedRef && (
              <>
                <div className="space-y-1.5">
                  <p className="text-[11px] font-mono font-semibold text-[#1E3A5F] uppercase">
                    ■ {resolvedRef.authority}
                  </p>
                  <h2 className="font-serif text-xl font-semibold text-[#171A21]">{resolvedRef.title}</h2>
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

                <div className="bg-[#FAF9F6] border border-[#E2DFD7] p-4">
                  <p className="text-xs leading-relaxed text-[#374151]">{resolvedRef.summary}</p>
                </div>

                <dl className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7] text-xs">
                  {Object.entries(resolvedRef.fields).map(([k, v]) => (
                    <div key={k} className="py-2.5 flex justify-between gap-4">
                      <dt className="text-[#5B616E] shrink-0">{k}</dt>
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
              className="text-xs text-[#5B616E] hover:text-[#171A21] cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                onJumpToTab(resolvedRef.tab);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#152B47] cursor-pointer"
            >
              Open in Workspace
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
  if (!open) return null;
  const ig = workspace.integrity;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#171A21]/30 p-4">
      <div className="w-full max-w-2xl bg-white border border-[#D4D0C5] shadow-xl max-h-[85vh] flex flex-col">
        <div className="px-6 py-4 border-b border-[#E2DFD7] flex items-center justify-between">
          <div className="flex items-center gap-2">
            {ig.ok ? (
              <ShieldCheck className="w-4 h-4 text-[#166534]" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-[#991B1B]" />
            )}
            <h2 className="font-serif text-lg font-semibold text-[#171A21]">
              Workspace Integrity & Audit Register
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close integrity modal"
            className="p-1 text-[#5B616E] hover:text-[#171A21] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          <dl className="divide-y divide-[#E2DFD7] border-t border-b border-[#E2DFD7]">
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-[#5B616E]">Cryptographic Integrity Verdict</dt>
              <dd className={`font-mono font-semibold ${ig.ok ? "text-[#166534]" : "text-[#991B1B]"}`}>
                {ig.ok ? "ALL MANAGED ASSETS VERIFIED" : `${ig.issues.length} ISSUE(S) DETECTED`}
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-[#5B616E]">Persistence Engine</dt>
              <dd className="font-mono text-[#171A21]">
                {ig.storage_engine} · {ig.migrations_applied} schema migrations applied
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-[#5B616E]">Verified Assets</dt>
              <dd className="font-mono text-[#171A21]">
                {ig.photos_checked} photo(s) · {ig.spatial_assets_checked} spatial map(s) · {ig.reports_checked} PDF revision(s)
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-4">
              <dt className="text-[#5B616E]">Live Case State Fingerprint</dt>
              <dd className="font-mono text-[#171A21] break-all">{ig.live_source_fingerprint_sha256}</dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#1E3A5F]">
              Recent Append-Only Audit Trail ({workspace.audit_events.length})
            </h3>
            {workspace.audit_events.length === 0 ? (
              <p className="text-[#5B616E]">No audit mutations logged yet for this case.</p>
            ) : (
              <div className="divide-y divide-[#E2DFD7] border border-[#E2DFD7] max-h-56 overflow-y-auto">
                {workspace.audit_events.map((ev) => (
                  <div key={ev.event_id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div>
                      <span className="font-mono font-semibold text-[#1E3A5F]">{ev.entity_ref}</span>
                      <span className="text-[#5B616E] mx-1.5">·</span>
                      <span className="text-[#171A21]">{ev.action.replace(/_/g, " ")}</span>
                      <span className="text-[#5B616E] ml-2">by {ev.actor}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#5B616E] shrink-0">
                      {ev.created_at.replace("T", " ").slice(0, 19)}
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
