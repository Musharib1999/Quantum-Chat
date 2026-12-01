"use client";

import React from 'react';
import { X } from 'lucide-react';

interface SidebarLinkProps {
    label: string;
    active: boolean;
    onClick: () => void;
}

const SidebarLink = ({ label, active, onClick }: SidebarLinkProps) => {
    return (
        <button
            onClick={onClick}
            className={`w-full flex items-center px-3.5 py-2.5 rounded-lg transition-all border cursor-pointer ${active
                ? 'bg-[#EEF2FF] text-[#3730A3] border-[#C7D2FE] border-l-[3px] border-l-[#4F46E5] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:bg-white/[0.08] dark:text-white dark:border-white/[0.12]'
                : 'text-[#475569] hover:bg-[#F1F5F9] hover:text-[#1E293B] border-transparent dark:text-zinc-400 dark:hover:bg-white/[0.04] dark:hover:text-zinc-100'
                }`}
        >
            <span className="text-sm">{label}</span>
        </button>
    );
};

interface AdminSidebarProps {
    activeTab: string;
    setActiveTab: (tab: string) => void;
    isMobileMenuOpen: boolean;
    setIsMobileMenuOpen: (open: boolean) => void;
}

export default function AdminSidebar({ activeTab, setActiveTab, isMobileMenuOpen, setIsMobileMenuOpen }: AdminSidebarProps) {
    const handleNav = (tab: string) => {
        setActiveTab(tab);
        setIsMobileMenuOpen(false);
    };

    return (
        <>
            {/* Mobile Sidebar Overlay */}
            {isMobileMenuOpen && (
                <div
                    className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-40 md:hidden"
                    onClick={() => setIsMobileMenuOpen(false)}
                />
            )}

            <aside className={`
                fixed inset-y-0 left-0 z-50 w-64 border-r flex flex-col transition-all duration-300 ease-in-out
                md:relative md:translate-x-0
                ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}
                border-slate-200 bg-[#F8FAFC] dark:border-white/[0.08] dark:bg-[#0E0F13]
            `}>
                <div className="px-5 border-b flex items-center justify-between border-slate-200 dark:border-white/[0.08] h-16">
                    <a href="https://www.quantumcomputers.guru/" target="_self" className="flex items-center gap-2.5 hover:opacity-90 transition-opacity">
                        <div className="w-8 h-8 rounded-lg bg-white p-1 border border-slate-200/80 flex items-center justify-center shrink-0">
                            <img src="/qg-logo.png" alt="Quantum Guru" className="w-full h-full object-contain" />
                        </div>
                        <span className="text-xs font-mono font-bold tracking-[0.12em] uppercase text-slate-900 dark:text-zinc-100">
                            QG Admin
                        </span>
                    </a>
                    <button className="md:hidden p-2 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors" onClick={() => setIsMobileMenuOpen(false)}>
                        <X size={18} className="text-slate-700 dark:text-zinc-200" />
                    </button>
                </div>

                <nav className="flex-1 p-3.5 space-y-1 mt-2 overflow-y-auto custom-scrollbar">
                    {/* Core Management */}
                    <div className="px-3.5 py-2 mb-1">
                        <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-zinc-500 uppercase tracking-widest">Platform</span>
                    </div>
                    <SidebarLink
                        label="Knowledge Base"
                        active={activeTab === 'knowledge_base'}
                        onClick={() => handleNav('knowledge_base')}
                    />
                    <SidebarLink
                        label="Guardrails (Safety)"
                        active={activeTab === 'guardrails'}
                        onClick={() => handleNav('guardrails')}
                    />
                    <SidebarLink
                        label="System Prompts"
                        active={activeTab === 'prompts'}
                        onClick={() => handleNav('prompts')}
                    />
                    <SidebarLink
                        label="LLM Settings"
                        active={activeTab === 'llm_settings'}
                        onClick={() => handleNav('llm_settings')}
                    />
                    <SidebarLink
                        label="Hardware"
                        active={activeTab === 'hardware'}
                        onClick={() => handleNav('hardware')}
                    />
                    <SidebarLink
                        label="Academy"
                        active={activeTab === 'academy'}
                        onClick={() => handleNav('academy')}
                    />
                    <SidebarLink
                        label="Problem Library"
                        active={activeTab === 'problem_library'}
                        onClick={() => handleNav('problem_library')}
                    />

                    {/* User Management */}
                    <div className="pt-4 mt-4 border-t border-slate-200 dark:border-white/[0.08]">
                        <div className="px-3.5 mb-2">
                            <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-zinc-500 uppercase tracking-widest">Users & Logs</span>
                        </div>
                        <SidebarLink
                            label="Users"
                            active={activeTab === 'users'}
                            onClick={() => handleNav('users')}
                        />
                        <SidebarLink
                            label="Chat Logs"
                            active={activeTab === 'logs'}
                            onClick={() => handleNav('logs')}
                        />
                        <SidebarLink
                            label="System Logs"
                            active={activeTab === 'system_logs'}
                            onClick={() => handleNav('system_logs')}
                        />
                        <SidebarLink
                            label="Issue Reports"
                            active={activeTab === 'issues'}
                            onClick={() => handleNav('issues')}
                        />
                    </div>
                </nav>
            </aside>
        </>
    );
}
