import { union, difference, FillRule } from 'clipper2-ts';

const rect = (x, y, w, h) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const area = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
};
const show = (label, paths) => console.log(label, paths.length, paths.map((p) => [p.length, area(p).toFixed(1)]));

show('two touching', union([rect(0, 0, 100, 100), rect(100, 0, 100, 100)], FillRule.NonZero));

const frames = [];
for (let c = 0; c < 3; c++) for (let r = 0; r < 2; r++) frames.push(rect(c * 100, r * 100, 100, 100));
const u = union(frames, FillRule.NonZero);
show('6 grid touching', u);

const holes = frames.map((f) => {
  const xs = f.map((p) => p.x);
  const ys = f.map((p) => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  return rect(minX + 20, minY + 20, 60, 60);
});
const d = difference(u, holes, FillRule.NonZero);
show('6 windows', d);

const ringOuter = rect(-50, -50, 400, 300);
const ringInner = [...rect(0, 0, 300, 200)].reverse();
show('ring union with body', union([...d, ringOuter, ringInner], FillRule.NonZero));

// bridging test
const far = rect(1000, 0, 100, 100);
const bridge = rect(50, 40, 1000, 10);
show('bridge union', union([rect(0, 0, 100, 100), far, bridge], FillRule.NonZero));
