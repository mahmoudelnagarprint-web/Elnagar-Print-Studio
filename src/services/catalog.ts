/**
 * Elnagar Print Laser Studio - Unified Generator Catalog Model
 *
 * Merges the native TypeScript generators (src/generators/) and the
 * Python-engine generators (via Electron IPC) into one searchable,
 * categorized catalog. Pure data/logic — no React here.
 */

import type { GeneratorType } from '../generators';
import { generatorLabels } from '../generators';
import type { EngineCategory } from './engine-types';

// ─── Unified Categories ──────────────────────────────────────────────────────

export type CatalogCategory =
  | 'standard'    // Standard Boxes
  | 'hinged'      // Hinged / Sliding
  | 'drawers'     // Drawers / Dividers
  | 'flex'        // Flex / Curved
  | 'letters'     // Letters / Decor
  | 'frames'      // Frames / Stands
  | 'gears'       // Gears / Mechanical
  | 'organizers'; // Organizers

export const CATEGORY_ORDER: CatalogCategory[] = [
  'standard', 'hinged', 'drawers', 'flex', 'letters', 'frames', 'gears', 'organizers',
];

export const CATEGORY_LABELS: Record<CatalogCategory, { en: string; ar: string }> = {
  standard:   { en: 'Standard Boxes',     ar: 'صناديق قياسية' },
  hinged:     { en: 'Hinged / Sliding',   ar: 'مفصلات وأغطية منزلقة' },
  drawers:    { en: 'Drawers / Dividers', ar: 'أدراج وقواطع' },
  flex:       { en: 'Flex / Curved',      ar: 'مرن ومنحنٍ' },
  letters:    { en: 'Letters / Decor',    ar: 'حروف وديكور' },
    frames:    { en: 'Frames / Custom',    ar: 'براويز وتابلوهات' },
  gears:      { en: 'Gears / Mechanical', ar: 'تروس وأجزاء ميكانيكية' },
  organizers: { en: 'Organizers',         ar: 'منظمات وتخزين' },
};

// ─── Catalog Entry ───────────────────────────────────────────────────────────

export interface CatalogEntry {
  /** Stable id: `native:<type>` or `python:<Name>` */
  id: string;
  kind: 'native' | 'python';
  category: CatalogCategory;
  /** Display labels (bilingual) */
  label: { en: string; ar: string };
  /** Short description (bilingual) */
  description: { en: string; ar: string };
  /** Extra search terms (lowercase) */
  keywords: string[];
  /** Set for native entries */
  nativeType?: GeneratorType;
  /** Set for Python-engine entries (CLI generator name) */
  pythonName?: string;
  /** Temporarily quarantined while its geometry is rebuilt. */
  underMaintenance?: boolean;
}

// ─── Native Entries ──────────────────────────────────────────────────────────

