/**
 * Elnagar Print Laser Studio — Python-engine generator session.
 *
 * Owns everything about the CURRENTLY CONFIGURED Boxes.py generator: which one
 * is selected, its parameter schema + current values, the assembled preview and
 * the generation lifecycle — including the sequence guards that keep a slow
 * response from repainting the viewport with a superseded or removed generator.
 *
 * Mounted ONCE in App — not inside the catalog sidebar — so the properties
 * sidebar can render the selected generator's settings even while the library
 * sidebar is collapsed. The catalog list (UnifiedCatalog) drives it through
 * selectPython / clearSession; the properties sidebar renders it through
 * GeneratorSettingsPanel.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  getEngineGeneratorParams,
  generateEngineSvg,
  getEngineSample,
} from '../../services/engine-client';
import type { EngineParam, EngineGeneratorDetail } from '../../services/engine-types';
import { parseSvgToParts } from '../../engine-2d/svg-parser-bridge';
import { countSvgParts } from '../../engine-2d/raw-svg';
import { studioKerfToBurn } from '../../engine-2d/joint-export-core';
import type { Part2D } from '../../engine-2d/types';
import { translations, type Language } from '../layout/i18n';

// ─── Types ───────────────────────────────────────────────────────────────────

/** Restore a saved Python-engine project (name + params + change nonce). */
export interface CatalogRestoreRequest {
  name: string;
  params: Record<string, string>;
  nonce: number;
}

export interface EngineGeneratorSessionArgs {
  lang: Language;
  /** Global material thickness (mm) — synced into engine `thickness` param */
  thickness: number;
  /** Global laser kerf (mm) — synced into engine `burn` param. STRICT 1:1 CAD
   *  MODE: pinned to 0 by App.tsx, so the synced burn is always "0". */
  kerf: number;
  /**
   * Python-engine output was generated. `rawSvg` is the exact, unmodified SVG
   * emitted by the engine; all visual and export pipelines use it directly.
   */
  onEngineParts: (
    parts: Part2D[],
    generatorName: string,
    params: Record<string, string>,
    rawSvg: string
  ) => void;
  /** Restore a saved Python-engine project */
  restoreRequest?: CatalogRestoreRequest | null;
}

