/**
 * Elnagar Print Laser Studio — Selected Generator Panel (properties sidebar).
 *
 * Renders the ACTIVE generator's settings in the properties sidebar:
 *  1. Header card — generator name, description, kind badge, loading/part-count
 *     status, and for python generators the Generate/Reset actions plus a
 *     collapsible assembled preview (~140px so it never blocks the sliders).
 *  2. Dimensions & settings card — the python engine's primary + advanced
 *     parameters. Native generators keep their own dimension/joint slider
 *     sections below; the two never render at the same time (no duplicates).
 *
 * All state lives in useEngineGeneratorSession (mounted in App), so this panel
 * keeps working even when the library sidebar is collapsed.
 */

import React, { useState, useMemo } from 'react';
import {
  Play,
  Loader2,
  AlertCircle,
  Settings2,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  ImageIcon,
} from 'lucide-react';
import type { EngineParam } from '../../services/engine-types';
import type { GeneratorType } from '../../generators';
import { buildNativeEntries } from '../../services/catalog';
import {
  arabicParam,
  translateChoice,
  KNOWN_BOOLEAN_PARAM_KEYS,
} from '../i18n/boxes-params-ar';
import { translations, type Language } from '../layout/i18n';
import type { EngineGeneratorSession } from '../hooks/useEngineGeneratorSession';

// ─── Props ───────────────────────────────────────────────────────────────────

interface GeneratorSettingsPanelProps {
  lang: Language;
  session: EngineGeneratorSession;
  /** Active native generator type (label/description lookup) */
  generatorType: GeneratorType;
  /** True while python-engine parts drive the viewport */
  engineActive: boolean;
  /** Parts currently in the viewport (native status line) */
  partsCount: number;
}

// ─── Component ───────────────────────────────────────────────────────────────

