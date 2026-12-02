/**
 * Elnagar Print Laser Studio — Arabic Workshop Localization Layer
 *
 * Maps raw `boxes.py` parameter keys (x, burn, FingerJoint_play, …) into the
 * clear, practical Arabic a laser-cutting workshop operator actually uses.
 *
 * Layers, in priority order:
 *   1. EXACT dictionary — the high-traffic keys, hand-written AR label + help.
 *   2. PREFIX dictionary — module settings groups (Hinge_*, Lid_*, Flex_*…).
 *   3. Token fallback — split on `_`/CamelCase, translate each geometry word,
 *      so even generator-specific keys read naturally in Arabic.
 *
 * The raw English key is NEVER the main label in Arabic mode; it survives only
 * as a subtle hover tooltip (`title`) for power users who read the boxes.py
 * documentation.
 */

// ─── Shapes ──────────────────────────────────────────────────────────────────

export interface BoxParamLocale {
  /** Main label shown in the UI (Arabic). */
  label: string;
  /** Helper description shown under the control (Arabic). */
  help: string;
}

// ─── 1. Exact dictionary: core dimensions, laser & layout ────────────────────

const EXACT: Record<string, BoxParamLocale> = {
  // Core dimensions & laser
  x: {
    label: 'العرض (مم)',
    help: 'العرض الداخلي للصندوق بالمليمتر (أو الخارجي عند تفعيل المقاس الخارجي)',
  },
  y: {
    label: 'العمق (مم)',
    help: 'العمق الداخلي للصندوق بالمليمتر',
  },
  h: {
    label: 'الارتفاع (مم)',
    help: 'الارتفاع الداخلي للصندوق بالمليمتر',
  },
  sx: {
    label: 'عرض الخانات (مم)',
    help: 'مقاسات عرض الخانات/التقسيمات الأفقية',
  },
  sy: {
    label: 'عمق الخانات (مم)',
    help: 'مقاسات عمق الخانات/التقسيمات الرأسية',
  },
  sh: {
    label: 'ارتفاع الأدوار / الأدراج (مم)',
    help: 'ارتفاع كل صف أو درج بالمليمتر',
  },
  thickness: {
    label: 'سُمك الخامة (مم)',
    help: 'سُمك لوح الخشب أو الأكريليك الفعلي',
  },
  burn: {
    label: 'تعويض حرق الليزر / الكيرف (مم)',
    help: 'قيمة أكبر = تعشيق أضيق وأمسك (الافتراضي 0.15 مم)',
  },
  outside: {
    label: 'احتساب المقاسات من الخارج',
    help: 'تفعيل هذا الخيار يجعل العرض والعمق والارتفاع مقاسات خارجية للصندوق',
  },
  n: {
    label: 'عدد الأضلاع / الخانات',
    help: 'عدد الأضلاع أو التقسيمات حسب نوع المولد',
  },

  // Edges, tops & layout
  bottom_edge: {
    label: 'شكل حافة القاعدة السفلية',
    help: 'نوع التعشيق أو الحافة في أسفل الصندوق',
  },
  top_edge: {
    label: 'شكل الحافة العلوية / الغطاء',
    help: 'نوع الحافة أو الغطاء في أعلى الصندوق',
  },
  top: {
    label: 'نوع الغطاء العلوي',
    help: 'شكل وطريقة إغلاق الغطاء العلوي',
  },
  labels: {
    label: 'طباعة أسماء القطع (نقش)',
    help: 'إضافة أسماء توضيحية محفورة على القطع عند توفرها',
  },
  reference: {
    label: 'شريط معايرة المقاس (مم)',
    help: 'مستطيل اختبار مقاس (0 = مخفي، وهو الأفضل للقص المباشر)',
  },
  tabs: {
    label: 'وصلات تثبيت القطع (مم)',
    help: 'وصلات صغيرة تمنع سقوط القطع أثناء القص (0 = قص كامل بدون وصلات)',
  },
  inner_corners: {
    label: 'شكل الزوايا الداخلية',
    help: 'طريقة تفريغ الزوايا الداخلية للتعشيق',
  },
  spacing: {
    label: 'المسافة بين القطع',
    help: 'الفراغ بين القطع على اللوح (مضاعفات سُمك الخامة)',
  },
  debug: {
    label: 'وضع الفحص الهندسي',
    help: 'إظهار خطوط مساعدة للفحص فقط (أبقِه مغلقاً للقص)',
  },

  // Finger joint settings
  FingerJoint_style: {
    label: 'نمط أسنان التعشيق',
    help: 'الشكل الهندسي لأسنان التعشيق',
  },
  FingerJoint_surroundingspaces: {
    label: 'مسافة الأمان عند الأطراف',
    help: 'المسافة الفارغة قبل أول سن تعشيق (بمضاعفات سُمك الخامة)',
  },
  FingerJoint_bottom_lip: {
    label: 'بروز الشفة السفلية',
    help: 'طول الجزء البارز أسفل القاعدة (بمضاعفات السُمك)',
  },
  FingerJoint_edge_width: {
    label: 'عرض الحافة حول الفتحات',
    help: 'المسافة الإضافية حول فتحات التعشيق',
  },
  FingerJoint_extra_length: {
    label: 'طول إضافي للأسنان',
    help: 'زيادة طول أسنان التعشيق للخارج',
  },
  FingerJoint_finger: {
    label: 'عرض سن التعشيق',
    help: 'عرض كل سن تعشيق (بمضاعفات سُمك الخامة)',
  },
  FingerJoint_play: {
    label: 'خلوص / راحة التعشيق',
    help: 'فراغ إضافي لتسهيل دخول الأسنان في الفتحات',
  },
  FingerJoint_space: {
    label: 'المسافة بين الأسنان',
    help: 'الفراغ بين كل سن وآخر (بمضاعفات سُمك الخامة)',
  },
  FingerJoint_width: {
    label: 'عرض شريط التعشيق',
    help: 'عرض منطقة التعشيق في الزوايا',
  },

  // Standalone geometry params common across generators
  angle: {
    label: 'زاوية الميل',
    help: 'زاوية الميل بالمدرجات حسب نوع القطعة',
  },
  radius: {
    label: 'نصف القطر (مم)',
    help: 'نصف قطر التدوير أو الانحناء بالمليمتر',
  },
  diameter: {
    label: 'القطر (مم)',
    help: 'قطر الجزء الدائري بالمليمتر',
  },
  front_height: {
    label: 'الارتفاع الأمامي (مم)',
    help: 'ارتفاع الواجهة الأمامية بالمليمتر',
  },
  back_height: {
    label: 'الارتفاع الخلفي (مم)',
    help: 'ارتفاع الواجهة الخلفية بالمليمتر',
  },
  drawer_height: {
    label: 'ارتفاع الدرج (مم)',
    help: 'ارتفاع الدرج الداخلي بالمليمتر',
  },
  rows: {
    label: 'عدد الصفوف',
    help: 'كم صف يتم تقسيمه رأسياً',
  },
  cols: {
    label: 'عدد الأعمدة',
    help: 'كم عمود يتم تقسيمه أفقياً',
  },

  // Common hardware / fixture params seen across the library
  num: { label: 'العدد', help: 'عدد القطع أو العناصر المتكررة' },
  r: { label: 'نصف القطر (مم)', help: 'نصف قطر الزاوية أو الانحناء' },
  screws: {
    label: 'عدد البراغي',
    help: 'عدد مسامير التجميع المرسومة على القطع',
  },
  hexnuts: { label: 'عدد الصواميل السداسية', help: 'عدد الصواميل السداسية المرسومة' },
  washers: { label: 'عدد الجوامد (البادل)', help: 'عدد الجوامد/البادل المرسومة' },
  bore: { label: 'قطر الثقب (مم)', help: 'قطر ثقب المحور أو البرغي' },
  axle: { label: 'قطر المحور (مم)', help: 'قطر المحور أو المسامير المستديرة' },
  pinpoint: {
    label: 'ثقوب التموضع (مم)',
    help: 'أوتاد صغيرة لتجميع القطع فوق بعضها بدقة',
  },
  play: { label: 'الخلوص (مم)', help: 'فراغ إضافي لتسهيل دخول القطع في بعضها' },
  clearance: { label: 'خلوص الحركة (مم)', help: 'فراغ الحركة المطلوب بين القطع المتحركة' },
  wallthickness: { label: 'سُمك الجدار (مم)', help: 'سُمك جدار القطعة بالمليمتر' },
  // Hardware sets (screws/threads)
  us_screws: {
    label: 'براغي مقاس أمريكي',
    help: 'استخدام مقاسات براغي أمريكية (#/Inch) بدل المترية',
  },
  M_screw: { label: 'قطر البرغي المتري', help: 'قطر مسمار M المستخدم في التجميع' },

  // Console / electronics-box specific flags and dimensions
  removable_backwall: {
    label: 'جدار خلفي قابل للفك',
    help: 'إضافة مزالج تجعل الجدار الخلفي قابلاً للفك دون كسر التعشيق',
  },
  removable_panel: {
    label: 'لوح أمامي قابل للفك',
    help: 'اللوح الأمامي مثبت بوصلات ويمكن فكه بعد القص',
  },
  glued_panel: {
    label: 'لوح يُثبّت باللصق',
    help: 'اللوح يُلصق بدلاً من تثبيته بتعشيق الأصابع',
  },
  outsidemounts: {
    label: 'نقاط تثبيت خارجية',
    help: 'إضافة نقاط تثبيت خارجية (براغي) على جدران الصندوق',
  },
  triangle: {
    label: 'عدد المثلثات',
    help: 'عدد المثلثات الحاملة لغطاء البراغي',
  },
  d1: { label: 'قطر ثقوب الغطاء الداخلية (مم)', help: 'قطر ثقوب براغي الغطاء الداخلية' },
  d2: { label: 'قطر ثقوب براغي الغطاء (مم)', help: 'قطر ثقوب براغي الغطاء الخارجية' },
  d3: { label: 'قطر ثقوب التثبيت (مم)', help: 'قطر ثقوب براغي تثبيت الصندوق بالمكان' },
  holedist: {
    label: 'بُعد الثقوب عن الحافة (مم)',
    help: 'المسافة بين ثقوب البراغي وحافة الجدار',
  },
  stabilizers: {
    label: 'دعامات تثبيت داخلية (مم)',
    help: 'ارتفاع شرائط تُلصق داخل القاعدة للتثبيت',
  },
};

