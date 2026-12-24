// The mask of a type not unlocked yet: its tile keeps the icon, a "?" mark stands for the texts
// and it cannot be picked (css/play.css .variant-masked). The mark is a card for a flat type and
// the same card as a cube for a 3D one, in the icon colours of the theme.
const question =
  '<path class="mystery-q" d="M12 12a4 4 0 1 1 6 3.4c-1.4.9-2 1.7-2 3.3"/>' +
  '<circle class="mystery-dot" cx="16" cy="23.5" r="2.2"/>';
const mark = (kind, body) =>
  `<span class="masked-mark"><svg class="mystery mystery-${kind}" viewBox="0 0 32 32" ` +
  `aria-hidden="true" focusable="false">${body}</svg></span>`;

export const flatMark = mark(
  'flat',
  '<rect class="mystery-face" x="3" y="3" width="26" height="26" rx="8"/>' + question,
);
export const cubeMark = mark(
  'cube',
  '<path class="mystery-top" d="M3 10l6-7h21l-7 7z"/>' +
    '<path class="mystery-side" d="M23 10l7-7v20l-7 7z"/>' +
    '<path class="mystery-face" d="M3 10h20v20H3z"/>' +
    `<g transform="translate(13 20) scale(.85) translate(-16 -16.5)">${question}</g>`,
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
