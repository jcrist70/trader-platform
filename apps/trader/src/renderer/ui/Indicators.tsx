import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { sumOpenPlForSymbol, symbolFavOpenTone } from '../../shared/symbolOpenPl';
import { useTraderStore } from '../store';
import {
  loadSymbolFavs,
  rememberSymbolFav,
  removeSymbolFav,
} from '../symbolFavs';
import { SymbolFavsRow } from './SymbolFavsRow';
import { Notifications } from './Notifications';
import { resolvePlRatio } from '../../shared/plRatio';
import { isPendingOrderInFlight } from '../../shared/types';

function money(n: number): string {
  return n.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  });
}

/** Account balances — whole dollars only so Cash / Buy Power fit the half-row. */
function moneyWholeDollars(n: number): string {
  return n.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

export function Indicators() {
  const symbol = useTraderStore((s) => s.symbol);
  const setSymbol = useTraderStore((s) => s.setSymbol);
  const quote = useTraderStore((s) => s.quote);
  const account = useTraderStore((s) => s.account);
  const availableProfiles = useTraderStore((s) => s.availableProfiles);
  const controlProfile = useTraderStore((s) => s.controlProfile);
  const switchControlProfile = useTraderStore((s) => s.switchControlProfile);
  const switchLocked = useTraderStore((s) => isPendingOrderInFlight(s.pendingOrder));
  const session = useTraderStore((s) => s.session);
  const totals = useTraderStore((s) => s.totals);
  const ledger = useTraderStore((s) => s.ledger);
  const quoteMarks = useTraderStore((s) => s.quoteMarks);
  const plRatio = resolvePlRatio(totals);

  // Local draft while typing — commit only on blur / Enter so we don't
  // subscribe/unsubscribe on every keystroke (that raced quote streams).
  const [draft, setDraft] = useState(symbol);
  const [favs, setFavs] = useState<string[]>(() => loadSymbolFavs());

  useEffect(() => {
    setDraft(symbol);
  }, [symbol]);

  const commitSymbol = () => {
    const next = draft.toUpperCase().trim();
    if (!next) {
      setDraft(symbol);
      return;
    }
    if (next !== symbol) {
      setSymbol(next);
      setFavs((prev) => rememberSymbolFav(next, prev));
    } else {
      setDraft(symbol);
      setFavs((prev) => rememberSymbolFav(next, prev));
    }
  };

  const openToneBySymbol = useMemo(() => {
    const active = symbol.toUpperCase();
    const map: Record<string, 'profit' | 'loss'> = {};
    for (const sym of favs) {
      const key = sym.toUpperCase();
      if (key === active) continue;
      const quote = quoteMarks[key] ?? null;
      const tone = symbolFavOpenTone(sumOpenPlForSymbol(ledger, key, quote));
      if (tone) map[key] = tone;
    }
    return map;
  }, [favs, ledger, quoteMarks, symbol]);

  const selectFav = (sym: string) => {
    const next = sym.toUpperCase().trim();
    if (!next) return;
    setDraft(next);
    if (next !== symbol) setSymbol(next);
    console.log('[symbolFavs] select — order unchanged', {
      symbol: next,
      favs,
    });
  };

  return (
    <section className="panel panel--indicators">
      <h2>Indicators</h2>
      <div className="field">
        <label htmlFor="symbol">Symbol</label>
        <div className="symbol-row">
          <input
            id="symbol"
            value={draft}
            onChange={(e) => setDraft(e.target.value.toUpperCase())}
            onBlur={commitSymbol}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            spellCheck={false}
            autoCapitalize="characters"
            title="Press Enter or leave the field to switch symbols (adds to favs)"
          />
        </div>
      </div>
      {favs.length > 0 ? (
        <SymbolFavsRow
          favs={favs}
          activeSymbol={symbol}
          openToneBySymbol={openToneBySymbol}
          onSelect={selectFav}
          onRemove={(sym) => setFavs((prev) => removeSymbolFav(sym, prev))}
          onOrderChange={setFavs}
        />
      ) : null}

      <div className="indicators-grid">
        <div className="indicators-grid__half-row">
          <div className="stat">
            <div className="label">Ask</div>
            <div className="value stat-quote--longTouch">
              {quote && quote.symbol === symbol ? money(quote.ask) : '—'}
            </div>
          </div>
          <div className="stat">
            <div className="label">Bid</div>
            <div className="value stat-quote--shortTouch">
              {quote && quote.symbol === symbol ? money(quote.bid) : '—'}
            </div>
          </div>
        </div>
        <div className="indicators-grid__half-row">
          <div className="stat">
            <div className="label">Cash</div>
            <div className="value">
              {account ? moneyWholeDollars(account.cash) : '—'}
            </div>
          </div>
          <div className="stat">
            <div className="label">Buy Power</div>
            <div className="value">
              {account ? moneyWholeDollars(account.buyingPower) : '—'}
            </div>
          </div>
        </div>
        <div className="stat">
          <div className="label">Daily P</div>
          <div className="value pl-pos">{money(totals.dailyP)}</div>
        </div>
        <div className="stat">
          <div className="label">Daily L</div>
          <div className="value pl-neg">{money(totals.dailyL)}</div>
        </div>
        <div className="stat">
          <div className="label">P/L</div>
          <div
            className={`value${
              plRatio == null ? '' : plRatio >= 1 ? ' pl-pos' : ' pl-neg'
            }`}
            title={
              plRatio != null
                ? `Daily P ÷ Daily L (${money(totals.dailyP)} ÷ ${money(totals.dailyL)})`
                : 'No losses today — ratio undefined'
            }
          >
            {plRatio != null
              ? plRatio.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })
              : '—'}
          </div>
        </div>
        <div className="stat">
          <div className="label">Daily Change</div>
          <div
            className={`value ${totals.dailyChange >= 0 ? 'pl-pos' : 'pl-neg'}`}
          >
            {money(totals.dailyChange)}
          </div>
        </div>
        <div className="stat">
          <div className="label">Open $ Total</div>
          <div className="value">{money(totals.openDollarTotal)}</div>
        </div>
        <div className="stat">
          <div className="label">Open P/L</div>
          <div
            className={`value ${totals.openPl >= 0 ? 'pl-pos' : 'pl-neg'}`}
          >
            {money(totals.openPl)}
          </div>
        </div>
        <div className="stat">
          <div className="label">Wins / Losses</div>
          <div className="value">
            {totals.winCount} / {totals.lossCount}
          </div>
        </div>
      </div>

      <div className="stat" style={{ marginTop: 10 }}>
        <div className="label">Market</div>
        <div
          className={`value ${session?.isOpen ? 'session-open' : 'session-closed'}`}
        >
          {session?.isOpen
            ? 'Live (Regular Hours)'
            : 'Market Closed — trading disabled'}
        </div>
      </div>

      <div className="stat account-stat" style={{ marginTop: 10 }}>
        <div className="label">Account</div>
        {availableProfiles.length > 1 ? (
          /* Platform 0.15.4: switch which account the controls trade (owner: "one Trader window with a switch"). */
          <div className="account-switch" role="tablist" aria-label="Account to trade">
            {availableProfiles.map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={controlProfile === p.id}
                className={`account-switch__btn${controlProfile === p.id ? ' account-switch__btn--active' : ''}`}
                style={{ '--tab-accent': p.accentColor } as CSSProperties}
                disabled={switchLocked}
                title={
                  controlProfile === p.id
                    ? `Trading ${p.label ?? `Account ${p.id}`}`
                    : switchLocked
                      ? 'An order is in flight; switch when it is done'
                      : `Trade ${p.label ?? `Account ${p.id}`}`
                }
                onClick={() => void switchControlProfile(p.id)}
              >
                {p.label ?? `Account ${p.id}`}
              </button>
            ))}
          </div>
        ) : null}
        {account ? (
          <>
            <div className="account-stat__row">
              <span
                className={`account-mode ${account.isPaper ? 'account-mode--paper' : 'account-mode--live'}`}
              >
                {account.isPaper ? 'Paper' : 'Live'}
              </span>
              <span className="account-name">
                {account.friendlyName ?? account.accountNumber}
              </span>
            </div>
            {account.friendlyName ? (
              <div className="account-number">{account.accountNumber}</div>
            ) : null}
          </>
        ) : (
          <div className="value account-name">—</div>
        )}
      </div>

      <Notifications />
    </section>
  );
}