// ─── 2. Prefix dictionary: module settings groups ────────────────────────────

/** Longest prefixes first so `FingerJoint_` wins before `F`. */
const PREFIX_AR: Array<{ prefix: string; label: string }> = [
  { prefix: 'FingerJoint_', label: 'تعشيق الأصابع' },
  { prefix: 'DoveTail_', label: 'تعشيق ذيل الحمامة' },
  { prefix: 'Stackable_', label: 'التكديس' },
  { prefix: 'Handle_', label: 'المقبض' },
  { prefix: 'Click_', label: 'قفل الكبس' },
  { prefix: 'Hinge_', label: 'المفصلة' },
  { prefix: 'Lid_', label: 'الغطاء' },
  { prefix: 'lid_', label: 'الغطاء' },
  { prefix: 'Flex_', label: 'الثني المرن' },
  { prefix: 'Grip_', label: 'فتحة الإصبع' },
];

/** Exact hits for the most-used per-module keys (fallbacks cover the rest). */
Object.assign(EXACT, {
  // Hinge module
  Hinge_axis: { label: 'محور المفصلة', help: 'موضع محور دوران المفصلة' },
  Hinge_grip_length: { label: 'طول قبضة المفصلة', help: 'طول منطقة القبضة في المفصلة (مم)' },
  Hinge_hook_height: { label: 'ارتفاع خطاف المفصلة', help: 'ارتفاع الخطاف الذي يثبت المفصلة (مم)' },
  Hinge_bore: { label: 'قطر ثقب المفصلة (مم)', help: 'قطر الثقب الذي يدخل محور المفصلة' },
  Hinge_studs: { label: 'أوتاد تثبيت المفصلة', help: 'أوتاد صغيرة تُدخل في فتحات التثبيت' },
  Hinge_outset: { label: 'بروز المفصلة', help: 'مقدار بروز المفصلة للخارج (بمضاعفات السُمك)' },
  Hinge_grip: { label: 'قبضة المفصلة', help: 'طول القبضة فوق محور المفصلة' },
  // Lid module
  Lid_lip: { label: 'بروز الغطاء', help: 'عمق حافة الغطاء التي تدخل داخل الصندوق' },
  Lid_height: { label: 'ارتفاع الغطاء', help: 'ارتفاع حافة الغطاء الجانبية' },
  Lid_play: { label: 'خلوص الغطاء', help: 'فراغ إضافي لتسهيل فتح وغلق الغطاء' },
  Lid_angle: { label: 'زاوية انزلاق الغطاء', help: 'زاوية حواف انزلاق الغطاء' },
  // Flex module
  Flex_stretch: {
    label: 'معامل تمدد الثني',
    help: 'نسبة اتساع نمط الثني المرن (0.01 = مضغوط، 1 = مفتوح تماماً)',
  },
  Flex_connection: { label: 'اتصال خطوط الثني', help: 'عرض ربط خطوط الثني بمحيطها (مم)' },
  Flex_spacing: { label: 'تباعد خطوط الثني', help: 'المسافة بين خطوط الثني المرن (مم)' },
  // Stackable module
  Stackable_offset: { label: 'إزاحة التكديس', help: 'المسافة الرأسية بين صناديق مكدسة (مم)' },
  Stackable_bottom_lip: { label: 'بروز قاعدة التكديس', help: 'بروز القاعدة الذي يثبت الصندوق فوق غيره' },
  Stackable_angle: { label: 'زاوية منحدر التكديس', help: 'زاوية الميل التي يثبت بها الصندوق فوق بعضه' },
  // Click-on lid
  Click_angle: { label: 'زاوية قفل الكبس', help: 'زاوية سن القفل التي تنضغط عند الإدخال' },
  Click_radius: { label: 'نصف قطر سن القفل', help: 'نصف قطر رأس سن القفل (مم)' },
  Click_width: { label: 'عرض سن القفل', help: 'عرض سن قفل الكبس (مم)' },
  Click_height: { label: 'ارتفاع سن القفل', help: 'ارتفاع سن قفل الكبس (مم)' },
  // Handle module
  Handle_length: { label: 'طول المقبض (مم)', help: 'طول مقبض الحمل بالمليمتر' },
  Handle_height: { label: 'ارتفاع المقبض (مم)', help: 'ارتفاع المقبض عن السطح' },
  Handle_radius: { label: 'نصف قطر المقبض', help: 'نصف قطر تقويس المقبض (مم)' },
  // Drawer/box extras
  division_rows: { label: 'صفوف التقسيم', help: 'عدد الصفوف داخل المقسم' },
  wall_thickness: { label: 'سُمك الجدار (مم)', help: 'سُمك جدران القطعة بالمليمتر' },
});

