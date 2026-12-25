/** Small shared pieces (0.18.0). */
import { initials, pct, type Member, type TradeCard } from './api';

export function Avatar({ m, size = '' }: { m?: Member | undefined; size?: '' | 'sm' }) {
  return (
    <span className={`avatar ${size}`} style={{ background: m?.color ?? '#3a3f4a' }} aria-hidden="true">
      {m ? initials(m.name) : '?'}
    </span>
  );
}

export function Card({ c }: { c: TradeCard }) {
  const good = c.resultPct >= 0;
  return (
    <div className="trade-card">
      <div className={`tc-side ${c.side}`}>{c.side === 'long' ? 'Long' : 'Short'}</div>
      <div className="grow">
        <div>
          <b>{c.symbol}</b> <span className="muted small">· {c.sessionName}</span>
        </div>
        <div className="small">
          {c.entry.toFixed(2)} → {c.exit.toFixed(2)} · held {c.heldMin} min · {c.keptRules ? <span className="ok">rules kept</span> : <span className="warn">broke a rule</span>}
        </div>
      </div>
      <div className={good ? 'ok big-num' : 'bad big-num'}>{pct(c.resultPct)}</div>
    </div>
  );
}