export function GeneratorSettingsPanel({
  lang,
  session,
  generatorType,
  partsCount,
}: GeneratorSettingsPanelProps) {
  const t = translations[lang];
  const [previewOpen, setPreviewOpen] = useState(true);
  const [paramsOpen, setParamsOpen] = useState(true);

  const isPython = session.selectedPython !== null;

  // Native generator metadata for the header card (cheap static lookup).
  const nativeEntry = useMemo(
    () => buildNativeEntries().find((e) => e.id === `native:${generatorType}`),
    [generatorType]
  );

  const name = isPython
    ? session.selectedPython
    : (nativeEntry?.label[lang] ?? generatorType);
  const description = isPython
    ? (session.detail?.description ?? '')
    : (nativeEntry?.description[lang] ?? '');
  const readyCount = isPython ? session.partCount : partsCount;

  return (
    <>
      {/* ── 1. SELECTED GENERATOR: header, actions, status, preview ────────── */}
      <div className="bg-[#161b24] rounded-xl border border-orange-500/30 overflow-hidden">
        {/* Name + description + actions */}
        <div className="px-3 py-2.5 flex items-start justify-between gap-2">
          <div className="min-w-0 flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="text-xs font-black text-orange-300 truncate">{name}</h3>
              <span
                className={`text-[8px] font-bold px-1 py-px rounded shrink-0 ${
                  isPython
                    ? 'bg-sky-500/10 text-sky-400 border border-sky-500/20'
                    : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                }`}
              >
                {isPython ? t.catalogEngineBadge : t.catalogNativeBadge}
              </span>
            </div>
            {description && (
              <p className="text-[9px] text-slate-500 leading-tight line-clamp-2">{description}</p>
            )}
          </div>
          {isPython && (
            <div className="flex items-center gap-1 shrink-0 pt-0.5">
              <button
                onClick={session.resetParams}
                title={t.catalogResetParams}
                className="p-1 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-400 transition cursor-pointer"
              >
                <RotateCcw size={11} />
              </button>
              <button
                onClick={() => void session.runGenerate(session.selectedPython!, session.paramValues)}
                disabled={session.generating || session.paramsLoading}
                className="flex items-center gap-1 px-2 py-1 rounded bg-orange-600 hover:bg-orange-500 disabled:bg-orange-600/50 text-white text-[10px] font-bold transition cursor-pointer disabled:cursor-wait"
              >
                {session.generating ? <Loader2 size={10} className="animate-spin" /> : <Play size={10} />}
                <span>{session.generating ? t.catalogGenerating : t.catalogGenerate}</span>
              </button>
            </div>
          )}
        </div>

        {/* Loading / generation status */}
        <div className="px-3 pb-2 flex flex-col gap-1.5">
          {session.paramsLoading && (
            <div className="flex items-center gap-2 text-[10px] text-slate-400">
              <Loader2 size={12} className="animate-spin text-orange-400" />
              {t.catalogLoading}
            </div>
          )}
          {!session.paramsLoading && session.generating && (
            <div className="flex items-center gap-2 text-[10px] text-orange-300">
              <Loader2 size={12} className="animate-spin" />
              {t.catalogGenerating}
            </div>
          )}
          {!session.paramsLoading && !session.generating && readyCount !== null && (
            <div className="text-[10px] text-emerald-400 font-bold">
              ✓ {readyCount} {t.catalogPartsReady}
            </div>
          )}
          {session.error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-2">
              <div className="flex items-center gap-1.5 text-red-400 text-[10px] font-bold mb-0.5">
                <AlertCircle size={11} />
                {t.catalogGenError}
              </div>
              <p className="text-[9px] text-red-300/70 font-mono break-all line-clamp-4">{session.error}</p>
            </div>
          )}
        </div>

        {/* Collapsible assembled preview — python generators only */}
        {isPython && session.previewSrc && !session.previewFailed && (
          <div className="border-t border-[#1e2633]">
            <button
              onClick={() => setPreviewOpen((open) => !open)}
              className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[#1a212d] transition cursor-pointer"
            >
              <span className="text-[10px] font-bold text-slate-200 flex items-center gap-1.5">
                <ImageIcon size={11} className="text-orange-400" />
                {lang === 'ar' ? 'معاينة الشكل المُجمّع' : 'Assembled Preview'}
              </span>
              {previewOpen
                ? <ChevronUp size={11} className="text-slate-500" />
                : <ChevronDown size={11} className="text-slate-500" />}
            </button>
            {previewOpen && (
              <img
                src={session.previewSrc}
                alt={lang === 'ar' ? 'معاينة الشكل المُجمّع' : 'Assembled preview'}
                onError={session.markPreviewFailed}
                className="w-full h-[140px] object-contain bg-[#0b0f15]"
              />
            )}
          </div>
        )}
      </div>

      {/* ── 2. GENERATOR DIMENSIONS & SETTINGS (python dynamic parameters) ───
          Native generators render their own dimension/joint slider sections
          below; engineActive keeps the two from ever appearing together. */}
      {isPython && session.detail && (
        <div className="bg-[#161b24] rounded-xl border border-[#232c3b] overflow-hidden">
          <button
            onClick={() => setParamsOpen((open) => !open)}
            className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-[#1a212d] transition cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Settings2 size={13} className="text-orange-400" />
              {t.dimensionsGroup}
            </span>
            {paramsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          {paramsOpen && (
            <div className="p-3 pt-0 flex flex-col gap-2.5">
              {/* Primary parameters */}
              {session.primaryParams.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h4 className="text-[10px] font-bold text-orange-400">{t.catalogPrimaryDims}</h4>
                  {session.primaryParams.map((param) => (
                    <ParamControl
                      key={param.name}
                      param={param}
                      value={session.paramValues[param.name] ?? ''}
                      onChange={(v) => session.updateParam(param.name, v)}
                      lang={lang}
                    />
                  ))}
                </div>
              )}

              {/* Advanced parameters */}
              {session.advancedParams.length > 0 && (
                <div className="border-t border-[#1e2633] pt-1.5">
                  <button
                    onClick={() => session.setShowAdvanced(!session.showAdvanced)}
                    className="w-full flex items-center justify-between text-[10px] font-bold text-slate-400 hover:text-slate-200 transition cursor-pointer"
                  >
                    <span className="flex items-center gap-1">
                      <Settings2 size={11} />
                      {t.catalogAdvanced}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="text-slate-600">{session.advancedParams.length}</span>
                      {session.showAdvanced ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    </span>
                  </button>
                  {session.showAdvanced && (
                    <div className="mt-2 flex flex-col gap-2">
                      {session.advancedParams.map((param) => (
                        <ParamControl
                          key={param.name}
                          param={param}
                          value={session.paramValues[param.name] ?? ''}
                          onChange={(v) => session.updateParam(param.name, v)}
                          lang={lang}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              <p className="text-[9px] text-slate-600 leading-tight">{t.catalogAutoHint}</p>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ─── ParamControl Sub-Component ──────────────────────────────────────────────

interface ParamControlProps {
  param: EngineParam;
  value: string;
  onChange: (value: string) => void;
  lang: Language;
}

/**
 * One engine parameter control, fully localized.
 *
 * Arabic mode: label + help come from the workshop dictionary
 * (ui/i18n/boxes-params-ar.ts) with a token-based fallback formatter, so even
 * generator-specific keys read naturally. The raw boxes.py key survives only
 * as a subtle hover tooltip on the label.
 *
 * English mode: the raw key + the engine's own argparse help text.
 */
function ParamControl({ param, value, onChange, lang }: ParamControlProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  // ── Localized label / help (raw key stays as a subtle tooltip) ─────────
  const loc = isAr ? arabicParam(param.name) : null;
  const label = loc?.label ?? param.name;
  const helpText = loc?.help ?? (param.help || null);
  const labelTitle = isAr ? param.name : (param.help || param.name);

  // ── Boolean → toggle switch (مفعّل / غير مفعّل) ────────────────────────
  // Known store_true keys are treated as booleans even if a cached schema
  // still mis-frames them as numbers.
  const isBoolean =
    param.type === 'boolean' || KNOWN_BOOLEAN_PARAM_KEYS.has(param.name);
  if (isBoolean) {
    const checked = value === 'True' || value === 'true' || value === '1';
    return (
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <label
            className="text-slate-400 font-medium text-[10px] block truncate"
            title={labelTitle}
          >
            {label}
          </label>
          {helpText && (
            <p className="text-[8px] text-slate-600 mt-0.5 leading-tight line-clamp-1" title={param.help}>
              {helpText}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`text-[9px] font-bold ${checked ? 'text-emerald-400' : 'text-slate-500'}`}
          >
            {checked ? t.paramOn : t.paramOff}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(checked ? 'False' : 'True')}
            className={`relative w-9 h-5 rounded-full transition-colors cursor-pointer shrink-0 border ${
              checked
                ? 'bg-emerald-500/80 border-emerald-400/40'
                : 'bg-[#232c3b] border-[#2b3547]'
            }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${
                checked ? 'start-[18px]' : 'start-0.5'
              }`}
            />
          </button>
        </div>
      </div>
    );
  }

  // ── Choice → dropdown (values translated for display only) ──────────────
  if (param.type === 'choice' && param.choices) {
    return (
      <div>
        <label className="text-slate-400 font-medium text-[10px] block mb-0.5" title={labelTitle}>
          {label}
        </label>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full px-2 py-1 bg-[#0d1117] border border-[#21262d] rounded-lg text-[10px] text-slate-200 focus:outline-none focus:border-orange-500 cursor-pointer"
        >
          {param.choices.map((c) => {
            const display = isAr ? (translateChoice(param.name, c) ?? c) : c;
            return (
              <option key={c} value={c}>
                {display}
              </option>
            );
          })}
        </select>
        {helpText && <p className="text-[8px] text-slate-600 mt-0.5 leading-tight line-clamp-1" title={param.help}>{helpText}</p>}
      </div>
    );
  }

  const isNumeric = param.type === 'number';
  const numValue = isNumeric ? parseFloat(value) || 0 : 0;

  // Smart range detection for the slider
  let min = 0;
  let max = 500;
  let step = 1;
  const n = param.name;
  if (n === 'burn' || n === 'play' || n === 'clearance') {
    min = 0; max = 1; step = 0.01;
  } else if (n === 'thickness') {
    min = 0.5; max = 15; step = 0.1;
  } else if (n.includes('spacing') || n.includes('surroundingspaces')) {
    min = 0; max = 10; step = 0.5;
  } else if (n === 'tabs') {
    min = 0; max = 20; step = 0.1;
  } else if (n === 'reference') {
    min = 0; max = 200; step = 1;
  } else if (n === 'x' || n === 'y' || n === 'sx' || n === 'sy') {
    min = 10; max = 600; step = 1;
  } else if (n === 'h') {
    min = 5; max = 400; step = 1;
  } else if (n.includes('radius') || n === 'r') {
    min = 0; max = 100; step = 0.5;
  } else if (n.includes('angle')) {
    min = 0; max = 90; step = 1;
  } else if (n.includes('width') || n.includes('height') || n.includes('depth') || n.includes('length')) {
    min = 1; max = 400; step = 1;
  }

  return (
    <div>
      <div className="flex justify-between text-xs mb-0.5">
        <label className="text-slate-400 font-medium text-[10px] truncate" title={labelTitle}>
          {label}
        </label>
        {isNumeric && (
          <span className="font-mono font-bold text-[9px] text-orange-400">{value || '—'}</span>
        )}
      </div>

      {isNumeric ? (
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={numValue}
            onChange={(e) => onChange(e.target.value)}
            className="flex-1 h-1.5 bg-[#232c3b] rounded-lg appearance-none cursor-pointer accent-orange-500"
          />
          <input
            type="number"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="w-14 px-1 py-0.5 bg-[#0d1117] border border-[#21262d] rounded text-[9px] text-slate-200 text-center font-mono focus:outline-none focus:border-orange-500"
            step={step}
            min={min}
            max={max}
          />
        </div>
      ) : (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full px-2 py-1 bg-[#0d1117] border border-[#21262d] rounded-lg text-[10px] text-slate-200 focus:outline-none focus:border-orange-500"
          placeholder={param.default ?? ''}
        />
      )}

      {helpText && (
        <p className="text-[8px] text-slate-600 mt-0.5 leading-tight line-clamp-1" title={param.help}>
          {helpText}
        </p>
      )}
    </div>
  );
}
