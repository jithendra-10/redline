/**
 * Keeps a floating Redline element (the card or the status chip) next to the chat box.
 *
 * Chat sites move their composer without firing resize or scroll: a sidebar slides
 * open, the welcome screen turns into a conversation, the box grows while you type,
 * the page zoom changes and CSS transitions play afterwards. So instead of reacting
 * to events, this checks the composer's position a few times per second and calls
 * `place` only when something actually moved. Cheap: one getBoundingClientRect per tick.
 */
export interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** Viewport size at the time of measuring. */
  vw: number;
  vh: number;
}

const TICK_MS = 120;

function measure(el: Element): Box | null {
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  // Hidden (display:none) or collapsed composers have no box to follow.
  if (r.width === 0 && r.height === 0) return null;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height, vw, vh };
}

const same = (a: Box | null, b: Box | null) =>
  !!a && !!b &&
  Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 &&
  Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5 &&
  a.vw === b.vw && a.vh === b.vh;

/** Calls place(box) now and whenever the element moves; place(null) when it disappears. Returns stop(). */
export function follow(el: Element, place: (box: Box | null) => void): () => void {
  let last: Box | null | undefined;
  let raf = 0;
  let lastTick = 0;
  let stopped = false;

  const check = () => {
    const box = measure(el);
    const changed = last === undefined || (box === null) !== (last === null) || (box !== null && !same(box, last ?? null));
    if (changed) {
      last = box;
      place(box);
    }
  };
  const loop = (t: number) => {
    if (stopped) return;
    // Only while the tab is visible: rAF pauses on hidden tabs anyway.
    if (t - lastTick >= TICK_MS) {
      lastTick = t;
      check();
    }
    raf = requestAnimationFrame(loop);
  };
  // Events still give an instant update; the loop catches everything else.
  const now = () => check();
  window.addEventListener('resize', now);
  window.addEventListener('scroll', now, true);
  check();
  raf = requestAnimationFrame(loop);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', now);
    window.removeEventListener('scroll', now, true);
  };
}
