/** Sign in, join with an invitation, or set up the owner (0.18.0). */
import { useEffect, useState } from 'react';
import { get, post } from './api';
import { CodeStep, EnrollStep } from './Mfa';

type Mode = 'signin' | 'join' | 'setup';

export function Auth({ setupNeeded, onIn }: { setupNeeded: boolean; onIn: () => void }) {
  const q = new URLSearchParams(location.search);
  const initial: Mode = location.pathname.startsWith('/join') ? 'join' : location.pathname.startsWith('/setup') || setupNeeded ? 'setup' : 'signin';
  const [mode, setMode] = useState<Mode>(initial);
  const [code, setCode] = useState(q.get('code') ?? '');
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<{ valid: boolean; forName?: string; reset?: boolean } | null>(null);
  const reset = mode === 'join' && invite?.reset === true;
  // 2-step (0.23.0): after the passcode, the code (or setting the app up first).
  const [mfa, setMfa] = useState<{ step: 'code' | 'enroll'; name?: string } | null>(null);
  useEffect(() => {
    get<{ pending: 'code' | 'enroll' | null; name?: string }>('/api/mfa/state').then((r) => (r.pending ? setMfa({ step: r.pending, ...(r.name ? { name: r.name } : {}) }) : undefined), () => undefined);
  }, []);
  const finish = () => {
    // Back to the page that asked (a tool, after the gateway's 2-step check), or Home.
    const next = new URLSearchParams(location.search).get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) return location.assign(next);
    history.replaceState(null, '', '/');
    onIn();
  };

  useEffect(() => {
    if (mode !== 'join' || code.length < 8) return;
    get<{ valid: boolean; forName?: string; reset?: boolean }>(`/api/invite?code=${encodeURIComponent(code)}`).then((r) => {
      setInvite(r);
      if (r.forName && (r.reset || !name)) setName(r.forName);
    });
  }, [mode, code]);

  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setError('');
    if (mode !== 'signin' && pass !== pass2) return setError('The two passcodes are not the same.');
    setBusy(true);
    try {
      const r = mode === 'signin' ? await post<{ mfa?: 'code' | 'enroll'; name?: string }>('/api/signin', { name, passcode: pass }) : await post<{ mfa?: 'code' | 'enroll'; name?: string }>(mode === 'join' ? '/api/join' : '/api/setup', { code, name, passcode: pass });
      if (r.mfa) setMfa({ step: r.mfa, ...(r.name ? { name: r.name } : {}) });
      else finish();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'signin' ? 'Sign in' : reset ? 'Choose a new passcode' : mode === 'join' ? 'Join the community' : 'Set up the community';
  const intro =
    mode === 'signin'
      ? 'Use the name and passcode you chose when you joined.'
      : reset
        ? 'Your name stays as it is. Choose a new passcode; any other device you were signed in on is signed out.'
        : mode === 'join'
        ? 'Pick the name everyone will see and a passcode only you know. You will use them to sign in on any device.'
        : 'You are the owner. Enter the setup code that pnpm community printed on your Mac, then choose your name and passcode.';

  if (mfa)
    return (
      <div className="auth">
        <div className="card auth-card">
          <div className="auth-brand">Community</div>
          {mfa.step === 'code' ? <CodeStep {...(mfa.name ? { name: mfa.name } : {})} onDone={finish} /> : <EnrollStep why="This platform asks everyone for a code from an authenticator app as well as the passcode." onDone={finish} />}
          <button
            type="button"
            className="link small mt"
            onClick={() => void post('/api/signout').finally(() => setMfa(null))}
          >
            Not you? Start again
          </button>
        </div>
      </div>
    );
  return (
    <div className="auth">
      <form className="card auth-card" onSubmit={submit}>
        <div className="auth-brand">Community</div>
        <h1>{title}</h1>
        <p className="muted">{intro}</p>
        {mode !== 'signin' ? (
          <label className="field">
            {reset ? 'Code' : mode === 'join' ? 'Invitation code' : 'Setup code'}
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="off" inputMode="text" required />
            {mode === 'join' && invite && !invite.valid ? <span className="bad small">That invitation is not valid any more. Ask for a new one.</span> : null}
          </label>
        ) : null}
        <label className="field">
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" required maxLength={24} readOnly={reset} />
        </label>
        <label className="field">
          Passcode
          <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required minLength={6} />
          {mode !== 'signin' ? <span className="muted small">At least 6 characters.</span> : null}
        </label>
        {mode !== 'signin' ? (
          <label className="field">
            Passcode again
            <input type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} autoComplete="new-password" required minLength={6} />
          </label>
        ) : null}
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : null}
        <button className="btn primary wide" disabled={busy}>
          {busy ? 'One moment…' : mode === 'signin' ? 'Sign in' : reset ? 'Save and sign in' : mode === 'join' ? 'Join' : 'Set up'}
        </button>
        <div className="auth-alt small">
          {mode !== 'signin' ? (
            <button type="button" className="link" onClick={() => setMode('signin')}>
              I already have an account: sign in
            </button>
          ) : (
            <span className="muted">New here? Open the invitation link you were sent.</span>
          )}
        </div>
      </form>
    </div>
  );
}
