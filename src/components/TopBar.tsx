import React from 'react';
import { Menu, Sun, Moon, LogOut, Sparkles, PanelLeftOpen, PanelLeftClose } from 'lucide-react';
import type { NavSection, StaffProfile } from '../types/crm';

const SECTION_TITLES: Record<NavSection, string> = {
  dashboard: 'CRM Dashboard',
  workflows: 'Visual Workflow Automation (n8n)',
  pipeline: 'Sales Pipeline & Deals',
  templates: 'Quick Replies & Templates',
  'ai-agent': 'AI Agent Control Center',
  whatsapp: 'WhatsApp Device Link (QR / Code)',
  campaigns: 'AI Campaign Management',
  contacts: 'Contacts & Import',
  conversations: 'Live Conversation Inbox',
  'voice-media': 'Voice & Media Studio',
  tasks: 'Task Assignment',
  analytics: 'CRM & Follow-Up Analytics',
  settings: 'System Settings & Database',
};

interface TopBarProps {
  activeSection: NavSection;
  user: StaffProfile;
  dark: boolean;
  onToggleDark: () => void;
  onOpenMobileMenu: () => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenCommander: () => void;
  onLogout: () => void;
  whatsappConnected: boolean;
  aiAgentActive: boolean;
}

export function TopBar({
  activeSection,
  user,
  dark,
  onToggleDark,
  onOpenMobileMenu,
  sidebarCollapsed = false,
  onToggleSidebar,
  onOpenCommander,
  onLogout,
  whatsappConnected,
  aiAgentActive,
}: TopBarProps) {
  return (
    <header className="h-14 px-4 sm:px-6 lg:px-6 bg-white/90 dark:bg-slate-950/90 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-4 shrink-0 z-20">
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden p-1.5 rounded-lg border border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
        >
          <Menu className="w-4 h-4" />
        </button>
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            className="hidden lg:inline-flex p-1.5 rounded-lg border border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        )}
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden sm:inline text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap">
            HAXEN
          </span>
          <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
          <h1 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-50 truncate">
            {SECTION_TITLES[activeSection]}
          </h1>
        </div>
      </div>

      <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
        <button
          type="button"
          onClick={onOpenCommander}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-xs font-medium transition-colors"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>AI Commander</span>
          <kbd className="hidden md:inline-block ml-1 px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/80 border border-emerald-500/25 font-mono text-[9px] text-slate-500">
            Ctrl K
          </kbd>
        </button>

        <div className="hidden xl:flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap pr-2 border-r border-slate-200/80 dark:border-slate-800/80">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                whatsappConnected ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span>WhatsApp: {whatsappConnected ? 'Connected' : 'Setup'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                aiAgentActive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400 dark:bg-slate-600'
              }`}
            />
            <span>AI: {aiAgentActive ? 'Active' : 'Stopped'}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleDark}
          aria-label="Toggle color theme"
          className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
        >
          {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <div className="flex items-center gap-2.5 pl-2.5 border-l border-slate-200/80 dark:border-slate-800/80">
          <img
            src="/src/assets/images/avatar_admin_director_1797607383669.jpg"
            alt={user.full_name}
            referrerPolicy="no-referrer"
            className="w-7 h-7 rounded-full object-cover ring-1 ring-slate-200 dark:ring-slate-700"
          />
          <div className="hidden sm:block text-left leading-tight">
            <div className="text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
              {user.full_name}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            title="Sign out"
            aria-label="Sign out"
            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