// ─── 3. Token fallback dictionary ────────────────────────────────────────────

/** English geometry words → Arabic, for keys not in EXACT/PREFIX. */
const WORD_AR: Record<string, string> = {
  width: 'عرض',
  height: 'ارتفاع',
  depth: 'عمق',
  length: 'طول',
  angle: 'زاوية',
  radius: 'نصف قطر',
  diameter: 'قطر',
  hole: 'فتحة',
  holes: 'فتحات',
  slot: 'خانة',
  slots: 'خانات',
  margin: 'هامش',
  gap: 'فراغ',
  count: 'عدد',
  number: 'رقم',
  size: 'مقاس',
  thickness: 'سُمك',
  wall: 'جدار',
  walls: 'جدران',
  lid: 'غطاء',
  cover: 'غطاء',
  top: 'علوي',
  bottom: 'سفلي',
  front: 'أمامي',
  back: 'خلفي',
  rear: 'خلفي',
  left: 'أيسر',
  right: 'أيمن',
  inner: 'داخلي',
  innermost: 'الأعمق داخلياً',
  outer: 'خارجي',
  outermost: 'الأخارج',
  outside: 'خارجي',
  inside: 'داخلي',
  tray: 'صينية',
  drawer: 'درج',
  shelf: 'رف',
  shelves: 'أرفف',
  divider: 'فاصل',
  dividers: 'فواصل',
  hinge: 'مفصلة',
  handle: 'مقبض',
  grip: 'قبضة',
  finger: 'سن تعشيق',
  fingers: 'أسنان تعشيق',
  joint: 'تعشيق',
  joints: 'تعشيقات',
  edge: 'حافة',
  edges: 'حواف',
  corner: 'زاوية',
  corners: 'زوايا',
  play: 'خلوص',
  space: 'مسافة',
  spaces: 'مسافات',
  spacing: 'تباعد',
  tab: 'وصلة تثبيت',
  tabs: 'وصلات تثبيت',
  burn: 'حرق الليزر',
  kerf: 'كيرف الليزر',
  screw: 'برغي',
  screws: 'براغي',
  nut: 'صامولة',
  nuts: 'صواميل',
  washer: 'جامد',
  bolt: 'مسمار تثبيت',
  pin: 'دبوس',
  pins: 'دبابيس',
  pinpoints: 'ثقوب تموضع',
  bore: 'ثقب',
  axle: 'محور',
  axis: 'محور',
  gear: 'ترس',
  gears: 'تروس',
  wheel: 'عجلة',
  wheels: 'عجلات',
  spring: 'زنبرك',
  springs: 'زنبركات',
  clip: 'مشبك',
  clips: 'مشابك',
  latch: 'مزلاج',
  latches: 'مزالج',
  removable: 'قابل للفك',
  glued: 'مُلصق',
  backwall: 'جدار خلفي',
  stabilizers: 'دعامات تثبيت',
  stabilizer: 'دعامة تثبيت',
  brim: 'حاشية',
  fang: 'سن',
  fangs: 'أنياب',
  mount: 'تثبيت',
  mounting: 'تثبيت',
  mounts: 'نقاط تثبيت',
  lock: 'قفل',
  base: 'قاعدة',
  support: 'دعامة',
  bar: 'شريط',
  strip: 'شريط',
  panel: 'لوح',
  plate: 'لوح',
  frame: 'إطار',
  box: 'صندوق',
  case: 'علبة',
  door: 'باب',
  window: 'نافذة',
  vent: 'فتحة تهوية',
  label: 'تسمية',
  labels: 'تسميات',
  text: 'نص',
  font: 'الخط',
  flex: 'مرونة',
  stretch: 'تمدد',
  stackable: 'قابل للتكديس',
  stacked: 'مكدس',
  offset: 'إزاحة',
  lip: 'بروز',
  flange: 'شفرة',
  head: 'رأس',
  foot: 'قدم',
  side: 'جانب',
  top1: 'علوي',
  extra: 'إضافي',
  additional: 'إضافي',
  additionallength: 'طول إضافي',
  style: 'نمط',
  type: 'نوع',
  mode: 'وضع',
  color: 'لون',
  open: 'مفتوح',
  closed: 'مغلق',
  vertical: 'رأسي',
  horizontal: 'أفقي',
  diagonal: 'قطري',
  spiral: 'حلزوني',
  round: 'دائري',
  square: 'مربع',
  hexagonal: 'سداسي',
  polygon: 'مضلع',
  surface: 'سطح',
  profile: 'مقطع',
  pattern: 'نمط',
  grid: 'شبكة',
  steps: 'درجات',
  stage: 'مرحلة',
  shelfamount: 'عدد الأرفف',
};

