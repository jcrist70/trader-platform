/**
 * 2-step sign-in screens (0.23.0): the code step, setting up an authenticator app (QR code, the key as text, the
 * first code, then the recovery codes shown once), and the card in My account.
 */
import { useEffect, useState } from 'react';
import { call, post } from './api';
import type { Ctx } from './App';

/** Ask for a code from the app, or one recovery code. */
export function CodeStep({ name, why, onDone }: { name?: string; why?: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mfa-step"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        post<{ recoveryLeft?: number }>('/api/mfa/verify', useRecovery ? { recovery: code } : { code })
          .then(
            (r) => {
              if (r.recoveryLeft !== undefined) alert(`Recovery code used. ${r.recoveryLeft} left: make new ones in My account → 2-step sign-in.`);
              onDone();
            },
            (err) => setError((err as Error).message),
          )
          .finally(() => setBusy(false));
      }}
    >
      <h1>{useRecovery ? 'A recovery code' : 'Your 2-step code'}</h1>
      <p className="muted">
        {why ?? ''}
        {useRecovery ? ' Each recovery code works once.' : ` Open your authenticator app and enter the 6-digit code for Trader${name ? ` (${name})` : ''}.`}
      </p>
      <label className="field">
        {useRecovery ? 'Recovery code' : 'Code'}
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={useRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          autoFocus
          placeholder={useRecovery ? 'xxxx-xxxx' : '123456'}
          maxLength={useRecovery ? 12 : 7}
          required
        />
      </label>
      {error ? <p className="warn small">{error}</p> : null}
      <button className="btn primary wide" disabled={busy}>
        {busy ? 'Checking…' : 'Continue'}
      </button>
      <button type="button" className="link small mt" onClick={() => (setUseRecovery(!useRecovery), setCode(''), setError(''))}>
        {useRecovery ? 'Use the app’s code instead' : 'Lost your phone? Use a recovery code'}
      </button>
    </form>
  );
}

/** Set up an authenticator app: scan, enter the first code, keep the recovery codes. */
export function EnrollStep({ why, onDone }: { why?: string; onDone: () => void }) {
  const [setup, setSetup] = useState<{ uri: string; secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const start = () => post<{ uri: string; secret: string; qr: string }>('/api/mfa/setup').then(setSetup, (e) => setError((e as Error).message));
  useEffect(() => {
    void start();
  }, []);
  if (recovery)
    return (
      <div className="mfa-step">
        <h1>Your recovery codes</h1>
        <p className="muted">If you lose your phone, each of these signs you in once. Keep them somewhere safe and private (a password manager, or printed). They are shown only now.</p>
        <pre className="recovery">{recovery.join('\n')}</pre>
        <div className="row">
          <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(recovery.join('\n'))}>
            Copy
          </button>
          <label className="row small">
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved them
          </label>
        </div>
        <button className="btn primary wide mt" disabled={!saved} onClick={onDone}>
          Continue
        </button>
      </div>
    );
  return (
    <form
      className="mfa-step"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        post<{ recovery: string[] }>('/api/mfa/enroll', { code })
          .then((r) => setRecovery(r.recovery), (err) => setError((err as Error).message))
          .finally(() => setBusy(false));
      }}
    >
      <h1>Set up 2-step sign-in</h1>
      <p className="muted">
        {why ? `${why} ` : ''}Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). On this phone? Tap{' '}
        {setup ? <a href={setup.uri}>open in my authenticator app</a> : 'the link'} instead.
      </p>
      {setup ? (
        <>
          <div className="qr" dangerouslySetInnerHTML={{ __html: setup.qr }} />
          <p className="small muted">
            Or type this key in the app: <code className="key">{setup.secret}</code>
          </p>
        </>
      ) : (
        <p className="muted">One moment…</p>
      )}
      <label className="field">
        The 6-digit code the app now shows
        <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" maxLength={7} required />
      </label>
      {error ? <p className="warn small">{error}</p> : null}
      <button className="btn primary wide" disabled={busy || !setup}>
        {busy ? 'Checking…' : 'Turn on 2-step'}
      </button>
    </form>
  );
}

/** My account → 2-step sign-in: on or off, new recovery codes, turn off (where not required). */
export function MfaCard({ ctx, mfa, onChange }: { ctx: Ctx; mfa: { on: boolean; required: boolean; recoveryLeft: number }; onChange: () => void }) {
  const [step, setStep] = useState<'' | 'enroll' | 'codes' | 'off'>('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const say = (e: unknown) => ctx.say((e as Error).message);
  if (step === 'enroll')
    return (
      <section className="card">
        <EnrollStep
          onDone={() => {
            setStep('');
            onChange();
            ctx.say('2-step sign-in is on.');
          }}
        />
      </section>
    );
  return (
    <section className="card">
      <h3>2-step sign-in</h3>
      {mfa.on ? (
        <p className="small">
          <b className="ok">On.</b> Signing in asks for your passcode and a code from your authenticator app. Opening a tool asks for a code again after 12 hours, and once after each market open; an order never does. {mfa.recoveryLeft} recovery code{mfa.recoveryLeft === 1 ? '' : 's'} left.
        </p>
      ) : (
        <p className="small muted">Off. {mfa.required ? 'It is required here: you will set it up at your next sign-in.' : 'With it on, a passcode alone cannot open your account.'}</p>
      )}
      {codes ? (
        <>
          <p className="small">Your new recovery codes (the old ones no longer work). Shown only now:</p>
          <pre className="recovery">{codes.join('\n')}</pre>
          <button className="btn" onClick={() => setCodes(null)}>
            I have saved them
          </button>
        </>
      ) : mfa.on ? (
        <div className="row wrap">
          <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" placeholder="code from the app" maxLength={7} />
          <button
            className="btn"
            disabled={!code}
            onClick={() =>
              void post<{ recovery: string[] }>('/api/mfa/recovery', { code }).then((r) => {
                setCode('');
                setCodes(r.recovery);
                onChange();
              }, say)
            }
          >
            New recovery codes
          </button>
          {!mfa.required ? (
            <button
              className="btn"
              disabled={!code}
              onClick={() =>
                void call('DELETE', '/api/mfa', { code }).then(() => {
                  setCode('');
                  onChange();
                  ctx.say('2-step sign-in is off.');
                }, say)
              }
            >
              Turn off
            </button>
          ) : null}
        </div>
      ) : (
        <button className="btn primary" onClick={() => setStep('enroll')}>
          Set up 2-step
        </button>
      )}
    </section>
  );
}
