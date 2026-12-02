/**
 * NumberField — a dark-theme `<input type="number">` used beside every native
 * slider. It commits on Enter or blur (Escape reverts), clamps to [min, max]
 * and snaps to the slider's step, so typed values can never leave the
 * generator's supported envelope.
 */

import React, { useEffect, useState } from 'react';

export interface NumberFieldProps {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  /** Optional unit suffix rendered after the field. */
  unit?: string;
  disabled?: boolean;
  /** Extra classes for the wrapper. */
  className?: string;
  /** Extra classes for the input itself (colour variants). */
  inputClassName?: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function NumberField({
  value,
  min,
  max,
  step,
  onChange,
  unit,
  disabled,
  className = '',
  inputClassName = '',
}: NumberFieldProps) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const fmt = (v: number) => v.toFixed(decimals);
  const [text, setText] = useState(() => fmt(value));

  useEffect(() => setText(fmt(value)), [value, decimals]);

  const commit = () => {
    const raw = Number(text.replace(',', '.'));
    if (!Number.isFinite(raw)) {
      setText(fmt(value));
      return;
    }
    const snapped = min + Math.round((clamp(raw, min, max) - min) / step) * step;
    const next = clamp(Number(snapped.toFixed(6)), min, max);
    setText(fmt(next));
    if (Math.abs(next - value) > 1e-9) onChange(next);
  };

  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <input
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
          if (e.key === 'Escape') setText(fmt(value));
        }}
        className={`w-16 px-1.5 py-0.5 rounded-md bg-[#0d1117] border border-[#2b3547] text-[10.5px] font-mono text-orange-300 text-center outline-none focus:border-orange-500/60 disabled:opacity-60 ${inputClassName}`}
      />
      {unit && <span className="text-[9.5px] text-slate-500 font-mono">{unit}</span>}
    </span>
  );
}
