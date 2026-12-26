/**
 * Tools (0.18.5): the platform's own screens, from the community. Owner only, on the Mac the platform runs on.
 * The links go to the master's /open page; the browser is signed in there by the master's own cookie, set when
 * `pnpm dev` / `pnpm open` opened it (0.18.9). The community never holds a token.
 */
import { useEffect, useState } from 'react';
import { get } from './api';
import type { Ctx } from './App';

export interface Tool {
  id: string;
  label: string;
  hint: string;
  available: boolean;
  url: string | null;
}

export function useTools(ctx: Ctx): { running: boolean; mode: string; tools: Tool[] } | null {
  const [t, setT] = useState<{ running: boolean; mode: string; tools: Tool[] } | null>(null);
  useEffect(() => {
    if (ctx.me.role === 'owner') void get<{ running: boolean; mode: string; tools: Tool[] }>('/api/tools').then(setT, () => setT(null));
  }, [ctx.me.role]);
  return t;
}

export function ToolTiles({ ctx, compact = false }: { ctx: Ctx; compact?: boolean }) {
  const t = useTools(ctx);
  if (!t) return null;
  if (!t.running) return <p className="muted small">The platform is not running, so its tools are closed. Start it with <code>pnpm dev</code>.</p>;
  return (
    <div className={`tools ${compact ? 'compact' : ''}`}>
      {t.tools.map((x) =>
        x.available && x.url ? (
          <a key={x.id} className="tool" href={x.url} target="_blank" rel="noopener noreferrer">
            <b>{x.label} ↗</b>
            {!compact && <span className="muted small">{x.hint}</span>}
          </a>
        ) : (
          <span key={x.id} className="tool off" title={x.id === 'tutor' ? 'The tutor runs in DEV only.' : 'Not available'}>
            <b>{x.label}</b>
            {!compact && <span className="muted small">{x.id === 'tutor' ? 'Runs in DEV only.' : x.hint}</span>}
          </span>
        ),
      )}
    </div>
  );
}

export function Tools({ ctx }: { ctx: Ctx }) {
  return (
    <div className="page narrow">
      <h1>Tools</h1>
      <p className="muted">The platform's own screens. They open in a new tab, signed in. Only you see these, and they work on this Mac only; your family's devices never reach them.</p>
      <ToolTiles ctx={ctx} />
      <section className="card mt">
        <h3>If a tool says this browser is not signed in</h3>
        <p className="muted small">
          This browser was not opened by the platform yet. Run <code>pnpm open</code> on this Mac (<code>pnpm dev</code> does it when it starts); the browser then stays signed in, also after restarts.
        </p>
      </section>
    </div>
  );
}
