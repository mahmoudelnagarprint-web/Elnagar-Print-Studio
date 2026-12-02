import { union, difference, intersect, FillRule, inflatePathsD, JoinType, EndType, areaD } from 'clipper2-ts';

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
// two overlapping squares (CCW in math coords)
const a = rect(0, 0, 100, 100);
const b = rect(50, 50, 100, 100);
const u = union([a, b], FillRule.NonZero);
console.log('union count', u.length, u.map((p) => [p.length, area(p), areaD(p)]));

const d = difference([u[0]], [rect(120, 20, 40, 40)], FillRule.NonZero);
console.log('difference count', d.length, d.map((p) => [p.length, area(p).toFixed(1)]));

const d2 = difference([rect(0, 0, 100, 100)], [rect(20, 20, 60, 60)], FillRule.NonZero);
console.log('ring count', d2.length, d2.map((p) => [p.length, area(p), areaD(p)]));

const inf = inflatePathsD([rect(0, 0, 100, 100)], -10, JoinType.Miter, EndType.Polygon, 2, 6);
console.log('inflate count', inf.length, inf.map((p) => [p.length, area(p)]));

const inter = intersect([rect(0, 0, 100, 100)], [rect(50, 50, 100, 100)], FillRule.NonZero);
console.log('intersect', inter.length, inter.map((p) => [area(p)]));
