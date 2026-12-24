// The mask of a type not unlocked yet: its tile keeps the icon, a "?" stands for the texts and it
// cannot be picked (css/play.css .variant-masked). `label` is what a screen reader hears.
const MARK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" ' +
  'stroke-linecap="round" aria-hidden="true" focusable="false">' +
  '<path d="M8 8a4 4 0 1 1 6 3.5c-1.3.8-2 1.7-2 3.5"/><path d="M12 20h.01"/></svg>';

export const maskedMark = `<span class="masked-mark">${MARK}</span>`;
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
