const stage = document.querySelector('#hero-map-stage');
const fallback = document.querySelector('#hero-map-fallback');

if (stage) {
  const loadMap = () => import('./hero-map.bundle.js').catch(() => {
    fallback?.removeAttribute('hidden');
  });

  if (navigator.connection?.saveData) {
    fallback?.removeAttribute('hidden');
  } else if ('requestIdleCallback' in window) {
    window.requestIdleCallback(loadMap, { timeout: 2500 });
  } else {
    window.addEventListener('load', () => window.setTimeout(loadMap, 300), { once: true });
  }
}
