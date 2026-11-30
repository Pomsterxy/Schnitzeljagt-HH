/**
 * Weiches Einblenden von Karten und Bereichen:
 * - was beim Erscheinen schon im Bild ist, blendet kurz nacheinander ein,
 * - was weiter unten liegt, blendet ein, sobald man hinscrollt.
 * Läuft im MutationObserver (vor dem Zeichnen), damit nichts aufblitzt.
 * Bei "Bewegung reduzieren" oder ohne IntersectionObserver passiert nichts.
 */
const CANDIDATES =
  '.card, .topic-card, .hero-card, .lilli-says, .gallery, .chat-route, .people-picker, .tour-settings, .leaderboard, .cardlet, .badge, .cache-item, .extra-card, .lilli-msg, .me-msg';
/** Diese bewegen sich schon selbst oder sitzen in festen Leisten und Fenstern */
const SKIP_CLASS = /(^|\s)(rise|fade|pop|slidedown|shake|reveal|reveal-now)(\s|$)/;
const SKIP_INSIDE = '.overlay, .dialog, .tabbar, .play-head, .step-bar, .chat-head, .cache-top, .undo-toast';

export function watchReveal(root: HTMLElement): void {
  if (typeof IntersectionObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const io = new IntersectionObserver(
    (entries) => {
      let i = 0;
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLElement;
        el.style.transitionDelay = `${Math.min(i++ * 60, 240)}ms`;
        el.classList.add('in');
        io.unobserve(el);
      }
    },
    { rootMargin: '0px 0px -6% 0px' },
  );

  const handle = (nodes: Element[]) => {
    const vh = window.innerHeight;
    let now = 0;
    for (const el of nodes) {
      if (!(el instanceof HTMLElement) || SKIP_CLASS.test(el.className) || el.closest(SKIP_INSIDE)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.top < vh) {
        // schon sichtbar: kurz nacheinander einblenden
        el.style.animationDelay = `${Math.min(now++ * 55, 330)}ms`;
        el.classList.add('reveal-now');
      } else {
        el.classList.add('reveal');
        io.observe(el);
      }
    }
  };

  const mo = new MutationObserver((records) => {
    const found: Element[] = [];
    for (const rec of records) {
      rec.addedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement)) return;
        if (n.matches(CANDIDATES)) found.push(n);
        n.querySelectorAll(CANDIDATES).forEach((c) => found.push(c));
      });
    }
    if (found.length) handle(found);
  });
  mo.observe(root, { childList: true, subtree: true });
}
