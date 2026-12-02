/**
 * Elnagar Print Laser Studio - Projects Dashboard Modal
 * Offline project save, load, and management powered by IndexedDB.
 */

import React, { useState, useEffect } from 'react';
import {
  FolderOpen,
  Save,
  Trash2,
  X,
  Clock,
  Box,
  Layers,
  Type,
  CheckCircle,
  AlertCircle
} from 'lucide-react';
import { ProjectStorage, SavedProject, GeneratorType } from '../../storage/db';

export interface ProjectsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentProjectData: {
    generatorType: GeneratorType;
    dimensions: { width: number; depth: number; height: number };
    parameters: {
      thickness: number;
      kerf: number;
      fingerWidth: number;
      fingerCount?: number;
      clearance: number;
      hasLid: boolean;
      lidOpening?: number;
      rows?: number;
      cols?: number;
      letterText?: string;
      engineGenerator?: string;
      engineParams?: Record<string, string>;
    };
  };
  onLoadProject: (project: SavedProject) => void;
  lang: 'ar' | 'en';
}

export const ProjectsModal: React.FC<ProjectsModalProps> = ({
  isOpen,
  onClose,
  currentProjectData,
  onLoadProject,
  lang
}) => {
  const [projects, setProjects] = useState<SavedProject[]>([]);
  const [projectName, setProjectName] = useState<string>('');
  const [projectNotes, setProjectNotes] = useState<string>('');
  const [saveSuccess, setSaveSuccess] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);

  // Load all projects from IndexedDB on open
  useEffect(() => {
    if (isOpen) {
      loadProjects();
      const defaultName =
        lang === 'ar'
          ? `مشروع ليزر - ${currentProjectData.dimensions.width}×${currentProjectData.dimensions.depth} مم`
          : `Laser Project - ${currentProjectData.dimensions.width}x${currentProjectData.dimensions.depth} mm`;
      setProjectName(defaultName);
      setSaveSuccess(false);
    }
  }, [isOpen, currentProjectData, lang]);

  const loadProjects = async () => {
    setLoading(true);
    try {
      const all = await ProjectStorage.getAllProjects();
      setProjects(all);
    } catch (err) {
      console.error('Failed to load projects from IndexedDB:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectName.trim()) return;

    const newProject: SavedProject = {
      id: `proj-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      name: projectName.trim(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      generatorType: currentProjectData.generatorType,
      dimensions: currentProjectData.dimensions,
      parameters: currentProjectData.parameters,
      notes: projectNotes.trim() || undefined
    };

    try {
      await ProjectStorage.saveProject(newProject);
      setSaveSuccess(true);
      await loadProjects();
      setTimeout(() => setSaveSuccess(false), 2500);
    } catch (err) {
      console.error('Failed to save project:', err);
    }
  };

  const handleDelete = async (id: string) => {
    if (confirm(lang === 'ar' ? 'هل أنت متأكد من حذف هذا المشروع نهائياً؟' : 'Delete this project permanently?')) {
      try {
        await ProjectStorage.deleteProject(id);
        await loadProjects();
      } catch (err) {
        console.error('Failed to delete project:', err);
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto"
    >
      <div className="bg-[#141a23] border border-[#2b3547] rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-[#212a36] bg-[#192230] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-orange-500/20 text-orange-400 flex items-center justify-center border border-orange-500/30">
              <FolderOpen size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                {lang === 'ar' ? 'لوحة المشاريع المحفوظة (IndexedDB)' : 'Saved Projects Dashboard'}
              </h2>
              <p className="text-xs text-slate-400">
                {lang === 'ar'
                  ? 'حفظ واسترجاع مشاريع الليزر محلياً بدون إنترنت'
                  : 'Save and load designs locally 100% offline'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-[#21262d] hover:bg-[#30363d] text-slate-400 hover:text-white transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex flex-col gap-6">
          {/* 1. Save Current Project Form */}
          <form onSubmit={handleSave} className="bg-[#1a2332] p-4 rounded-xl border border-[#263347] flex flex-col gap-3">
            <h3 className="text-xs font-bold text-orange-400 uppercase tracking-wider flex items-center gap-1.5">
              <Save size={14} />
              {lang === 'ar' ? 'حفظ التصميم الحالي' : 'Save Current Design'}
            </h3>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={lang === 'ar' ? 'اسم المشروع...' : 'Project name...'}
                className="flex-1 px-3 py-2 bg-[#12161f] border border-[#2b3547] rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
              <button
                type="submit"
                disabled={!projectName.trim()}
                className="px-4 py-2 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
              >
                <Save size={14} />
                <span>{lang === 'ar' ? 'حفظ المشروع' : 'Save Project'}</span>
              </button>
            </div>

            {saveSuccess && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-medium">
                <CheckCircle size={14} />
                <span>{lang === 'ar' ? 'تم حفظ المشروع بنجاح في قاعدة البيانات المحلية!' : 'Project saved successfully to local database!'}</span>
              </div>
            )}
          </form>

          {/* 2. Projects List */}
          <div className="flex flex-col gap-3">
            <div className="flex justify-between items-center">
              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                {lang === 'ar' ? `المشاريع المحفوظة (${projects.length})` : `Saved Projects (${projects.length})`}
              </h3>
            </div>

            {loading ? (
              <div className="text-center py-8 text-xs text-slate-500 font-mono">
                {lang === 'ar' ? 'جارٍ تحميل المشاريع من الذاكرة المحلية...' : 'Loading local projects...'}
              </div>
            ) : projects.length === 0 ? (
              <div className="text-center py-8 bg-[#12161f] rounded-xl border border-[#212a36] text-slate-500 text-xs">
                {lang === 'ar' ? 'لا توجد مشاريع محفوظة بعد. يمكنك حفظ تصميمك الحالي أعلاه.' : 'No saved projects yet. Save your current design above.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 max-h-72 overflow-y-auto pr-1">
                {projects.map((proj) => (
                  <div
                    key={proj.id}
                    className="p-3 bg-[#18202d] hover:bg-[#1c2636] border border-[#263347] rounded-xl flex items-center justify-between gap-4 transition"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-[#212b3c] flex items-center justify-center text-orange-400 shrink-0">
                        {proj.generatorType === 'dividers' ? (
                          <Layers size={16} />
                        ) : proj.generatorType === 'letters' ? (
                          <Type size={16} />
                        ) : (
                          <Box size={16} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-bold text-white truncate">{proj.name}</h4>
                        <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono mt-0.5">
                          <span className="text-orange-400 font-bold">
                            {proj.dimensions.width}×{proj.dimensions.depth}×{proj.dimensions.height} mm
                          </span>
                          <span>•</span>
                          <span>سُمك {proj.parameters.thickness}mm</span>
                          <span>•</span>
                          <span className="flex items-center gap-1 text-slate-500">
                            <Clock size={11} />
                            {new Date(proj.updatedAt).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => {
                          onLoadProject(proj);
                          onClose();
                        }}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-lg transition cursor-pointer"
                      >
                        {lang === 'ar' ? 'تحميل' : 'Load'}
                      </button>
                      <button
                        onClick={() => handleDelete(proj.id)}
                        title="Delete project"
                        className="p-1.5 bg-[#21262d] hover:bg-rose-900/50 text-slate-400 hover:text-rose-400 rounded-lg transition cursor-pointer"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
