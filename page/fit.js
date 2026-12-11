// "Fit map" mode, injected into the map page. Makes the whole map visible in a small window:
// isolate the map element, hide the rest of the page, and shrink the map with a CSS transform
// (layout is untouched, so the map renders exactly the same, just smaller; hover still works).
(() => {
  if (window.__duneFit) return;

  const BAR = 22; // height of the overlay's own drag bar
  const style = document.createElement('style');
  style.textContent = `
    html.dune-fit-scale, html.dune-fit-scale body { overflow: hidden !important; }
    html.dune-fit-scale body * { visibility: hidden !important; }
    html.dune-fit-scale .dune-fit-target,
    html.dune-fit-scale .dune-fit-target *,
    html.dune-fit-scale [role="tooltip"], html.dune-fit-scale [role="tooltip"] *,
    html.dune-fit-scale [class*="tooltip"], html.dune-fit-scale [class*="tooltip"] *,
    html.dune-fit-scale [class*="tippy"], html.dune-fit-scale [class*="tippy"] *,
    html.dune-fit-scale [class*="popover"], html.dune-fit-scale [class*="popover"] * {
      visibility: visible !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  let cfg = null;
  let target = null;
  let natW = 0;
  let natH = 0;
  let origStyle = null;
  let findTimer = null;
  let watchTimer = null;

  const usable = (el) => el && el.isConnected && el.offsetWidth > 50 && el.offsetHeight > 50;

  function find() {
    for (const sel of cfg.selectors) {
      for (const el of document.querySelectorAll(sel)) if (usable(el)) return el;
    }
    return null;
  }

  function layout() {
    if (!target) return;
    const aw = window.innerWidth;
    const ah = window.innerHeight - BAR;
    const k = Math.min(aw / natW, ah / natH);
    Object.assign(target.style, {
      position: 'fixed',
      left: `${Math.max(0, (aw - natW * k) / 2)}px`,
      top: `${BAR + Math.max(0, (ah - natH * k) / 2)}px`,
      width: `${natW}px`,
      margin: '0',
      transformOrigin: '0 0',
      transform: `scale(${k})`,
      zIndex: '1',
    });
  }

  function apply() {
    target = find();
    if (!target) return false;
    natW = target.offsetWidth;
    natH = target.offsetHeight;
    origStyle = target.getAttribute('style');
    target.classList.add('dune-fit-target');
    document.documentElement.classList.add('dune-fit-scale');
    layout();
    return true;
  }

  function clear() {
    clearInterval(findTimer);
    clearInterval(watchTimer);
    findTimer = watchTimer = null;
    document.documentElement.classList.remove('dune-fit-scale');
    if (target) {
      target.classList.remove('dune-fit-target');
      if (origStyle === null) target.removeAttribute('style');
      else target.setAttribute('style', origStyle);
    }
    target = null;
    origStyle = null;
  }

  function watch() {
    // Pages re-render (tab switches, view toggles). Re-apply if our map element was replaced.
    watchTimer = setInterval(() => {
      if (!target || !target.isConnected) {
        clear();
        start();
      }
    }, 1500);
  }

  function start() {
    let tries = 0;
    findTimer = setInterval(() => {
      if (apply()) {
        clearInterval(findTimer);
        findTimer = null;
        watch();
      } else if (++tries > 60) {
        clearInterval(findTimer); // map never showed up (~30 s): leave the page as it is
        findTimer = null;
      }
    }, 500);
  }

  window.addEventListener('resize', () => {
    if (cfg && target) layout();
  });

  window.__duneFit = {
    enable(c) {
      if (cfg && JSON.stringify(cfg) === JSON.stringify(c) && (findTimer || (target && target.isConnected))) return;
      clear();
      cfg = c;
      start();
    },
    disable() {
      clear();
      cfg = null;
      window.dispatchEvent(new Event('resize'));
    },
  };
})();
