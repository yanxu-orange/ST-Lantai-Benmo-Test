// Consumer-owned presentation identities. Business views keep one markup tree.
export const DEFAULT_THEME = 'spring';
export const THEMES = Object.freeze([
  Object.freeze({ id: DEFAULT_THEME, label: '春日' }),
  Object.freeze({ id: 'snow-ermine', label: '雪山白鼬' }),
  Object.freeze({ id: 'paper-letter', label: '纸间来信' }),
  Object.freeze({ id: 'purple-glow', label: '紫色微光' }),
  Object.freeze({ id: 'jinghai-night', label: '京海雪夜' }),
]);
export const isTheme = value => THEMES.some(theme => theme.id === value);
export const normalizeTheme = value => isTheme(value) ? value : DEFAULT_THEME;

// Shadow <style> does not resolve a source stylesheet's relative assets.
// Resolve only ordinary stylesheet URLs; data, fragments and absolute URLs stay intact.
export function resolveStyleAssets(css, sourceUrl) {
  return css.replace(/url\(\s*(['"]?)([^'"\s)]+)\1\s*\)/g, (match, quote, path) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(path)) return match;
    return `url("${new URL(path, sourceUrl).href}")`;
  });
}

export function applyTheme(root, theme) {
  const next = normalizeTheme(theme);
  for (const surface of root.querySelectorAll('.lantai')) {
    if (surface.getAttribute('data-ui-theme') !== next) surface.setAttribute('data-ui-theme', next);
  }
  return next;
}

// Resolve before replacing a surface, so layout/focus restoration never observes
// the default theme while waiting for the host MutationObserver. The container
// (or its shadow host) is authoritative when changing or mounting a page.
export function surfaceTheme(container) {
  const ancestor = container.closest?.('[data-ui-theme]');
  const host = container.getRootNode?.()?.host;
  for (const owner of [ancestor, host, container.querySelector?.('.lantai')]) {
    const theme = owner?.getAttribute?.('data-ui-theme');
    if (isTheme(theme)) return theme;
  }
  return DEFAULT_THEME;
}
