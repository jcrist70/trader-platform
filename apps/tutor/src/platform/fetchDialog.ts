/**
 * The tutor's "fetch and load" popup (0.16.4, owner: "the user needs a popup giving a choice to fetch and load").
 * Shown when Load names a day the store does not hold: it says what would be fetched, asks, then shows the fetch
 * progress until the day is stored and loads. Plain DOM over the copied screens, so tradeTutor's own App is
 * unchanged.
 */

export interface FetchOffer {
  symbol: string;
  day: string;
  feed: 'iex' | 'sip';
  /** Days already recorded for the symbol, newest first, as "2026-12-22 (SIP)". */
  recorded: string[];
}

export interface FetchDialog {
  /** Resolves true for "Fetch and load", false for Cancel (or Esc). */
  ask(offer: FetchOffer): Promise<boolean>;
  /** Progress while fetching; closes on done. */
  progress(text: string): void;
  done(): void;
  fail(message: string): Promise<void>;
}

const css = `
.tp-fetch-back{position:fixed;inset:0;background:rgba(2,6,23,.62);display:flex;align-items:center;justify-content:center;z-index:9999;font:14px/1.45 system-ui,-apple-system,sans-serif}
.tp-fetch{background:#111827;color:#e5e7eb;border:1px solid #334155;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.5);width:min(520px,92vw);padding:22px 24px}
.tp-fetch h2{margin:0 0 10px;font-size:17px;color:#f8fafc}
.tp-fetch p{margin:0 0 10px;color:#cbd5e1}
.tp-fetch .tp-dim{color:#94a3b8;font-size:13px}
.tp-fetch .tp-row{display:flex;gap:10px;justify-content:flex-end;margin-top:16px}
.tp-fetch button{font:600 14px system-ui,sans-serif;border-radius:8px;padding:8px 16px;cursor:pointer;border:1px solid #334155;background:#1f2937;color:#e5e7eb}
.tp-fetch button.tp-go{background:#2563eb;border-color:#3b82f6;color:#fff}
.tp-fetch button:focus-visible{outline:2px solid #93c5fd;outline-offset:2px}
.tp-fetch .tp-bar{height:6px;border-radius:3px;background:#1e293b;overflow:hidden;margin:14px 0 6px}
.tp-fetch .tp-bar i{display:block;height:100%;width:40%;background:#3b82f6;animation:tp-slide 1.2s ease-in-out infinite}
@keyframes tp-slide{0%{margin-left:-40%}100%{margin-left:100%}}
.tp-fetch .tp-err{color:#fca5a5}
`;

export function domFetchDialog(): FetchDialog {
  let back: HTMLDivElement | null = null;
  let box: HTMLDivElement | null = null;
  const open = () => {
    if (!document.getElementById('tp-fetch-css')) {
      const s = document.createElement('style');
      s.id = 'tp-fetch-css';
      s.textContent = css;
      document.head.appendChild(s);
    }
    back = document.createElement('div');
    back.className = 'tp-fetch-back';
    box = document.createElement('div');
    box.className = 'tp-fetch';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    back.appendChild(box);
    document.body.appendChild(back);
    return box;
  };
  const close = () => {
    back?.remove();
    back = box = null;
  };
  const el = (tag: string, text: string, cls?: string) => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  return {
    ask: (o) =>
      new Promise<boolean>((resolve) => {
        const b = open();
        b.setAttribute('aria-labelledby', 'tp-fetch-title');
        const h = el('h2', `${o.symbol} on ${o.day} is not recorded`);
        h.id = 'tp-fetch-title';
        b.append(
          h,
          el('p', `Fetch it from Alpaca's history on the ${o.feed.toUpperCase()} feed (trades, quotes and 1-minute bars of the regular session, 09:30–16:00 ET), keep it permanently in your data folder (it is never fetched again), and load it? A whole day can take a minute or two.`),
          el('p', o.recorded.length ? `Already recorded for ${o.symbol}: ${o.recorded.slice(0, 8).join(', ')}${o.recorded.length > 8 ? ', …' : ''}.` : `Nothing is recorded for ${o.symbol} yet.`, 'tp-dim'),
        );
        const row = el('div', '', 'tp-row');
        const cancel = el('button', 'Cancel') as HTMLButtonElement;
        const go = el('button', 'Fetch and load', 'tp-go') as HTMLButtonElement;
        row.append(cancel, go);
        b.append(row);
        const finish = (v: boolean) => {
          document.removeEventListener('keydown', key);
          if (!v) close();
          resolve(v);
        };
        const key = (e: KeyboardEvent) => {
          if (e.key === 'Escape') finish(false);
        };
        document.addEventListener('keydown', key);
        cancel.onclick = () => finish(false);
        go.onclick = () => finish(true);
        go.focus();
      }),
    progress: (text) => {
      if (!box) open();
      box!.replaceChildren(el('h2', 'Fetching from Alpaca history'), el('div', '', 'tp-bar'), el('p', text, 'tp-dim'));
      box!.querySelector('.tp-bar')!.appendChild(document.createElement('i'));
    },
    done: close,
    fail: (message) =>
      new Promise<void>((resolve) => {
        if (!box) open();
        const ok = el('button', 'OK', 'tp-go') as HTMLButtonElement;
        const row = el('div', '', 'tp-row');
        row.append(ok);
        box!.replaceChildren(el('h2', 'Could not fetch that day'), el('p', message, 'tp-err'), row);
        ok.onclick = () => {
          close();
          resolve();
        };
        ok.focus();
      }),
  };
}