const NATIVE_META: Record<GeneratorType, {
  category: CatalogCategory;
  descEn: string;
  descAr: string;
  keywords: string[];
}> = {
  box: {
    category: 'standard',
    descEn: 'Finger-jointed box with optional lid',
    descAr: 'صندوق بتعشيق أصابع مع غطاء اختياري',
    keywords: ['box', 'finger', 'joint', 'صندوق', 'تعشيق'],
  },
  dividers: {
    category: 'drawers',
    descEn: 'Grid compartments with half-lap dividers',
    descAr: 'مقصورات شبكية بقواطع نصف تداخل',
    keywords: ['grid', 'divider', 'compartment', 'شبكة', 'قاطع', 'منظم'],
  },
  letters: {
    category: 'letters',
    descEn: '3D channel letters from font outlines',
    descAr: 'حروف مجسمة ثلاثية الأبعاد من خطوط الكتابة',
    keywords: ['letter', 'text', 'font', 'sign', 'حرف', 'نص', 'شعار'],
  },
  rounded: {
    category: 'flex',
    descEn: 'Box with rounded corners (curved walls)',
    descAr: 'صندوق بأركان مدورة وجدران منحنية',
    keywords: ['rounded', 'corner', 'curve', 'مدور', 'منحنى'],
  },
  trapezoidal: {
    category: 'standard',
    descEn: 'Tapered trapezoidal box',
    descAr: 'صندوق منحرم مائل الجوانب',
    keywords: ['trapezoid', 'taper', 'angled', 'منحرم', 'مائل'],
  },
  sliding: {
    category: 'hinged',
    descEn: 'Box with a sliding lid',
    descAr: 'صندوق بغطاء منزلق',
    keywords: ['sliding', 'lid', 'منزلق', 'غطاء'],
  },
  eye_hinge: {
    category: 'hinged',
    descEn: 'Box with eye (loop) hinges',
    descAr: 'صندوق بمفصلات العين',
    keywords: ['eye', 'hinge', 'مفصل', 'عين'],
  },
  cajonera: {
    category: 'drawers',
    descEn: 'Drawer cabinet (cajonera) with dividers',
    descAr: 'خزانة أدراج متعددة مع قواطع',
    keywords: ['drawer', 'cajonera', 'cabinet', 'درج', 'أدراج', 'خزانة'],
  },
  hexagonal: {
    category: 'standard',
    descEn: 'Six-sided hexagonal box',
    descAr: 'صندوق مسدس بستة جوانب',
    keywords: ['hexagon', 'hexagonal', 'six', 'مسدس', 'سداسي'],
  },
  integrated_hinge: {
    category: 'hinged',
    descEn: 'Box with integrated finger hinge',
    descAr: 'صندوق بمفصل أصابع متكامل',
    keywords: ['integrated', 'hinge', 'finger', 'مفصل', 'متكامل'],
  },
  flex_box: {
    category: 'flex',
    descEn: 'Flex box with living hinge',
    descAr: 'صندوق مرن بمفصل حي',
    keywords: ['flex', 'living', 'hinge', 'مرن', 'حي'],
  },
  shape2box: {
    category: 'standard',
    descEn: 'Any uploaded shape or SVG turned into a real 3D box',
    descAr: 'حوّل أي صورة أو SVG إلى صندوق مجسم قابل للقص',
    keywords: [
      'shape', 'custom', 'svg', 'image', 'upload', 'trace', 'freeform',
      'شكل', 'مخصص', 'صورة', 'رفع', 'تتبع', 'حر',
    ],
  },
  'desk-organizer': {
    category: 'organizers',
    descEn: 'Modular sloped desk organizer: file bays, shelves, shelf-to-drawer, bottom drawers and pen modules',
    descAr: 'منظم مكتب مائل متعدد الوحدات: خانات ملفات وأرفف وتحويل أرفف لأدراج وأدراج سفلية ووحدات أقلام',
    keywords: [
      'desk', 'organizer', 'file', 'shelf', 'drawer', 'pen', 'stationery', 'office',
      'منظم', 'مكتب', 'ملفات', 'أرفف', 'أدراج', 'أقلام', 'مكتبية',
    ],
  },
  'collage-frame': {
    category: 'frames',
    descEn: 'Parametric multi-photo collage wall frames & tableaux (boolean-welded)',
    descAr: 'براويز وتابلوهات صور متعددة بقياسات حرة وملحومة كقطعة واحدة',
    keywords: [
      'collage', 'frame', 'tableau', 'photo', 'picture', 'wall', 'arabic', 'text', 'svg',
      'برواز', 'تابلو', 'صور', 'كولاج', 'حائط', 'كلام', 'خط', 'عربي',
    ],
  },
  'quad-lantern': {
    category: 'standard',
    descEn: '4–6 sided 3-tier Ramadan lantern with 3 locking plates and hanging ring',
    descAr: 'فانوس رمضان ثلاثي الطوابق (4–6 أضلاع) بثلاثة ألواح تعشيق وحلقة تعليق',
    keywords: [
      'lantern', 'ramadan', 'fanous', '4', '5', '6', 'sided', 'tier', 'svg', 'custom',
      'فانوس', 'رمضان', 'مخصص', 'رباعي', 'خماسي', 'سداسي',
    ],
  },
  'serving-tray': {
    category: 'drawers',
    descEn: 'Parametric serving tray with cell lids, tissue drawer/hinged bay and engraved walls',
    descAr: 'صينية تقديم بخلية أغطية ودرج مناديل أو غطاء مفصلي وجدران منقوشة',
    keywords: [
      'tray', 'serving', 'hospitality', 'tissue', 'drawer', 'lid', 'acrylic',
      'صينية', 'تقديم', 'ضيافة', 'مناديل', 'درج', 'غطاء', 'أكريليك',
    ],
  },
  'gift-box': {
    category: 'drawers',
    descEn: 'Luxury gift & happiness box: hinged lid, French/single doors, 5-piece sliding drawers and gold acrylic overlay plaques',
    descAr: 'بوكس السعادة والهدايا: غطاء مفصلي وأبواب فرنسية أو مفردة وأدراج منزلقة خمسية ولوحات أكريليك ذهبية',
    keywords: [
      'gift', 'happiness', 'luxury', 'box', 'drawer', 'door', 'hinge', 'lid',
      'gold', 'acrylic', 'plaque', 'heart', 'photo', 'هدية', 'سعادة', 'بوكس',
      'درج', 'باب', 'غطاء', 'ذهبي', 'أكريليك', 'قلب', 'صور',
    ],
  },
  'kitchen-towel': {
    category: 'organizers',
    descEn: 'Kitchen paper towel & spice organizer: 4 wall/counter archetypes, zero-hardware wooden X-spindle, 5-piece sliding drawers and a multi-SVG engraving studio',
    descAr: 'حامل مناديل المطبخ ومنظم التوابل: ٤ نماذج جدارية وكاونتر، عمود خشبي صليبي بدون مسامير، أدراج منزلقة خمسية واستوديو نقش متعدد الـ SVG',
    keywords: [
      'kitchen', 'towel', 'paper', 'roll', 'spice', 'organizer', 'holder', 'drawer',
      'x-spindle', 'wall', 'counter', 'svg', 'decor',
      'مطبخ', 'مناديل', 'رول', 'ورق', 'توابل', 'منظم', 'حامل', 'أدراج', 'درج',
      'جداري', 'كاونتر', 'زخرفة', 'نقش',
    ],
  },
  'ramadan-crescent': {
    category: 'frames',
    descEn: 'Ramadan crescent & rotating hexagonal lantern: hollow crescent, 6 RPM turntable, 3-tier lantern, stadium base with 1–2 drawers and a multi-SVG decoration studio',
    descAr: 'هلال رمضان والفانوس السداسي الدوّار: هلال مجوّف وقاعدة دوران ٦ لفات/دقيقة وفانوس ثلاثي الطوابق وقاعدة مدرّجة بدرج أو درجين واستوديو زخارف متعدد الـ SVG',
    keywords: [
      'ramadan', 'crescent', 'hilal', 'lantern', 'fanous', 'rotating', 'turntable', 'drawer',
      'svg', 'decor', 'acrylic', 'engrave', 'رمضان', 'هلال', 'فانوس', 'دوّار', 'دوار',
      'قاعدة', 'درج', 'زخرفة', 'نقش', 'أكريليك', 'مخصص',
    ],
  },
  'house-box': {
    category: 'hinged',
    descEn: 'Wooden house gift box & illuminated photo cottage: hinged gable roof (0–95°), swinging front hasp latch, flanged through-mortise base, protruding white acrylic window frames, scalloped eaves, roof photo window with retention bezel and warm LED preview',
    descAr: 'بوكس هدايا البيت وأباجورة الكوخ المضيئة: سقف جملوني مفصلي (٠–٩٥°)، قفل أمامي خشبي متأرجح، قاعدة مدرجة بألسنة عبرية، إطارات نوافذ أكريليك بيضاء بارزة، حواف سقف مموجة، نافذة صورة على السقف مع برواز تثبيت ومعاينة إضاءة دافئة',
    keywords: [
      'house', 'cottage', 'village', 'gift', 'box', 'lamp', 'night', 'light', 'led',
      'roof', 'gable', 'hinge', 'latch', 'hasp', 'window', 'door', 'photo', 'frame',
      'acrylic', 'scalloped', 'stencil', 'heart', 'valentine', 'svg',
      'بيت', 'كوخ', 'بوكس', 'هدية', 'أباجورة', 'إضاءة', 'سقف', 'جملون', 'مفصلي',
      'قفل', 'شباك', 'نافذة', 'باب', 'صورة', 'برواز', 'أكريليك', 'موجة', 'قلب',
      'فالنتين', 'زخرفة',
    ],
  },
  'perpetual-calendar': {
    category: 'organizers',
    descEn: 'Perpetual wooden calendar: 7 commercial presets, English / Arabic / Hijri label sets, an interactive 3D date picker, movable acrylic rings and captive sliders, and an uploaded SVG logo zone',
    descAr: 'تقويم خشبي دائم: ٧ نماذج تجارية، مجموعات نصوص إنجليزية وعربية وهجرية، منتقي تاريخ تفاعلي في 3D، حلقات أكريليك متحركة ومنزلقات أسيرة، ومنطقة لوجو SVG مرفوعة',
    keywords: [
      'calendar', 'perpetual', 'wooden', 'date', 'month', 'weekday', 'ring', 'slider',
      'hijri', 'arabic', 'english', 'desk', 'wall', 'svg', 'logo', 'acrylic',
      'تقويم', 'خشبي', 'دائم', 'حلقة', 'منزلق', 'هجري', 'أيام', 'شهور', 'تاريخ',
      'مكتبي', 'جداري', 'أكريليك', 'لوجو', 'منظم',
    ],
  },
};

