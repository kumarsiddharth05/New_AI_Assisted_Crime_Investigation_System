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
import { CasebookHubView } from "./components/CasebookHubView.tsx";
import { OverviewView } from "./components/OverviewView.tsx";
import { PlatesEvidenceView } from "./components/PlatesEvidenceView.tsx";
import { SpatialMapView } from "./components/SpatialMapView.tsx";
import { NotesChronologyView } from "./components/NotesChronologyView.tsx";
import { InvestigatorAgentView } from "./components/InvestigatorAgentView.tsx";
import { DossierStudioView } from "./components/DossierStudioView.tsx";
import { IntegrityModal, SourceInspectorDrawer } from "./components/SourceInspectorDrawer.tsx";
import { AlertCircle, ArrowLeft, CheckCircle2, FileText, X } from "lucide-react";

const TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "plates", label: "Photos & Evidence" },
  { id: "spatial", label: "Floorplan" },
  { id: "chronology", label: "Notes & Timeline" },
  { id: "consistency", label: "Assistant" },
  { id: "dossier", label: "Report" },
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
    setNotice(null);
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
      showError(`Could not open ${ref}: ${(err as Error).message}`);
    } finally {
      setRefLoading(false);
    }
  };

  // Subtle attention dots only when items genuinely await review
  const attentionTabs = useMemo(() => {
    const map: Partial<Record<WorkspaceTab, number>> = {};
    if (!workspace) return map;
    const unreviewedDets = workspace.detections.filter((d) => d.disposition === "unreviewed").length;
    if (unreviewedDets > 0) map.plates = unreviewedDets;
    const flaggedContext = workspace.extraction_candidates.filter(
      (c) => c.status === "pending"
    ).length;
    if (flaggedContext > 0) map.chronology = flaggedContext;
    return map;
  }, [workspace]);

  const inCaseWorkspace = Boolean(activeCaseId && workspace);

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#171A21] flex flex-col">
      {/* Clean Single-Row 3-Zone Header */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-[#E2DFD7]">
        <div className="max-w-[1380px] mx-auto h-full px-5 flex items-center justify-between gap-4">
          {/* Left: Wordmark + Case Context */}
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <button
              type="button"
              onClick={leaveCaseToHub}
              className="inline-flex items-center gap-1.5 font-serif text-[19px] font-semibold tracking-tight text-[#171A21] hover:text-[#1E3A5F] transition-colors cursor-pointer"
              title={inCaseWorkspace ? "Back to all cases" : "Casebook"}
            >
              {inCaseWorkspace && <ArrowLeft className="w-4 h-4 text-[#525B6B]" />}
              <span>Casebook</span>
            </button>

            {inCaseWorkspace && cases.length > 0 && (
              <>
                <span className="h-4 w-px bg-[#E2DFD7] hidden sm:inline-block" />
                {cases.length > 1 ? (
                  <select
                    aria-label="Switch case"
                    value={activeCaseId}
                    onChange={(e) => void openCase(e.target.value)}
                    className="hidden sm:block max-w-[220px] truncate px-2 py-1 text-[12px] bg-[#FAF9F6] border border-[#E2DFD7] rounded-[2px] text-[#171A21]"
                  >
                    {cases.map((c) => (
                      <option key={c.case_id} value={c.case_id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="hidden sm:inline-block max-w-[220px] truncate text-[12.5px] text-[#525B6B]">
                    {workspace?.case.title}
                  </span>
                )}
              </>
            )}
          </div>

          {/* Center: 6 Clean Workspace Tabs */}
          {inCaseWorkspace && (
            <nav className="hidden lg:flex items-center h-full gap-1" aria-label="Case sections">
              {TABS.map((t) => {
                const active = activeTab === t.id;
                const badgeCount = attentionTabs[t.id];
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleNavigate(t.id)}
                    className={`relative h-full px-3 text-[13px] whitespace-nowrap transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                      active
                        ? "text-[#171A21] font-semibold"
                        : "text-[#525B6B] font-medium hover:text-[#171A21]"
                    }`}
                  >
                    <span>{t.label}</span>
                    {badgeCount ? (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-[#B45309]"
                        title={`${badgeCount} item(s) to review`}
                      />
                    ) : null}
                    {active && (
                      <span className="absolute bottom-0 left-2.5 right-2.5 h-[2px] bg-[#1E3A5F]" />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Single Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            {inCaseWorkspace ? (
              <button
                type="button"
                onClick={() => handleNavigate("dossier")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-[2px] cursor-pointer transition-colors ${
                  activeTab === "dossier"
                    ? "bg-[#F5F3EE] text-[#1E3A5F] border border-[#D4D0C5]"
                    : "bg-[#1E3A5F] hover:bg-[#162C49] text-white"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                Export Report
              </button>
            ) : (
              <span className="text-[12px] text-[#525B6B] tabular-nums">
                {cases.length === 0
                  ? "No cases yet"
                  : `${cases.length} case${cases.length === 1 ? "" : "s"}`}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Mobile / Tablet Navigation Bar */}
      {inCaseWorkspace && (
        <div className="lg:hidden bg-white border-b border-[#E2DFD7] px-4 overflow-x-auto">
          <div className="flex items-center gap-1 py-1.5">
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

      {/* Dismissible Notification / Error Banner */}
      {(error || notice) && (
        <div className="max-w-[1380px] w-full mx-auto px-5 pt-4">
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

      {/* Main Workspace */}
      <main className="flex-1 max-w-[1380px] w-full mx-auto px-5 py-7">
        {loading ? (
          <div className="py-20 text-center text-[13px] text-[#525B6B]">
            Loading workspace…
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
                onInspectRef={handleInspectRef}
                onOpenIntegrity={() => setShowIntegrityModal(true)}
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
                onOpenIntegrity={() => setShowIntegrityModal(true)}
                onError={showError}
                onNotify={notify}
              />
            )}
          </>
        )}
      </main>

      {/* Slide-Over Record Details Inspector */}
      <SourceInspectorDrawer
        resolvedRef={inspectedRef}
        loading={refLoading}
        onClose={() => setInspectedRef(null)}
        onJumpToTab={(tab) => {
          handleNavigate(tab);
          setInspectedRef(null);
        }}
      />

      {/* Optional Case Activity & File Integrity Modal */}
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
