// The mask of a type not unlocked yet: its tile keeps the icon, a "?" mark stands for the texts
// and it cannot be picked (css/play.css .variant-masked). The mark is a badge on the icon: a coin
// for a flat type, a block for a 3D one, in the icon colours of the theme.
const question =
  '<path class="mystery-q" d="M12 12a4 4 0 1 1 6 3.4c-1.4.9-2 1.7-2 3.3"/>' +
  '<circle class="mystery-dot" cx="16" cy="23.5" r="2.2"/>';
const mark = (kind, body) =>
  `<span class="masked-mark"><svg class="mystery mystery-${kind}" viewBox="0 0 32 32" ` +
  `aria-hidden="true" focusable="false">${body}</svg></span>`;

export const flatMark = mark(
  'flat',
  '<circle class="mystery-face" cx="16" cy="16" r="13"/>' + question,
);
export const cubeMark = mark(
  'cube',
  '<path class="mystery-top" d="M2 11l8-8h20l-8 8z"/>' +
    '<path class="mystery-side" d="M22 11l8-8v20l-8 8z"/>' +
    '<path class="mystery-face" d="M2 11h20v20H2z"/>' +
    `<g transform="translate(12 21) scale(.85) translate(-16 -16.5)">${question}</g>`,
);
export const maskedClass = masked => (masked ? ' variant-masked' : '');
export const maskedAttrs = (masked, label) => (masked ? ` disabled aria-label="${label}"` : '');

// Masks or unmasks a tile that is on the page.
export function maskTile(tile, masked, label) {
  tile.classList.toggle('variant-masked', masked);
  const input = tile.querySelector('input');
  input.disabled = masked;
  if (masked) input.setAttribute('aria-label', label);
  else input.removeAttribute('aria-label');
}
