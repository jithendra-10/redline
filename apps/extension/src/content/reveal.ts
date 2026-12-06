import { rehydrate } from '@redline/core/src/placeholders';
import { follow, type Box } from './follow';

/** Same shape rehydrate() matches: "[PERSON_1 · client]", "[PERSON_1]", "[ person_1 ]". */
const PH_RE = /\[\s*([A-Za-z_]+_\d+)\b[^\]\n]{0,60}\]/g;
const PH_HINT = /\[\s*[A-Za-z_]+_\d+/;
const EDITABLE = '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
const SKIP = `${EDITABLE}, textarea, input, script, style`;
/** Text nodes are grouped per block so a placeholder the page split ("[PERSON" + "_1]") is still found. */
const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, div, section, article';
/** Styles a mirror copies from the block it covers. */
const MIRROR_STYLES = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'color', 'text-align',
  'white-space', 'word-break', 'overflow-wrap', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'box-sizing', 'tab-size',
];

const CSS = `
:host { all: initial; }
.pill { position: fixed; right: 20px; top: 72px; z-index: 2147483646; display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; border-radius: 999px; border: 1px solid #e3dccb; background: #fffdf7; color: #1d1b16;
  box-shadow: 0 8px 24px rgba(0,0,0,.18); font: 600 13px/1 Inter, system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; }
.pill:disabled { opacity: .6; cursor: not-allowed; }
.pill[aria-pressed="true"] { background: #1f7a4d; border-color: #1f7a4d; color: #fff; }
@media (prefers-color-scheme: dark) { .pill { background: #1f1d17; color: #f1ede2; border-color: #3a362d; } }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #c8102e; }
.pill[aria-pressed="true"] .dot { background: #fff; }
.pill:disabled .dot { background: #9a937f; }
`;

/**
 * Replaces placeholders across a run of text nodes. Calls before(node) right before a node changes.
 * Works when the page split one placeholder over several nodes.
 */
function rehydrateNodes(nodes: Text[], session: Record<string, string>, before: (n: Text) => void): boolean {
  const values = nodes.map((n) => n.nodeValue ?? '');
  const joined = values.join('');
  if (!PH_HINT.test(joined)) return false;
  const matches: { s: number; e: number; text: string }[] = [];
  for (const m of joined.matchAll(PH_RE)) {
    const text = rehydrate(m[0], session);
    if (text !== m[0]) matches.push({ s: m.index ?? 0, e: (m.index ?? 0) + m[0].length, text });
  }
  if (!matches.length) return false;
  let acc = 0;
  const parts = nodes.map((node, i) => {
    const value = values[i] ?? '';
    const part = { node, value, next: value, start: acc };
    acc += value.length;
    return part;
  });
  // Last match first, so earlier offsets inside the same node stay valid.
  for (const m of matches.reverse()) {
    let placed = false;
    for (const p of parts) {
      const end = p.start + p.value.length;
      if (end <= m.s || p.start >= m.e) continue;
      const ls = Math.max(0, m.s - p.start);
      const le = Math.min(p.value.length, m.e - p.start);
      p.next = p.next.slice(0, ls) + (placed ? '' : m.text) + p.next.slice(le);
      placed = true;
    }
  }
  for (const p of parts) {
    if (p.next === p.value) continue;
    before(p.node);
    p.node.nodeValue = p.next;
  }
  return true;
}

/** Text nodes under root, grouped by their nearest block element, in document order. */
function textRuns(root: Node, skip: (n: Text) => boolean): Text[][] {
  const groups = new Map<Element | null, Text[]>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (!n.nodeValue || skip(n)) continue;
    const block = n.parentElement?.closest(BLOCK) ?? null;
    const list = groups.get(block);
    if (list) list.push(n);
    else groups.set(block, [n]);
  }
  return [...groups.values()];
}

const COVER = 'data-redline-cover';
let coverStyle: HTMLStyleElement | null = null;

/** Hides a reply block while its copy is shown. Only an attribute changes: the block's text never does. */
function cover(el: Element, on: boolean) {
  if (on && !coverStyle?.isConnected) {
    coverStyle = document.createElement('style');
    coverStyle.textContent = `[${COVER}] { visibility: hidden !important; }`;
    (document.head ?? document.documentElement).append(coverStyle);
  }
  if (on) {
    el.setAttribute(COVER, '');
    // If the page's security policy blocked the style, hide it directly so the two never overlap.
    if (getComputedStyle(el).visibility !== 'hidden' && el instanceof HTMLElement) {
      el.style.setProperty('visibility', 'hidden', 'important');
      el.setAttribute(`${COVER}-inline`, '');
    }
  } else if (el.hasAttribute(COVER)) {
    el.removeAttribute(COVER);
    if (el instanceof HTMLElement && el.hasAttribute(`${COVER}-inline`)) {
      el.style.removeProperty('visibility');
      el.removeAttribute(`${COVER}-inline`);
    }
  }
}

interface Mirror {
  node: HTMLElement;
  stop: () => void;
  html: string;
  box: Box | null;
}

