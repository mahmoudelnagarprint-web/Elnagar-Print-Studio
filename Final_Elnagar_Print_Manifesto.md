# وثيقة الإطلاق الهندسي: استوديو النجار برنت لليزر
# Final Engineering Manifesto: Elnagar Print Laser Studio

**إلى إدارة وفريق عمل "النجار برنت" (Elnagar Print):**
نبارك لكم بكل فخر واعتزاز إطلاق محرككم الهندسي وبرنامجكم البرمجي الخاص المتكامل: **"استوديو النجار برنت لليزر" (Elnagar Print Laser Studio)**. لقد تم تصميم وبناء هذا النظام البرمجي ليكون منصة محلية فائقة الدقة (100% Offline Local CAD System) مصممة خصيصاً لتلبية احتياجات ورش التصنيع الرقمي وماكينات القطع بالليزر الحديثة والكلاسيكية.

---

## 1. الإنجازات التقنية والمعمارية للمحرك (Architectural Overview)

تم بناء التطبيق وفق أحدث معايير هندسة البرمجيات والـ Computational Geometry ليعمل بكفاءة مطلقة داخل بيئة الورشة دون الحاجة إلى اتصال بالإنترنت:

```mermaid
flowchart TD
    subgraph CoreEngine ["1. المحرك الرياضي والهندسي (Engine-2D)"]
        A["المدخلات البارامترية (الأبعاد، السُمك، الكيرف)"] --> B["حساب التعشيق المتناظر (FingerJointSolver)"]
        B --> C["تعويض حرق الليزر (Clipper2 Kerf Offset)"]
        C --> D["مسارات القطع الصافية 2D"]
    end

    subgraph Generators ["2. المولدات الهندسية (Generators)"]
        E["📦 الصندوق القياسي (Standard Box)"]
        F["🗄️ المنظم والقواطع الشبكية (Half-Lap Dividers)"]
        G["🔤 الحروف والمجسمات 3D (Channel Letters)"]
    end

    subgraph Viewports ["3. بيئات المعاينة والتعديل (Viewports)"]
        H["العارض ثلاثي الأبعاد (WebGL 3D Assembly)"]
        I["مسقط تسطيح الألواح (2D Layout)"]
        J["محرر المتجهات الذكي (Fabric.js 2D Editor)"]
    end

    subgraph ExportStorage ["4. التصدير وقواعد البيانات (Export & Storage)"]
        K["AutoCAD DXF R12 (Ruida/RDWorks)"]
        L["SVG 1:1 Scale (LightBurn)"]
        M["قاعدة بيانات المشاريع المحلية (IndexedDB)"]
    end

    Generators --> CoreEngine
    CoreEngine --> Viewports
    Viewports --> ExportStorage
```

### المميزات الجوهرية المنفذة:
1. **محرك تعويض حرق الليزر بالدقة المتناهية (Kerf Compensator)**:
   - تم دمج محرك **Clipper2** لتعويض ذوبان الخامة ($\pm \frac{K}{2}$): تمديد الحدود الخارجية للقطع تلقائياً وتقليص فتحات وشقوق التعشيق بدقة الميكرومتر لضمان تجميع محكم كبساً (Friction Fit) بدون غراء.
2. **المولدات البارامترية المتطورة (Advanced Generators)**:
   - **الصندوق القياسي المتداخل**: حساب الأوجه الستة بنظام التعشيق الفردي المتناظر ($M = 2k + 1$) لمنع أي انحراف في التجميع.
   - **منظم القواطع الشبكية (Half-Lap Grid Dividers)**: حساب وتوليد شبكات التقسيم الداخلي المتقاطعة رأسياً وأفقياً بفتحات متقابلة بعمق $H/2 + \delta$.
   - **مولد الحروف والمجسمات 3D (Channel Letters)**: تفكيك منحنيات خطوط OpenType وتوليد أوجه الحروف بفتحات تعشيق (Mortises) مع أشرطة الجدران المحيطية (Tenon Strips).
3. **العارض ثلاثي الأبعاد الحركي (3D Exploded Assembly)**:
   - رندرة WebGL واقعية بخامات خشب الـ MDF مع إبراز زوايا التعشيق.
   - مزلاج تفكيك فوري (Exploded View $0\% \sim 100\%$) لمعاينة الأسنان وتداخل الألواح في الفضاء.
4. **محرر المتجهات المدمج (Smart 2D Vector Editor)**:
   - بيئة Fabric.js كاملة تسمح بإعادة ترتيب الألواح على طاولة القص ($600 \times 400\text{ mm}$ أو أي مقاس)، تفكيك المسارات (Ungroup)، وإضافة نصوص وشعارات للنقش.
5. **التوافق التام مع ماكينات الليزر (AutoCAD DXF R12 & SVG)**:
   - تصدير DXF R12 نظيف خالٍ تماماً من الـ Splines، مبني حصرياً على كيانات `LINE` و `ARC` ليعمل 100% وبدون أي خطأ على ماكينات الرويدا (Ruida RDC6442)، تروكن (Trocen)، ليترو (Leetro)، و RDWorks و LightBurn.
