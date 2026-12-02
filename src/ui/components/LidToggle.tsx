/**
 * Elnagar Print Laser Studio - Viewport Lid / No Lid toggle
 *
 * A high-contrast floating control shared by every lid-capable native
 * generator. It is intentionally rendered as an overlay (not inside the
 * Three.js canvas or the 2D canvas) so it stays visible, clickable and
 * accessible in both the 3D and 2D viewports.
 */

import React from 'react';
import { Package, PackageOpen } from 'lucide-react';

export interface LidToggleProps {
  hasLid: boolean;
  onChange: (next: boolean) => void;
  lang: 'ar' | 'en';
  /** Optional extra classes for positioning. */
  className?: string;
}

export const LidToggle: React.FC<LidToggleProps> = ({
  hasLid,
  onChange,
  lang,
  className = '',
}) => {
  const isAr = lang === 'ar';
  const label = isAr
    ? hasLid
      ? '📦 بغطاء'
      : '📭 بدون غطاء'
    : hasLid
      ? '📦 With Lid'
      : '📭 No Lid';

  const hint = isAr
    ? hasLid
      ? 'إخفاء الغطاء العلوي وإزالة فتحات الغطاء من الجدران'
      : 'إعادة الغطاء العلوي وفتحاته إلى الجدران'
    : hasLid
      ? 'Hide the top lid and remove its slots from the walls'
      : 'Restore the top lid and its wall slots';

  return (
    <button
      type="button"
      onClick={() => onChange(!hasLid)}
      aria-pressed={hasLid}
      aria-label={hint}
      title={hint}
      className={`group flex items-center gap-2.5 px-4 py-2.5 rounded-xl border-2 shadow-2xl backdrop-blur-md text-sm font-black leading-none transition-all duration-150 active:scale-95 cursor-pointer select-none ${
        hasLid
          ? 'bg-orange-500/95 border-orange-200 text-white hover:bg-orange-400 shadow-orange-500/40'
          : 'bg-slate-800/95 border-emerald-400 text-emerald-300 hover:bg-slate-700 shadow-emerald-500/25'
      } ${className}`}
    >
      {hasLid ? <Package size={18} strokeWidth={2.5} /> : <PackageOpen size={18} strokeWidth={2.5} />}
      <span>{label}</span>
      <span className="ms-1 flex items-center gap-1 text-[10px] font-mono font-bold opacity-90">
        <span
          className={`w-2.5 h-2.5 rounded-full border ${
            hasLid ? 'bg-white border-white' : 'bg-emerald-400 border-emerald-300'
          }`}
        />
        {isAr ? (hasLid ? 'مفعّل' : 'مفتوح') : hasLid ? 'ON' : 'OFF'}
      </span>
    </button>
  );
};
