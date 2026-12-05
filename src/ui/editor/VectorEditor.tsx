/**
 * Elnagar Print Laser Studio - Smart 2D Vector Editor
 * Production-ready React component wrapping Fabric.js for laser cutting manipulation.
 * 
 * Features:
 * - Direct import of 2D flat parts from the core parametric engine.
 * - Layer classification: Cut (Red #FF0000), Score (Blue #0000FF), Engrave (Black #000000).
 * - Interactive decomposition / ungrouping of complex contours for manual node tweaking.
 * - Text tool for laser personalization, branding, and logos.
 * - High-precision 1:1 Scale SVG and AutoCAD DXF R12 export.
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { fabric } from 'fabric';
import {
  MousePointer,
  Square,
  Circle,
  Type,
  Scissors,
  Download,
  Trash2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Layers,
  FileCode,
  Ungroup,
  RotateCw
} from 'lucide-react';
import type { Part2D, Point2D } from '../../engine-2d/types';
import { CadExporter } from '../../engine-2d/dxf-exporter';
import { isCuttablePart } from '../../engine-2d/svg-export-engine';
import { countSvgParts, getSvgSizeMm } from '../../engine-2d/raw-svg';

export interface VectorEditorProps {
  parts?: Part2D[];
  bedWidthMm?: number;
  bedHeightMm?: number;
  onExportDxf?: (dxfContent: string) => void;
  onExportSvg?: (svgContent: string) => void;
  /** Engine mode: delegate DXF to the native `boxes.exe --format dxf` exporter. */
  onExportEngineDxf?: () => void;
  /** Exact unmodified engine SVG, loaded directly through Fabric.js. */
  rawSvg?: string | null;
}