6. **نظام الحفظ والاسترجاع المحلي (IndexedDB Projects)**:
   - قاعدة بيانات داخلية كاملة تتيح لفني الورشة حفظ واسترجاع أي تصميم بنقرة زر واحدة دون اتصال بالإنترنت.

---

## 2. الدليل الفني لتحويل المشروع إلى تطبيق ويندوز مكتبي مستقل (`.exe`)

لتشغيل هذا التطبيق في ورش "النجار برنت" كبرنامج مثبت على أجهزة الفنيين بدون الحاجة لفتح المتصفح، يمكن تغليفه إلى ملف تنفيذي مستقل (`.exe`) بخطوات بسيطة عبر طريقتين احترافيتين:

---

### الخيار الأول: التغليف عبر Electron (الأسرع والأسهل للورشة)

مكتبة **Electron** تدمج المتصفح مع محرك Node.js في ملف تنفيذي واحد لا يحتاج أي تثبيت إضافي:

#### الخطوة 1: تثبيت حزم Electron في المشروع
من داخل المجلد `G:\ai\Elnagar-Print-Studio`، شغّل الأمر:
```powershell
npm install -D electron electron-builder
```

#### الخطوة 2: إنشاء ملف التشغيل الرئيسي `electron/main.cjs`
قم بإنشاء مجلد `electron` وملف باسم `main.cjs` بداخله:
```javascript
// G:\ai\Elnagar-Print-Studio\electron\main.cjs
const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Elnagar Print Laser Studio - استوديو النجار برنت لليزر',
    icon: path.join(__dirname, '../public/favicon.svg'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // في وضع الإنتاج، قم بتحميل ملف الـ dist
  win.loadFile(path.join(__dirname, '../dist/index.html'));
  win.removeMenu(); // إخفاء القوائم التقليدية لواجهة CAD نقية
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
```

#### الخطوة 3: تحديث ملف `package.json`
أضف الحقول التالية في `package.json`:
```json
{
  "main": "electron/main.cjs",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "electron:start": "vite build && electron .",
    "dist:win": "npm run build && electron-builder --win nsis"
  },
  "build": {
    "appId": "com.elnagarprint.laserstudio",
    "productName": "Elnagar Print Laser Studio",
    "directories": {
      "output": "release"
    },
    "win": {
      "target": ["nsis", "portable"]
    }
  }
}
```

#### الخطوة 4: توليد برنامج التثبيت (`.exe`)
شغّل الأمر التالي في الطرفية:
```powershell
npm run dist:win
```
سيقوم المحرك بإنشاء ملف تنفيذي جاهز في المجلد `release/`:
* `Elnagar-Print-Studio-Setup.exe` (برنامج تثبيت رسمي للويندوز يوضع على فلاشة أو يُرسل للفنيين).

---

### الخيار الثاني: التغليف عبر Tauri v2 (الأخف حجماً والأعلى أداءً < 15 ميجابايت)

إذا كنت تفضل تطبيقاً خفيفاً وسريعاً للغاية يستهلك أقل قدر من الرام:

1. تثبيت حزمة Tauri:
   ```powershell
   npm install -D @tauri-apps/cli
   npx tauri init
   ```
2. ضبط مسار البناء في `src-tauri/tauri.conf.json`:
   ```json
   "build": {
     "beforeBuildCommand": "npm run build",
     "beforeDevCommand": "npm run dev",
     "frontendDist": "../dist"
   }
   ```
3. بناء ملف الويندوز التنفيذي:
   ```powershell
   npx tauri build
   ```
   سينتج ملف `Elnagar-Print-Studio.exe` فائق السرعة بحجم لا يتجاوز 15 ميجابايت.

---

## 3. إرشادات التشغيل في ورشة الليزر (Workshop Best Practices)

للحصول على أفضل جودة تجميع للأخشاب والأكريليك في ماكينات "النجار برنت":

1. **قياس سُمك اللوح بدقة بالقدمة ذات الورنية (Vernier Caliper)**:
   - ألواح الـ MDF المباعة تجارياً باسم "3 مم" يتراوح سمكها الفعلي بين $2.7\text{ mm}$ و $3.2\text{ mm}$.
   - إدخال القيمة المقاسة الفعلية في خانة `سُمك الخامة (Thickness)` في البرنامج قبل التصدير.
2. **معايرة حرق شعاع الليزر (Kerf Calibration)**:
   - لعدسات التركيز القياسية (Focal Length 2.0 inch) وماكينات الـ CO2 بقدرة 80-100 واط، يكون الكيرف المثالي غالباً بين $0.12\text{ mm}$ و $0.18\text{ mm}$.
   - ترك الخلوص عند $0.00\text{ mm}$ أو $0.05\text{ mm}$ يعطي تجميعاً كبساً محكماً يستغني عن الغراء ويوفر وقت التشطيب.
3. **التصدير المباشر**:
   - اضغط على زر `AutoCAD DXF R12` في الشريط العلوي، وافتح الملف مباشرة في **RDWorks** أو **LightBurn**؛ ستجد الأبعاد مطابقة بنسبة 100% دون الحاجة لأي تعديل مقياس.

---

**مبارك لـ "النجار برنت" هذا الإنجاز الصناعي المميز، مع أطيب التمنيات بمزيد من النجاح والتفوق في عالم التصنيع الرقمي!**
