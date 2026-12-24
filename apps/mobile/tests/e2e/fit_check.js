// Finds text that runs outside its button or chip, and anything that goes past the screen edge.
// Run inside the page (page.evaluate); returns a list of short descriptions, empty when everything fits.
(() => {
  const W = innerWidth, out = [];
  const name = (e) => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''));
  const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const visible = (e) => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
  // inside a sideways-scrolling strip (tabs, chips), a closed drawer, or something moved off screen on purpose
  const exempt = (e) => { for (let p = e; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; if (p.getAttribute('aria-hidden') === 'true' || p.inert) return true; if (s.transform !== 'none' && p.getBoundingClientRect().right <= 0) return true; } return false; };
  // something that cuts its content off on purpose (an ellipsis line, a clipped box) shows nothing outside
  const clippedBy = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowX !== 'visible' || s.overflow === 'hidden') { const r = p.getBoundingClientRect(); return r; } } return null; };
  if (document.documentElement.scrollWidth > W + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${W})`);
  for (const e of document.querySelectorAll('body *')) {
    if (!visible(e) || exempt(e)) continue;
    const r = e.getBoundingClientRect();
    const clip = clippedBy(e);
    const right = clip ? Math.min(r.right, clip.right) : r.right, left = clip ? Math.max(r.left, clip.left) : r.left;
    if ((right > W + 1 || left < -1) && e.children.length === 0 && txt(e)) out.push(`off screen: ${name(e)} "${txt(e)}" (${Math.round(left)}–${Math.round(right)})`);
    // text cut off at the edge of a box that hides what sticks out (not an ellipsis line: that one is checked below)
    else if (clip && e.children.length === 0 && txt(e) && (r.right > clip.right + 2 || r.left < clip.left - 2) && getComputedStyle(e).textOverflow !== 'ellipsis') out.push(`cut off by its box: ${name(e)} "${txt(e)}"`);
  }
  for (const e of document.querySelectorAll('button, .btn, a.btn, .pill, .chip, [role=tab], .sso, .opt, .qa, .tab')) {
    if (!visible(e) || exempt(e)) continue;
    const s = getComputedStyle(e);
    if (s.overflow === 'visible' || s.overflowX === 'visible') {
      // text (or a child) wider than the button and not cut off: it shows outside the button
      const r = e.getBoundingClientRect();
      for (const c of e.querySelectorAll('*')) { const cr = c.getBoundingClientRect(); if (cr.width > 1 && (cr.right > r.right + 2 || cr.left < r.left - 2) && txt(c)) { out.push(`outside its button: ${name(e)} "${txt(e)}"`); break; } }
      if (e.scrollWidth > e.clientWidth + 2 && e.children.length === 0) out.push(`outside its button: ${name(e)} "${txt(e)}"`);
    }
  }
  // cut off without "…": one-line text hidden at the edge with nothing to say there is more
  for (const e of document.querySelectorAll('body *')) {
    if (!visible(e) || exempt(e)) continue;
    const s = getComputedStyle(e);
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (own && s.whiteSpace.startsWith('nowrap') && s.overflowX === 'hidden' && s.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 2) out.push(`cut off without "…": ${name(e)} "${txt(e)}"`);
  }
  for (const e of document.querySelectorAll('input[placeholder]')) {
    if (!visible(e) || exempt(e) || e.value) continue;
    const s = getComputedStyle(e); const c = document.createElement('canvas').getContext('2d'); c.font = s.font;
    const room = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    if (c.measureText(e.placeholder).width > room + 2 && s.textOverflow !== 'ellipsis') out.push(`placeholder cut off: ${name(e)} "${e.placeholder.slice(0, 40)}"`);
  }
  return [...new Set(out)];
})()
