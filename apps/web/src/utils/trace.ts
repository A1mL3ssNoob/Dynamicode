import { apiClient } from '../api/client';

/**
 * Records what the user does and what they see, and hands it to the engine, which keeps it on this
 * machine. Typed text is not recorded; sent messages are, as part of the command.
 */
interface UiTraceEntry {
  t: string;
  kind: string;
  data: Record<string, unknown>;
}

const SEND_EVERY_MS = 2_000;
const MAX_QUEUE = 2_000;
const MAX_BATCH = 200;
const DEAD_CLICK_MS = 1_000;
const RAGE_CLICKS = 3;
const SLOW_MS = 200;

let queue: UiTraceEntry[] = [];
let sending = false;

export function trace(kind: string, data: Record<string, unknown> = {}): void {
  queue.push({ t: new Date().toISOString(), kind, data });
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
}

async function send(): Promise<void> {
  if (sending || queue.length === 0) return;
  sending = true;
  const batch = queue.slice(0, MAX_BATCH);
  queue = queue.slice(batch.length);
  try {
    await apiClient.sendTrace(batch);
  } catch {
    // The engine is restarting or offline: exactly when the trace matters, so keep it
    queue = [...batch, ...queue].slice(-MAX_QUEUE);
  } finally {
    sending = false;
  }
}