// ─── Public helpers ──────────────────────────────────────────────────────────

/** Split a raw key into lowercase tokens: underscores + camelCase + digits. */
function tokenize(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map((tok) => tok.trim().toLowerCase())
    .filter(Boolean);
}

/** Translate a token list; returns null when nothing at all translated. */
function translateTokens(tokens: string[]): string | null {
  let hits = 0;
  const parts = tokens.map((tok) => {
    const word = WORD_AR[tok];
    if (word) {
      hits++;
      return word;
    }
    return tok; // keep rare tokens readable instead of dropping them
  });
  if (hits === 0) return null;
  return parts.join(' ');
}

/**
 * Arabic label for a parameter key, or `null` when nothing translated
 * (the caller then falls back to the raw key).
 */
export function arabicParamLabel(key: string): string | null {
  const exact = EXACT[key];
  if (exact) return exact.label;

  // Module prefix (longest match first)
  for (const { prefix, label } of PREFIX_AR) {
    if (label && key.startsWith(prefix)) {
      const suffix = translateTokens(tokenize(key.slice(prefix.length)));
      if (suffix) return `${label}: ${suffix}`;
      return label;
    }
  }

  return translateTokens(tokenize(key));
}

/** Arabic label + help for a parameter key, or `null` when untranslated. */
export function arabicParam(key: string): BoxParamLocale | null {
  const exact = EXACT[key];
  if (exact) return exact;

  const label = arabicParamLabel(key);
  if (!label) return null;

  // Reuse an exact entry's help when only the help was missing; otherwise a
  // generic but honest Arabic hint — the raw English help stays in `title`.
  for (const { prefix, label: pl } of PREFIX_AR) {
    if (pl && key.startsWith(prefix)) {
      return { label, help: `خاصية ${pl} — اضبطها حسب حاجة المشغول` };
    }
  }
  return { label, help: 'اضبط هذه القيمة حسب حاجة التصميم' };
}

