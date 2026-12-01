"use client";

import React, { useState } from 'react';
import AdminSidebar from '../../../components/admin/AdminSidebar';
import AdminNavbar from '../../../components/admin/AdminNavbar';
import KnowledgeBaseManager from '../../../components/admin/KnowledgeBaseManager';
import { useAuth } from '@/context/AuthContext';
import GuardrailManager from '../../../components/admin/GuardrailManager';
import ChatLogViewer from '../../../components/admin/ChatLogViewer';
import PasswordModal from '../../../components/admin/PasswordModal';
import UserManager from '../../../components/admin/UserManager';
import PromptEditor from '../../../components/admin/PromptEditor';
import LLMSettingsManager from '../../../components/admin/LLMSettingsManager';
import HardwareManager from '../../../components/admin/HardwareManager';
import SystemLogViewer from '../../../components/admin/SystemLogViewer';
import AcademyManager from '../../../components/admin/AcademyManager';
import IssueReportsViewer from '../../../components/admin/IssueReportsViewer';
import ProblemLibraryManager from '../../../components/admin/ProblemLibraryManager';

export default function AdminDashboard() {
    const { user } = useAuth();
    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;

    const initialTab = searchParams?.get('tab') || 'knowledge_base';
    const [activeTab, setActiveTab] = useState(initialTab);
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    const [showPasswordModal, setShowPasswordModal] = useState(false);

    return (
        <div className="flex h-screen w-full transition-colors duration-300 ease-in-out font-sans overflow-hidden bg-[#F4F6F9] text-slate-900 dark:bg-[#090A0D] dark:text-zinc-100">
            {/* Subtle Background Grid */}
            <div className="fixed inset-0 z-0 pointer-events-none">
                <div
                    className="absolute inset-0 opacity-[0.03] dark:opacity-[0.04]"
                    style={{ backgroundSize: '32px 32px', backgroundImage: 'linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)' }}
                />
            </div>

            <AdminSidebar
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                isMobileMenuOpen={isMobileMenuOpen}
                setIsMobileMenuOpen={setIsMobileMenuOpen}
            />

            <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative z-10 transition-colors duration-300 ease-in-out">
                <AdminNavbar
                    setIsMobileMenuOpen={setIsMobileMenuOpen}
                    setShowPasswordModal={setShowPasswordModal}
                />

                <div className="flex-1 overflow-auto p-4 md:p-8 bg-transparent">
                    {activeTab === 'knowledge_base' && <KnowledgeBaseManager />}
                    {activeTab === 'guardrails' && <GuardrailManager />}
                    {activeTab === 'logs' && <ChatLogViewer />}
                    {activeTab === 'system_logs' && <SystemLogViewer />}
                    {activeTab === 'prompts' && (
                        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-7xl mx-auto space-y-6">
                            <div className="p-6 rounded-2xl border border-slate-200 dark:border-white/[0.1] mb-6 bg-white dark:bg-[#13141A] shadow-[0_1px_3px_rgba(15,23,42,0.06)] dark:shadow-none">
                                <h3 className="flex items-center gap-2 font-semibold text-slate-900 dark:text-zinc-100 text-lg">
                                    System instructions (Prompts)
                                </h3>
                                <p className="text-slate-600 dark:text-zinc-400 text-sm mt-1">Dynamically control the underlying text strings injected into the LLM context.</p>
                            </div>
                            <PromptEditor />
                        </div>
                    )}
                    {activeTab === 'llm_settings' && <LLMSettingsManager />}
                    {activeTab === 'hardware' && <HardwareManager />}
                    {activeTab === 'users' && <UserManager />}
                    {activeTab === 'academy' && <AcademyManager />}
                    {activeTab === 'problem_library' && <ProblemLibraryManager />}
                    {activeTab === 'issues' && <IssueReportsViewer />}
                </div>
            </div>

            {showPasswordModal && <PasswordModal setShowPasswordModal={setShowPasswordModal} />}
        </div>
    );
}
