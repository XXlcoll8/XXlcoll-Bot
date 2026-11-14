// Seitenlogik nach der Showcase-Vorlage (ohne 3D): Loader, Wort-Animationen, Reveal, Count-up, Vergleichsregler,
// horizontale Galerie, Fortschritt, Navigation, Abschnittspunkte, Magnet-Buttons, Kartenneigung, Spotlight.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = matchMedia('(pointer: fine)').matches;
  const fmt = new Intl.NumberFormat('de-DE');

  // Einladungslink (Application-ID und Rechte wie in src/invite.js)
  const INVITE = 'https://discord.com/oauth2/authorize?client_id=1570358812039192576&permissions=1374792707318&scope=bot+applications.commands';
  $$('[data-invite]').forEach(a => { a.href = INVITE; a.target = '_blank'; a.rel = 'noopener'; });

  // ---------- Vergleichsregler ----------
  let compareIntro = null;
  const cmp = $('#compare');
  if (cmp) {
    const range = $('.cmp-range', cmp);
    const set = (p) => { p = clamp(p, 3, 97); cmp.style.setProperty('--p', p + '%'); if (range) range.value = p; };
    const fromEvent = (e) => { const r = cmp.getBoundingClientRect(); set((e.clientX - r.left) / r.width * 100); };
    cmp.addEventListener('pointerdown', e => { if (e.target === range) return; cmp.setPointerCapture?.(e.pointerId); cmp.classList.add('drag'); fromEvent(e); });
    cmp.addEventListener('pointermove', e => { if (cmp.classList.contains('drag')) fromEvent(e); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) cmp.addEventListener(t, () => cmp.classList.remove('drag'));
    range?.addEventListener('input', () => set(+range.value));
    set(50);
    compareIntro = () => {
      if (reduced) return;
      const t0 = performance.now();
      const tick = (now) => {
        if (cmp.classList.contains('drag')) return;
        const k = clamp((now - t0) / 1400), e = 1 - (1 - k) ** 3; set(88 - 38 * e);
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
  }

  // ---------- Text-Split & Reveal ----------
  $$('[data-split]').forEach(el => {
    let i = 0;
    el.innerHTML = el.innerHTML.trim().split(/\s+(?![^<]*>)/).map(w => `<span class="w"><span style="--i:${i++}">${w}</span></span>`).join(' ');
  });
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in'); io.unobserve(e.target);
    if (e.target.id === 'stats') countUp();
    if (e.target.id === 'compare') compareIntro?.();
  }), { threshold: .18, rootMargin: '0px 0px -6% 0px' });
  $$('.reveal, [data-split], #stats, #steps').forEach(el => io.observe(el));

  function countUp() {
    $$('[data-count]').forEach(el => {
      const to = +el.dataset.count, t0 = performance.now(), dur = reduced ? 1 : 1800;
      const tick = (now) => { const k = clamp((now - t0) / dur), e = 1 - (1 - k) ** 4;
        el.textContent = fmt.format(Math.round(to * e)); if (k < 1) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
  }

  // Eigenschaften: Lichtfleck folgt der Maus
  $$('.feature').forEach(f => f.addEventListener('pointermove', e => {
    const r = f.getBoundingClientRect(); f.style.setProperty('--mx', `${e.clientX - r.left}px`); f.style.setProperty('--my', `${e.clientY - r.top}px`);
  }));

  // ---------- Scroll: Fortschritt, Navigation, horizontale Galerie ----------
  const nav = $('#nav'), bar = $('#progress'), rooms = $('#einblicke'), track = $('#rooms-track'), roomsBar = $('#rooms-bar');
  const pinRooms = () => rooms && !reduced && innerWidth > 760;
  function layoutRooms() { if (rooms) rooms.style.height = pinRooms() ? `${track.scrollWidth - innerWidth + innerHeight}px` : ''; }
  let lastY = scrollY;
  function onScroll() {
    const y = scrollY, max = document.documentElement.scrollHeight - innerHeight;
    if (bar) bar.style.transform = `scaleX(${clamp(y / max)})`;
    nav?.classList.toggle('scrolled', y > 40);
    nav?.classList.toggle('hidden', y > lastY && y > 400 && !$('#nav-links')?.classList.contains('open'));
    lastY = y;
    if (pinRooms()) {
      const r = rooms.getBoundingClientRect(), p = clamp(-r.top / Math.max(1, r.height - innerHeight));
      track.style.transform = `translate3d(${-p * (track.scrollWidth - innerWidth)}px,0,0)`;
      if (roomsBar) roomsBar.style.transform = `scaleX(${p})`;
    } else if (track) track.style.transform = '';
  }
  let queued = false;
  addEventListener('scroll', () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; onScroll(); }); }, { passive: true });
  addEventListener('resize', () => { layoutRooms(); onScroll(); });

  // Abschnitts-Navigation: Menü oben + Punkte am rechten Rand (aus allen Sektionen mit data-nav)
  const dots = $('#dots'), navSections = $$('[data-nav]');
  if (dots) dots.innerHTML = navSections.map(s => `<a href="#${s.id}" data-id="${s.id}"><span>${s.dataset.nav}</span><i></i></a>`).join('');
  const navIo = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    $$('.nav-links a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id));
    if (dots) $$('a', dots).forEach(a => a.classList.toggle('active', a.dataset.id === e.target.id));
  }), { rootMargin: '-45% 0px -50% 0px' });
  navSections.forEach(s => navIo.observe(s));

  // Mobiles Menü
  const toggle = $('#nav-toggle'), links = $('#nav-links');
  toggle?.addEventListener('click', () => { const o = links.classList.toggle('open'); toggle.setAttribute('aria-expanded', o); toggle.setAttribute('aria-label', o ? 'Menü schließen' : 'Menü öffnen'); });
  links?.addEventListener('click', e => { if (e.target.closest('a')) { links.classList.remove('open'); toggle.setAttribute('aria-expanded', false); } });

  // ---------- Maus-Effekte (nur Maus, kein eigener Mauszeiger) ----------
  if (finePointer && !reduced) {
    $$('.magnetic').forEach(b => {
      b.addEventListener('pointermove', e => { const r = b.getBoundingClientRect();
        b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .25}px, ${(e.clientY - r.top - r.height / 2) * .35}px)`; });
      b.addEventListener('pointerleave', () => { b.style.transform = ''; });
    });
    $$('.room-art, .tilt').forEach(a => {
      const k = a.classList.contains('tilt') ? 4 : 10;
      a.addEventListener('pointermove', e => { const r = a.getBoundingClientRect();
        a.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - .5) * k}deg`); a.style.setProperty('--rx', `${-((e.clientY - r.top) / r.height - .5) * k}deg`); });
      a.addEventListener('pointerleave', () => { a.style.setProperty('--rx', '0deg'); a.style.setProperty('--ry', '0deg'); });
    });
  }

  // ---------- Start ----------
  layoutRooms(); onScroll();
  const start = () => setTimeout(() => { document.body.classList.remove('is-loading'); setTimeout(() => document.body.classList.add('ready'), 250); }, reduced ? 0 : 650);
  document.fonts?.ready ? document.fonts.ready.then(start) : start();
})();
