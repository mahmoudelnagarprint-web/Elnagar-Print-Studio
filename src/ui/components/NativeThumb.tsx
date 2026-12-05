/**
 * Native generator schematic thumbnails — crisp, high-contrast vector line
 * art so EVERY native card in the Catalog Manager has a clear visual preview
 * (Python cards show their real assembled sample photo instead).
 *
 * One hand-drawn SVG schematic per generator type, drawn on a 120 × 90 grid
 * in the studio's dark orange/slate palette. Pure rendering — no data, no
 * state, memo-friendly.
 */

import React from 'react';
import type { GeneratorType } from '../../generators';

const ORANGE = '#fb923c';
const AMBER = '#fbbf24';
const SLATE = '#64748b';
const FILL_DARK = '#131b28';
const FILL_PANEL = '#1a2534';

/** Shared frame so every schematic sits on the same quiet background. */
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 120 90" className="w-full h-full" role="img" aria-hidden="true">
      <rect x="0" y="0" width="120" height="90" rx="8" fill={FILL_DARK} />
      {children}
    </svg>
  );
}

function BoxThumb() {
  return (
    <Frame>
      {/* isometric finger-jointed cube */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        <path d="M35 34 L60 22 L85 34 L85 62 L60 74 L35 62 Z" />
        <path d="M35 34 L60 46 L85 34 M60 46 L60 74" fill="none" stroke={SLATE} />
        {/* finger ticks on the front-left edge */}
        <path d="M40 45 l6 3 M50 50 l6 3 M60 55 l6 3 M70 60 l6 3" fill="none" stroke={AMBER} strokeWidth="1.6" />
        <path d="M42 30 l6 3 M52 25 l6 3 M62 30 l6 3" fill="none" stroke={AMBER} strokeWidth="1.6" />
      </g>
    </Frame>
  );
}

function DividersThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <rect x="28" y="20" width="64" height="50" rx="2" />
        {/* half-lap grid walls */}
        <path d="M46 20 V70 M66 20 V70 M28 38 H92 M28 55 H92" fill="none" stroke={AMBER} strokeWidth="1.8" />
        {/* half-lap notches on the intersections */}
        <path d="M43 35 h6 M63 35 h6 M43 52 h6 M63 52 h6" fill="none" stroke={SLATE} strokeWidth="1.4" />
      </g>
    </Frame>
  );
}

function LettersThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
        {/* extruded 3D letter A: front face + offset depth */}
        <path d="M62 18 L48 72 M62 18 L76 72 M52 55 h20" fill="none" />
        <path d="M70 12 L56 66 M70 12 L84 66" fill="none" stroke={SLATE} strokeWidth="1.6" />
        <path d="M62 18 L70 12 M48 72 L56 66 M76 72 L84 66" fill="none" stroke={SLATE} strokeWidth="1.6" />
        <path d="M60 49 h20" fill="none" stroke={SLATE} strokeWidth="1.6" />
      </g>
    </Frame>
  );
}

function RoundedThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M40 70 V38 Q40 22 56 22 H74 Q90 22 90 38 V70 Z" />
        <path d="M40 60 H90" fill="none" stroke={SLATE} strokeWidth="1.4" />
        {/* finger ticks along the base */}
        <path d="M48 70 v-3 M60 70 v-3 M72 70 v-3 M82 70 v-3" fill="none" stroke={AMBER} strokeWidth="1.6" />
      </g>
    </Frame>
  );
}

function TrapezoidalThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M36 70 L46 26 H84 L94 70 Z" transform="translate(-8 0)" />
        <path d="M36 70 L46 26 M28 70 L38 26" fill="none" stroke={SLATE} strokeWidth="1.4" />
        <path d="M38 26 L84 26" stroke={AMBER} strokeWidth="1.6" />
      </g>
    </Frame>
  );
}

function SlidingThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* box body with an open top groove */}
        <path d="M30 74 V44 H90 V74 Z" />
        <path d="M30 44 h60" stroke={SLATE} strokeWidth="1.4" fill="none" />
        {/* lid sliding out along +x */}
        <rect x="52" y="34" width="52" height="10" rx="2" stroke={AMBER} />
        <path d="M14 39 h30 m0 0 l-6 -4 m6 4 l-6 4" fill="none" stroke={AMBER} strokeWidth="1.8" />
      </g>
    </Frame>
  );
}

function EyeHingeThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* base box + lid rotated open on an eye hinge */}
        <path d="M24 72 V48 H76 V72 Z" />
        <path d="M24 48 L48 24 H100 L76 48 Z" stroke={AMBER} />
        {/* knuckle eyes */}
        <circle cx="24" cy="48" r="5" fill={FILL_DARK} />
        <circle cx="24" cy="48" r="1.8" fill={ORANGE} stroke="none" />
        <circle cx="76" cy="48" r="5" fill={FILL_DARK} />
        <circle cx="76" cy="48" r="1.8" fill={ORANGE} stroke="none" />
        <path d="M29 48 h42" stroke={SLATE} strokeWidth="1.4" fill="none" />
      </g>
    </Frame>
  );
}

function CajoneraThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        <rect x="30" y="16" width="60" height="60" rx="2" />
        {/* drawer fronts */}
        <path d="M34 32 H86 M34 48 H86 M34 64 H86" stroke={AMBER} strokeWidth="1.6" />
        <path d="M34 20 H86 M34 36 H86 M34 52 H86" stroke={SLATE} strokeWidth="1.2" fill="none" />
        {/* knobs */}
        <circle cx="60" cy="26" r="2" fill={ORANGE} stroke="none" />
        <circle cx="60" cy="42" r="2" fill={ORANGE} stroke="none" />
        <circle cx="60" cy="58" r="2" fill={ORANGE} stroke="none" />
      </g>
    </Frame>
  );
}

function HexagonalThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M60 16 L92 32 V62 L60 78 L28 62 V32 Z" />
        <path d="M28 32 L60 48 L92 32 M60 48 V78" fill="none" stroke={SLATE} />
        <path d="M36 40 l8 4 M46 45 l8 4 M66 55 l8 -4 M76 50 l8 -4" fill="none" stroke={AMBER} strokeWidth="1.5" />
      </g>
    </Frame>
  );
}

function IntegratedHingeThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* two panels meeting at a finger knuckle */}
        <path d="M20 30 H56 V66 H20 Z" />
        <path d="M72 30 H100 V66 H72 Z" stroke={AMBER} />
        <path d="M56 36 h8 v6 h-8 v6 h8 v6 h-8" fill="none" stroke={AMBER} strokeWidth="1.8" />
      </g>
    </Frame>
  );
}

function FlexThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        <path d="M28 70 V40 Q28 24 44 24 H92" />
        {/* living-hinge lattice on the bend */}
        <path d="M88 24 V34 M80 24 V32 M72 24 V34 M64 24 V32 M56 24 V34" fill="none" stroke={AMBER} strokeWidth="1.5" />
        <path d="M28 70 h64" stroke={SLATE} strokeWidth="1.4" fill="none" />
      </g>
    </Frame>
  );
}

function Shape2BoxThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* candy-box style silhouette in 3D (lobed outline) */}
        <path d="M60 26 C74 26 84 32 88 40 C92 48 90 56 84 60 C78 64 70 64 64 62 C58 60 52 60 46 62 C40 64 32 64 26 60 C20 56 18 48 22 40 C26 32 46 26 60 26 Z" />
        <path d="M22 40 C34 46 46 46 60 44 C74 42 86 44 88 40" fill="none" stroke={SLATE} strokeWidth="1.4" />
        {/* tab ticks along the silhouette */}
        <path d="M34 29 l0 4 M48 26 l0 4 M70 28 l0 4 M84 38 l4 0 M86 52 l-4 0 M30 58 l-4 0" fill="none" stroke={AMBER} strokeWidth="1.6" />
        {/* upload / trace badge */}
        <g transform="translate(84 66)">
          <circle cx="0" cy="0" r="13" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.6" />
          <path d="M0 6 V-5 M-4 -1 L0 -5 L4 -1 M-6 6 H6" fill="none" stroke={AMBER} strokeWidth="1.8" />
        </g>
      </g>
    </Frame>
  );
}

function QuadLanternThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* 3-tier ogee lantern: base skirt, main body, domed crown */}
        <path d="M38 76 L33 58 L44 46 L44 34 L48 22 L72 22 L76 34 L76 46 L87 58 L82 76 Z" />
        {/* tier plate seams */}
        <path d="M33 58 H87 M44 34 H76" fill="none" stroke={SLATE} strokeWidth="1.3" />
        {/* decorative arched windows */}
        <path d="M54 52 V44 Q54 40 60 40 Q66 40 66 44 V52 Z" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.1" />
        <path d="M45 66 V60 Q45 57 49 57 Q53 57 53 60 V66 Z" fill={FILL_DARK} stroke={AMBER} strokeWidth="1" />
        <path d="M67 66 V60 Q67 57 71 57 Q75 57 75 60 V66 Z" fill={FILL_DARK} stroke={AMBER} strokeWidth="1" />
        {/* top cap + hanging ring */}
        <path d="M48 22 H72" stroke={AMBER} strokeWidth="2" />
        <path d="M60 20 V13" fill="none" stroke={AMBER} strokeWidth="1.6" />
        <circle cx="60" cy="9.5" r="4" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.6" />
        {/* tab ticks at the base */}
        <path d="M45 76 v-3 M55 76 v-3 M65 76 v-3 M75 76 v-3" fill="none" stroke={AMBER} strokeWidth="1.4" />
      </g>
    </Frame>
  );
}

function ServingTrayThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* tray rim in perspective */}
        <path d="M22 34 L60 24 L98 34 L98 60 L60 72 L22 60 Z" />
        <path d="M22 34 L60 44 L98 34 M60 44 V72" fill="none" stroke={SLATE} strokeWidth="1.3" />
        {/* compartment field + half-lap dividers */}
        <path d="M34 38 L60 31 L86 38 L86 54 L60 62 L34 54 Z" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.3" />
        <path d="M60 31 V62 M47 34.5 V58 M73 34.5 V58" fill="none" stroke={AMBER} strokeWidth="1.1" />
        {/* drop-in cell lids */}
        <path d="M36 40 L58 34.5 L58 43 L36 48 Z" fill={FILL_PANEL} stroke={ORANGE} strokeWidth="1.2" />
        <path d="M62 34.5 L84 40 L84 48 L62 43 Z" fill={FILL_PANEL} stroke={ORANGE} strokeWidth="1.2" />
        {/* tissue drawer sliding out of the front-right bay */}
        <path d="M74 56 L92 50 L92 60 L74 66 Z" fill={FILL_PANEL} stroke={AMBER} strokeWidth="1.4" />
        <path d="M80 57.5 V62" fill="none" stroke={AMBER} strokeWidth="1.2" />
        {/* knob ticks on lids */}
        <circle cx="47" cy="41" r="1.6" fill={AMBER} stroke="none" />
        <circle cx="73" cy="41" r="1.6" fill={AMBER} stroke="none" />
      </g>
    </Frame>
  );
}


function DeskOrganizerThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* sloped front-edge silhouette (back wall tall/left, front raked) */}
        <path d="M20 74 L20 26 L48 26 L92 56 L92 74 Z" />
        {/* file bays at the far side */}
        <path d="M20 30 V74 M30 30 V74 M40 30 V74" fill="none" stroke={SLATE} strokeWidth="1.3" />
        {/* low front file lip */}
        <path d="M20 62 H48 V74" fill="none" stroke={AMBER} strokeWidth="1.8" />
        {/* horizontal shelves (front edges follow the rake) */}
        <path d="M40 40 L80 62" fill="none" stroke={AMBER} strokeWidth="1.6" />
        <path d="M40 50 L72 68" fill="none" stroke={AMBER} strokeWidth="1.6" />
        {/* bottom pull-out drawer with a finger notch, part-way open */}
        <g>
          <path d="M50 74 V64 H86 V74" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.6" />
          <path d="M62 64 q6 -4 12 0" fill="none" stroke={ORANGE} strokeWidth="1.6" />
          <path d="M44 69 h8" fill="none" stroke={AMBER} strokeWidth="1.8" />
        </g>
        {/* decorative side cut-outs */}
        <path d="M25 40 l3 3 -3 3 -3 -3 Z M25 54 l3 3 -3 3 -3 -3 Z" fill={FILL_DARK} stroke={SLATE} strokeWidth="1" />
      </g>
    </Frame>
  );
}

function CollageFrameThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* outer tableau frame */}
        <rect x="14" y="14" width="92" height="62" rx="3" />
        {/* inner photo grid — 6 frames in 3×2 */}
        <rect x="20" y="21" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        <rect x="48" y="21" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        <rect x="76" y="21" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        <rect x="20" y="43" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        <rect x="48" y="43" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        <rect x="76" y="43" width="24" height="18" rx="1.5" stroke={SLATE} strokeWidth="1.2" />
        {/* central wordmark strip */}
        <path d="M30 64 H90" stroke={AMBER} strokeWidth="1.6" />
        <path d="M34 64 h4 m6 0 h4 m6 0 h4 m6 0 h4 m6 0 h4 m6 0 h4" fill="none" stroke={AMBER} strokeWidth="1.4" />
        {/* mounting hint — keyholes top corners */}
        <circle cx="19" cy="19" r="2" fill={AMBER} stroke="none" />
        <circle cx="101" cy="19" r="2" fill={AMBER} stroke="none" />
      </g>
    </Frame>
  );
}

function GiftBoxThumb() {
  return (
    <Frame>
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        {/* cabinet body */}
        <path d="M28 44 L28 74 L92 74 L92 44 Z" />
        {/* lower sliding drawer */}
        <rect x="32" y="58" width="56" height="12" rx="1.5" fill={FILL_DARK} />
        <path d="M52 64 h16" stroke={AMBER} strokeWidth="2.2" />
        {/* open top lid */}
        <path d="M28 44 L52 30 L92 30 L92 44 L68 58 Z" fill={FILL_PANEL} />
        <path d="M28 44 L52 30 L52 44 M52 44 L92 44" fill="none" stroke={SLATE} strokeWidth="1.4" />
        {/* twin doors */}
        <path d="M40 46 V58 M56 46 V58 M74 46 V58" fill="none" stroke={AMBER} strokeWidth="1.6" />
        {/* gold heart on the lid */}
        <path
          d="M60 22 C56 18 51 20 51 24 C51 28 60 33 60 33 C60 33 69 28 69 24 C69 20 64 18 60 22 Z"
          fill={AMBER}
          stroke={AMBER}
          strokeWidth="1.2"
        />
      </g>
    </Frame>
  );
}