export interface EngineGeneratorSession {
  /** Currently configured python generator name, if any */
  selectedPython: string | null;
  /** Parameter schema + description for the selected generator */
  detail: EngineGeneratorDetail | null;
  paramsLoading: boolean;
  paramValues: Record<string, string>;
  generating: boolean;
  error: string | null;
  showAdvanced: boolean;
  setShowAdvanced: React.Dispatch<React.SetStateAction<boolean>>;
  /** Parts produced by the last successful generation */
  partCount: number | null;
  /** Assembled preview image (engine sample route), if available */
  previewSrc: string | null;
  previewFailed: boolean;
  markPreviewFailed: () => void;
  primaryParams: EngineParam[];
  advancedParams: EngineParam[];
  selectPython: (name: string, overrideParams?: Record<string, string>) => Promise<void>;
  runGenerate: (name: string, values: Record<string, string>) => Promise<void>;
  updateParam: (name: string, value: string) => void;
  resetParams: () => void;
  /** Deselect the python generator and cancel any in-flight work. */
  clearSession: () => void;
  /** Invalidate any in-flight params/generation response (race guard). */
  cancelInFlight: () => void;
  /** Live (pre-commit) selection — readable within the same tick it started. */
  getSelectedPython: () => string | null;
}

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useEngineGeneratorSession({
  lang,
  thickness,
  kerf,
  onEngineParts,
  restoreRequest,
}: EngineGeneratorSessionArgs): EngineGeneratorSession {
  const t = translations[lang];

  // Assembled preview card state
  const [previewFailed, setPreviewFailed] = useState(false);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  // Python generator workspace
  const [selectedPython, setSelectedPython] = useState<string | null>(null);
  const [detail, setDetail] = useState<EngineGeneratorDetail | null>(null);
  const [paramsLoading, setParamsLoading] = useState(false);
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [partCount, setPartCount] = useState<number | null>(null);

  // Race protection + debounce
  /** Generation lifecycle guard — bumped to invalidate in-flight runs. */
  const seqRef = useRef(0);
  /** Selection lifecycle guard — bumped when a newer selectPython supersedes. */
  const selectSeqRef = useRef(0);
  /** Seq of the newest still-loading selectPython (owns the paramsLoading flag). */
  const loadingSeqRef = useRef(0);
  /** Synchronous mirror of selectedPython — readable within the same tick. */
  const selectedPythonRef = useRef<string | null>(null);
  const skipAutoRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  /**
   * The burn value this hook last WROTE into the param fields (as a string).
   * The kerf→burn sync effect only overwrites the field while it still holds
   * this value — an explicit user edit (any other content) is respected and
   * never clobbered by later kerf-slider moves.
   */
  const lastSyncedBurnRef = useRef<string | null>(null);

  // ── Assembled preview (Boxes.py sample image) ────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setPreviewFailed(false);
    setPreviewSrc(null);
    if (!selectedPython) return;
    const load = async () => {
      const src = await getEngineSample(selectedPython, false);
      if (!cancelled) setPreviewSrc(src || null);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectedPython]);

  // ── Generate parts via the Python engine → SVG → Part2D[] ────────────────
  const runGenerate = useCallback(async (name: string, values: Record<string, string>) => {
    const seq = ++seqRef.current;
    setGenerating(true);
    setError(null);

    const clean: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(values)) {
      if (value === '' || value === null || value === undefined) continue;
      const num = Number(value);
      clean[key] = Number.isFinite(num) ? num : value;
    }

    try {
      const result = await generateEngineSvg(name, clean);
      if (seq !== seqRef.current) return; // stale response — a newer run superseded it
      if (result.success && result.svg) {
        const parsed = parseSvgToParts(result.svg, thickness, name);
        const enginePartCount = countSvgParts(result.svg);
        if (!parsed.length && enginePartCount === 0) {
          setPartCount(null);
          setError(`${t.catalogGenError}: SVG contained no parseable geometry`);
        } else {
          const named = parsed.map((p, i) => ({
            ...p,
            name: `${name} ${i + 1}`,
            nameAr: `${name} ${i + 1}`,
          }));
          setPartCount(named.length || enginePartCount);
          // The raw SVG is the single source of truth for display + export.
          onEngineParts(named, name, values, result.svg);
        }
      } else {
        setPartCount(null);
        setError(result.error || 'Unknown generation error');
      }
    } catch (err) {
      if (seq === seqRef.current) {
        setPartCount(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seq === seqRef.current) setGenerating(false);
    }
  }, [thickness, onEngineParts, t.catalogGenError]);

  // ── Select a Python generator → load params → auto-generate ──────────────
  const selectPython = useCallback(async (name: string, overrideParams?: Record<string, string>) => {
    seqRef.current++; // cancel any in-flight generation
    const seq = ++selectSeqRef.current; // mark the newest selection request
    loadingSeqRef.current = seq; // this run now owns the paramsLoading flag
    selectedPythonRef.current = name; // readable immediately, pre-commit
    setSelectedPython(name);
    setDetail(null);
    setError(null);
    setPartCount(null);
    setShowAdvanced(false);
    setParamsLoading(true);
    try {
      const d = await getEngineGeneratorParams(name);
      // The selection may have moved on (another generator picked, or this one
      // removed from the catalog) while the params were loading — applying them
      // now would resurrect a dead selection and generate its parts. Note the
      // guard uses the SELECTION counter: this run's own child runGenerate
      // legitimately bumps the generation counter while the params are live.
      if (seq !== selectSeqRef.current) return;
      setDetail(d);
      // boxes.py `burn` is the beam RADIUS (material removed per toolpath
      // side). STRICT 1:1 CAD MODE: the studio pins kerf = 0, so burn is
      // always sync'd to 0 and this value is FORCED even when a restored
      // project carries an old non-zero burn (migration — the zero-kerf
      // guarantee must survive project loads).
      const syncedBurn = String(studioKerfToBurn(kerf));
      const defaults: Record<string, string> = {};
      for (const p of d.params) {
        if (p.name === 'burn') {
          // Studio-enforced — no user control exists for it any more.
          defaults[p.name] = syncedBurn;
        } else if (overrideParams && p.name in overrideParams) {
          defaults[p.name] = overrideParams[p.name];
        } else if (p.name === 'thickness') {
          defaults[p.name] = String(thickness);
        } else if (p.name === 'reference') {
          // Calibration bar off by default — the workshop sets a non-zero
          // value in Advanced Settings only when it actually wants one.
          defaults[p.name] = '0';
        } else if (p.default !== null && p.default !== undefined) {
          defaults[p.name] = p.default;
        } else if (p.type === 'number') {
          defaults[p.name] = p.isPrimary ? '100' : '';
        } else if (p.type === 'choice' && p.choices && p.choices.length > 0) {
          defaults[p.name] = p.choices[0];
        } else {
          defaults[p.name] = '';
        }
      }
      skipAutoRef.current = true; // the auto-regen effect must not double-fire
      setParamValues(defaults);
      lastSyncedBurnRef.current = defaults.burn ?? null;
      void runGenerate(name, defaults);
    } catch (err) {
      if (seq !== selectSeqRef.current) return;
      setDetail(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      // Release the loading flag unless a NEWER selection run is loading its
      // own params (it manages the flag). A cancelled/cleared run still
      // releases — otherwise the spinner would stick forever.
      if (loadingSeqRef.current === seq) {
        loadingSeqRef.current = 0;
        setParamsLoading(false);
      }
    }
  }, [thickness, kerf, runGenerate]);

  // ── Auto-regenerate (debounced) when parameters change ───────────────────
  useEffect(() => {
    if (!selectedPython || !detail) return;
    if (skipAutoRef.current) { skipAutoRef.current = false; return; }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void runGenerate(selectedPython, paramValues);
    }, 700);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramValues, selectedPython, detail]);

  // ── Keep engine thickness/burn in sync with global manufacturing settings ─
  // STRICT 1:1 CAD MODE: burn = kerf/2 = 0 (boxes.py burn is the beam radius).
  // The burn field is only overwritten while it still holds the value we last
  // synced — an explicit user edit in the Advanced panel is respected (though
  // the field is now hidden and the bridge/worker force 0 on every call).
  useEffect(() => {
    if (!detail) return;
    const syncedBurn = String(studioKerfToBurn(kerf));
    setParamValues((prev) => {
      let changed = false;
      const next = { ...prev };
      if (detail.params.some((p) => p.name === 'thickness') && prev.thickness !== String(thickness)) {
        next.thickness = String(thickness);
        changed = true;
      }
      if (
        detail.params.some((p) => p.name === 'burn') &&
        prev.burn !== syncedBurn &&
        lastSyncedBurnRef.current !== null &&
        prev.burn === lastSyncedBurnRef.current
      ) {
        next.burn = syncedBurn;
        lastSyncedBurnRef.current = syncedBurn;
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [thickness, kerf, detail]);

  // ── Restore a saved Python-engine project ────────────────────────────────
  useEffect(() => {
    if (!restoreRequest) return;
    void selectPython(restoreRequest.name, restoreRequest.params);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreRequest?.nonce]);

  const updateParam = useCallback((name: string, value: string) => {
    setParamValues((prev) => ({ ...prev, [name]: value }));
  }, []);

  const resetParams = useCallback(() => {
    if (!detail || !selectedPython) return;
    const defaults: Record<string, string> = {};
    for (const p of detail.params) {
      if (p.name === 'thickness') defaults[p.name] = String(thickness);
      else if (p.name === 'burn') defaults[p.name] = String(studioKerfToBurn(kerf));
      else if (p.name === 'reference') defaults[p.name] = '0';
      else if (p.default !== null && p.default !== undefined) defaults[p.name] = p.default;
      else if (p.type === 'number') defaults[p.name] = p.isPrimary ? '100' : '';
      else if (p.type === 'choice' && p.choices && p.choices.length > 0) defaults[p.name] = p.choices[0];
      else defaults[p.name] = '';
    }
    lastSyncedBurnRef.current = defaults.burn ?? null;
    setParamValues(defaults); // auto-regen effect picks this up
  }, [detail, selectedPython, thickness, kerf]);

  /** Deselect the python generator (a native generator takes over the viewport). */
  const clearSession = useCallback(() => {
    seqRef.current++; // cancel any in-flight generation for the old selection
    selectSeqRef.current++; // cancel an in-flight param load for the old selection
    selectedPythonRef.current = null;
    loadingSeqRef.current = 0;
    setSelectedPython(null);
    setDetail(null);
    setParamValues({});
    setError(null);
    setPartCount(null);
    setParamsLoading(false);
  }, []);

  /** Invalidate any in-flight params/generation (e.g. the generator was removed). */
  const cancelInFlight = useCallback(() => {
    seqRef.current++;
    selectSeqRef.current++;
  }, []);

  /** Live (pre-commit) selection — lets handlers see a same-tick selection. */
  const getSelectedPython = useCallback(() => selectedPythonRef.current, []);

  const markPreviewFailed = useCallback(() => setPreviewFailed(true), []);

  // STRICT 1:1 CAD MODE: `burn` (beam compensation) is excluded from BOTH
  // lists so it is never rendered — burn = 0 is enforced by the studio and
  // by the bridge/worker (electron/boxy-bridge.cjs, boxy-worker.py), so an
  // editable field would only mislead.
  const primaryParams = useMemo(
    () => detail?.params.filter((p) => p.isPrimary && p.name !== 'burn') ?? [],
    [detail]
  );
  const advancedParams = useMemo(
    () => detail?.params.filter((p) => !p.isPrimary && p.name !== 'burn') ?? [],
    [detail]
  );

  return {
    selectedPython,
    detail,
    paramsLoading,
    paramValues,
    generating,
    error,
    showAdvanced,
    setShowAdvanced,
    partCount,
    previewSrc,
    previewFailed,
    markPreviewFailed,
    primaryParams,
    advancedParams,
    selectPython,
    runGenerate,
    updateParam,
    resetParams,
    clearSession,
    cancelInFlight,
    getSelectedPython,
  };
}
