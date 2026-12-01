import React, { useRef, useEffect, useState } from 'react';
import { LogOut, Lock, Unlock, ArrowRight, User as UserIcon, Zap, Layout, Key, Copy, Check, Shield, Activity, Cpu } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';
import { useRouter, usePathname } from 'next/navigation';
import UserPasswordModal from './UserPasswordModal';
import { TokenUsageStats } from '@/components/TokenUsageIndicator';

interface UserProfileModalProps {
    isOpen: boolean;
    onClose: () => void;
}

export default function UserProfileModal({ isOpen, onClose }: UserProfileModalProps) {
    const { user, isAuthenticated, logout } = useAuth();
    const { isDark } = useTheme();
    const router = useRouter();
    const pathname = usePathname();
    const cardRef = useRef<HTMLDivElement>(null);
    const [copied, setCopied] = useState(false);
    const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);

    // Close when clicking anywhere outside the card
    useEffect(() => {
        if (!isOpen || isPasswordModalOpen) return;
        const handleMouseDown = (e: MouseEvent) => {
            if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
                onClose();
            }
        };
        document.addEventListener('mousedown', handleMouseDown, true);
        return () => document.removeEventListener('mousedown', handleMouseDown, true);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const handleLogin = () => {
        const redirect = encodeURIComponent(pathname || '/market');
        router.push(`/login?redirect=${redirect}`);
        onClose();
    };

    const handleLogout = () => {
        logout();
        // Stay on current page but trigger re-render/logic check
        onClose();
    };

    const handleTryPortfolio = () => {
        if (isAuthenticated) {
            router.push('/ide');
        } else {
            router.push(`/login?redirect=${encodeURIComponent('/ide')}`);
        }
        onClose();
    };

    const handleCopyKey = () => {
        if (user?.apiKey) {
            navigator.clipboard.writeText(user.apiKey);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }
    };

    const isEnterprise = pathname?.startsWith('/enterprise');
    const modalPosition = isEnterprise 
        ? { bottom: '80px', left: '16px' } 
        : { top: '72px', right: '16px' };

    return (
        <div
            ref={cardRef}
            style={{ position: 'fixed', zIndex: 201, width: '264px', ...modalPosition }}
            className={`backdrop-blur-xl border rounded-2xl animate-in fade-in duration-200 overflow-hidden ${isEnterprise ? 'slide-in-from-bottom-2' : 'slide-in-from-top-4'} ${
                isDark
                    ? 'bg-[#191A23]/95 border-white/[0.12] text-zinc-100 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.8)]'
                    : 'bg-white/98 border-slate-200 text-slate-900 shadow-[0_20px_48px_-12px_rgba(15,23,42,0.18),0_4px_12px_-2px_rgba(15,23,42,0.06)]'
            }`}
        >
            {/* User Info Header */}
            <div className={`p-5 border-b ${isDark ? 'border-white/[0.08]' : 'border-slate-200/80'}`}>
                {isAuthenticated && user ? (
                    <div className="space-y-3">
                        <div className="flex items-center gap-3">
                            <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${
                                isDark
                                    ? 'bg-white/[0.06] border-white/[0.12] text-zinc-200'
                                    : 'bg-slate-100 border-slate-200 text-slate-700'
                            }`}>
                                <UserIcon size={18} />
                            </div>
                            <div className="flex flex-col min-w-0">
                                <span className={`text-sm font-semibold truncate ${isDark ? 'text-zinc-100' : 'text-slate-900'}`}>
                                    {user.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : user.name || 'Quantum User'}
                                </span>
                                <span className={`text-[11px] truncate ${isDark ? 'text-zinc-400' : 'text-slate-500'}`}>
                                    {user.email}
                                </span>
                            </div>
                        </div>
                        <div className={`flex items-center gap-2 px-2.5 py-1 rounded-lg border w-fit ${
                            isDark
                                ? 'bg-emerald-500/12 border-emerald-500/30'
                                : 'bg-emerald-50 border-emerald-200'
                        }`}>
                            <Zap size={12} className={isDark ? 'text-emerald-400' : 'text-emerald-600'} />
                            <span className={`text-[11px] font-bold uppercase tracking-wider ${isDark ? 'text-emerald-300' : 'text-emerald-800'}`}>{(user.plan || 'PRO')} PLAN</span>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="flex items-center gap-3">
                            <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${
                                isDark
                                    ? 'bg-white/[0.05] border-white/[0.1] text-zinc-400'
                                    : 'bg-slate-100 border-slate-200 text-slate-500'
                            }`}>
                                <UserIcon size={20} />
                            </div>
                            <div className="flex flex-col">
                                <span className={`text-sm font-semibold ${isDark ? 'text-zinc-100' : 'text-slate-900'}`}>Guest Explorer</span>
                                <span className={`text-[11px] ${isDark ? 'text-zinc-400' : 'text-slate-500'}`}>Limited workspace access</span>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* Token Usage Stats inside the profile modal */}
            <div className={`px-5 py-4 border-b ${isDark ? 'border-white/[0.08] bg-white/[0.02]' : 'border-slate-200/80 bg-slate-50/80'}`}>
                <TokenUsageStats />
            </div>

            <div className="p-2 space-y-1">
                {/* Enterprise Studio Button */}
                {isAuthenticated && (user?.role === 'enterprise' || user?.role === 'admin') && (
                    <button
                        onClick={() => {
                            router.push('/enterprise');
                            onClose();
                        }}
                        className={`w-full flex items-center justify-between px-4 py-2.5 mt-1 rounded-xl transition-all group cursor-pointer ${
                            isDark
                                ? 'bg-zinc-200 text-zinc-950 hover:bg-white'
                                : 'bg-[#0F172A] text-white hover:bg-[#1E293B] shadow-xs'
                        }`}
                    >
                        <div className="flex items-center gap-2.5">
                            <Activity size={15} className={isDark ? 'text-zinc-900' : 'text-sky-300'} />
                            <span className="text-xs font-semibold tracking-wider uppercase">Enterprise Studio</span>
                        </div>
                        <ArrowRight size={14} className="group-hover:translate-x-1 transition-transform opacity-70" />
                    </button>
                )}

                {/* Circuit IDE Navigation Button */}
                <button
                    onClick={() => {
                        router.push('/ide');
                        onClose();
                    }}
                    className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl text-sm font-medium transition-all group border mb-1 cursor-pointer ${
                        isDark
                            ? 'text-zinc-200 hover:text-white hover:bg-white/[0.06] border-white/[0.08]'
                            : 'text-slate-800 hover:text-[#1D4ED8] hover:bg-[#EBF2FC] border-slate-200'
                    }`}
                >
                    <div className="flex items-center gap-2.5">
                        <Layout size={15} className={isDark ? 'text-sky-400' : 'text-[#2E65BF]'} />
                        <span className="text-xs font-semibold">Circuit IDE</span>
                    </div>
                    <ArrowRight size={14} className={`group-hover:translate-x-1 transition-transform ${isDark ? 'text-zinc-500 group-hover:text-white' : 'text-slate-400 group-hover:text-[#1D4ED8]'}`} />
                </button>

                {/* Password Change Button */}
                {isAuthenticated && (
                    <button
                        onClick={() => setIsPasswordModalOpen(true)}
                        className={`w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                            isDark
                                ? 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                                : 'text-slate-700 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                    >
                        <Shield size={15} className={isDark ? 'text-zinc-400' : 'text-slate-500'} />
                        <span>Security Settings</span>
                    </button>
                )}

                <div className={`pt-1.5 mt-1 border-t ${isDark ? 'border-white/[0.08]' : 'border-slate-200/80'}`}>
                    {isAuthenticated ? (
                        <button
                            onClick={handleLogout}
                            className={`w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                                isDark
                                    ? 'text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10'
                                    : 'text-slate-600 hover:text-rose-700 hover:bg-rose-50'
                            }`}
                        >
                            <LogOut size={15} />
                            <span>Sign Out</span>
                        </button>
                    ) : (
                        <button
                            onClick={handleLogin}
                            className={`w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                                isDark
                                    ? 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-100'
                            }`}
                        >
                            <Unlock size={15} />
                            <span>Sign In</span>
                        </button>
                    )}
                </div>
            </div>
            
            {/* Sub-modals */}
            <UserPasswordModal 
                isOpen={isPasswordModalOpen} 
                onClose={() => setIsPasswordModalOpen(false)} 
            />
        </div>
    );
}
