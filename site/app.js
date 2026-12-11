// Startseite: Einladungslink, Vergleichsregler, mobiles Menü.
(() => {
  const $ = (s, r = document) => r.querySelector(s);

  // Einladungslink (Application-ID und Rechte wie in src/invite.js)
  const INVITE = 'https://discord.com/oauth2/authorize?client_id=1570358812039192576&permissions=1374792707318&scope=bot+applications.commands';
  document.querySelectorAll('[data-invite]').forEach(a => { a.href = INVITE; a.target = '_blank'; a.rel = 'noopener'; });

  // Vergleichsregler: Ziehen verschiebt die Trennlinie, senkrechtes Wischen scrollt weiter (touch-action: pan-y)
  const cmp = $('#compare');
  if (cmp) {
    const range = $('.cmp-range', cmp);
    const set = p => { p = Math.min(97, Math.max(3, p)); cmp.style.setProperty('--p', p + '%'); range.value = p; };
    const fromEvent = e => { const r = cmp.getBoundingClientRect(); set((e.clientX - r.left) / r.width * 100); };
    cmp.addEventListener('pointerdown', e => { cmp.setPointerCapture?.(e.pointerId); cmp.dataset.drag = '1'; fromEvent(e); });
    cmp.addEventListener('pointermove', e => { if (cmp.dataset.drag) fromEvent(e); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) cmp.addEventListener(t, () => { delete cmp.dataset.drag; });
    range.addEventListener('input', () => set(+range.value));
    set(50);
  }

  // Mobiles Menü (Beschriftung nach <html lang>: /de/ = Deutsch, sonst Englisch)
  const T = document.documentElement.lang.startsWith('de')
    ? { open: 'Menü öffnen', close: 'Menü schließen' }
    : { open: 'Open menu', close: 'Close menu' };
  const toggle = $('#nav-toggle'), links = $('#nav-links');
  if (!toggle || !links) return;
  const close = () => { links.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-label', T.open); };
  toggle.addEventListener('click', () => {
    const open = links.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open)); toggle.setAttribute('aria-label', open ? T.close : T.open);
  });
  links.addEventListener('click', e => { if (e.target.closest('a')) close(); });
})();