/** Build catalog entries for all native TypeScript generators. */
export function buildNativeEntries(): CatalogEntry[] {
  return (Object.keys(generatorLabels) as GeneratorType[]).map((type) => {
    const meta = NATIVE_META[type];
    const label = generatorLabels[type];
    return {
      id: `native:${type}`,
      kind: 'native',
      category: meta.category,
      label,
      description: { en: meta.descEn, ar: meta.descAr },
      keywords: meta.keywords,
      nativeType: type,
      // All native generators are rebuilt on the verified centered-panel core
      // and geometry-verified — none remain quarantined.
      underMaintenance: false,
    };
  });
}

// ─── Python Engine Classification ────────────────────────────────────────────

/**
 * Classify a Python-engine generator into a unified category.
 * Name-based rules take priority; the engine's own category is the fallback.
 */
export function classifyPythonGenerator(name: string, engineCategory: string): CatalogCategory {
  const n = name.toLowerCase();
  const cat = engineCategory.toLowerCase();

  // Gears / mechanical parts & samples
  if (/gear|planetary|pulley|rotary|robotarm|linkage|knob|spool|stachel|sphere|platonic|organpipe|nema|beam|edges|burntest|filltest|flextest|jointpanel|holdfast|clamp|cutjig|drillgauge|ramp|hole|frontpanel|pattern|rectangularwall|triangularwall/.test(n)) {
    return 'gears';
  }
  // Letters / decor / games
  if (/desksign|bottletag|sevensegment|trafficlight|castle|royalgame|tetris|jigsaw|clock|nightlight|lamp|birdhouse|shoe|heartbox|matrix|kamishibai|arcade|atreus|otto|coffin|dicetower/.test(n)) {
    return 'letters';
  }
  // Wall-mounted organizers (before trays/frames so Wall*Tray lands here)
  if (/^wall|skadis|keyholder|hook|stackablebin|bintray|dinrail|dispenser/.test(n)) {
    return 'organizers';
  }
  // Hinged / sliding mechanisms
  if (/hinge|sliding|bayonet|piratechest|shutter|doubleflexdoor|breadbox|dicebox|coinbank|chest/.test(n)) {
    return 'hinged';
  }
  // Drawers / dividers / tray inserts
  if (/tray|insert|divider|compartment|gridfinity|hobbycase|silverware|bricksorter|notesholder|smallparts|slanted|penholder|drillbox/.test(n)) {
    return 'drawers';
  }
  // Frames / stands / shelves / holders
  if (/frame|shadowbox|display|bookholder|phoneholder|laptopstand|drillstand|shelf|winerack|spicesrack|discrack|cardholder|magazine|folder|capsule|canstorage|bottlestack|rollholder|paintstorage|microrack|skiff|holder/.test(n)) {
    return 'frames';
  }
  // Flex / curved
  if (/flex|rounded|ubox/.test(n)) {
    return 'flex';
  }

  // Fallback: map the engine's own category names
  if (cat.includes('flex')) return 'flex';
  if (cat.includes('tray') || cat.includes('drawer')) return 'drawers';
  if (cat.includes('shelf') || cat.includes('shelves')) return 'frames';
  if (cat.includes('wall')) return 'organizers';
  if (cat.includes('parts') || cat.includes('hole') || cat.includes('unstable')) return 'gears';
  return 'standard';
}

