import React, {useState} from 'react';
import {
  LayoutDashboard,
  Search,
  Users,
  FolderArchive,
  Camera,
  FileBarChart2,
  Shield,
  BookOpenText,
  LogOut,
  Menu,
  X,
  RefreshCw,
  WifiOff,
  CheckSquare,
  ArrowUpDown,
  HeartHandshake,
  Stamp,
  IdCard,
  BookMarked,
  ShieldAlert,
  Plane,
  Bus,
  Globe2,
  Lock,
  Award,
  FileSignature,
} from 'lucide-react';
import {PWAInstallButton} from './PWAInstallButton.tsx';
import {TransferTray} from './TransferTray.tsx';
import {toggleTransferTray, useTransfers} from '../lib/transferManager.ts';
import {SECTION_DEFS, formatRoleLabel, type AppView, type AuthUser} from '../types.ts';

interface ShellLayoutProps {
  user: AuthUser;
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onLogout: () => void;
  onLock?: () => void;
  isOnline: boolean;
  offlineQueueCount: number;
  onFlushQueue: () => void;
  pendingReviewCount: number;
  pendingConflictsCount: number;
  sectionCounts?: Record<string, number>;
  onQuickSearch?: (q: string) => void;
  children: React.ReactNode;
}

const SECTION_ICONS: Record<string, React.ComponentType<{className?: string}>> = {
  sec_marriage: HeartHandshake,
  sec_naturalization: Award,
  sec_visas: Stamp,
  sec_yemeni_visas: Globe2,
  sec_residencies: IdCard,
  sec_passports: BookMarked,
  sec_permits_memos: FileSignature,
  sec_violations: ShieldAlert,
  sec_ports: Plane,
  sec_transport: Bus,
};

const VIEW_TITLES: Record<AppView, string> = {
  dashboard: 'لوحة المتابعة',
  search: 'البحث الشامل',
  dossier: 'ملف الشخص',
  records: 'الجداول والإدخال اليدوي',
  raw: 'مخزن البيانات الخام',
  review: 'شاشة المراجعة وOCR',
  camera: 'التصوير الميداني',
  reports: 'التقارير والكشوفات',
  admin: 'الأمان والمزامنة والنسخ',
  guide: 'دليل التشغيل',
  sec_marriage: 'طلبات الزواج',
  sec_naturalization: 'اكتساب الجنسية',
  sec_visas: 'التأشيرات',
  sec_yemeni_visas: 'تأشيرات اليمنيين',
  sec_residencies: 'الإقامات',
  sec_passports: 'الجوازات',
  sec_permits_memos: 'التصاريح والمذكرات',
  sec_violations: 'المخالفات والترحيل',
  sec_ports: 'حركة المنافذ',
  sec_transport: 'مكاتب النقل',
};