const INTERACTIVE = 'button,a,input,textarea,select,label,[role="button"],[role="menuitem"],[role="switch"],[tabindex]';
const short = (s: string | null | undefined, max = 60): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function describe(el: Element): string {
  const field = el.matches('input,textarea,select');
  const label =
    el.getAttribute('aria-label') ||
    el.getAttribute('data-tip') ||
    (field ? el.getAttribute('placeholder') : (el as HTMLElement).innerText);
  const cls = typeof el.className === 'string' ? short(el.className).split(' ').slice(0, 3).join('.') : '';
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}${label ? ` "${short(label)}"` : ''}`;
}

/** Mutations that happen anyway and do not mean the click did something. */
const AMBIENT = '.turn-wait,.tooltip,.tr-think,.msg-text,.num';

function watchForResponse(target: Element, what: string): void {
  if (target.matches('input,textarea,select,:disabled,[aria-disabled="true"]')) return;
  const focusBefore = document.activeElement;
  let responded = false;
  const respond = () => {
    responded = true;
  };
  const observer = new MutationObserver((records) => {
    const meaningful = records.some((r) => {
      // React rewrites these on every render of a form field
      if (r.attributeName === 'name' || r.attributeName === 'type') return false;
      const el = r.target instanceof Element ? r.target : r.target.parentElement;
      return el !== null && !el.closest(AMBIENT);
    });
    if (meaningful) respond();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  window.addEventListener('hashchange', respond, { once: true });
  window.setTimeout(() => {
    observer.disconnect();
    window.removeEventListener('hashchange', respond);
    // Clicking what is already selected rightly does nothing
    const alreadyOn = target.matches('.on,[aria-selected="true"],[aria-current]');
    if (!responded && !alreadyOn && document.activeElement === focusBefore) trace('deadclick', { on: what });
  }, DEAD_CLICK_MS);
}

/** Text that is cut off without an ellipsis, or sticks out of its box. */
function findOverflow(): string[] {
  const found: string[] = [];
  for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
    if (found.length >= 5) break;
    if (el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0) continue;
    const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
    if (!ownText) continue;
    const style = getComputedStyle(el);
    if (style.display === 'inline' || style.textOverflow === 'ellipsis') continue;
    if (/auto|scroll/.test(style.overflowX)) continue;
    found.push(`${describe(el)} ${el.scrollWidth}>${el.clientWidth}`);
  }
  return found;
}

let overflowTimer = 0;
const reportedOverflow = new Set<string>();
function checkLayoutSoon(): void {
  window.clearTimeout(overflowTimer);
  overflowTimer = window.setTimeout(() => {
    const items = findOverflow().filter((item) => !reportedOverflow.has(item));
    items.forEach((item) => reportedOverflow.add(item));
    if (items.length > 0) trace('overflow', { route: window.location.hash, items, width: window.innerWidth });
  }, 800);
}

function observePerformance(type: string, options: Record<string, unknown>, kind: string): void {
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < SLOW_MS) continue;
        const target = (entry as PerformanceEventTiming).target;
        trace(kind, {
          name: entry.name,
          ms: Math.round(entry.duration),
          ...(target instanceof Element ? { on: describe(target) } : {}),
        });
      }
    }).observe({ type, ...options } as PerformanceObserverInit);
  } catch {
    // Not supported by this WebView
  }
}

/** Call once, before the app renders. */
export function installTrace(): void {
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio });
  trace('open', { route: window.location.hash, ...viewport(), agent: navigator.userAgent });

  let lastClick = { what: '', at: 0, count: 0 };
  const onClick = (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const target = e.target.closest(INTERACTIVE);
    const what = describe(target ?? e.target);
    trace(e.type === 'contextmenu' ? 'rightclick' : 'click', { on: what, x: e.clientX, y: e.clientY });
    if (e.type === 'contextmenu') return;
    lastClick =
      lastClick.what === what && e.timeStamp - lastClick.at < 700
        ? { what, at: e.timeStamp, count: lastClick.count + 1 }
        : { what, at: e.timeStamp, count: 1 };
    if (lastClick.count === RAGE_CLICKS) trace('rageclick', { on: what });
    if (target) watchForResponse(target, what);
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('contextmenu', onClick, true);

  document.addEventListener(
    'keydown',
    (e) => {
      // Only shortcuts and control keys, never what is typed
      const modifier = e.ctrlKey || e.metaKey || e.altKey;
      if (e.repeat || (!modifier && !/^(Enter|Escape|Tab|Arrow\w+|F\d+)$/.test(e.key))) return;
      if (/^(Control|Meta|Alt|Shift)$/.test(e.key)) return;
      const keys = [e.ctrlKey && 'Ctrl', e.metaKey && 'Meta', e.altKey && 'Alt', e.shiftKey && 'Shift', e.key];
      trace('key', { keys: keys.filter(Boolean).join('+'), in: e.target instanceof Element ? describe(e.target) : '' });
    },
    true,
  );

  window.addEventListener('hashchange', () => {
    trace('route', { to: window.location.hash });
    checkLayoutSoon();
  });
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      trace('resize', viewport());
      checkLayoutSoon();
    }, 500);
  });
  document.addEventListener('visibilitychange', () => trace('window', { state: document.visibilityState }));
  window.addEventListener('error', (e) =>
    trace('error', { message: e.message, at: `${e.filename}:${e.lineno}:${e.colno}`, stack: e.error?.stack }),
  );
  window.addEventListener('unhandledrejection', (e) =>
    trace('error', { message: String(e.reason?.message ?? e.reason), stack: e.reason?.stack }),
  );
  const consoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    trace('log.error', { args: args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))) });
    consoleError(...args);
  };

  observePerformance('longtask', {}, 'freeze');
  observePerformance('event', { durationThreshold: SLOW_MS }, 'slow-input');
  checkLayoutSoon();

  window.setInterval(() => void send(), SEND_EVERY_MS);
  window.addEventListener('pagehide', () => void send());
}

/** Saves the trace as one file on this machine and returns what to tell the user. */
export async function exportTrace(): Promise<string> {
  for (let i = 0; i < MAX_QUEUE / MAX_BATCH && queue.length > 0; i += 1) await send();
  try {
    const res = await apiClient.exportTrace();
    return res.ok ? `已导出到 ${res.path}` : (res.error ?? '导出失败');
  } catch (err) {
    return err instanceof Error ? err.message : '导出失败';
  }
}
