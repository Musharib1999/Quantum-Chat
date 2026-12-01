"use client";

import React, { useState } from 'react';
import { Menu, ChevronDown, Sun, Moon } from 'lucide-react';
import AdminProfileModal from './AdminProfileModal';
import { useTheme } from '@/context/ThemeContext';

interface AdminNavbarProps {
    setIsMobileMenuOpen: (open: boolean) => void;
    setShowPasswordModal: (show: boolean) => void;
}

export default function AdminNavbar({ setIsMobileMenuOpen, setShowPasswordModal }: AdminNavbarProps) {
    const [isProfileOpen, setIsProfileOpen] = useState(false);
    const { isDark, toggleTheme } = useTheme();

    return (
        <header className="bg-white/90 dark:bg-[#0E0F13]/90 backdrop-blur-md border-b border-slate-200 dark:border-white/[0.08] h-16 flex items-center justify-between px-4 md:px-8 flex-shrink-0 z-[100] transition-colors">
            <div className="flex items-center gap-4">
                <button
                    className="md:hidden p-2 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
                    onClick={() => setIsMobileMenuOpen(true)}
                >
                    <Menu size={22} />
                </button>
            </div>

            <div className="flex items-center gap-2.5">
                <button
                    type="button"
                    onClick={toggleTheme}
                    title={isDark ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
                    aria-label={isDark ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
                    className="w-9 h-9 rounded-lg border border-slate-200 dark:border-white/[0.1] bg-slate-50 dark:bg-white/[0.04] hover:bg-slate-100 dark:hover:bg-white/[0.08] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                    {isDark ? <Sun size={16} /> : <Moon size={16} />}
                </button>

                {/* Profile Toggle */}
                <button 
                    onClick={() => setIsProfileOpen(!isProfileOpen)}
                    className="flex items-center gap-2.5 pl-2 pr-2 py-1.5 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-xl border border-slate-200/80 dark:border-white/[0.08] transition-all group cursor-pointer"
                >
                    <div className="w-7 h-7 rounded-lg bg-[#0F172A] dark:bg-zinc-200 flex items-center justify-center text-white dark:text-zinc-950 font-bold text-xs shadow-xs transition-transform group-hover:scale-105">
                        A
                    </div>
                    <ChevronDown size={14} className={`text-slate-600 dark:text-zinc-300 transition-transform duration-300 ${isProfileOpen ? 'rotate-180' : ''}`} />
                </button>

                {/* Admin Profile Modal */}
                <AdminProfileModal 
                    isOpen={isProfileOpen} 
                    onClose={() => setIsProfileOpen(false)} 
                    onShowPassword={() => setShowPasswordModal(true)}
                />
            </div>
        </header>
    );
}