// ─── Choice (dropdown value) translations ────────────────────────────────────

const INNER_CORNERS_AR: Record<string, string> = {
  loop: 'تفريغ دائري (Loop)',
  corner: 'زاوية حادة (Corner)',
  backarc: 'قوس خلفي (Backarc)',
};

const FINGER_STYLE_AR: Record<string, string> = {
  rectangular: 'مستطيل قياسي',
  springs: 'مرن بضغط (Springs)',
  barbs: 'بسنون تثبيت (Barbs)',
  snap: 'كبس (Snap)',
};

/** Edge letters for `top` / `*_edge` params (boxes.py edge alphabet). */
const EDGE_AR: Record<string, string> = {
  none: 'بدون غطاء / مفتوح',
  e: 'حافة مسطحة',
  E: 'حافة مسطحة خارجية',
  F: 'تعشيق خارجي',
  f: 'تعشيق داخلي',
  h: 'فتحات تعشيق',
  s: 'قابل للتكديس (Stackable)',
  c: 'غطاء كبس',
  L: 'غطاء منزلق',
  i: 'مفصلة مدمجة',
  k: 'قفل كبس',
  v: 'مفصلة عمودية',
  P: 'أوتاد تثبيت (Pins)',
  j: 'حافة متصلة',
  S: 'فتحة انزلاق',
};

