import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.ts";
import type {
  CaseListItem,
  CaseWorkspacePayload,
  FixtureSummary,
  ResolvedRefDTO,
  WorkspaceActionCue,
  WorkspaceTab,
} from "./types.ts";
import { computeInvestigationProgression } from "./utils/progression.ts";
import { CasebookHubView } from "./components/CasebookHubView.tsx";
import { OverviewView } from "./components/OverviewView.tsx";
import { PlatesEvidenceView } from "./components/PlatesEvidenceView.tsx";
import { SpatialMapView } from "./components/SpatialMapView.tsx";
import { NotesChronologyView } from "./components/NotesChronologyView.tsx";
import { InvestigatorAgentView } from "./components/InvestigatorAgentView.tsx";
import { DossierStudioView } from "./components/DossierStudioView.tsx";
import { IntegrityModal, SourceInspectorDrawer } from "./components/SourceInspectorDrawer.tsx";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  FileText,
  ShieldCheck,
  X,
} from "lucide-react";

const TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "plates", label: "Plates & Evidence" },
  { id: "spatial", label: "Spatial Map" },
  { id: "chronology", label: "Notes & Chronology" },
  { id: "consistency", label: "Assistant" },
  { id: "dossier", label: "Dossier" },
];

function readHashCaseId(): string {
  const raw = window.location.hash.replace(/^#/, "");
  const match = raw.match(/(?:^|&)case=([^&]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function writeHashCaseId(caseId: string): void {
  if (!caseId) {
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    return;
  }
  const target = `#case=${encodeURIComponent(caseId)}`;
  if (window.location.hash !== target) {
    window.history.replaceState(null, "", target);
  }
}

export const App: React.FC = () => {
  const [cases, setCases] = useState<CaseListItem[]>([]);
  const [fixtures, setFixtures] = useState<FixtureSummary[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string>("");
  const [workspace, setWorkspace] = useState<CaseWorkspacePayload | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");
  const [actionCue, setActionCue] = useState<WorkspaceActionCue>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [inspectedRef, setInspectedRef] = useState<ResolvedRefDTO | null>(null);
  const [refLoading, setRefLoading] = useState(false);
  const [showIntegrityModal, setShowIntegrityModal] = useState(false);

  const notify = useCallback((msg: string) => {
    setError(null);
    setNotice(msg);
  }, []);

  const showError = useCallback((msg: string) => {
    setNotice(null);
    setError(msg);
  }, []);

  const loadCaseList = useCallback(async () => {
    const [{ cases: caseList }, { fixtures: fixList }] = await Promise.all([
      api.listCases(),
      api.listFixtures(),
    ]);
    setCases(caseList);
    setFixtures(fixList);
    return caseList;
  }, []);

  const openCase = useCallback(
    async (caseId: string) => {
      if (!caseId) return;
      setLoading(true);
      try {
        const ws = await api.getWorkspace(caseId);
        setWorkspace(ws);
        setActiveCaseId(caseId);
        setActiveTab("overview");
        setActionCue(null);
        setInspectedRef(null);
        setError(null);
        writeHashCaseId(caseId);
      } catch (err) {
        showError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [showError]
  );

  const leaveCaseToHub = useCallback(() => {
    setActiveCaseId("");
    setWorkspace(null);
    setInspectedRef(null);
    setActionCue(null);
    setError(null);
    writeHashCaseId("");
    void loadCaseList();
  }, [loadCaseList]);

  const refreshActiveWorkspace = useCallback(async () => {
    try {
      const caseList = await loadCaseList();
      if (activeCaseId) {
        if (caseList.some((c) => c.case_id === activeCaseId)) {
          const ws = await api.getWorkspace(activeCaseId);
          setWorkspace(ws);
        } else {
          leaveCaseToHub();
        }
      }
    } catch (err) {
      showError((err as Error).message);
    }
  }, [activeCaseId, leaveCaseToHub, loadCaseList, showError]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const caseList = await loadCaseList();
        const hashCase = readHashCaseId();
        if (!cancelled && hashCase && caseList.some((c) => c.case_id === hashCase)) {
          const ws = await api.getWorkspace(hashCase);
          if (!cancelled) {
            setWorkspace(ws);
            setActiveCaseId(hashCase);
          }
        } else if (!cancelled && hashCase) {
          writeHashCaseId("");
        }
      } catch (err) {
        if (!cancelled) showError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCaseList, showError]);

  const handleNavigate = useCallback((tab: WorkspaceTab, cue: WorkspaceActionCue = null) => {
    setActiveTab(tab);
    setActionCue(cue);
  }, []);

  const handleConsumeActionCue = useCallback(() => {
    setActionCue(null);
  }, []);

  const handleInspectRef = async (ref: string) => {
    if (!activeCaseId) return;
    setRefLoading(true);
    try {
      const resolved = await api.resolveRef(activeCaseId, ref);
      setInspectedRef(resolved);
    } catch (err) {
      showError(`Could not inspect reference ${ref}: ${(err as Error).message}`);
    } finally {
      setRefLoading(false);
    }
  };

  const progression = useMemo(
    () => (workspace ? computeInvestigationProgression(workspace) : null),
    [workspace]
  );

  const inCaseWorkspace = Boolean(activeCaseId && workspace);

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#171A21] flex flex-col">
      {/* Clean 3-Zone Top Bar (56px, Archival Paper) */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-[#E2DFD7]">
        <div className="max-w-[1440px] mx-auto h-full px-5 flex items-center justify-between gap-4">
          {/* Left: Serif Wordmark + Hub/Case Context */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={leaveCaseToHub}
              className="font-serif text-[19px] font-semibold tracking-tight text-[#171A21] hover:text-[#1E3A5F] transition-colors cursor-pointer"
            >
              Casebook
            </button>

            {inCaseWorkspace ? (
              <>
                <span className="h-4 w-px bg-[#E2DFD7]" />
                <button
                  type="button"
                  onClick={leaveCaseToHub}
                  className="inline-flex items-center gap-1 text-[11.5px] font-mono text-[#525B6B] hover:text-[#171A21] cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-3 h-3" />
                  All Cases
                </button>
                <span className="h-4 w-px bg-[#E2DFD7] hidden sm:inline-block" />
                <select
                  aria-label="Active Investigation Case"
                  value={activeCaseId}
                  onChange={(e) => void openCase(e.target.value)}
                  className="hidden sm:block max-w-[200px] truncate px-2 py-1 text-[12px] font-mono bg-[#FAF9F6] border border-[#E2DFD7] rounded-[2px] text-[#171A21]"
                >
                  {cases.map((c) => (
                    <option key={c.case_id} value={c.case_id}>
                      {c.case_id} · {c.title}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <span className="h-4 w-px bg-[#E2DFD7]" />
                <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-[#525B6B]">
                  Investigation Workspace
                </span>
              </>
            )}
          </div>

          {/* Center: 6 Single-Line Nav Tabs (visible when inside an investigation) */}
          {inCaseWorkspace && (
            <nav className="hidden lg:flex items-center h-full gap-1">
              {TABS.map((t) => {
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleNavigate(t.id)}
                    className={`relative h-full px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? "text-[#171A21] font-semibold"
                        : "text-[#525B6B] hover:text-[#171A21]"
                    }`}
                  >
                    {t.label}
                    {active && (
                      <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-[#1E3A5F]" />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Verify Integrity + Dossier CTA (inside case) or Case Count (on Hub) */}
          <div className="flex items-center gap-2 shrink-0">
            {inCaseWorkspace ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowIntegrityModal(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-mono bg-white border border-[#E2DFD7] hover:border-[#2E5E4E] text-[#171A21] rounded-[2px] cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#2E5E4E]" />
                  Verify
                </button>
                <button
                  type="button"
                  onClick={() => handleNavigate("dossier")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-[#1E3A5F] hover:bg-[#162C49] text-white rounded-[2px] cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Dossier
                </button>
              </>
            ) : (
              <span className="font-mono text-[11px] text-[#525B6B] tabular-nums">
                {cases.length === 0
                  ? "0 saved investigations"
                  : `${cases.length} saved case${cases.length === 1 ? "" : "s"}`}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Mobile / Compact Nav Bar (inside active investigation) */}
      {inCaseWorkspace && (
        <div className="lg:hidden bg-white border-b border-[#E2DFD7] px-4 overflow-x-auto">
          <div className="flex items-center gap-1 py-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => handleNavigate(t.id)}
                className={`px-2.5 py-1.5 text-[12px] whitespace-nowrap rounded-[2px] cursor-pointer ${
                  activeTab === t.id
                    ? "bg-[#1E3A5F] text-white font-medium"
                    : "text-[#525B6B]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Contextual Non-Linear Progression Strip (inside active investigation) */}
      {inCaseWorkspace && progression && (
        <div className="bg-[#F7F6F2] border-b border-[#E2DFD7]">
          <div className="max-w-[1440px] mx-auto px-5 py-2 flex items-center gap-2 overflow-x-auto">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#525B6B] shrink-0 mr-1">
              Progress ({progression.completedCount}/{progression.totalStages})
            </span>
            <div className="flex items-center gap-1.5">
              {progression.stages.map((stage) => {
                const isCurrentTab = activeTab === stage.tab;
                const statusColor =
                  stage.status === "complete"
                    ? "text-[#2E5E4E]"
                    : stage.status === "attention"
                    ? "text-[#92400E]"
                    : stage.status === "in_progress"
                    ? "text-[#1E3A5F]"
                    : "text-[#525B6B]";
                return (
                  <button
                    key={stage.id}
                    type="button"
                    onClick={() => handleNavigate(stage.tab)}
                    title={stage.summary}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono whitespace-nowrap border transition-colors cursor-pointer ${
                      isCurrentTab
                        ? "bg-white border-[#1E3A5F] text-[#171A21]"
                        : "bg-white/70 border-[#E2DFD7] hover:border-[#1E3A5F]/60 text-[#374151]"
                    }`}
                  >
                    <span className={statusColor}>
                      {stage.status === "complete" ? (
                        <Check className="w-3 h-3" />
                      ) : stage.status === "attention" ? (
                        "!"
                      ) : stage.status === "in_progress" ? (
                        "◐"
                      ) : (
                        stage.index
                      )}
                    </span>
                    <span>{stage.label}</span>
                    {stage.attentionBadge && (
                      <span className="text-[10px] text-[#92400E] font-semibold">
                        · {stage.attentionBadge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Dismissible Notification / Error Banner */}
      {(error || notice) && (
        <div className="max-w-[1440px] w-full mx-auto px-5 pt-4">
          <div
            className={`px-4 py-2.5 border flex items-center justify-between gap-3 text-[12.5px] ${
              error
                ? "bg-[#FDF2F2] border-[#991B1B]/30 text-[#991B1B]"
                : "bg-[#EFF6F3] border-[#2E5E4E]/30 text-[#2E5E4E]"
            }`}
          >
            <div className="flex items-center gap-2">
              {error ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{error ?? notice}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
              className="p-0.5 hover:opacity-70 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-5 py-7">
        {loading ? (
          <div className="py-20 text-center font-mono text-[12px] text-[#525B6B]">
            Loading forensic workspace…
          </div>
        ) : !inCaseWorkspace || !workspace ? (
          <CasebookHubView
            cases={cases}
            fixtures={fixtures}
            onOpenCase={openCase}
            onRefreshCases={async () => {
              await loadCaseList();
            }}
            onError={showError}
            onNotify={notify}
          />
        ) : (
          <>
            {activeTab === "overview" && (
              <OverviewView
                workspace={workspace}
                onNavigate={handleNavigate}
                onLeaveCase={leaveCaseToHub}
                onInspectRef={handleInspectRef}
                onRefresh={refreshActiveWorkspace}
                onError={showError}
                onNotify={notify}
              />
            )}
            {activeTab === "plates" && (
              <PlatesEvidenceView
                workspace={workspace}
                actionCue={actionCue}
                onConsumeActionCue={handleConsumeActionCue}
                onNavigate={handleNavigate}
                onRefresh={refreshActiveWorkspace}
                onInspectRef={handleInspectRef}
                onError={showError}
                onNotify={notify}
              />
            )}
            {activeTab === "spatial" && (
              <SpatialMapView
                workspace={workspace}
                actionCue={actionCue}
                onConsumeActionCue={handleConsumeActionCue}
                onNavigate={handleNavigate}
                onRefresh={refreshActiveWorkspace}
                onInspectRef={handleInspectRef}
                onError={showError}
                onNotify={notify}
              />
            )}
            {activeTab === "chronology" && (
              <NotesChronologyView
                workspace={workspace}
                actionCue={actionCue}
                onConsumeActionCue={handleConsumeActionCue}
                onRefresh={refreshActiveWorkspace}
                onInspectRef={handleInspectRef}
                onError={showError}
                onNotify={notify}
              />
            )}
            {activeTab === "consistency" && (
              <InvestigatorAgentView
                workspace={workspace}
                onNavigate={handleNavigate}
                onRefresh={refreshActiveWorkspace}
                onInspectRef={handleInspectRef}
                onError={showError}
                onNotify={notify}
              />
            )}
            {activeTab === "dossier" && (
              <DossierStudioView
                workspace={workspace}
                onNavigate={handleNavigate}
                onRefresh={refreshActiveWorkspace}
                onInspectRef={handleInspectRef}
                onError={showError}
                onNotify={notify}
              />
            )}
          </>
        )}
      </main>

      {/* Global Slide-Over Source Provenance Inspector */}
      <SourceInspectorDrawer
        resolvedRef={inspectedRef}
        loading={refLoading}
        onClose={() => setInspectedRef(null)}
        onJumpToTab={(tab) => {
          handleNavigate(tab);
          setInspectedRef(null);
        }}
      />

      {/* Global Workspace Integrity & Audit Register Modal */}
      {workspace && (
        <IntegrityModal
          open={showIntegrityModal}
          workspace={workspace}
          onClose={() => setShowIntegrityModal(false)}
        />
      )}
    </div>
  );
};

export default App;
