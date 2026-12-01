import React, { useState, useMemo, useEffect } from 'react';
import algorithmsData from '../data/quantum_algorithms_manifest.json';
import { useTheme } from '@/context/ThemeContext';

interface AlgorithmCatalogModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectAlgorithm: (prompt: string) => void;
}

export default function AlgorithmCatalogModal({
  isOpen,
  onClose,
  onSelectAlgorithm
}: AlgorithmCatalogModalProps) {
  const { isDark } = useTheme();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  // Handle ESC key press to close modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const categories = useMemo(() => {
    const cats = ['All'];
    algorithmsData.forEach(item => {
      if (!cats.includes(item.category)) {
        cats.push(item.category);
      }
    });
    return cats;
  }, []);

  const filteredAlgorithms = useMemo(() => {
    return algorithmsData.filter(item => {
      const matchesCategory = selectedCategory === 'All' || item.category === selectedCategory;
      const matchesSearch =
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [searchQuery, selectedCategory]);

  if (!isOpen) return null;

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm p-4 sm:p-6 animate-in fade-in duration-200 ${isDark ? "bg-black/70" : "bg-slate-900/35"}`}>
      <div
        style={{ height: "85vh", maxHeight: "800px", display: "flex", flexDirection: "column", overflow: "hidden" }}
        className={`border rounded-2xl w-full max-w-5xl my-auto ${
          isDark
            ? "bg-[#13141A] border-white/[0.12] text-zinc-100 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)]"
            : "bg-white border-slate-200 text-slate-900 shadow-[0_24px_56px_-12px_rgba(15,23,42,0.20),0_8px_20px_-6px_rgba(15,23,42,0.08)]"
        }`}
      >
        {/* Header - Fixed Top */}
        <div className={`px-6 py-4 border-b flex items-center justify-between shrink-0 ${isDark ? "border-white/[0.08] bg-[#13141A]" : "border-slate-200 bg-white"}`}>
          <div>
            <h2 className={`text-base font-bold tracking-tight ${isDark ? "text-zinc-100" : "text-slate-900"}`}>
              Quantum Algorithm Catalog
            </h2>
            <p className={`text-[11px] mt-0.5 ${isDark ? "text-zinc-400" : "text-slate-500"}`}>
              Explore 100+ quantum algorithms across Chemistry, Optimization, Cryptography, and Machine Learning
            </p>
          </div>
          <button
            onClick={onClose}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
              isDark ? "text-zinc-400 hover:text-white hover:bg-white/[0.08]" : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            Close [Esc]
          </button>
        </div>

        {/* Controls: Search & Category Filter - Fixed Under Header */}
        <div className={`px-6 py-3.5 border-b space-y-3 shrink-0 ${isDark ? "border-white/[0.08] bg-[#0E0F13]" : "border-slate-200 bg-[#F8FAFC]"}`}>
          <input
            type="text"
            placeholder="Search algorithms by name, domain, or computational complexity (e.g. VQE, HHL, QAOA)..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className={`w-full px-4 py-2 border rounded-xl text-xs font-medium focus:outline-none transition-all ${
              isDark
                ? "bg-[#090A0D] border-white/[0.12] text-zinc-100 placeholder-zinc-500 focus:border-white/[0.3]"
                : "bg-white border-slate-300 text-slate-900 placeholder-slate-400 focus:border-[#2E65BF] focus:ring-2 focus:ring-[#2E65BF]/20 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
            }`}
          />

          <div className="flex flex-wrap gap-1.5 overflow-x-auto pb-0.5">
            {categories.map(cat => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-medium transition-all cursor-pointer ${
                  selectedCategory === cat
                    ? isDark
                      ? 'bg-zinc-200 text-zinc-950 font-semibold'
                      : 'bg-[#0F172A] text-white font-semibold shadow-xs'
                    : isDark
                    ? 'bg-white/[0.04] border border-white/[0.1] text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Algorithm Cards Grid - Scrollable Body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }} className={`p-6 ${isDark ? "bg-[#090A0D]/60" : "bg-[#F4F6F9]/60"}`}>
          {filteredAlgorithms.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredAlgorithms.map(item => (
                <div
                  key={item.id}
                  className={`border rounded-xl p-4 flex flex-col justify-between transition-all group ${
                    isDark
                      ? "bg-[#13141A] border-white/[0.1] hover:border-white/[0.25]"
                      : "bg-white border-slate-200 hover:border-slate-300 hover:shadow-[0_4px_14px_-4px_rgba(15,23,42,0.10)] shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className={`text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-full border ${
                        isDark ? "text-sky-300 bg-sky-500/12 border-sky-500/30" : "text-[#1E40AF] bg-[#EFF6FF] border-blue-200"
                      }`}>
                        {item.category}
                      </span>
                      <span className={`text-[10px] font-mono ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
                        {item.complexity}
                      </span>
                    </div>

                    <h3 className={`font-bold text-xs leading-snug transition-colors ${
                      isDark ? "text-zinc-100 group-hover:text-white" : "text-slate-900 group-hover:text-[#1D4ED8]"
                    }`}>
                      {item.name}
                    </h3>

                    <p className={`text-[11px] leading-relaxed line-clamp-3 ${isDark ? "text-zinc-400" : "text-slate-600"}`}>
                      {item.description}
                    </p>
                  </div>

                  <div className={`mt-4 pt-3 border-t space-y-2 ${isDark ? "border-white/[0.08]" : "border-slate-100"}`}>
                    <div className="flex items-center justify-between text-[10px]">
                      <span className={`font-medium ${isDark ? "text-zinc-400" : "text-slate-500"}`}>Scale: {item.qubits}</span>
                      <div className="flex gap-1">
                        {item.sdks.map(sdk => (
                          <span key={sdk} className={`px-1.5 py-0.5 rounded font-mono text-[9px] ${
                            isDark ? "bg-white/[0.06] text-zinc-300" : "bg-slate-100 text-slate-600 border border-slate-200/80"
                          }`}>
                            {sdk}
                          </span>
                        ))}
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        onSelectAlgorithm(item.prompt);
                        onClose();
                      }}
                      className={`w-full py-2 text-[11px] font-semibold rounded-lg transition-all cursor-pointer text-center shadow-xs ${
                        isDark
                          ? "bg-zinc-200 hover:bg-white text-zinc-950"
                          : "bg-[#0F172A] hover:bg-[#1E293B] text-white"
                      }`}
                    >
                      Load Algorithm Blueprint
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={`text-center py-16 text-xs italic ${isDark ? "text-zinc-500" : "text-slate-500"}`}>
              No matching algorithms found for &ldquo;{searchQuery}&rdquo;. Try searching another domain or keyword.
            </div>
          )}
        </div>

        {/* Footer - Fixed Bottom */}
        <div className={`px-6 py-3 border-t flex items-center justify-between text-[11px] shrink-0 ${
          isDark ? "border-white/[0.08] bg-[#13141A] text-zinc-400" : "border-slate-200 bg-white text-slate-500"
        }`}>
          <span>Showing {filteredAlgorithms.length} of {algorithmsData.length} algorithms</span>
          <span className="font-mono text-[10px]">Quantum Guru Algorithm Library v3.0</span>
        </div>
      </div>
    </div>
  );
}