const GENERIC_CHOICE_AR: Record<string, string> = {
  none: 'بدون',
  wood: 'خشب',
  true: 'نعم',
  false: 'لا',
};

/**
 * Arabic display text for a dropdown value, or `null` to show the raw value.
 * The underlying value sent to the Python engine is NEVER changed.
 */
export function translateChoice(paramName: string, value: string): string | null {
  const generic = GENERIC_CHOICE_AR[value];
  if (generic) return generic;

  if (paramName === 'inner_corners') return INNER_CORNERS_AR[value] ?? null;
  if (paramName === 'FingerJoint_style' || /_style$/i.test(paramName)) {
    return FINGER_STYLE_AR[value] ?? null;
  }
  // top / top_edge / bottom_edge / Lid_top_edge / x_bottom_edge …
  if (paramName === 'top' || /(^|_)(top|bottom)_edge$/i.test(paramName)) {
    if (value in EDGE_AR) return EDGE_AR[value];
    // Any remaining edge letter still gets a readable Arabic wrapper.
    return /^[A-Za-z]$/.test(value) ? `حافة (${value})` : null;
  }
  return null;
}

// ─── Known boolean parameters (UI fallback for stale schemas) ────────────────

/**
 * boxes.py `store_true` flags that historically arrived mis-typed as numbers
 * from a cached schema. ParamControl treats these as toggles regardless of
 * the parsed `type`.
 */
export const KNOWN_BOOLEAN_PARAM_KEYS: ReadonlySet<string> = new Set([
  'outside',
  'labels',
  'debug',
  'symmetric',
  'move_to_origin',
  'us_screws',
]);