/**
 * Shows real values in place of placeholders in the AI's replies — in this tab's DOM only.
 * Nothing is sent anywhere; turning it off restores the exact placeholder text.
 *
 * Plain reply text is swapped in place. Replies inside an editable block (ChatGPT's "Writing"
 * block) are never changed, because the site could save or send what is typed there: the block
 * is hidden and a read-only copy with the real names takes its place until you turn this off.
 * The chat box itself is never touched.
 */
export class Reveal {
  private host = document.createElement('redline-reveal');
  private root = this.host.attachShadow({ mode: 'closed' });
  private btn = document.createElement('button');
  private on = false;
  private originals = new Map<Text, string>();
  private observer = new MutationObserver((records) => this.onMutations(records));
  private pending: MutationRecord[] = [];
  private scheduled = false;
  /** True once a placeholder is on the page outside the chat box (the message was sent or the reply came in). */
  private ready = false;
  private waiting = new MutationObserver(() => this.queueReadyCheck());
  private readyTimer = 0;
  private mirrors = new Map<HTMLElement, Mirror>();
  private onFocusChange = () => this.placeAllMirrors();
  private onScroll = () => {
    for (const [el, m] of this.mirrors) m.node.scrollTop = el.scrollTop;
  };

  constructor(
    private getSession: () => Record<string, string>,
    private exclude: () => Element[],
    /** True for a chat box the user types into: never covered or changed. */
    private isComposer: (el: Element) => boolean,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    this.btn.className = 'pill';
    this.btn.setAttribute('aria-pressed', 'false');
    this.btn.innerHTML = '<span class="dot"></span><span class="label"></span>';
    this.setWaiting();
    this.btn.addEventListener('mousedown', (e) => e.preventDefault());
    this.btn.addEventListener('click', () => this.toggle());
    this.root.append(style, this.btn);
  }

  get isOn() {
    return this.on;
  }

  show() {
    if (!this.host.isConnected) document.documentElement.append(this.host);
    if (!this.ready) {
      this.checkReady();
      if (!this.ready) this.waiting.observe(document.body, { subtree: true, childList: true, characterData: true });
    }
  }

  /** Disabled until there is something to show: the chat box itself always keeps the placeholders. */
  private setWaiting() {
    this.btn.disabled = true;
    this.btn.title = 'Available after you send. The chat box always keeps the placeholders, so the AI never sees real names.';
    this.btn.querySelector('.label')!.textContent = 'Redline · Real names after you send';
  }

  private queueReadyCheck() {
    if (this.readyTimer) return;
    this.readyTimer = window.setTimeout(() => {
      this.readyTimer = 0;
      this.checkReady();
    }, 300);
  }

  private checkReady() {
    if (this.ready) return;
    const session = this.getSession();
    const found =
      textRuns(document.body, (n) => this.skip(n)).some((run) => {
        const text = run.map((n) => n.nodeValue).join('');
        return PH_HINT.test(text) && rehydrate(text, session) !== text;
      }) || this.replyBlocks(session).length > 0;
    if (!found) return;
    this.ready = true;
    this.waiting.disconnect();
    this.btn.disabled = false;
    this.btn.title = 'Shows real names in this tab only. Nothing is sent.';
    this.btn.querySelector('.label')!.textContent = 'Redline · Show real names';
  }

  toggle() {
    if (!this.ready) return;
    this.on = !this.on;
    this.btn.setAttribute('aria-pressed', String(this.on));
    this.btn.querySelector('.label')!.textContent = this.on ? 'Redline · Showing real names (local)' : 'Redline · Show real names';
    if (this.on) {
      this.scan(document.body);
      this.syncMirrors();
      this.observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      document.addEventListener('focusin', this.onFocusChange, true);
      document.addEventListener('focusout', this.onFocusChange, true);
      window.addEventListener('scroll', this.onScroll, true);
    } else {
      this.observer.disconnect();
      this.pending = [];
      document.removeEventListener('focusin', this.onFocusChange, true);
      document.removeEventListener('focusout', this.onFocusChange, true);
      window.removeEventListener('scroll', this.onScroll, true);
      for (const [node, text] of this.originals) if (node.isConnected) node.nodeValue = text;
      this.originals.clear();
      for (const [el, m] of this.mirrors) {
        m.stop();
        m.node.remove();
        cover(el, false);
      }
      this.mirrors.clear();
    }
  }

  /** Re-apply after new pastes (session grew). */
  refresh() {
    if (!this.on) return;
    this.scan(document.body);
    this.syncMirrors();
  }

  private skip(node: Node): boolean {
    const el = node.parentElement;
    if (!el) return true;
    if (el.closest(SKIP) || el.closest('[data-redline-mirror]')) return true;
    return this.exclude().some((x) => x.contains(el));
  }

  private scan(root: Node) {
    const session = this.getSession();
    for (const run of textRuns(root, (n) => this.skip(n))) {
      rehydrateNodes(run, session, (n) => {
        if (!this.originals.has(n)) this.originals.set(n, n.nodeValue ?? '');
      });
    }
  }

