import {useCallback, useEffect, useState} from 'react';
import {AuthGate} from './components/AuthGate.tsx';
import {ShellLayout} from './components/ShellLayout.tsx';
import {DashboardView} from './components/DashboardView.tsx';
import {SearchAndDossierView} from './components/SearchAndDossierView.tsx';
import {RecordsManagerView} from './components/RecordsManagerView.tsx';
import {RawVaultView} from './components/RawVaultView.tsx';
import {ReviewAndOcrView} from './components/ReviewAndOcrView.tsx';
import {AndroidCameraView} from './components/AndroidCameraView.tsx';
import {ReportsView} from './components/ReportsView.tsx';
import {AdminSyncView} from './components/AdminSyncView.tsx';
import {UserGuideView} from './components/UserGuideView.tsx';
import {SectionView} from './components/SectionView.tsx';
import {apiRequest, flushOfflineQueue, setAuthToken} from './lib/api.ts';
import {countOfflineActions} from './lib/offlineQueue.ts';
import {useOnlineStatus} from './lib/usePWAInstall.ts';
import {SECTION_DEFS, type AppView, type AuthUser} from './types.ts';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [selectedRawId, setSelectedRawId] = useState<string | null>(null);

  const isOnline = useOnlineStatus();
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  const [pendingConflictsCount, setPendingConflictsCount] = useState(0);
  const [sectionCounts, setSectionCounts] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<string | null>(null);

  const refreshQueueCount = useCallback(async () => {
    const c = await countOfflineActions();
    setOfflineQueueCount(c);
  }, []);

  const refreshBadges = useCallback(async () => {
    if (!user) return;
    try {
      const [res, secRes] = await Promise.all([
        apiRequest<{counts: {raw_pending: number; pending_conflicts: number}}>('/api/stats'),
        apiRequest<{counts: Record<string, number>}>('/api/sections/counts'),
      ]);
      setPendingReviewCount(res.counts.raw_pending);
      setPendingConflictsCount(res.counts.pending_conflicts);
      setSectionCounts(secRes.counts || {});
    } catch {
      // offline or unreachable
    }
  }, [user]);

  useEffect(() => {
    void refreshQueueCount();
  }, [refreshQueueCount]);

  useEffect(() => {
    if (user && isOnline) {
      void refreshBadges();
    }
  }, [user, isOnline, refreshBadges]);

  const handleFlushQueue = useCallback(async () => {
    const res = await flushOfflineQueue();
    await refreshQueueCount();
    await refreshBadges();
    if (res.sent > 0 || res.conflicts > 0 || res.failed > 0) {
      setToast(
        `اكتملت المزامنة: ${res.sent} عملية مُرسلة${res.conflicts ? ` · ${res.conflicts} تعارض بانتظار قرارك` : ''}${res.failed ? ` · ${res.failed} تعذر إرسالها` : ''}`
      );
      setTimeout(() => setToast(null), 6000);
    }
  }, [refreshQueueCount, refreshBadges]);

  useEffect(() => {
    if (user && isOnline && offlineQueueCount > 0) {
      void handleFlushQueue();
    }
  }, [user, isOnline, offlineQueueCount, handleFlushQueue]);

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
    setSelectedPersonId(null);
    setSelectedRawId(null);
    setActiveView('dashboard');
  };

  const openPerson = (personId: string) => {
    setSelectedPersonId(personId);
    setActiveView('dossier');
  };

  const openRawReview = (rawItemId: string) => {
    setSelectedRawId(rawItemId);
    setActiveView('review');
  };

  const handleNavigate = (view: AppView) => {
    if (view === 'search') setSelectedPersonId(null);
    setActiveView(view);
    void refreshQueueCount();
  };

  if (!user) {
    return <AuthGate onAuthenticated={(u) => setUser(u)} />;
  }

  return (
    <ShellLayout
      user={user}
      activeView={activeView}
      onNavigate={handleNavigate}
      onLogout={handleLogout}
      isOnline={isOnline}
      offlineQueueCount={offlineQueueCount}
      onFlushQueue={() => void handleFlushQueue()}
      pendingReviewCount={pendingReviewCount}
      pendingConflictsCount={pendingConflictsCount}
      sectionCounts={sectionCounts}
    >
      {toast && (
        <div className="mb-4 rounded-md border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-2.5 text-xs font-medium text-[#166534] no-print">
          {toast}
        </div>
      )}

      {activeView === 'dashboard' && (
        <DashboardView
          user={user}
          onNavigate={handleNavigate}
          onOpenPerson={openPerson}
          onOpenRawReview={openRawReview}
          onStatsLoaded={(pr, pc) => {
            setPendingReviewCount(pr);
            setPendingConflictsCount(pc);
          }}
        />
      )}

      {(activeView === 'search' || activeView === 'dossier') && (
        <SearchAndDossierView
          selectedPersonId={activeView === 'dossier' ? selectedPersonId : null}
          onSelectPerson={(id) => {
            setSelectedPersonId(id);
            setActiveView(id ? 'dossier' : 'search');
          }}
          onOpenRawReview={openRawReview}
        />
      )}

      {activeView === 'records' && <RecordsManagerView user={user} onOpenPerson={openPerson} />}

      {activeView === 'raw' && <RawVaultView user={user} onOpenReview={openRawReview} />}

      {activeView === 'review' && (
        <ReviewAndOcrView
          user={user}
          rawItemId={selectedRawId}
          onSelectRawItem={setSelectedRawId}
          onCommitted={() => {
            void refreshBadges();
          }}
        />
      )}

      {activeView === 'camera' && (
        <AndroidCameraView
          user={user}
          onCapturedForReview={(id) => {
            void refreshBadges();
            openRawReview(id);
          }}
        />
      )}

      {activeView === 'reports' && <ReportsView onOpenPerson={openPerson} />}

      {activeView === 'admin' && (
        <AdminSyncView user={user} onConflictsUpdated={() => void refreshBadges()} />
      )}

      {activeView === 'guide' && <UserGuideView />}

      {(() => {
        const activeSection = SECTION_DEFS.find((s) => s.id === activeView);
        if (!activeSection) return null;
        return (
          <SectionView
            section={activeSection}
            user={user}
            onOpenPerson={openPerson}
            onOpenRawReview={openRawReview}
            onDataChanged={() => void refreshBadges()}
          />
        );
      })()}
    </ShellLayout>
  );
}
