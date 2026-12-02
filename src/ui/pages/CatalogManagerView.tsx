/**
 * Elnagar Print Laser Studio — Catalog Manager (الكتالوج)
 *
 * Standalone top-level page for visual management of ALL generators (native
 * TypeScript + Python engine). One dark-theme responsive card grid with:
 *  - real assembled sample images for Python generators (lazy-loaded from
 *    /api/engine/sample/:name, clean placeholder when missing),
 *  - crisp hand-drawn SVG schematics for every native generator,
 *  - enable/disable switches that drive the working sidebar LIVE,
 *  - inline workshop renames, favourites, soft-delete + restore,
 *  - drag-and-drop reordering persisted as `elnagar_catalog_order`,
 *  - search + filter pills + bulk actions.
 *
 * All persistence lives in services/catalog-prefs.ts; this page and the
 * working sidebar (UnifiedCatalog) subscribe to the same change event, so any
 * toggle/rename/drag here is reflected in the sidebar immediately.
 *
 * Performance: memoized cards (primitive props only), lazy <img loading>,
 * visibility-gated Electron sample resolution — 198 cards stay smooth.
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  Package,
  Loader2,
  AlertCircle,
  Star,
  Pencil,
  Check,
  X,
  Trash2,
  RotateCcw,
  GripVertical,
  Power,
} from 'lucide-react';
import {
  listEngineGenerators,
  isEngineAvailable,
  getEngineSample,
  isElectronRuntime,
} from '../../services/engine-client';
import type { EngineCategory } from '../../services/engine-types';
import {
  CATEGORY_LABELS,
  buildNativeEntries,
  buildPythonEntries,
  filterEntries,
  type CatalogEntry,
} from '../../services/catalog';
import type { GeneratorType } from '../../generators';
import type { Language } from '../layout/i18n';
import type { EngineGeneratorSession } from '../hooks/useEngineGeneratorSession';
import { useCatalogPrefs } from '../hooks/useCatalogPrefs';
import { NativeThumb } from '../components/NativeThumb';
import {
  saveCatalogName,
  toggleCatalogFavorite,
  hideCatalogEntry,
  restoreCatalogEntry,
  restoreAllCatalogEntries,
  setCatalogEntryEnabled,
  enableAllCatalogEntries,
  disableNonFavoriteCatalogEntries,
  saveCatalogOrder,
  resetCatalogOrder,
  ensureCatalogOrderInitialized,
  sortItemsByOrder,
} from '../../services/catalog-prefs';
import { translations } from '../layout/i18n';

// ─── Props ───────────────────────────────────────────────────────────────────

export interface CatalogManagerViewProps {
  lang: Language;
  /** Engine-generator session (python selection/generation) — owned by App */
  session: EngineGeneratorSession;
  /** Currently active catalog entry id (`native:<type>` | `python:<Name>`) */
  activeId: string | null;
  /** A native generator was selected (drives the whole studio) */
  onSelectNative: (type: GeneratorType) => void;
  /** After a Quick Open selection, App switches straight to the 3D view */
  onQuickOpen: () => void;
}

// ─── Filters ─────────────────────────────────────────────────────────────────

type CatalogFilter =
  | 'all'
  | 'enabled'
  | 'disabled'
  | 'favorites'
  | 'native'
  | 'python'
  | 'deleted';

// ─── Python sample image (real assembled preview, lazy) ──────────────────────

/** Direct thumbnail URL for the http(s) transport; null in Electron (IPC). */
function sampleUrlSync(name: string): string | null {
  if (isElectronRuntime()) return null;
  const protocol = typeof window !== 'undefined' ? window.location.protocol : '';
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  // CollageFrame is a native TS generator; an engine-sample URL would not exist.
  if (name === 'collage-frame' || name.toLowerCase().includes('collage')) return null;
  return `/api/engine/sample/${encodeURIComponent(name)}`;
}