  private onMutations(records: MutationRecord[]) {
    this.pending.push(...records);
    if (this.scheduled) return;
    this.scheduled = true;
    // Replies stream in token by token; batch work to one pass per frame.
    requestAnimationFrame(() => {
      this.scheduled = false;
      const batch = this.pending;
      this.pending = [];
      if (!this.on) return;
      this.observer.disconnect();
      const roots = new Set<Node>();
      for (const r of batch) {
        if (r.type === 'characterData') this.originals.delete(r.target as Text); // streaming changed it; re-capture
        const at = r.type === 'characterData' ? r.target.parentElement : (r.target as Element);
        const block = at?.closest?.(BLOCK) ?? at;
        if (block) roots.add(block);
      }
      for (const root of roots) if (root.isConnected) this.scan(root);
      this.syncMirrors();
      this.observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
  }

  // ---------------- Read-only copies over editable reply blocks ----------------

  /** Editable blocks that hold this tab's placeholders and are not a chat box. */
  private replyBlocks(session: Record<string, string>): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(EDITABLE)) {
      if (el.parentElement?.closest(EDITABLE)) continue; // the editable root only
      const text = el.textContent ?? '';
      if (!PH_HINT.test(text) || rehydrate(text, session) === text) continue;
      if (this.isComposer(el) || el.closest('form, fieldset') || this.exclude().some((x) => x.contains(el))) continue;
      out.push(el);
    }
    return out;
  }

  private syncMirrors() {
    if (!this.on) return;
    const session = this.getSession();
    const blocks = new Set(this.replyBlocks(session));
    for (const [el, m] of this.mirrors) {
      if (blocks.has(el)) continue;
      m.stop();
      m.node.remove();
      cover(el, false);
      this.mirrors.delete(el);
    }
    for (const el of blocks) this.renderMirror(el, session);
  }

  private renderMirror(el: HTMLElement, session: Record<string, string>) {
    let m = this.mirrors.get(el);
    if (!m) {
      const node = document.createElement('div');
      // Placed right after the block, so the page's own styles (paragraph spacing, fonts) still apply
      // and the copy scrolls and clips exactly like the block it covers.
      node.setAttribute('data-redline-mirror', '');
      node.setAttribute('aria-hidden', 'true');
      // The copy takes the clicks while it is shown, so you can select and copy the real names.
      // To edit the reply, turn "Show real names" off.
      Object.assign(node.style, { position: 'absolute', overflow: 'hidden', display: 'none', zIndex: '1', userSelect: 'text', cursor: 'text' });
      el.after(node);
      const mirror: Mirror = { node, stop: () => {}, html: '', box: null };
      this.mirrors.set(el, mirror);
      mirror.stop = follow(el, (box) => {
        mirror.box = box;
        this.placeMirror(el, mirror);
      });
      m = mirror;
    }
    const html = el.innerHTML;
    if (m.html === html) return;
    m.html = html;

    const copy = el.cloneNode(true) as HTMLElement;
    for (const x of [copy, ...copy.querySelectorAll(`[contenteditable], [id], [${COVER}], [${COVER}-inline]`)]) {
      x.removeAttribute('contenteditable');
      x.removeAttribute('id');
      x.removeAttribute(COVER);
      if (x.hasAttribute(`${COVER}-inline`) && x instanceof HTMLElement) {
        x.style.removeProperty('visibility');
        x.removeAttribute(`${COVER}-inline`);
      }
    }
    for (const run of textRuns(copy, () => false)) rehydrateNodes(run, session, () => {});
    const cs = getComputedStyle(el);
    for (const p of MIRROR_STYLES) copy.style.setProperty(p, cs.getPropertyValue(p));
    Object.assign(copy.style, { margin: '0', width: '100%', height: 'auto', minHeight: '0', maxHeight: 'none', overflow: 'visible', position: 'static', outline: 'none' });
    m.node.replaceChildren(copy);
    this.placeMirror(el, m);
  }

  private placeAllMirrors() {
    for (const [el, m] of this.mirrors) this.placeMirror(el, m);
  }

  private placeMirror(el: HTMLElement, m: Mirror) {
    // While you edit the block you see what is really in it.
    if (!m.box || !el.isConnected || el.contains(document.activeElement)) {
      m.node.style.display = 'none';
      cover(el, false);
      return;
    }
    if (m.node.previousElementSibling !== el) el.after(m.node); // the page re-ordered its children
    // Same parent, so the same offset parent: copy the block's offsets.
    Object.assign(m.node.style, {
      display: 'block',
      left: `${el.offsetLeft}px`,
      top: `${el.offsetTop}px`,
      width: `${el.offsetWidth}px`,
      height: `${el.offsetHeight}px`,
    });
    cover(el, true);
    // Line the copy's text up with the block's (margins can collapse differently in the copy).
    const copy = m.node.firstElementChild as HTMLElement | null;
    const real = el.firstElementChild;
    const first = copy?.firstElementChild;
    if (copy && real && first) {
      copy.style.marginTop = '0px';
      const want = real.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const got = first.getBoundingClientRect().top - m.node.getBoundingClientRect().top;
      if (Math.abs(want - got) > 0.5) copy.style.marginTop = `${want - got}px`;
    }
    m.node.scrollTop = el.scrollTop;
  }
}
