/**
 * Tools (0.18.5; for everyone from 0.20.0, ADR-0027): each person's own Live Trader, Tutor, tradeStat and desk, in
 * their own cell. The links are the gateway's paths on this same address; the gateway signs the page in with the
 * person's own cell. The community never holds a token.
 */
import { useEffect, useState } from 'react';
import { iconUrl, type IconName } from '@tp/service-kit/icons';
import { del, get } from './api';
import type { Ctx } from './App';

/** Each tool's tab icon and a few words on what it is for (0.24.7). */
const LOOK: Record<string, { icon: IconName; short: string }> = {
  trader: { icon: 'trader', short: 'Trade your account' },
  tutor: { icon: 'tutor', short: 'Practise a past day' },
  stat: { icon: 'stat', short: 'Your days and trades' },
  trendstat: { icon: 'studies', short: 'Studies and findings' },
  agent: { icon: 'agent', short: 'A strategy trades a day' },
  desk: { icon: 'desk', short: 'Services and data' },
};

export interface Tool {
  id: string;
  label: string;
  hint: string;
  available: boolean;
  /** Not built yet: shown greyed, never a link (0.24.8). */
  soon?: boolean;
  url: string | null;
}

export function useTools(ctx: Ctx): { running: boolean; mode: string; tools: Tool[] } | null {
  const [t, setT] = useState<{ running: boolean; mode: string; tools: Tool[] } | null>(null);
  useEffect(() => {
    void get<{ running: boolean; mode: string; tools: Tool[] }>('/api/tools').then(setT, () => setT(null));
  }, []);
  return t;
}

export function ToolTiles({ ctx, compact = false }: { ctx: Ctx; compact?: boolean }) {
  const t = useTools(ctx);
  if (!t) return null;
  return (
    <div className={`tools ${compact ? 'compact' : ''}`}>
      {t.tools.map((x) => {
        const look = LOOK[x.id];
        const off = !x.available || !x.url;
        const body = (
          <>
            {look ? <img className="tool-icon" src={iconUrl(look.icon)} alt="" /> : <span className="tool-icon" />}
            <span className="tool-text">
              <span className="tool-name">{x.label}</span>
              <span className="tool-hint">{x.soon ? (compact ? 'Coming soon' : x.hint) : off ? (x.id === 'tutor' ? 'Runs in DEV only.' : 'Not available') : compact ? (look?.short ?? x.hint) : x.hint}</span>
            </span>
            {!off && (
              <span className="tool-go" aria-hidden="true">
                ↗
              </span>
            )}
          </>
        );
        return off ? (
          <span key={x.id} className={x.soon ? 'tool off soon' : 'tool off'} title={x.soon ? x.hint : x.id === 'tutor' ? 'The tutor runs in DEV only.' : 'Not available'}>
            {body}
          </span>
        ) : (
          <a key={x.id} className="tool" href={x.url!} target="_blank" rel="noopener noreferrer" title={`${x.hint} Opens in a new tab.`}>
            {body}
          </a>
        );
      })}
    </div>
  );
}

export function Tools({ ctx }: { ctx: Ctx }) {
  const acct = useAccount();
  return (
    <div className="page narrow">
      <h1>Tools</h1>
      <SupportBanner ctx={ctx} />
      <p className="muted">
        Your own tools, on your own account: your trades, your data and your studies are yours alone. They open in a new tab. The first time, your services take a few seconds to start.
      </p>
      {acct && !acct.owner && !acct.keys.paper && (
        <div className="card warn-card">
          {acct.data === 'shared' ? (
            <>
              Market data comes through the owner's subscription, shared with you. <b>Add your own Alpaca paper key</b> to trade on paper in Live Trader:{' '}
            </>
          ) : (
            <>
              <b>No market data yet.</b> Add your own Alpaca paper key (free at alpaca.markets), or ask the owner to share theirs (Family page). Until then the Tutor and Trade Stats can't fetch days.{' '}
            </>
          )}
          <button className="link" onClick={() => ctx.go('settings')}>
            Settings → Your Alpaca account
          </button>
        </div>
      )}
      <ToolTiles ctx={ctx} />
    </div>
  );
}

export interface PaperAccount {
  id: string;
  label: string;
  keyEnd?: string;
  setAt?: string;
  accountEnd?: string;
  fromMac?: boolean;
}

export interface Account {
  owner: boolean;
  data?: 'own' | 'shared' | 'none';
  keys: { onMac?: boolean; paper?: { setAt: string; keyEnd: string } | null };
  /** 0.22.0: the person's paper accounts (labels and the keys' last four characters, never the keys). */
  accounts?: PaperAccount[];
  canAddKeys?: boolean;
  live: boolean;
  cell: { running: boolean };
  supportVisits: { ts: string; by: string; event: string; method?: string; path?: string }[];
}

export function useAccount(): Account | null {
  const [a, setA] = useState<Account | null>(null);
  useEffect(() => {
    void get<Account>('/c/account').then(setA, () => setA(null));
  }, []);
  return a;
}

/** When the owner opened a member's account as support (ADR-0027 §3b): say so, everywhere, with a way out. */
export function SupportBanner({ ctx }: { ctx: Ctx }) {
  const [s, setS] = useState<{ name: string } | null>(null);
  useEffect(() => {
    if (ctx.me.role === 'owner') void get<{ support?: { name: string } }>('/c/me').then((r) => setS(r.support ?? null), () => setS(null));
  }, [ctx.me.role]);
  if (!s) return null;
  return (
    <div className="card warn-card row">
      <span className="grow">
        You are helping <b>{s.name}</b>: the tools open <b>{s.name}</b>'s account, looking only. Changes need your confirmation on the tool's banner, and {s.name} sees each visit.
      </span>
      <button className="btn" onClick={() => del('/c/support').then(() => setS(null))}>
        End support
      </button>
    </div>
  );
}
