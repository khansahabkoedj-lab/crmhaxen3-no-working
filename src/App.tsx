import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { Spinner, WorkspaceSplashLoader } from './components/ui/LoadingState';
import {
  ApiError,
  apiFetch,
  getAuthToken,
  getStoredUser,
  setAuthToken,
  setOnUnauthorizedHandler,
  setStoredUser,
} from './lib/api';
import type {
  AIAgentSettings,
  Conversation,
  NavSection,
  StaffProfile,
  WhatsAppSettingsPublic,
} from './types/crm';

// Route-level lazy loading so initial CRM boot is instant
const AICommander = lazy(() =>
  import('./components/AICommander').then((m) => ({ default: m.AICommander }))
);
const DashboardView = lazy(() =>
  import('./components/views/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const WorkflowsView = lazy(() =>
  import('./components/views/WorkflowsView').then((m) => ({ default: m.WorkflowsView }))
);
const PipelineView = lazy(() =>
  import('./components/views/PipelineView').then((m) => ({ default: m.PipelineView }))
);
const TemplatesView = lazy(() =>
  import('./components/views/TemplatesView').then((m) => ({ default: m.TemplatesView }))
);
const AIAgentView = lazy(() =>
  import('./components/views/AIAgentView').then((m) => ({ default: m.AIAgentView }))
);
const WhatsAppIntegrationView = lazy(() =>
  import('./components/views/WhatsAppIntegrationView').then((m) => ({
    default: m.WhatsAppIntegrationView,
  }))
);
const CampaignsView = lazy(() =>
  import('./components/views/CampaignsView').then((m) => ({ default: m.CampaignsView }))
);
const ContactsView = lazy(() =>
  import('./components/views/ContactsView').then((m) => ({ default: m.ContactsView }))
);
const ConversationsView = lazy(() =>
  import('./components/views/ConversationsView').then((m) => ({ default: m.ConversationsView }))
);
const VoiceMediaView = lazy(() =>
  import('./components/views/VoiceMediaView').then((m) => ({ default: m.VoiceMediaView }))
);
const TaskAssignmentView = lazy(() =>
  import('./components/views/TaskAssignmentView').then((m) => ({ default: m.TaskAssignmentView }))
);
const AnalyticsView = lazy(() =>
  import('./components/views/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const SettingsView = lazy(() =>
  import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);

class ViewErrorBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { resetKey: string; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected render error.' };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md w-full rounded-2xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 p-6 text-center space-y-3">
            <div className="text-sm font-semibold text-red-700 dark:text-red-300">
              Something went wrong in this view
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors"
            >
              Reload View
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function ViewLoadingFallback() {
  return (
    <div className="flex-1 flex items-center justify-center py-20 text-xs text-slate-500 dark:text-slate-400 gap-2">
      <Spinner className="w-4 h-4 text-emerald-600" />
      <span>Loading module...</span>
    </div>
  );
}

export default function App() {
  const [dark, setDark] = useState(false);
  const [authStatus, setAuthStatus] = useState<{
    configured: boolean;
    usesEnvPasscode: boolean;
    authProvider?: 'supabase' | 'local';
    supabaseConnected?: boolean;
    serviceRoleConfigured?: boolean;
    adminEmail: string | null;
  } | null>(null);

  // Hydrate immediately from localStorage so reload is instant (0ms splash)
  const [user, setUser] = useState<StaffProfile | null>(() =>
    getAuthToken() ? getStoredUser() : null
  );
  const [restoringSession, setRestoringSession] = useState<boolean>(
    () => Boolean(getAuthToken()) && !getStoredUser()
  );
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commanderOpen, setCommanderOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [whatsappSettings, setWhatsappSettings] = useState<WhatsAppSettingsPublic | null>(null);
  const [aiSettings, setAiSettings] = useState<AIAgentSettings | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  const mainScrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommanderOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activeSection]);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      setSessionNotice('Your session expired. Please sign in with your administrator credentials.');
      setUser(null);
    });
    return () => setOnUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootstrapAuth() {
      const statusPromise = apiFetch<{
        configured: boolean;
        usesEnvPasscode: boolean;
        authProvider?: 'supabase' | 'local';
        supabaseConnected?: boolean;
        serviceRoleConfigured?: boolean;
        adminEmail: string | null;
      }>('/api/auth/status').catch(() => null);

      const savedToken = getAuthToken();
      if (savedToken) {
        try {
          const [status, me] = await Promise.all([
            statusPromise,
            apiFetch<{ user: StaffProfile }>('/api/auth/me'),
          ]);
          if (!cancelled) {
            if (status) setAuthStatus(status);
            setStoredUser(me.user);
            setUser(me.user);
            setRestoringSession(false);
          }
          return;
        } catch (err) {
          // Only clear session if backend explicitly rejects token with 401
          // NEVER log out on transient network/500/restart errors!
          if (err instanceof ApiError && err.status === 401) {
            setAuthToken(null);
            if (!cancelled) setUser(null);
          }
        }
      }

      const status = await statusPromise;
      if (!cancelled) {
        if (status) setAuthStatus(status);
        setRestoringSession(false);
      }
    }
    void bootstrapAuth();
    return () => {
      cancelled = true;
    };
  }, []);

  async function refreshGlobalState() {
    try {
      const [wa, ai, convs] = await Promise.all([
        apiFetch<WhatsAppSettingsPublic>('/api/whatsapp/settings'),
        apiFetch<AIAgentSettings>('/api/ai/settings'),
        apiFetch<Conversation[]>('/api/conversations'),
      ]);
      setWhatsappSettings(wa);
      setAiSettings(ai);
      setUnreadCount(convs.reduce((sum, c) => sum + (c.unread_count || 0), 0));
    } catch {
      // Ignore transient network errors
    }
  }

  useEffect(() => {
    if (!user) return;
    void refreshGlobalState();
    const timer = setInterval(() => {
      void refreshGlobalState();
    }, 30000);
    return () => clearInterval(timer);
  }, [user]);

  function handleLogout() {
    setAuthToken(null);
    setStoredUser(null);
    setSessionNotice(null);
    setUser(null);
    void apiFetch<{
      configured: boolean;
      usesEnvPasscode: boolean;
      authProvider?: 'supabase' | 'local';
      supabaseConnected?: boolean;
      serviceRoleConfigured?: boolean;
      adminEmail: string | null;
    }>('/api/auth/status').then(setAuthStatus);
  }

  if (!user && (!authStatus || restoringSession)) {
    return <WorkspaceSplashLoader label="Loading HAXEN CRM..." />;
  }

  if (!user && authStatus) {
    return (
      <AuthGate
        authStatus={authStatus}
        sessionNotice={sessionNotice}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        onAuthenticated={(u) => {
          setStoredUser(u);
          setSessionNotice(null);
          setUser(u);
        }}
      />
    );
  }

  const activeUser = user!;
  const isFullBleed = activeSection === 'conversations' || activeSection === 'workflows';

  return (
    <div className="h-[100dvh] w-full overflow-hidden bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      <Sidebar
        active={activeSection}
        onSelect={setActiveSection}
        unreadInboxCount={unreadCount}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      />

      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <TopBar
          activeSection={activeSection}
          user={activeUser}
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
          onOpenCommander={() => setCommanderOpen(true)}
          onLogout={handleLogout}
          whatsappConnected={whatsappSettings?.connection_status === 'connected'}
          aiAgentActive={Boolean(aiSettings?.is_active && !aiSettings?.is_paused)}
        />

        <main
          ref={mainScrollRef}
          className={`flex-1 min-h-0 ${
            isFullBleed ? 'overflow-hidden flex flex-col' : 'rp-scroll'
          }`}
        >
          <div
            className={
              isFullBleed
                ? 'flex-1 min-h-0 w-full flex flex-col'
                : 'max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-7'
            }
          >
            <ViewErrorBoundary resetKey={`${activeSection}-${refreshTick}`}>
              <Suspense fallback={<ViewLoadingFallback />}>
                <div
                  key={`${activeSection}-${refreshTick}`}
                  className={isFullBleed ? 'flex-1 min-h-0 flex flex-col' : undefined}
                >
                  {activeSection === 'dashboard' && (
                    <DashboardView
                      whatsappSettings={whatsappSettings}
                      onNavigate={setActiveSection}
                    />
                  )}
                  {activeSection === 'workflows' && <WorkflowsView />}
                  {activeSection === 'pipeline' && <PipelineView />}
                  {activeSection === 'templates' && <TemplatesView />}
                  {activeSection === 'ai-agent' && (
                    <AIAgentView onSettingsChanged={() => void refreshGlobalState()} />
                  )}
                  {activeSection === 'whatsapp' && (
                    <WhatsAppIntegrationView
                      onSettingsUpdated={() => void refreshGlobalState()}
                    />
                  )}
                  {activeSection === 'campaigns' && <CampaignsView />}
                  {activeSection === 'contacts' && <ContactsView />}
                  {activeSection === 'conversations' && <ConversationsView />}
                  {activeSection === 'voice-media' && <VoiceMediaView />}
                  {activeSection === 'tasks' && <TaskAssignmentView />}
                  {activeSection === 'analytics' && <AnalyticsView />}
                  {activeSection === 'settings' && (
                    <SettingsView dark={dark} onToggleDark={() => setDark((d) => !d)} />
                  )}
                </div>
              </Suspense>
            </ViewErrorBoundary>
          </div>
        </main>
      </div>

      {commanderOpen && (
        <Suspense fallback={null}>
          <AICommander
            open={commanderOpen}
            onClose={() => setCommanderOpen(false)}
            onNavigate={setActiveSection}
            onCrmMutated={() => {
              void refreshGlobalState();
              setRefreshTick((t) => t + 1);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