export const VectorEditor: React.FC<VectorEditorProps> = ({
  parts = [],
  bedWidthMm = 600,
  bedHeightMm = 400,
  onExportDxf,
  onExportSvg,
  onExportEngineDxf,
  rawSvg = null
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fabricCanvas = useRef<fabric.Canvas | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Scale: 1 mm = MM_TO_PX pixels on screen
  const MM_TO_PX = 1.5;
  const canvasWidth = bedWidthMm * MM_TO_PX;
  const canvasHeight = bedHeightMm * MM_TO_PX;

  const [activeTool, setActiveTool] = useState<'select' | 'rect' | 'circle' | 'text'>('select');
  const [selectedLayer, setSelectedLayer] = useState<'cut' | 'score' | 'engrave'>('cut');
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [selectionCount, setSelectionCount] = useState<number>(0);
  const [activeObjectInfo, setActiveObjectInfo] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  /**
   * Native parts are authored in CAD coordinates (Y up). The editor canvas is
   * Y-down, so we flip the *viewport* (never the objects) — previews read
   * upright while object matrices, and therefore numeric DXF/SVG export, stay
   * exactly identical to the source geometry.
   */
  const viewFlipRef = useRef(false);

  const applyViewport = useCallback((nextZoom: number, reset = false) => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    let vpt: number[];
    if (reset) {
      vpt = viewFlipRef.current
        ? [1, 0, 0, -1, 0, canvas.getHeight() - 20]
        : [1, 0, 0, 1, 0, 0];
    } else {
      const cx = canvas.getWidth() / 2;
      const cy = canvas.getHeight() / 2;
      const current = canvas.viewportTransform;
      if (!current) return;
      const scene = fabric.util.transformPoint(
        new fabric.Point(cx, cy),
        fabric.util.invertTransform(current)
      );
      const sign = viewFlipRef.current ? -1 : 1;
      vpt = [nextZoom, 0, 0, sign * nextZoom, 0, 0];
      const after = fabric.util.transformPoint(scene, vpt);
      vpt[4] = cx - after.x;
      vpt[5] = cy - after.y;
    }
    canvas.setViewportTransform(vpt);
  }, []);

  /**
   * Frame every placed part at once. Native sheets can be wider than the
   * 600×400 mm bed, so the previous fixed 100 % view left most parts clipped
   * outside the canvas. This fits the real content (never enlarging past
   * `maxZoom`) and keeps the CAD Y-up preview centred.
   */
  const fitViewToContent = useCallback((maxZoom = 1.4) => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const content = canvas
      .getObjects()
      .filter((obj) => (obj as any).selectable) as fabric.Object[];
    if (content.length === 0) {
      applyViewport(1, true);
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const obj of content) {
      const r = obj.getBoundingRect(true, true);
      minX = Math.min(minX, r.left);
      minY = Math.min(minY, r.top);
      maxX = Math.max(maxX, r.left + r.width);
      maxY = Math.max(maxY, r.top + r.height);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;

    const pad = 26;
    const w = Math.max(maxX - minX, 1);
    const h = Math.max(maxY - minY, 1);
    const zoom = Math.min(
      (canvas.getWidth() - 2 * pad) / w,
      (canvas.getHeight() - 2 * pad) / h,
      maxZoom
    );
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const sign = viewFlipRef.current ? -1 : 1;
    const tx = canvas.getWidth() / 2 - zoom * cx;
    const ty = canvas.getHeight() / 2 - sign * zoom * cy;
    canvas.setViewportTransform([zoom, 0, 0, sign * zoom, tx, ty]);
    setZoomLevel(zoom);
  }, [applyViewport]);

  // Initialize Fabric Canvas
  useEffect(() => {
    if (!canvasRef.current) return;

    const canvas = new fabric.Canvas(canvasRef.current, {
      width: canvasWidth,
      height: canvasHeight,
      backgroundColor: '#1c1f26',
      selection: true,
      preserveObjectStacking: true
    });

    fabricCanvas.current = canvas;

    // Selection event listeners
    canvas.on('selection:created', updateSelectionInfo);
    canvas.on('selection:updated', updateSelectionInfo);
    canvas.on('selection:cleared', () => {
      setSelectionCount(0);
      setActiveObjectInfo(null);
    });
    canvas.on('object:modified', updateSelectionInfo);

    return () => {
      canvas.dispose();
      fabricCanvas.current = null;
    };
  }, [canvasWidth, canvasHeight]);

  const updateSelectionInfo = useCallback(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const active = canvas.getActiveObject();
    if (active) {
      setSelectionCount(canvas.getActiveObjects().length);
      const b = active.getBoundingRect();
      setActiveObjectInfo({
        x: Math.round(b.left / MM_TO_PX),
        y: Math.round(b.top / MM_TO_PX),
        w: Math.round((b.width || 0) / MM_TO_PX),
        h: Math.round((b.height || 0) / MM_TO_PX)
      });
    } else {
      setSelectionCount(0);
      setActiveObjectInfo(null);
    }
  }, [MM_TO_PX]);

  // Import generated geometry into Canvas
  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    // Clear previous objects
    canvas.clear();

    // Native CAD parts are Y-up; the raw engine SVG already carries the
    // engine's own orientation. Flip only the native viewport.
    viewFlipRef.current = !rawSvg;

    // Fabric's offscreen culling assumes a positive-scale viewport: with the
    // Y-flip the computed vpt bounds are inverted and every object would be
    // skipped (blank canvas). Native sheets are small, so culling is disabled.
    canvas.skipOffscreen = !!rawSvg;

    // ── Python-engine mode: load the exact raw SVG through Fabric.js ────────
    if (rawSvg) {
      let cancelled = false;
      canvas.backgroundColor = '#f6f1e7';
      const sheet = getSvgSizeMm(rawSvg);

      fabric.loadSVGFromString(rawSvg, (objects, options) => {
        if (cancelled) return;
        const valid = (objects || []).filter(Boolean) as fabric.Object[];
        if (valid.length === 0) {
          canvas.renderAll();
          return;
        }

        const group = fabric.util.groupSVGElements(valid, options as any);

        // True 1:1 mm scale: make the loaded drawing exactly `sheet.width` mm.
        const targetWidthPx = Math.max(sheet.width, 1) * MM_TO_PX;
        const loadedWidthPx = group.width || targetWidthPx;
        const factor = targetWidthPx / loadedWidthPx;

        group.set({
          left: 20 * MM_TO_PX,
          top: 20 * MM_TO_PX,
          scaleX: factor,
          scaleY: factor,
          selectable: true,
          data: { partId: 'raw-engine-svg', raw: true }
        });
        group.setCoords();
        canvas.add(group);

        const label = new fabric.Text(
          `RAW ENGINE SVG · ${sheet.width.toFixed(1)} × ${sheet.height.toFixed(1)} mm · ${countSvgParts(rawSvg)} parts`,
          {
            left: 20 * MM_TO_PX,
            top: 8 * MM_TO_PX,
            fontSize: 11,
            fill: '#5b4a35',
            fontFamily: 'JetBrains Mono, monospace',
            selectable: false,
            evented: false
          }
        );
        canvas.add(label);
        applyViewport(1, true);
        canvas.renderAll();
      });

      return () => {
        cancelled = true;
      };
    }

    // ── Native mode: draw Part2D contours ──────────────────────────────────
    // 3D-visual-only helpers (renderOnly / meta.previewOnly) never enter the
    // editable 2D canvas, so they can never be exported from here either.
    const cuttableParts = parts.filter(isCuttablePart);
    if (cuttableParts.length === 0) {
      canvas.backgroundColor = '#1c1f26';
      canvas.renderAll();
      return;
    }
    canvas.backgroundColor = '#1c1f26';

    // Shelf layout: native parts are authored in mm. Packing them in a single
    // unbounded row pushed everything past the 600 mm bed edge, so the editor
    // appeared empty. Wrap rows that fit the bed width, keep a 15 mm gap and
    // let the fit view frame the whole sheet afterwards.
    const marginMm = 24;
    const gapMm = 15;
    const bedWMm = canvas.getWidth() / MM_TO_PX;
    let cursorXMm = marginMm;
    let cursorYMm = marginMm;
    let rowHeightMm = 0;

    cuttableParts.forEach((part) => {
      const partW = Math.max(part.bounds.width, 1);
      const partH = Math.max(part.bounds.height, 1);

      if (cursorXMm + partW > bedWMm - marginMm && cursorXMm > marginMm) {
        cursorXMm = marginMm;
        cursorYMm += rowHeightMm + gapMm;
        rowHeightMm = 0;
      }

      const partObjects: fabric.Object[] = [];
      const originX = part.bounds.minX || 0;
      const originY = part.bounds.minY || 0;

      part.contours.forEach((contour) => {
        const pts = contour.points.map(([x, y]) => ({
          x: (x - originX) * MM_TO_PX,
          y: (y - originY) * MM_TO_PX
        }));

        if (pts.length < 2) return;

        // Laser color convention:
        // Cut: #FF0000 (Red), Score: #0088FF (Blue), Engrave: #333333 (Filled)
        const isCut = contour.layer !== 'score' && contour.layer !== 'engrave';
        const strokeColor = isCut ? '#FF2222' : '#0099FF';

        const poly = new fabric.Polygon(pts, {
          fill: contour.layer === 'engrave' ? '#222222' : 'transparent',
          stroke: strokeColor,
          strokeWidth: isCut ? 1.5 : 1.0,
          strokeLineJoin: 'miter',
          strokeMiterLimit: 3,
          selectable: true,
          data: {
            layer: contour.layer || 'cut',
            partId: part.id,
            contourId: contour.id,
            isHole: contour.isHole
          }
        });

        partObjects.push(poly);
      });

      if (partObjects.length > 0) {
        // Group the part for unified movement. Explicit top-left origin keeps
        // the packed position predictable across Fabric versions.
        const group = new fabric.Group(partObjects, {
          left: cursorXMm * MM_TO_PX,
          top: cursorYMm * MM_TO_PX,
          originX: 'left',
          originY: 'top',
          selectable: true,
          data: { partId: part.id, partName: part.name }
        });

        // Caption sits above the part in CAD space. `flipY` cancels the
        // viewport's Y mirror so the label itself stays readable.
        const label = new fabric.Text(`${part.nameAr || part.name}`, {
          left: cursorXMm * MM_TO_PX + 4,
          top: (cursorYMm + partH + 3) * MM_TO_PX,
          fontSize: 12,
          fill: '#8b949e',
          fontFamily: 'Cairo, sans-serif',
          selectable: false,
          evented: false,
          flipY: true
        });

        canvas.add(group);
        canvas.add(label);

        cursorXMm += partW + gapMm;
        rowHeightMm = Math.max(rowHeightMm, partH);
      }
    });

    fitViewToContent();
    canvas.renderAll();
  }, [parts, rawSvg, MM_TO_PX, applyViewport, fitViewToContent]);

  // Tool Action: Add Rectangle
  const handleAddRect = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    const stroke = selectedLayer === 'cut' ? '#FF2222' : selectedLayer === 'score' ? '#0099FF' : 'transparent';
    const fill = selectedLayer === 'engrave' ? '#000000' : 'transparent';

    const rect = new fabric.Rect({
      left: 100,
      top: 100,
      width: 50 * MM_TO_PX,
      height: 30 * MM_TO_PX,
      fill,
      stroke,
      strokeWidth: 1.5,
      data: { layer: selectedLayer }
    });

    canvas.add(rect);
    canvas.setActiveObject(rect);
    canvas.renderAll();
  };

  // Tool Action: Add Circle
  const handleAddCircle = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    const stroke = selectedLayer === 'cut' ? '#FF2222' : selectedLayer === 'score' ? '#0099FF' : 'transparent';
    const fill = selectedLayer === 'engrave' ? '#000000' : 'transparent';

    const circle = new fabric.Circle({
      left: 120,
      top: 120,
      radius: 20 * MM_TO_PX,
      fill,
      stroke,
      strokeWidth: 1.5,
      data: { layer: selectedLayer }
    });

    canvas.add(circle);
    canvas.setActiveObject(circle);
    canvas.renderAll();
  };

  // Tool Action: Add Text / Logo
  const handleAddText = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    const text = new fabric.IText('النجار برنت | ELNAGAR', {
      left: 150,
      top: 150,
      fontFamily: 'Cairo, sans-serif',
      fontSize: 22,
      fill: selectedLayer === 'cut' ? '#FF2222' : selectedLayer === 'score' ? '#0099FF' : '#ffffff',
      data: { layer: selectedLayer }
    });

    canvas.add(text);
    canvas.setActiveObject(text);
    canvas.renderAll();
  };

  // Tool Action: Decompose / Ungroup (To tweak nodes and individual parts)
  const handleDecompose = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    const activeObj = canvas.getActiveObject();
    if (!activeObj) return;

    if (activeObj.type === 'group') {
      const group = activeObj as fabric.Group;
      const items = group.getObjects();
      group.destroy();
      canvas.remove(group);
      const sel = new fabric.ActiveSelection(items, { canvas });
      canvas.setActiveObject(sel);
      canvas.requestRenderAll();
    }
  };

  // Tool Action: Delete Selected
  const handleDelete = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;

    const activeObjs = canvas.getActiveObjects();
    if (activeObjs.length > 0) {
      activeObjs.forEach((obj) => canvas.remove(obj));
      canvas.discardActiveObject();
      canvas.renderAll();
    }
  };

  // Zoom Controls
  const handleZoom = (factor: number) => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const newZoom = Math.min(Math.max(zoomLevel * factor, 0.4), 4.0);
    setZoomLevel(newZoom);
    applyViewport(newZoom);
    canvas.renderAll();
  };

  const handleResetZoom = () => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    fitViewToContent();
    canvas.renderAll();
  };

  // Convert Fabric Canvas Elements to Part2D for 100% Scale Export
  const extractCanvasToParts = (): Part2D[] => {
    const canvas = fabricCanvas.current;
    if (!canvas) return [];

    const objects = canvas.getObjects();
    const exportParts: Part2D[] = [];

    objects.forEach((obj, idx) => {
      // Skip guide labels
      if (obj.type === 'text' && !obj.selectable) return;

      const layer = (obj.data?.layer as any) || (obj.stroke === '#FF2222' ? 'cut' : 'score');
      const pts: Point2D[] = [];

      if (obj.type === 'polygon' && (obj as any).points) {
        const poly = obj as fabric.Polygon;
        const matrix = poly.calcTransformMatrix();
        (poly.points || []).forEach((p) => {
          const pt = fabric.util.transformPoint(new fabric.Point(p.x, p.y), matrix);
          pts.push([pt.x / MM_TO_PX, pt.y / MM_TO_PX]);
        });
      } else if (obj.type === 'rect') {
        const rect = obj as fabric.Rect;
        const bound = rect.getBoundingRect(true, true);
        const x = bound.left / MM_TO_PX;
        const y = bound.top / MM_TO_PX;
        const w = (bound.width || 0) / MM_TO_PX;
        const h = (bound.height || 0) / MM_TO_PX;
        pts.push([x, y], [x + w, y], [x + w, y + h], [x, y + h]);
      } else {
        const b = obj.getBoundingRect(true, true);
        const x = b.left / MM_TO_PX;
        const y = b.top / MM_TO_PX;
        const w = (b.width || 0) / MM_TO_PX;
        const h = (b.height || 0) / MM_TO_PX;
        pts.push([x, y], [x + w, y], [x + w, y + h], [x, y + h]);
      }

      if (pts.length >= 2) {
        exportParts.push({
          id: `export-item-${idx}`,
          name: `Item ${idx + 1}`,
          materialThickness: 3.0,
          contours: [
            {
              id: `contour-${idx}`,
              points: pts,
              isHole: false,
              closed: true,
              layer
            }
          ],
          bounds: {
            minX: Math.min(...pts.map((p) => p[0])),
            minY: Math.min(...pts.map((p) => p[1])),
            maxX: Math.max(...pts.map((p) => p[0])),
            maxY: Math.max(...pts.map((p) => p[1])),
            width: Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0])),
            height: Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]))
          }
        });
      }
    });

    return exportParts;
  };

  // Export Trigger: 1:1 Scale SVG
  const handleExportSvg = () => {
    // Engine projects export the exact source SVG (no lossy re-vectorisation).
    if (rawSvg) {
      if (onExportSvg) onExportSvg(rawSvg);
      else CadExporter.downloadFile(rawSvg, 'elnagar-engine-raw.svg', 'image/svg+xml');
      return;
    }
    const partsToExport = extractCanvasToParts();
    const svgStr = CadExporter.exportToSvg(partsToExport, {
      bedWidth: bedWidthMm,
      bedHeight: bedHeightMm
    });

    if (onExportSvg) {
      onExportSvg(svgStr);
    } else {
      CadExporter.downloadFile(svgStr, 'elnagar-laser-design.svg', 'image/svg+xml');
    }
  };

  // Export Trigger: AutoCAD DXF R12
  const handleExportDxf = () => {
    // Engine projects must be exported by the engine itself. Re-vectorising the
    // Fabric group would collapse the whole sheet to one bounding rectangle.
    if (rawSvg) {
      if (onExportEngineDxf) onExportEngineDxf();
      else window.alert('Use the main toolbar AutoCAD DXF R12 button for engine projects.');
      return;
    }
    const partsToExport = extractCanvasToParts();
    const dxfStr = CadExporter.exportToDxfR12(partsToExport, {
      units: 'mm'
    });

    if (onExportDxf) {
      onExportDxf(dxfStr);
    } else {
      CadExporter.downloadFile(dxfStr, 'elnagar-laser-design.dxf', 'application/dxf');
    }
  };

  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        backgroundColor: '#0d1117',
        color: '#e6edf3',
        overflow: 'hidden',
        userSelect: 'none'
      }}
    >
      {/* Editor Sub-Header Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 16px',
          backgroundColor: '#161b22',
          borderBottom: '1px solid #30363d',
          gap: '12px',
          flexWrap: 'wrap'
        }}
      >
        {/* Drawing Tools */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            onClick={() => setActiveTool('select')}
            title="Selection / Transform (تحديد وتحريك)"
            style={{
              padding: '6px 10px',
              backgroundColor: activeTool === 'select' ? '#1f6feb' : '#21262d',
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <MousePointer size={16} />
            <span style={{ fontSize: '13px' }}>تحديد</span>
          </button>

          <button
            onClick={handleAddRect}
            title="Add Rectangle (إضافة مستطيل)"
            style={{
              padding: '6px 10px',
              backgroundColor: '#21262d',
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <Square size={16} />
            <span style={{ fontSize: '13px' }}>مستطيل</span>
          </button>

          <button
            onClick={handleAddCircle}
            title="Add Circle (إضافة دائرة)"
            style={{
              padding: '6px 10px',
              backgroundColor: '#21262d',
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <Circle size={16} />
            <span style={{ fontSize: '13px' }}>دائرة</span>
          </button>

          <button
            onClick={handleAddText}
            title="Add Text / Logo Engraving (إضافة نص أو نقش)"
            style={{
              padding: '6px 10px',
              backgroundColor: '#21262d',
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <Type size={16} />
            <span style={{ fontSize: '13px' }}>نص / شعار</span>
          </button>
        </div>

        {/* Laser Layer Mode Selection */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ fontSize: '12px', color: '#8b949e' }}>طبقة الليزر:</span>
          <button
            onClick={() => setSelectedLayer('cut')}
            style={{
              padding: '4px 8px',
              borderRadius: '4px',
              border: selectedLayer === 'cut' ? '2px solid #ff4444' : '1px solid #30363d',
              backgroundColor: '#21262d',
              color: '#ff4444',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 'bold'
            }}
          >
            قص (Cut · Red)
          </button>
          <button
            onClick={() => setSelectedLayer('score')}
            style={{
              padding: '4px 8px',
              borderRadius: '4px',
              border: selectedLayer === 'score' ? '2px solid #3399ff' : '1px solid #30363d',
              backgroundColor: '#21262d',
              color: '#3399ff',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 'bold'
            }}
          >
            تعليم (Score · Blue)
          </button>
          <button
            onClick={() => setSelectedLayer('engrave')}
            style={{
              padding: '4px 8px',
              borderRadius: '4px',
              border: selectedLayer === 'engrave' ? '2px solid #aaaaaa' : '1px solid #30363d',
              backgroundColor: '#21262d',
              color: '#ffffff',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 'bold'
            }}
          >
            حفر (Engrave · Black)
          </button>
        </div>

        {/* Modification & Ungroup Tools */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            onClick={handleDecompose}
            disabled={selectionCount === 0}
            title="Decompose / Ungroup (تفكيك مسار أو مجموعة)"
            style={{
              padding: '6px 10px',
              backgroundColor: selectionCount > 0 ? '#238636' : '#21262d',
              opacity: selectionCount > 0 ? 1 : 0.5,
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: selectionCount > 0 ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <Ungroup size={16} />
            <span style={{ fontSize: '13px' }}>تفكيك (Ungroup)</span>
          </button>

          <button
            onClick={handleDelete}
            disabled={selectionCount === 0}
            title="Delete Selected (حذف العنصر)"
            style={{
              padding: '6px 10px',
              backgroundColor: selectionCount > 0 ? '#da3633' : '#21262d',
              opacity: selectionCount > 0 ? 1 : 0.5,
              border: '1px solid #30363d',
              borderRadius: '6px',
              color: '#fff',
              cursor: selectionCount > 0 ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            <Trash2 size={16} />
          </button>
        </div>

        {/* Zoom & View Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            onClick={() => handleZoom(1.2)}
            title="Zoom In"
            style={{ padding: '6px', backgroundColor: '#21262d', border: '1px solid #30363d', borderRadius: '4px', color: '#fff', cursor: 'pointer' }}
          >
            <ZoomIn size={15} />
          </button>
          <button
            onClick={() => handleZoom(0.8)}
            title="Zoom Out"
            style={{ padding: '6px', backgroundColor: '#21262d', border: '1px solid #30363d', borderRadius: '4px', color: '#fff', cursor: 'pointer' }}
          >
            <ZoomOut size={15} />
          </button>
          <button
            onClick={handleResetZoom}
            title="Fit to Bed"
            style={{ padding: '6px', backgroundColor: '#21262d', border: '1px solid #30363d', borderRadius: '4px', color: '#fff', cursor: 'pointer' }}
          >
            <Maximize2 size={15} />
          </button>
          <span style={{ fontSize: '11px', color: '#8b949e', marginLeft: '4px' }}>
            {Math.round(zoomLevel * 100)}%
          </span>
        </div>

        {/* Export Buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={handleExportSvg}
            style={{
              padding: '6px 12px',
              backgroundColor: '#1f6feb',
              border: 'none',
              borderRadius: '6px',
              color: '#fff',
              fontWeight: '600',
              fontSize: '13px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <Download size={15} />
            <span>تصدير SVG 1:1</span>
          </button>

          <button
            onClick={handleExportDxf}
            style={{
              padding: '6px 12px',
              backgroundColor: '#e3b341',
              border: 'none',
              borderRadius: '6px',
              color: '#1a1a1a',
              fontWeight: '700',
              fontSize: '13px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <FileCode size={15} />
            <span>AutoCAD DXF R12</span>
          </button>
        </div>
      </div>

      {/* Coordinate & Size Status Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '4px 16px',
          backgroundColor: '#0d1117',
          borderBottom: '1px solid #21262d',
          fontSize: '11px',
          color: '#8b949e',
          fontFamily: 'JetBrains Mono, monospace'
        }}
      >
        <div>
          طاولة القص الافتراضية (Laser Bed): <strong style={{ color: '#58a6ff' }}>{bedWidthMm} × {bedHeightMm} mm</strong>
          {rawSvg && (
            <span style={{ marginLeft: 12, color: '#3fb950', fontWeight: 700 }}>
              RAW ENGINE SVG · 1:1 mm (Fabric.js) · {countSvgParts(rawSvg)} parts
            </span>
          )}
        </div>
        {activeObjectInfo && (
          <div>
            العنصر المحدد: X: {activeObjectInfo.x}mm | Y: {activeObjectInfo.y}mm | العرض: {activeObjectInfo.w}mm | الارتفاع: {activeObjectInfo.h}mm
          </div>
        )}
      </div>

      {/* Interactive Canvas Viewport */}
      <div
        style={{
          flex: 1,
          overflow: 'auto',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: '20px',
          backgroundColor: '#090d13',
          position: 'relative'
        }}
      >
        <div
          style={{
            border: '2px dashed #30363d',
            boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
            position: 'relative'
          }}
        >
          <canvas ref={canvasRef} />
        </div>
      </div>
    </div>
  );
};
