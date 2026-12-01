"use client";

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Lock, Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

interface UserPasswordModalProps {
    isOpen: boolean;
    onClose: () => void;
}

export default function UserPasswordModal({ isOpen, onClose }: UserPasswordModalProps) {
    const { user } = useAuth();
    const { isDark } = useTheme();
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");
    const [success, setSuccess] = useState(false);
    const [loading, setLoading] = useState(false);
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
        return () => setMounted(false);
    }, []);

    if (!isOpen || !mounted) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError("");
        setSuccess(false);

        if (!user?.email) {
            setError("Session expired. Please sign in again.");
            return;
        }

        if (newPassword !== confirmPassword) {
            setError("New passwords do not match");
            return;
        }

        if (newPassword.length < 8) {
            setError("Password must be at least 8 characters");
            return;
        }

        setLoading(true);
        try {
            const res = await fetch('/api/auth/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    email: user.email,
                    currentPassword, 
                    newPassword 
                })
            });
            const data = await res.json();

            if (res.ok) {
                setSuccess(true);
                setTimeout(() => {
                    onClose();
                    setCurrentPassword("");
                    setNewPassword("");
                    setConfirmPassword("");
                    setSuccess(false);
                }, 2000);
            } else {
                setError(data.error || "Failed to update password");
            }
        } catch (e) {
            setError("A network error occurred. Please try again.");
        } finally {
            setLoading(false);
        }
    };

    const fieldClass = isDark
        ? "w-full p-3.5 bg-[#090A0D] border border-white/[0.12] focus:border-white/[0.3] rounded-xl outline-none text-sm text-zinc-100 placeholder:text-zinc-500 transition-all font-mono"
        : "w-full p-3.5 bg-[#F8FAFC] focus:bg-white border border-slate-300 hover:border-slate-400 focus:border-[#2E65BF] focus:ring-2 focus:ring-[#2E65BF]/20 rounded-xl outline-none text-sm text-slate-900 placeholder:text-slate-400 transition-all font-mono";

    return createPortal(
        <div className={`fixed inset-0 z-[300] flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200 ${isDark ? "bg-black/70" : "bg-slate-900/35"}`}>
            <div className={`w-full max-w-sm rounded-2xl border p-7 relative animate-in zoom-in-95 duration-200 ${
                isDark
                    ? "bg-[#191A23] border-white/[0.12] text-zinc-100 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)]"
                    : "bg-white border-slate-200 text-slate-900 shadow-[0_24px_56px_-12px_rgba(15,23,42,0.22),0_8px_20px_-6px_rgba(15,23,42,0.08)]"
            }`}>
                <button
                    onClick={onClose}
                    className={`absolute top-5 right-5 p-1 rounded-lg transition-colors cursor-pointer ${
                        isDark ? "text-zinc-400 hover:text-white hover:bg-white/[0.08]" : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    }`}
                >
                    <X size={18} />
                </button>

                <div className="flex items-center gap-3 mb-6">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                        isDark ? "bg-[#2E65BF]/20 text-sky-400 border border-[#2E65BF]/30" : "bg-[#EFF6FF] text-[#2E65BF] border border-blue-200"
                    }`}>
                        <Lock size={19} />
                    </div>
                    <div>
                        <h3 className={`text-lg font-bold leading-none ${isDark ? "text-zinc-100" : "text-slate-900"}`}>Security Settings</h3>
                        <p className={`text-[11px] mt-1.5 font-medium uppercase tracking-tight ${isDark ? "text-zinc-400" : "text-slate-500"}`}>Update your credentials</p>
                    </div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                    {error && (
                        <div className={`text-[12px] font-medium p-3 rounded-xl border flex items-center gap-2 animate-in slide-in-from-top-1 ${
                            isDark ? "text-rose-300 bg-rose-500/12 border-rose-500/30" : "text-rose-800 bg-rose-50 border-rose-200"
                        }`}>
                             <AlertCircle size={14} />
                             {error}
                        </div>
                    )}
                    {success && (
                        <div className={`text-[12px] font-medium p-3 rounded-xl border flex items-center gap-2 animate-in slide-in-from-top-1 ${
                            isDark ? "text-emerald-300 bg-emerald-500/12 border-emerald-500/30" : "text-emerald-800 bg-emerald-50 border-emerald-200"
                        }`}>
                             <CheckCircle size={14} />
                             Security successfully updated!
                        </div>
                    )}

                    <div className="space-y-1.5">
                        <label className={`text-[11px] font-semibold tracking-wide ml-1 ${isDark ? "text-zinc-300" : "text-slate-600"}`}>Current password</label>
                        <input
                            type="password"
                            required
                            className={fieldClass}
                            placeholder="••••••••"
                            value={currentPassword}
                            onChange={e => setCurrentPassword(e.target.value)}
                        />
                    </div>

                    <div className="space-y-1.5">
                        <label className={`text-[11px] font-semibold tracking-wide ml-1 ${isDark ? "text-zinc-300" : "text-slate-600"}`}>New password</label>
                        <input
                            type="password"
                            required
                            className={fieldClass}
                            placeholder="••••••••"
                            value={newPassword}
                            onChange={e => setNewPassword(e.target.value)}
                        />
                    </div>

                    <div className="space-y-1.5">
                        <label className={`text-[11px] font-semibold tracking-wide ml-1 ${isDark ? "text-zinc-300" : "text-slate-600"}`}>Confirm new password</label>
                        <input
                            type="password"
                            required
                            className={fieldClass}
                            placeholder="••••••••"
                            value={confirmPassword}
                            onChange={e => setConfirmPassword(e.target.value)}
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={loading || success}
                        className={`w-full mt-2 py-3.5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 transition-all active:scale-[0.98] cursor-pointer ${
                            isDark
                                ? "bg-zinc-200 hover:bg-white text-zinc-950"
                                : "bg-[#0F172A] hover:bg-[#1E293B] text-white shadow-xs"
                        }`}
                    >
                        {loading ? <Loader2 className="animate-spin w-5 h-5" /> : "Update Credentials"}
                    </button>
                    
                    <p className={`text-center text-[10px] font-medium ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        Ensure your password is at least 8 characters long for high security.
                    </p>
                </form>
            </div>
        </div>,
        document.body
    );
}
