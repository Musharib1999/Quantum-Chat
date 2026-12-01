"use client";

import React, { useRef, useEffect } from 'react';
import { LogOut, Lock, User as UserIcon, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useRouter } from 'next/navigation';

interface AdminProfileModalProps {
    isOpen: boolean;
    onClose: () => void;
    onShowPassword: () => void;
}

export default function AdminProfileModal({ isOpen, onClose, onShowPassword }: AdminProfileModalProps) {
    const { user, logout } = useAuth();
    const router = useRouter();
    const cardRef = useRef<HTMLDivElement>(null);

    // Close when clicking anywhere outside the card
    useEffect(() => {
        if (!isOpen) return;
        const handleMouseDown = (e: MouseEvent) => {
            if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
                onClose();
            }
        };
        document.addEventListener('mousedown', handleMouseDown, true);
        return () => document.removeEventListener('mousedown', handleMouseDown, true);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const handleLogout = async () => {
        // Clear the HttpOnly session cookie server-side
        try {
            await fetch('/api/admin/auth/logout', { method: 'POST' });
        } catch (_) {
            // Continue logout even if request fails
        }
        logout();
        router.push('/admin/login');
        onClose();
    };

    const handlePasswordReset = () => {
        onShowPassword();
        onClose();
    };

    return (
        <div
            ref={cardRef}
            style={{ position: 'fixed', top: '64px', right: '16px', zIndex: 201, width: '264px' }}
            className="bg-white/98 dark:bg-[#191A23]/98 backdrop-blur-xl border border-slate-200 dark:border-white/[0.12] rounded-2xl shadow-[0_20px_48px_-12px_rgba(15,23,42,0.18),0_4px_12px_-2px_rgba(15,23,42,0.06)] dark:shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)] animate-in fade-in slide-in-from-top-2 duration-200 overflow-hidden"
        >
            {/* Admin Info Header */}
            <div className="p-5 border-b border-slate-200/80 dark:border-white/[0.08]">
                <div className="space-y-3">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-[#0F172A] dark:bg-zinc-200 flex items-center justify-center text-white dark:text-zinc-950 font-bold">
                            {user?.firstName ? user.firstName[0].toUpperCase() : 'A'}
                        </div>
                        <div className="flex flex-col min-w-0">
                            <span className="text-sm font-bold text-slate-900 dark:text-zinc-100 truncate">
                                Administrator
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">{user?.email || 'admin@quantumguru.com'}</span>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 dark:bg-emerald-500/12 dark:border-emerald-500/30 w-fit">
                        <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
                        <span className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wider">System Online</span>
                    </div>

                    {/* API Key Section */}
                    {user?.apiKey && (
                        <div className="mt-4 p-3 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.08] space-y-2">
                            <div className="flex items-center gap-2 text-[10px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                                <span>Master API Key</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <code className="flex-1 text-[10px] font-mono p-1.5 bg-white dark:bg-[#090A0D] border border-slate-200 dark:border-white/[0.1] rounded text-slate-700 dark:text-zinc-300 truncate">
                                    {user.apiKey}
                                </code>
                                <button 
                                    onClick={() => {
                                        navigator.clipboard.writeText(user.apiKey || '');
                                        alert("API Key copied!");
                                    }}
                                    className="p-1.5 hover:bg-slate-200/70 dark:hover:bg-white/[0.08] rounded transition-colors text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white cursor-pointer"
                                    title="Copy to clipboard"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            <div className="p-2 space-y-1">
                <button
                    onClick={handlePasswordReset}
                    className="w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] transition-all cursor-pointer"
                >
                    <Lock size={15} />
                    <span>Security Settings</span>
                </button>

                <div className="pt-1 border-t border-slate-200/80 dark:border-white/[0.08] mt-1">
                    <button
                        onClick={handleLogout}
                        className="w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-semibold text-rose-700 hover:text-rose-800 hover:bg-rose-50 dark:text-rose-400 dark:hover:text-rose-300 dark:hover:bg-rose-500/10 transition-all cursor-pointer"
                    >
                        <LogOut size={15} />
                        <span>Sign Out</span>
                    </button>
                </div>
            </div>
        </div>
    );
}