/** Build catalog entries from the Python engine's category list. */
export function buildPythonEntries(categories: EngineCategory[]): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const cat of categories) {
    for (const gen of cat.generators) {
      if (seen.has(gen.name)) continue;
      seen.add(gen.name);
      entries.push({
        id: `python:${gen.name}`,
        kind: 'python',
        category: classifyPythonGenerator(gen.name, cat.category),
        label: { en: gen.name, ar: gen.name },
        description: { en: gen.description || '', ar: gen.description || '' },
        keywords: [gen.name.toLowerCase(), cat.category.toLowerCase()],
        pythonName: gen.name,
      });
    }
  }
  return entries;
}

// ─── Search ──────────────────────────────────────────────────────────────────

/** Instant multi-field search across both languages. */
export function filterEntries(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const terms = q.split(/\s+/);
  return entries.filter((e) => {
    const haystack = [
      e.label.en, e.label.ar,
      e.description.en, e.description.ar,
      e.pythonName ?? '', e.nativeType ?? '',
      ...e.keywords,
    ].join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Group entries by unified category, preserving CATEGORY_ORDER. */
export function groupByCategory(entries: CatalogEntry[]): Map<CatalogCategory, CatalogEntry[]> {
  const map = new Map<CatalogCategory, CatalogEntry[]>();
  for (const cat of CATEGORY_ORDER) map.set(cat, []);
  for (const e of entries) map.get(e.category)!.push(e);
  return map;
}