function RamadanCrescentThumb() {
  return (
    <Frame>
      {/* stadium base */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M26 70 L26 78 Q26 82 30 82 L90 82 Q94 82 94 78 L94 70 Z" />
        <path d="M26 72 H94" fill="none" stroke={SLATE} strokeWidth="1.2" />
        <rect x="58" y="72" width="28" height="6" rx="1" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.2" />
      </g>
      {/* hollow crescent behind the lantern */}
      <path
        d="M40 35 A19 19 0 1 0 55 57 A15 15 0 1 1 40 35 Z"
        fill={FILL_DARK}
        stroke={AMBER}
        strokeWidth="2"
      />
      {/* rotating hexagonal lantern */}
      <g stroke={ORANGE} strokeWidth="1.8" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M68 30 L78 24 L88 30 L88 52 L78 58 L68 52 Z" />
        <path d="M68 30 L78 36 L88 30 M78 36 V58" fill="none" stroke={SLATE} strokeWidth="1.2" />
        <path d="M68 41 H88 M68 47 H88" fill="none" stroke={AMBER} strokeWidth="1.1" />
        {/* dome + finial */}
        <path d="M71 30 L78 20 L85 30" fill="none" stroke={ORANGE} strokeWidth="1.6" />
        <circle cx="78" cy="18" r="1.6" fill={AMBER} stroke="none" />
        {/* rotation arrows */}
        <path d="M64 41 A14 14 0 0 1 70 29" fill="none" stroke={AMBER} strokeWidth="1.4" strokeDasharray="2 2" />
        <path d="M69 27 L70.5 30 L67 30 Z" fill={AMBER} stroke="none" />
      </g>
    </Frame>
  );
}


function KitchenTowelWallThumb() {
  return (
    <Frame>
      {/* wall cutting-board backplate with hanging hole */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M30 20 Q30 14 36 14 L84 14 Q90 14 90 20 L90 74 Q90 82 82 82 L38 82 Q30 82 30 74 Z" />
        <circle cx="60" cy="22" r="4" fill={FILL_DARK} />
      </g>
      {/* shelf + corbels */}
      <g stroke={ORANGE} strokeWidth="1.8" strokeLinejoin="round" fill={FILL_DARK}>
        <path d="M30 40 L90 40 L90 46 L30 46 Z" />
        <path d="M38 46 L46 46 L38 58 Z" fill="none" stroke={AMBER} />
        <path d="M82 46 L74 46 L82 58 Z" fill="none" stroke={AMBER} />
      </g>
      {/* paper-towel reference roll */}
      <g>
        <rect x="49" y="48" width="22" height="26" rx="10" fill="#e8e0cf" stroke={SLATE} strokeWidth="1.2" opacity="0.85" />
        <ellipse cx="60" cy="48" rx="11" ry="3.4" fill="none" stroke={AMBER} strokeWidth="1.3" />
        <ellipse cx="60" cy="74" rx="11" ry="3.4" fill="none" stroke={SLATE} strokeWidth="1.1" />
      </g>
      {/* lower roll arms */}
      <g stroke={AMBER} strokeWidth="1.6" fill="none" strokeLinecap="round">
        <path d="M36 64 L44 64 M76 64 L84 64" />
      </g>
      {/* drawer cabinet hint */}
      <g stroke={SLATE} strokeWidth="1.2" fill="none">
        <path d="M34 66 H86 M34 72 H86" />
      </g>
      {/* spice jar dots */}
      <g fill={AMBER} stroke="none">
        <circle cx="44" cy="35" r="2.2" />
        <circle cx="53" cy="35" r="2.2" />
        <circle cx="67" cy="35" r="2.2" />
        <circle cx="76" cy="35" r="2.2" />
      </g>
    </Frame>
  );
}


function KitchenTowelCaddyThumb() {
  return (
    <Frame>
      {/* open-top divided crate */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M26 46 L26 82 L94 82 L94 46 L88 40 L32 40 Z" />
        <path d="M26 52 H94 M26 66 H94 M26 76 H94" fill="none" stroke={FILL_DARK} strokeWidth="3" />
        {/* centre divider */}
        <path d="M60 46 V82" fill="none" stroke={ORANGE} strokeWidth="1.8" />
        {/* tapered arms + spindle cradle */}
        <path d="M26 46 L34 30 M94 46 L86 30" fill="none" stroke={ORANGE} strokeWidth="2" />
        <path d="M34 30 Q36 25 41 25 L51 25" fill="none" stroke={AMBER} strokeWidth="2" />
        <path d="M86 30 Q84 25 79 25 L69 25" fill="none" stroke={AMBER} strokeWidth="2" />
      </g>
      {/* paper roll */}
      <g>
        <rect x="41" y="24" width="38" height="18" rx="8" fill="#e8e0cf" stroke={SLATE} strokeWidth="1.2" opacity="0.85" />
        <ellipse cx="60" cy="24" rx="19" ry="4" fill="none" stroke={AMBER} strokeWidth="1.3" />
      </g>
      {/* front plaques */}
      <g stroke={AMBER} strokeWidth="1.6" fill="none">
        <rect x="32" y="54" width="22" height="11" rx="2" />
        <rect x="66" y="54" width="22" height="11" rx="2" />
      </g>
    </Frame>
  );
}

function PerpetualCalendarThumb() {
  return (
    <Frame>
      {/* arched calendar board */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        <path d="M40 72 V37 Q40 16 60 16 Q80 16 80 37 V72 Z" />
        {/* engraved day strip under the rings */}
        <path d="M46 60 H74 M46 65 H74" fill="none" stroke={SLATE} strokeWidth="1.2" />
      </g>
      {/* 3 concentric movable acrylic rings */}
      <g fill="none" strokeLinecap="round">
        <circle cx="60" cy="39" r="19" stroke={AMBER} strokeWidth="1.5" strokeDasharray="3 2" />
        <circle cx="60" cy="39" r="13.5" stroke={ORANGE} strokeWidth="1.8" />
        <circle cx="60" cy="39" r="8" stroke={SLATE} strokeWidth="1.6" />
      </g>
      {/* 12 month discs riding the outer ring */}
      <g fill={SLATE} stroke="none">
        {Array.from({ length: 12 }, (_, i) => {
          const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
          return (
            <circle
              key={i}
              cx={60 + 19 * Math.cos(a)}
              cy={39 + 19 * Math.sin(a)}
              r={i === 0 ? 1.8 : 1.2}
              fill={i === 0 ? AMBER : SLATE}
            />
          );
        })}
      </g>
      {/* captive slider bead on the outer ring */}
      <circle cx="60" cy="20" r="2.6" fill={FILL_DARK} stroke={AMBER} strokeWidth="1.4" />
      {/* rotation hint for the movable rings */}
      <path d="M79 51 A19 19 0 0 1 68 57" fill="none" stroke={AMBER} strokeWidth="1.3" strokeDasharray="2 2" />
      {/* 2-layer desk base */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" fill={FILL_PANEL}>
        <path d="M42 72 H78 L88 78 H32 Z" />
        <path d="M28 78 H92 V85 H28 Z" />
        <path d="M32 78 H88" fill="none" stroke={SLATE} strokeWidth="1.2" />
        {/* finger-joint ticks on the foot plate */}
        <path d="M40 85 v-3 M52 85 v-3 M68 85 v-3 M80 85 v-3" fill="none" stroke={AMBER} strokeWidth="1.3" />
      </g>
    </Frame>
  );
}

function HouseBoxThumb() {
  return (
    <Frame>
      {/* pitched-roof cottage: two slopes + ridge */}
      <g stroke={ORANGE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill={FILL_PANEL}>
        <path d="M20 44 L60 22 L100 44" />
        <path d="M24 44 L60 24 L96 44" fill="none" stroke={AMBER} strokeWidth="1.3" />
        {/* body */}
        <path d="M27 44 V80 H93 V44" />
        {/* flanged base */}
        <path d="M21 80 H99 V87 H21 Z" fill={FILL_DARK} />
      </g>
      {/* scalloped eave wave */}
      <path
        d="M20 44 q5 6 10 0 q5 6 10 0 q5 6 10 0 q5 6 10 0 q5 6 10 0 q5 6 10 0 q5 6 10 0"
        fill="none"
        stroke={AMBER}
        strokeWidth="1.6"
      />
      {/* 4-pane windows with protruding white frames */}
      <g stroke={SLATE} strokeWidth="1.5" fill="none">
        {[37, 71].map((x) =>
          [52, 66].map((y) => (
            <g key={`${x}-${y}`}>
              <rect x={x} y={y} width="12" height="11" rx="1.5" fill="#f5f1e8" />
              <path d={`M${x + 6} ${y} V${y + 11} M${x} ${y + 5.5} H${x + 12}`} stroke={AMBER} strokeWidth="1.1" />
            </g>
          ))
        )}
      </g>
      {/* arched centre door + overlay frame */}
      <g stroke={AMBER} strokeWidth="1.8" fill={FILL_DARK}>
        <path d="M55 80 V64 Q60 58 65 64 V80 Z" />
      </g>
      {/* front hasp latch staple + bracket */}
      <g stroke={ORANGE} strokeWidth="1.6" fill="none">
        <path d="M57 44 h6 v8 h-6 Z" fill={FILL_PANEL} />
        <path d="M60 52 v5" stroke={AMBER} strokeWidth="2" />
      </g>
      {/* warm LED glow hint */}
      <circle cx="60" cy="72" r="12" fill="#ffae42" opacity="0.16" />
    </Frame>
  );
}

const THUMBS: Partial<Record<GeneratorType, () => React.JSX.Element>> = {
  box: BoxThumb,
  dividers: DividersThumb,
  letters: LettersThumb,
  rounded: RoundedThumb,
  trapezoidal: TrapezoidalThumb,
  sliding: SlidingThumb,
  eye_hinge: EyeHingeThumb,
  cajonera: CajoneraThumb,
  hexagonal: HexagonalThumb,
  integrated_hinge: IntegratedHingeThumb,
  flex_box: FlexThumb,
  shape2box: Shape2BoxThumb,
  'quad-lantern': QuadLanternThumb,
  'serving-tray': ServingTrayThumb,
  'desk-organizer': DeskOrganizerThumb,
  'collage-frame': CollageFrameThumb,
  'gift-box': GiftBoxThumb,
  'ramadan-crescent': RamadanCrescentThumb,
  'kitchen-towel': KitchenTowelCaddyThumb,
  'perpetual-calendar': PerpetualCalendarThumb,
  'house-box': HouseBoxThumb,
};

export function NativeThumb({ type }: { type: GeneratorType }) {
  const Thumb = THUMBS[type] ?? BoxThumb;
  return <Thumb />;
}