const PythonSampleImage = React.memo(function PythonSampleImage({
  name,
  emptyLabel,
}: {
  name: string;
  emptyLabel: string;
}) {
  // Browser: a plain lazy <img> URL — the browser fetches only when visible.
  // Electron: resolve the data URL once the card scrolls into view, so opening
  // the page never fires ~190 IPC getSample calls at once.
  const directUrl = useMemo(() => sampleUrlSync(name), [name]);
  const [resolved, setResolved] = useState<string | null>(directUrl);
  const [failed, setFailed] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(!isElectronRuntime());

  useEffect(() => {
    if (!isElectronRuntime()) return;
    const el = hostRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: '320px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || directUrl) return;
    let cancelled = false;
    getEngineSample(name, true)
      .then((url) => {
        if (!cancelled) setResolved(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [inView, directUrl, name]);

  // Missing sample (404 in browser / null from IPC): clean placeholder card.
  if (failed || (inView && !resolved)) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-slate-600">
        <Package size={22} strokeWidth={1.5} />
        <span className="text-[9px] font-bold">{emptyLabel}</span>
      </div>
    );
  }

  if (!resolved) {
    return (
      <div className="w-full h-full flex items-center justify-center text-slate-700">
        <Loader2 size={16} className="animate-spin" />
      </div>
    );
  }

  return (
    <div ref={hostRef} className="w-full h-full flex items-center justify-center p-1.5">
      <img
        src={resolved}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="max-w-full max-h-full object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.5)]"
      />
    </div>
  );
});

// ─── Enable/disable switch (مفعّل / مغلق) ────────────────────────────────────

function EnableSwitch({
  enabled,
  onToggle,
  labelOn,
  labelOff,
}: {
  enabled: boolean;
  onToggle: () => void;
  labelOn: string;
  labelOff: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={enabled}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={enabled ? labelOn : labelOff}
      className="flex items-center gap-1.5 cursor-pointer group/sw shrink-0"
    >
      <span
        className={`relative w-9 h-5 rounded-full border transition-colors ${
          enabled
            ? 'bg-emerald-500/90 border-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.4)]'
            : 'bg-[#232c3b] border-[#2b3547] group-hover/sw:border-slate-500'
        }`}
      >
        <span
          className={`absolute top-0.5 start-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
            enabled ? 'ltr:translate-x-4 rtl:-translate-x-4' : ''
          }`}
        />
      </span>
      <span
        className={`text-[9px] font-black w-7 ${
          enabled ? 'text-emerald-400' : 'text-slate-500'
        }`}
      >
        {enabled ? labelOn : labelOff}
      </span>
    </button>
  );
}

// ─── The memoized generator card ─────────────────────────────────────────────

export interface GeneratorCardProps {
  entry: CatalogEntry;
  lang: Language;
  /** Resolved display name (custom workshop name or the original label) */
  displayName: string;
  originalName: string;
  customNamed: boolean;
  starred: boolean;
  enabled: boolean;
  deleted: boolean;
  active: boolean;
  dragging: boolean;
  dropTarget: boolean;
  editing: boolean;
  draftName: string;
  labels: {
    on: string;
    off: string;
    noSample: string;
    save: string;
    cancel: string;
    original: string;
    restore: string;
    deleted: string;
    quickOpen: string;
    drag: string;
    favorite: string;
    rename: string;
    remove: string;
    workshopName: string;
    deletedHint: string;
    nativeBadge: string;
    pythonBadge: string;
  };
  onQuickOpen: (id: string) => void;
  onToggleEnabled: (id: string, next: boolean) => void;
  onToggleFavorite: (id: string) => void;
  onStartRename: (id: string) => void;
  onDraftName: (value: string) => void;
  onCommitRename: (id: string) => void;
  onResetName: (id: string) => void;
  onCancelRename: () => void;
  onDelete: (id: string) => void;
  onRestore: (id: string) => void;
  onDragStart: (id: string, cardEl: HTMLElement | null, e: React.DragEvent) => void;
  onDragOverCard: (id: string, e: React.DragEvent) => void;
  onDropCard: (id: string, e: React.DragEvent) => void;
  onDragEnd: () => void;
}

const GeneratorCard = React.memo(function GeneratorCard({
  entry,
  lang,
  displayName,
  originalName,
  customNamed,
  starred,
  enabled,
  deleted,
  active,
  dragging,
  dropTarget,
  editing,
  draftName,
  labels,
  onQuickOpen,
  onToggleEnabled,
  onToggleFavorite,
  onStartRename,
  onDraftName,
  onCommitRename,
  onResetName,
  onCancelRename,
  onDelete,
  onRestore,
  onDragStart,
  onDragOverCard,
  onDropCard,
  onDragEnd,
}: GeneratorCardProps) {
  return (
    <div
      data-card-id={entry.id}
      onDragOver={(e) => onDragOverCard(entry.id, e)}
      onDrop={(e) => onDropCard(entry.id, e)}
      onDragEnd={onDragEnd}
      className={`relative flex flex-col rounded-xl border bg-[#10151d] overflow-hidden transition-all duration-150 ${
        deleted
          ? 'border-red-500/25 opacity-75'
          : active
            ? 'border-orange-500 shadow-[0_0_14px_rgba(249,115,22,0.25)]'
            : dropTarget
              ? 'border-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.35)]'
              : 'border-[#232c3b] hover:border-[#3a4a63]'
      } ${dragging ? 'opacity-40 scale-[0.98]' : ''}`}
    >
      {/* Drag handle */}
      {!deleted && (
        <button
          draggable
          onDragStart={(e) => onDragStart(entry.id, e.currentTarget.parentElement, e)}
          title={labels.drag}
          className="absolute top-1.5 start-1.5 z-10 p-1 rounded-md bg-[#0d1117]/85 border border-[#2b3547] text-slate-500 hover:text-orange-300 hover:border-orange-500/50 cursor-grab active:cursor-grabbing transition"
        >
          <GripVertical size={13} />
        </button>
      )}

      {/* Favorite star (top-end corner) */}
      {!deleted && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(entry.id);
          }}
          title={labels.favorite}
          aria-pressed={starred}
          className="absolute top-1.5 end-1.5 z-10 p-1 rounded-md bg-[#0d1117]/85 border border-[#2b3547] hover:border-amber-500/50 transition cursor-pointer"
        >
          <Star size={13} className={starred ? 'fill-amber-400 text-amber-400' : 'text-slate-600'} />
        </button>
      )}

      {/* Image / schematic — click = Quick Open */}
      <button
        onClick={() => !deleted && onQuickOpen(entry.id)}
        disabled={deleted || entry.underMaintenance}
        title={deleted ? labels.deletedHint : labels.quickOpen}
        className={`h-28 bg-[#0b0f16] border-b border-[#1c2534] flex items-center justify-center overflow-hidden ${
          deleted ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[#0e141d]'
        } transition`}
      >
        {entry.kind === 'python' && entry.pythonName && entry.pythonName !== 'collage-frame'
          ? (
            <PythonSampleImage name={entry.pythonName} emptyLabel={labels.noSample} />
          )
          : (
            <div className="w-full h-full p-2">
              <NativeThumb type={entry.nativeType as GeneratorType} />
            </div>
          )}
      </button>

      {/* Body */}
      <div className="p-2.5 flex flex-col gap-2 flex-1">
        {editing ? (
          <div className="flex flex-col gap-1">
            <input
              autoFocus
              value={draftName}
              onChange={(e) => onDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onCommitRename(entry.id);
                if (e.key === 'Escape') onCancelRename();
              }}
              placeholder={labels.workshopName}
              className="w-full px-2 py-1 bg-[#0d1117] border border-orange-500/40 rounded text-[11px] text-slate-100 focus:outline-none focus:border-orange-500"
            />
            <div className="flex items-center gap-1">
              <button
                onClick={() => onCommitRename(entry.id)}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white text-[9px] font-bold cursor-pointer"
              >
                <Check size={9} />
                {labels.save}
              </button>
              <button
                onClick={() => onResetName(entry.id)}
                title={labels.original}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-300 text-[9px] font-bold cursor-pointer"
              >
                <RotateCcw size={9} />
                {labels.original}
              </button>
              <button
                onClick={onCancelRename}
                className="p-1 rounded bg-[#1e2633] hover:bg-[#2b3547] text-slate-400 cursor-pointer"
              >
                <X size={9} />
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => !deleted && onQuickOpen(entry.id)}
            disabled={deleted}
            className={`text-start ${deleted ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          >
            <div className="flex items-start justify-between gap-1">
              <span
                className={`text-[11.5px] font-bold leading-tight line-clamp-2 ${
                  deleted ? 'text-slate-500 line-through decoration-red-500/50' : 'text-slate-100'
                }`}
              >
                {displayName}
              </span>
              <span
                className={`text-[8px] font-bold px-1 py-px rounded shrink-0 mt-0.5 ${
                  entry.kind === 'native'
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-sky-500/10 text-sky-400 border border-sky-500/20'
                }`}
              >
                {entry.kind === 'native' ? labels.nativeBadge : labels.pythonBadge}
              </span>
            </div>
            <div className="text-[9px] text-slate-500 leading-tight mt-0.5 line-clamp-1">
              {CATEGORY_LABELS[entry.category][lang]}
            </div>
            {customNamed && (
              <div className="text-[8.5px] text-slate-600 leading-tight mt-0.5 truncate">
                {originalName}
              </div>
            )}
          </button>
        )}

        {/* Controls */}
        {deleted ? (
          <button
            onClick={() => onRestore(entry.id)}
            className="mt-auto w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/40 text-[10px] font-bold text-emerald-300 transition cursor-pointer"
          >
            <RotateCcw size={11} />
            {labels.restore}
          </button>
        ) : (
          <div className="mt-auto flex items-center justify-between gap-1">
            <EnableSwitch
              enabled={enabled}
              onToggle={() => onToggleEnabled(entry.id, !enabled)}
              labelOn={labels.on}
              labelOff={labels.off}
            />
            <div className="flex items-center gap-0.5">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onStartRename(entry.id);
                }}
                title={labels.rename}
                className="p-1.5 rounded-md hover:bg-[#2b3547] text-slate-500 hover:text-orange-300 transition cursor-pointer"
              >
                <Pencil size={12} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(entry.id);
                }}
                title={labels.remove}
                className="p-1.5 rounded-md hover:bg-red-500/20 hover:text-red-400 text-slate-600 transition cursor-pointer"
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

// ─── Main page ───────────────────────────────────────────────────────────────

export function CatalogManagerView({
  lang,
  session,
  activeId,
  onSelectNative,
  onQuickOpen,
}: CatalogManagerViewProps) {
  const t = translations[lang];
  const engineOnline = isEngineAvailable();
  const ar = lang === 'ar';

  const [engineCats, setEngineCats] = useState<EngineCategory[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const prefs = useCatalogPrefs();

  // ── Load the Python engine catalog on mount ──────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    listEngineGenerators()
      .then((cats) => {
        if (!cancelled) setEngineCats(Array.isArray(cats) ? cats : []);
      })
      .catch(() => {
        if (!cancelled) setEngineCats([]);
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const entries = useMemo<CatalogEntry[]>(
    () => [...buildNativeEntries(), ...buildPythonEntries(engineCats)],
    [engineCats]
  );

  const hiddenSet = useMemo(() => new Set(prefs.hidden), [prefs.hidden]);
  const disabledSet = useMemo(() => new Set(prefs.disabled), [prefs.disabled]);
  const favoritesSet = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);

  /** Live "active" id — python selections may lag behind activeCatalogId. */
  const effectiveActiveId = useMemo(() => {
    const livePython = session.getSelectedPython();
    return livePython ? `python:${livePython}` : activeId;
  }, [activeId, session]);

  // ── Filter (search + pill) and apply the custom drag order ───────────────
  const visibleEntries = useMemo(() => {
    let list: CatalogEntry[];
    if (filter === 'deleted') {
      list = entries.filter((e) => hiddenSet.has(e.id));
    } else {
      list = entries.filter((e) => !hiddenSet.has(e.id));
      if (filter === 'enabled') list = list.filter((e) => !disabledSet.has(e.id));
      else if (filter === 'disabled') list = list.filter((e) => disabledSet.has(e.id));
      else if (filter === 'favorites') list = list.filter((e) => favoritesSet.has(e.id));
      else if (filter === 'native') list = list.filter((e) => e.kind === 'native');
      else if (filter === 'python') list = list.filter((e) => e.kind === 'python');
    }
    return sortItemsByOrder(filterEntries(list, search), prefs.order);
  }, [entries, filter, hiddenSet, disabledSet, favoritesSet, search, prefs.order]);

  /** Non-deleted entries in default build order — bulk-action id source. */
  const activeEntryIds = useMemo(
    () => entries.filter((e) => !hiddenSet.has(e.id)).map((e) => e.id),
    [entries, hiddenSet]
  );

  // ── Card handlers (stable identities keep the memoized cards cheap) ──────
  const selectEntry = useCallback(
    (entry: CatalogEntry) => {
      if (entry.kind === 'native' && entry.nativeType) {
        session.clearSession();
        onSelectNative(entry.nativeType);
      } else if (entry.pythonName) {
        void session.selectPython(entry.pythonName);
      }
    },
    [session, onSelectNative]
  );

  const handleQuickOpen = useCallback(
    (id: string) => {
      const entry = entries.find((e) => e.id === id);
      if (!entry || entry.underMaintenance) return;
      selectEntry(entry);
      onQuickOpen();
    },
    [entries, selectEntry, onQuickOpen]
  );

  const handleToggleEnabled = useCallback((id: string, next: boolean) => {
    setCatalogEntryEnabled(id, next);
  }, []);

  const handleToggleFavorite = useCallback((id: string) => {
    toggleCatalogFavorite(id);
  }, []);

  const handleStartRename = useCallback(
    (id: string) => {
      const entry = entries.find((e) => e.id === id);
      if (!entry) return;
      setEditingId(id);
      setDraftName(prefs.names[id] ?? entry.label[lang]);
    },
    [entries, prefs.names, lang]
  );

  // Draft lives in a ref so the stable commit callback reads the latest
  // keystroke without re-binding identity on every card.
  const draftNameRef = useRef(draftName);
  draftNameRef.current = draftName;

  const handleCommitRename = useCallback((id: string) => {
    saveCatalogName(id, draftNameRef.current);
    setEditingId(null);
  }, []);

  const handleResetName = useCallback((id: string) => {
    saveCatalogName(id, null);
    setEditingId(null);
  }, []);

  const handleCancelRename = useCallback(() => setEditingId(null), []);

  /**
   * Soft-delete a generator into المحذوفة. If it is the one driving the
   * viewport, hand the viewport to the first remaining visible generator so
   * the 3D/2D views stay valid (selection only — no tab jump).
   */
  const handleDelete = useCallback(
    (id: string) => {
      session.cancelInFlight();
      const next = hideCatalogEntry(id);
      if (editingId === id) setEditingId(null);
      const wasActive = effectiveActiveId === id;
      if (wasActive) {
        const nextHidden = new Set(next.hidden);
        const nextDisabled = new Set(next.disabled);
        const remaining = entries.find(
          (e) => !nextHidden.has(e.id) && !nextDisabled.has(e.id) && !e.underMaintenance
        );
        if (remaining) selectEntry(remaining);
      }
    },
    [entries, editingId, effectiveActiveId, selectEntry, session]
  );

  const handleRestore = useCallback((id: string) => {
    restoreCatalogEntry(id);
  }, []);

  const handleRestoreAll = useCallback(() => {
    restoreAllCatalogEntries();
  }, []);

  const handleEnableAll = useCallback(() => {
    enableAllCatalogEntries();
  }, []);

  const handleDisableNonFavorites = useCallback(() => {
    disableNonFavoriteCatalogEntries(activeEntryIds);
  }, [activeEntryIds]);

  // ── Drag-and-drop reordering ─────────────────────────────────────────────
  const handleDragStart = useCallback(
    (id: string, cardEl: HTMLElement | null, e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
      if (cardEl) {
        try {
          e.dataTransfer.setDragImage(cardEl, 24, 24);
        } catch {
          /* drag image is a nicety, not a requirement */
        }
      }
      setDragId(id);
      setOverId(id);
    },
    []
  );

  const handleDragOverCard = useCallback((id: string, e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverId((prev) => (prev === id ? prev : id));
  }, []);

  const handleDropCard = useCallback(
    (id: string, e: React.DragEvent) => {
      e.preventDefault();
      const dragged = dragId ?? e.dataTransfer.getData('text/plain');
      setDragId(null);
      setOverId(null);
      if (!dragged || dragged === id) return;
      // Reorder inside the FULL list (initialized on first drag) so filters
      // and search never corrupt the user's arrangement.
      const base = ensureCatalogOrderInitialized(
        prefs.order,
        entries.map((en) => en.id)
      );
      const from = base.indexOf(dragged);
      const to = base.indexOf(id);
      if (from < 0 || to < 0) return;
      const next = [...base];
      next.splice(from, 1);
      next.splice(to, 0, dragged);
      saveCatalogOrder(next);
    },
    [dragId, entries, prefs.order]
  );

  const handleDragEnd = useCallback(() => {
    setDragId(null);
    setOverId(null);
  }, []);

  // ── Pill counts ──────────────────────────────────────────────────────────
  const counts = useMemo(() => {
    let enabled = 0;
    let disabled = 0;
    let favorites = 0;
    let native = 0;
    let python = 0;
    for (const e of entries) {
      if (hiddenSet.has(e.id)) continue;
      if (disabledSet.has(e.id)) disabled++;
      else enabled++;
      if (favoritesSet.has(e.id)) favorites++;
      if (e.kind === 'native') native++;
      else python++;
    }
    return {
      all: enabled + disabled,
      enabled,
      disabled,
      favorites,
      native,
      python,
      deleted: prefs.hidden.length,
    };
  }, [entries, hiddenSet, disabledSet, favoritesSet, prefs.hidden.length]);

  const cardLabels = useMemo(
    () => ({
      on: t.mgrEnabled,
      off: t.mgrDisabled,
      noSample: t.mgrNoSample,
      save: t.mgrSave,
      cancel: t.mgrCancel,
      original: t.mgrOriginal,
      restore: t.mgrRestore,
      deleted: t.mgrDeleted,
      quickOpen: t.mgrQuickOpenHint,
      drag: t.mgrDragHint,
      favorite: t.mgrFavoriteHint,
      rename: t.mgrRenameHint,
      remove: t.mgrDeleteHint,
      workshopName: t.mgrWorkshopName,
      deletedHint: t.mgrDeletedHint,
      nativeBadge: t.catalogNativeBadge,
      pythonBadge: t.catalogEngineBadge,
    }),
    [t]
  );

  const filterPills: { key: CatalogFilter; label: string; count: number }[] = [
    { key: 'all', label: t.mgrFilterAll, count: counts.all },
    { key: 'enabled', label: t.mgrFilterEnabled, count: counts.enabled },
    { key: 'disabled', label: t.mgrFilterDisabled, count: counts.disabled },
    { key: 'favorites', label: t.mgrFilterFavorites, count: counts.favorites },
    { key: 'native', label: t.mgrFilterNative, count: counts.native },
    { key: 'python', label: t.mgrFilterPython, count: counts.python },
    { key: 'deleted', label: t.mgrFilterDeleted, count: counts.deleted },
  ];

  return (
    <div className="w-full h-full flex flex-col bg-[#090d13]">
      {/* Page header */}
      <div className="shrink-0 bg-[#0d1117] border-b border-[#1e2633] px-5 py-3 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-orange-600 to-amber-500 flex items-center justify-center text-white shrink-0">
              <Package size={17} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-black text-orange-400 leading-tight">{t.mgrTitle}</h2>
              <p className="text-[10px] text-slate-500 leading-tight truncate">{t.mgrSubtitle}</p>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-orange-500/10 text-orange-400 border border-orange-500/20 shrink-0">
              {counts.all}
            </span>
          </div>

          {/* Bulk actions */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              onClick={handleEnableAll}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600/15 border border-emerald-500/35 hover:bg-emerald-600/30 text-[10px] font-bold text-emerald-300 transition cursor-pointer"
            >
              <Power size={11} />
              {t.mgrEnableAll}
            </button>
            <button
              onClick={handleDisableNonFavorites}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-600/15 border border-amber-500/35 hover:bg-amber-600/30 text-[10px] font-bold text-amber-300 transition cursor-pointer"
            >
              <Star size={11} />
              {t.mgrDisableNonFav}
            </button>
            <button
              onClick={() => resetCatalogOrder()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1e2633] border border-[#2b3547] hover:bg-[#2b3547] text-[10px] font-bold text-slate-300 transition cursor-pointer"
            >
              <RotateCcw size={11} />
              {t.mgrResetOrder}
            </button>
            {prefs.hidden.length > 0 && (
              <button
                onClick={handleRestoreAll}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-red-600/15 border border-red-500/35 hover:bg-red-600/30 text-[10px] font-bold text-red-300 transition cursor-pointer"
              >
                <Trash2 size={11} />
                {t.mgrRestoreAll} ({prefs.hidden.length})
              </button>
            )}
          </div>
        </div>

        {/* Search + filter pills */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-52">
            <Search size={13} className="absolute top-1/2 -translate-y-1/2 text-slate-500 start-2.5" />
            <input
              type="text"
              placeholder={t.mgrSearch}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full py-1.5 ps-8 pe-2.5 bg-[#141a23] border border-[#21262d] rounded-lg text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-orange-500"
            />
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {filterPills.map((pill) => (
              <button
                key={pill.key}
                onClick={() => setFilter(pill.key)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border transition cursor-pointer ${
                  filter === pill.key
                    ? 'bg-orange-500 text-white border-orange-400 shadow-md shadow-orange-500/20'
                    : 'bg-[#141a23] text-slate-400 border-[#21262d] hover:text-slate-200 hover:border-[#3a4a63]'
                }`}
              >
                {pill.label}
                <span
                  className={`font-mono text-[9px] px-1 rounded ${
                    filter === pill.key ? 'bg-white/20' : 'bg-[#0d1117]'
                  }`}
                >
                  {pill.count}
                </span>
              </button>
            ))}
          </div>
        </div>
        <p className="text-[9.5px] text-slate-600 leading-tight">{t.mgrSidebarHint}</p>
      </div>

      {/* Engine offline notice (python cards simply won't exist) */}
      {!engineOnline && (
        <div className="shrink-0 mx-5 mt-3 px-2.5 py-2 bg-amber-500/10 border border-amber-500/20 rounded-lg">
          <div className="flex items-center gap-1.5 text-amber-400 text-[10px] font-bold mb-0.5">
            <AlertCircle size={11} />
            {t.catalogEngineOffline}
          </div>
          <p className="text-[9px] text-amber-400/70 leading-tight">{t.catalogEngineOfflineHint}</p>
        </div>
      )}

      {/* Card grid */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        {listLoading && (
          <div className="flex items-center justify-center gap-2 py-10 text-[11px] text-slate-500">
            <Loader2 size={16} className="animate-spin text-orange-400" />
            {t.catalogLoading}
          </div>
        )}
        {!listLoading && visibleEntries.length === 0 && (
          <div className="py-10 text-center text-[11px] text-slate-500">{t.mgrEmpty}</div>
        )}
        {!listLoading && (
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(186px,1fr))]">
            {visibleEntries.map((entry) => {
              const custom = prefs.names[entry.id];
              return (
                <GeneratorCard
                  key={entry.id}
                  entry={entry}
                  lang={lang}
                  displayName={custom ?? entry.label[lang]}
                  originalName={entry.label[lang]}
                  customNamed={!!custom}
                  starred={favoritesSet.has(entry.id)}
                  enabled={!disabledSet.has(entry.id)}
                  deleted={hiddenSet.has(entry.id)}
                  active={effectiveActiveId === entry.id}
                  dragging={dragId === entry.id}
                  dropTarget={overId === entry.id && dragId !== entry.id}
                  editing={editingId === entry.id}
                  draftName={draftName}
                  labels={cardLabels}
                  onQuickOpen={handleQuickOpen}
                  onToggleEnabled={handleToggleEnabled}
                  onToggleFavorite={handleToggleFavorite}
                  onStartRename={handleStartRename}
                  onDraftName={setDraftName}
                  onCommitRename={handleCommitRename}
                  onResetName={handleResetName}
                  onCancelRename={handleCancelRename}
                  onDelete={handleDelete}
                  onRestore={handleRestore}
                  onDragStart={handleDragStart}
                  onDragOverCard={handleDragOverCard}
                  onDropCard={handleDropCard}
                  onDragEnd={handleDragEnd}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
