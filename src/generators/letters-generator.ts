/**
 * Letters Generator — wraps ComplexLetterGenerator.
 */

import type { Part2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import { ComplexLetterGenerator } from '../engine-2d/complex-generator';

export function lettersGenerator(params: GeneratorParams): Part2D[] {
  return ComplexLetterGenerator.createLetterBox({
    text: params.letterText || 'A',
    font: params.loadedFont as Parameters<typeof ComplexLetterGenerator.createLetterBox>[0]['font'],
    fontSizeMm: params.width,
    boxDepthMm: params.height,
    materialThicknessMm: params.thickness,
    tabWidthMm: params.fingerWidth,
    clearanceMm: params.clearance,
  });
}
