import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import 'mathjax-full/js/input/tex/cancel/CancelConfiguration.js';
import 'mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js';
import 'mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js';

/**
 * Visualize: formulas. The model writes a formula as TeX; here it is typeset once, on the server,
 * into plain SVG shapes. The player only places those shapes, so a formula looks the same on every
 * device, needs no fonts or library in the player's frame, and takes its colour from the scene.
 *
 * Pure and synchronous: no network, no files written.
 */

/** A typeset formula. Sizes are in em: multiply by the font size to get stage units. */
export interface MathPiece {
  /** The inside of an <svg> element: shapes only. */
  body: string;
  /** The viewBox the shapes are drawn in. */
  vb: string;
  /** Width, height (in all) and depth (the part of the height below the baseline). */
  w: number;
  h: number;
  d: number;
}

export const MAX_TEX_CHARS = 200;
/** Words inside a formula are for units and one-word names, never sentences. */
export const MAX_TEX_TEXT_CHARS = 28;

/**
 * Only the notation packages. Nothing that reaches outside the formula: no links, no classes or
 * styles, no loading of other packages, no macros that define macros.
 */
const PACKAGES = [
  'base',
  'ams',
  'boldsymbol',
  'cancel',
  'mhchem',
  'textmacros',
];
const BANNED =
  /\\(?:href|url|class|cssId|style|data|require|def|newcommand|renewcommand|let|input|include|unicode|html|bbox|color|textcolor|colorbox|fcolorbox|tag|label|ref|eqref)\b/;
/** Anything that is not a shape has no business in the output. */
const UNSAFE =
  /<\s*(?:script|foreignObject|image|a\b|iframe|use)|javascript:|\son\w+\s*=|href\s*=/i;

let converter: ((tex: string) => string) | null = null;
const getConverter = () => {
  if (converter) return converter;
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const input = new TeX({
    packages: PACKAGES,
    formatError: (_jax: unknown, error: { message: string }) => {
      throw new Error(error.message);
    },
  });
  const output = new SVG({ fontCache: 'none' });
  const page = mathjax.document('', { InputJax: input, OutputJax: output });
  converter = (tex: string) =>
    adaptor.outerHTML(
      (page.convert(tex, { display: true }) as any).children[0],
    );
  return converter;
};

const cache = new Map<string, MathPiece>();

/** What is wrong with a formula before it is typeset, or null. */
export const texProblem = (tex: unknown): string | null => {
  if (typeof tex !== 'string' || !tex.trim()) return 'it is empty';
  if (tex.length > MAX_TEX_CHARS)
    return `it is ${tex.length} characters long; the limit is ${MAX_TEX_CHARS}. Split it into separate lines`;
  const banned = tex.match(BANNED);
  if (banned) return `it uses ${banned[0]}, which is not allowed`;
  for (const match of tex.matchAll(
    /\\(?:text|textrm|mathrm|textbf|textit)\s*\{([^{}]*)\}/g,
  )) {
    if (match[1].trim().length > MAX_TEX_TEXT_CHARS)
      return `it contains the words "${match[1].trim().slice(0, 40)}"; words in a formula are for units and short names only (the voice says the sentence)`;
  }
  return null;
};

/** Typesets one formula. Throws with a plain reason when the TeX is not valid. */
export const renderMath = (tex: string): MathPiece => {
  const known = cache.get(tex);
  if (known) return known;
  const problem = texProblem(tex);
  if (problem) throw new Error(problem);
  const svg = getConverter()(tex);
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1] ?? '';
  const [, minY, width, height] = viewBox.split(/\s+/).map(Number);
  const open = svg.indexOf('>');
  const close = svg.lastIndexOf('</svg>');
  const body = open === -1 || close === -1 ? '' : svg.slice(open + 1, close);
  if (!body || ![minY, width, height].every(Number.isFinite) || width <= 0)
    throw new Error('it could not be typeset');
  if (UNSAFE.test(body))
    throw new Error('it produced something that is not a formula');
  const piece: MathPiece = {
    body,
    vb: viewBox,
    // MathJax draws at 1000 units to the em, with the baseline at y = 0.
    w: width / 1000,
    h: height / 1000,
    d: Math.max(0, (minY + height) / 1000),
  };
  if (cache.size > 2000) cache.clear();
  cache.set(tex, piece);
  return piece;
};
