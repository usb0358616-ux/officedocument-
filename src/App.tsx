import {useCallback, useEffect, useRef, useState} from 'react';
import {HardDrive, X} from 'lucide-react';
import {AuthGate} from './components/AuthGate.tsx';
import {LockOverlay} from './components/LockOverlay.tsx';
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

const AUTO_LOCK_MS = 10 * 60 * 1000; // 10 minutes inactivity

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [lockedReason, setLockedReason] = useState<'auto' | 'manual' | null>(null);
  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [selectedRawId, setSelectedRawId] = useState<string | null>(null);
  const [quickSearchQuery, setQuickSearchQuery] = useState<{q: string; nonce: number} | null>(null);

  const isOnline = useOnlineStatus();
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  const [pendingConflictsCount, setPendingConflictsCount] = useState(0);
  const [sectionCounts, setSectionCounts] = useState<Record<string, number>>({});
  const [backupBanner, setBackupBanner] = useState<{overdue: boolean; days: number | null} | null>(null);
  const [backupBannerDismissed, setBackupBannerDismissed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const lastActivityRef = useRef<number>(Date.now());

  const refreshQueueCount = useCallback(async () => {
    const c = await countOfflineActions();
    setOfflineQueueCount(c);
  }, []);

  const refreshBadges = useCallback(async () => {
    if (!user || lockedReason) return;
    try {
      const [res, secRes] = await Promise.all([
        apiRequest<{
          counts: {raw_pending: number; pending_conflicts: number};
          backup_status?: {days_since_backup: number | null; overdue_7_days: boolean};
        }>('/api/stats'),
        apiRequest<{counts: Record<string, number>}>('/api/sections/counts'),
      ]);
      setPendingReviewCount(res.counts.raw_pending);
      setPendingConflictsCount(res.counts.pending_conflicts);
      setSectionCounts(secRes.counts || {});
      if (res.backup_status) {
        setBackupBanner({
          overdue: Boolean(res.backup_status.overdue_7_days),
          days: res.backup_status.days_since_backup,
        });
      }
    } catch {
      // offline or unreachable
    }
  }, [user, lockedReason]);

  useEffect(() => {
    void refreshQueueCount();
  }, [refreshQueueCount]);

  useEffect(() => {
    if (user && isOnline && !lockedReason) {
      void refreshBadges();
    }
  }, [user, isOnline, lockedReason, refreshBadges]);

  // 10-minute inactivity auto-lock
  const lockSession = useCallback((reason: 'auto' | 'manual') => {
    setAuthToken(null);
    setLockedReason(reason);
  }, []);

  useEffect(() => {
    if (!user || lockedReason) return;
    lastActivityRef.current = Date.now();

    let lastTouch = 0;
    const bump = () => {
      const now = Date.now();
      if (now - lastTouch > 1000) {
        lastTouch = now;
        lastActivityRef.current = now;
      }
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
    for (const ev of events) {
      window.addEventListener(ev, bump, {passive: true});
    }

    const timer = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current >= AUTO_LOCK_MS) {
        lockSession('auto');
      }
    }, 15_000);

    return () => {
      window.clearInterval(timer);
      for (const ev of events) {
        window.removeEventListener(ev, bump);
      }
    };
  }, [user, lockedReason, lockSession]);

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
    if (user && isOnline && !lockedReason && offlineQueueCount > 0) {
      void handleFlushQueue();
    }
  }, [user, isOnline, lockedReason, offlineQueueCount, handleFlushQueue]);

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
    setLockedReason(null);
    setSelectedPersonId(null);
    setSelectedRawId(null);
    setBackupBannerDismissed(false);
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
    return (
      <AuthGate
        onAuthenticated={(u) => {
          setLockedReason(null);
          setBackupBannerDismissed(false);
          setUser(u);
        }}
      />
    );
  }

  return (
    <>
      {lockedReason && (
        <LockOverlay
          user={user}
          reason={lockedReason}
          onUnlocked={(u) => {
            lastActivityRef.current = Date.now();
            setUser(u);
            setLockedReason(null);
          }}
          onLogout={handleLogout}
        />
      )}

      <ShellLayout
        user={user}
        activeView={activeView}
        onNavigate={handleNavigate}
        onLogout={handleLogout}
        onLock={() => lockSession('manual')}
        isOnline={isOnline}
        offlineQueueCount={offlineQueueCount}
        onFlushQueue={() => void handleFlushQueue()}
        pendingReviewCount={pendingReviewCount}
        pendingConflictsCount={pendingConflictsCount}
        sectionCounts={sectionCounts}
        onQuickSearch={(q) => {
          setSelectedPersonId(null);
          setQuickSearchQuery({q, nonce: Date.now()});
          setActiveView('search');
        }}
      >
        {/* Global overdue backup reminder (>7 days) for Admin */}
        {user.role === 'admin' && backupBanner?.overdue && !backupBannerDismissed && activeView !== 'admin' && (
          <div className="mb-4 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#92400E] no-print">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 shrink-0" />
              <span>
                {backupBanner.days === null
                  ? 'تنبيه حماية: لم تُنشأ أي نسخة احتياطية حتى الآن.'
                  : `تنبيه حماية: مرّ ${backupBanner.days} يوم منذ آخر نسخة احتياطية.`}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => handleNavigate('admin')}
                className="font-semibold underline cursor-pointer"
              >
                خذ نسخة الآن
              </button>
              <button
                type="button"
                onClick={() => setBackupBannerDismissed(true)}
                className="p-0.5 hover:text-[#78350F] cursor-pointer"
                aria-label="إخفاء التنبيه مؤقتاً"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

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
            user={user}
            selectedPersonId={activeView === 'dossier' ? selectedPersonId : null}
            initialSearch={quickSearchQuery}
            onSelectPerson={(id) => {
              setSelectedPersonId(id);
              setActiveView(id ? 'dossier' : 'search');
            }}
            onOpenRawReview={openRawReview}
            onDataChanged={() => void refreshBadges()}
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
    </>
  );
}