export function ShellLayout({
  user,
  activeView,
  onNavigate,
  onLogout,
  onLock,
  isOnline,
  offlineQueueCount,
  onFlushQueue,
  pendingReviewCount,
  pendingConflictsCount,
  sectionCounts = {},
  onQuickSearch,
  children,
}: ShellLayoutProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickQ, setQuickQ] = useState('');
  const {items: transferItems, activeCount, overallProgress} = useTransfers();

  const navItems: Array<{id: AppView; label: string; icon: React.ComponentType<{className?: string}>; count?: number}> = [
    {id: 'dashboard', label: 'لوحة المتابعة', icon: LayoutDashboard},
    {id: 'search', label: 'البحث والملفات', icon: Search},
    {id: 'records', label: 'الجداول والإدخال', icon: Users},
    {id: 'raw', label: 'مخزن الخام', icon: FolderArchive, count: pendingReviewCount},
    {id: 'review', label: 'المراجعة وOCR', icon: CheckSquare},
    {id: 'camera', label: 'التصوير الميداني', icon: Camera},
    {id: 'reports', label: 'التقارير والطباعة', icon: FileBarChart2},
    {id: 'admin', label: 'الأمان والمزامنة', icon: Shield, count: pendingConflictsCount},
    {id: 'guide', label: 'دليل التشغيل', icon: BookOpenText},
  ];

  const handleNav = (id: AppView) => {
    onNavigate(id);
    setDrawerOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#F7F4EE] text-[#16243E] flex flex-col lg:flex-row">
      {/* Desktop Right Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-l border-[#E3DDD1] no-print">
        <div className="px-5 py-5 border-b border-[#E3DDD1]">
          <div className="text-base font-bold text-[#16243E] whitespace-nowrap">نظام السجل الموحد</div>
          <div className="mt-1 text-xs text-[#6F7785] whitespace-nowrap">الأشخاص · الأحداث · الوثائق</div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id || (item.id === 'search' && activeView === 'dossier');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-sm transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#16243E] text-white font-medium'
                    : 'text-[#525B6B] hover:bg-[#F7F4EE] hover:text-[#16243E]'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && item.count > 0 && (
                  <span
                    className={`text-xs font-mono tabular-nums px-1.5 py-0.5 rounded ${
                      active ? 'bg-white/20 text-white' : 'bg-[#FFF7ED] text-[#9A3412]'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}

          <div className="pt-3 mt-3 border-t border-[#E3DDD1]">
            <div className="px-3 pb-1.5 text-[11px] font-bold text-[#6F7785]">الأقسام التشغيلية</div>
            <div className="space-y-0.5">
              {SECTION_DEFS.map((sec) => {
                const Icon = SECTION_ICONS[sec.id] || BookMarked;
                const active = activeView === sec.id;
                const cnt = sectionCounts[sec.id] || 0;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => handleNav(sec.id)}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-xs transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#16243E] text-white font-medium'
                        : 'text-[#525B6B] hover:bg-[#F7F4EE] hover:text-[#16243E]'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{sec.label}</span>
                    </span>
                    {cnt > 0 && (
                      <span
                        className={`text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded ${
                          active ? 'bg-white/20 text-white' : 'bg-[#EFEAE0] text-[#16243E]'
                        }`}
                      >
                        {cnt}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </nav>

        <div className="p-4 border-t border-[#E3DDD1] space-y-3">
          <div className="text-xs">
            <div className="font-medium text-[#16243E] truncate">{user.full_name}</div>
            <div className="text-[#6F7785] mt-0.5 flex items-center gap-1.5">
              <span>{user.username}</span>
              <span aria-hidden="true">·</span>
              <span>{formatRoleLabel(user.role)}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onLock && (
              <button
                type="button"
                onClick={onLock}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-md border border-[#E3DDD1] bg-white px-2.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#F7F4EE] transition-colors whitespace-nowrap cursor-pointer"
                title="قفل الشاشة فوراً"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>قفل</span>
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-md border border-[#E3DDD1] bg-[#F7F4EE] px-2.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] transition-colors whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>خروج</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div className="fixed inset-0 bg-[#16243E]/40" onClick={() => setDrawerOpen(false)} />
          <div className="relative w-72 max-w-[82vw] bg-white h-full border-l border-[#E3DDD1] flex flex-col">
            <div className="px-4 py-4 border-b border-[#E3DDD1] flex items-center justify-between">
              <div className="font-bold text-[#16243E]">نظام السجل الموحد</div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-2 rounded-md text-[#525B6B] hover:bg-[#F7F4EE] cursor-pointer"
                aria-label="إغلاق القائمة"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-sm cursor-pointer ${
                      active ? 'bg-[#16243E] text-white font-medium' : 'text-[#525B6B] hover:bg-[#F7F4EE]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {item.count !== undefined && item.count > 0 && (
                      <span className="text-xs font-mono tabular-nums">{item.count}</span>
                    )}
                  </button>
                );
              })}

              <div className="pt-3 mt-3 border-t border-[#E3DDD1]">
                <div className="px-3 pb-1.5 text-[11px] font-bold text-[#6F7785]">الأقسام التشغيلية</div>
                <div className="space-y-0.5">
                  {SECTION_DEFS.map((sec) => {
                    const Icon = SECTION_ICONS[sec.id] || BookMarked;
                    const active = activeView === sec.id;
                    const cnt = sectionCounts[sec.id] || 0;
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => handleNav(sec.id)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-xs cursor-pointer ${
                          active ? 'bg-[#16243E] text-white font-medium' : 'text-[#525B6B] hover:bg-[#F7F4EE]'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{sec.label}</span>
                        </span>
                        {cnt > 0 && <span className="text-[11px] font-mono tabular-nums">{cnt}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            </nav>
            <div className="p-4 border-t border-[#E3DDD1]">
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center justify-center gap-2 rounded-md border border-[#E3DDD1] py-2.5 text-sm font-medium text-[#16243E] cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract (single clean row) */}
        <header className="h-14 shrink-0 bg-white border-b border-[#E3DDD1] px-4 lg:px-6 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-2 -mr-2 rounded-md text-[#16243E] hover:bg-[#F7F4EE] cursor-pointer"
              aria-label="فتح القائمة"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h2 className="text-base font-semibold text-[#16243E] truncate whitespace-nowrap">
              {VIEW_TITLES[activeView]}
            </h2>
          </div>

          {onQuickSearch && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onQuickSearch(quickQ);
              }}
              className="hidden md:flex items-center flex-1 max-w-sm mx-2 relative"
            >
              <Search className="w-3.5 h-3.5 text-[#6F7785] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={quickQ}
                onChange={(e) => setQuickQ(e.target.value)}
                placeholder="بحث شامل: اسم، جواز، مذكرة، جهة، ملف..."
                className="w-full rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/70 pr-8 pl-3 py-1.5 text-xs text-[#16243E] focus:bg-white focus:border-[#16243E]"
              />
            </form>
          )}

          <div className="flex items-center gap-2 shrink-0">
            {!isOnline && (
              <span className="flex items-center gap-1.5 text-xs font-medium text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] px-2.5 py-1 rounded-md whitespace-nowrap">
                <WifiOff className="w-3.5 h-3.5" />
                <span>غير متصل</span>
              </span>
            )}
            {offlineQueueCount > 0 && (
              <button
                type="button"
                onClick={onFlushQueue}
                className="flex items-center gap-1.5 text-xs font-medium text-[#9A3412] bg-[#FFF7ED] border border-[#FED7AA] px-2.5 py-1 rounded-md hover:bg-[#FFEDD5] transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span className="tabular-nums">مزامنة ({offlineQueueCount})</span>
              </button>
            )}
            {transferItems.length > 0 && (
              <button
                type="button"
                onClick={toggleTransferTray}
                className={`flex items-center gap-1.5 text-xs font-medium border px-2.5 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  activeCount > 0
                    ? 'text-[#16243E] bg-[#EFEAE0] border-[#C9C0AF] hover:bg-[#E3DDD1]'
                    : 'text-[#166534] bg-[#ECFDF3] border-[#BBF7D0] hover:bg-[#DCFCE7]'
                }`}
                title="إظهار أو إخفاء عمليات التحميل"
              >
                <ArrowUpDown className={`w-3.5 h-3.5 ${activeCount > 0 ? 'animate-pulse' : ''}`} />
                <span className="tabular-nums">
                  {activeCount > 0
                    ? `التحميل (${activeCount})${overallProgress !== null ? ` · ${overallProgress}%` : ''}`
                    : `التحميلات (${transferItems.length})`}
                </span>
              </button>
            )}
            <PWAInstallButton />
            {onLock && (
              <button
                type="button"
                onClick={onLock}
                className="p-1.5 rounded-md border border-[#E3DDD1] bg-white text-[#525B6B] hover:text-[#16243E] hover:bg-[#F7F4EE] cursor-pointer"
                title="قفل الجلسة يدوياً"
                aria-label="قفل الجلسة"
              >
                <Lock className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => handleNav('camera')}
              className="hidden sm:flex items-center gap-1.5 rounded-md bg-[#16243E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0F1A2E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>تصوير مستند</span>
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Viewport */}
        <main className="flex-1 p-4 lg:p-6 pb-20 lg:pb-8 max-w-[1440px] w-full mx-auto min-w-0">
          {children}
        </main>

        {/* Mobile Bottom Navigation Bar (compact, ≤ 60px so strictly under 15% cap) */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 h-14 bg-white border-t border-[#E3DDD1] grid grid-cols-5 z-40 no-print">
          {[
            {id: 'dashboard' as AppView, label: 'الرئيسية', icon: LayoutDashboard},
            {id: 'search' as AppView, label: 'بحث', icon: Search},
            {id: 'camera' as AppView, label: 'تصوير', icon: Camera},
            {id: 'raw' as AppView, label: 'الوارد', icon: FolderArchive},
            {id: 'reports' as AppView, label: 'تقارير', icon: FileBarChart2},
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleNav(tab.id)}
                className={`flex flex-col items-center justify-center gap-0.5 text-[11px] cursor-pointer ${
                  active ? 'text-[#16243E] font-semibold' : 'text-[#6F7785]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="whitespace-nowrap">{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
      <TransferTray />
    </div>
  );
}
