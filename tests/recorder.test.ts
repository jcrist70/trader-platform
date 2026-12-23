/** Session recorder (0.6.0) against the simulated Alpaca stream. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSecretStore } from '@tp/instance';
import { REPO, spawnService, tempHome, tokenFor, waitFor } from './helpers.ts';
import { MOCK_KEYS, startMockAlpaca } from './mock-alpaca.ts';

const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);

test('the recorder tapes every trade, every raw quote, and every bar, with coverage; a second instance stands by and takes over', async () => {
  const mock = await startMockAlpaca();
  const home = tempHome();
  for (const mode of ['test', 'dev'] as const) openSecretStore(mode, join(home, mode), { TP_SECRET_STORE: 'file' }).set('data.alpaca', JSON.stringify(MOCK_KEYS));
  const env = { TP_ALPACA_STREAM_BASE: mock.streamBase, TP_ALPACA_DATA_URL: mock.dataUrl, TP_RECORDER_LOCK_POLL_MS: '200' };
  let master = await spawnService('master', 'test', home, env);
  const other = await spawnService('master', 'dev', home, { ...env, TP_SECRET_STORE: 'file' });
  try {
    const token = tokenFor(master.root, 'test', 'master');
    const get = async (m: typeof master, mode: 'test' | 'dev', path: string) =>
      (await (await fetch(`${m.base}${path}`, { headers: { authorization: `Bearer ${tokenFor(m.root, mode, 'master')}` } })).json()) as Record<string, unknown>;
    await fetch(`${master.base}/v1/market/watch`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'RGTI' }) });
    await waitFor(() => (mock.subscribed.has('RGTI') ? true : undefined));

    const day = '2026-12-21';
    const ts = '2026-12-21T17:30:00.123456789Z';
    mock.send([{ T: 't', S: 'RGTI', p: 12.9, s: 100, t: ts, x: 'V' }]);
    mock.send(Array.from({ length: 25 }, (_, i) => ({ T: 'q', S: 'RGTI', bp: 12.9, bs: i + 1, ap: 12.91, as: 1, t: ts })));
    mock.send([{ T: 'b', S: 'RGTI', o: 12.9, h: 12.95, l: 12.88, c: 12.91, v: 4000, t: '2026-12-21T17:30:00Z' }]);

    const dir = join(home, 'store', 'tapes', 'sip', day, 'RGTI');
    await waitFor(() => (lines(join(dir, 'quotes.jsonl')).length === 25 && lines(join(dir, 'bars.jsonl')).length === 1 ? true : undefined), 5000);
    const trades = lines(join(dir, 'trades.jsonl'));
    assert.equal(trades.length, 1);
    assert.equal(trades[0]!.ts, ts, 'the exchange time is kept to the nanosecond');
    assert.equal(typeof trades[0]!.rx, 'string', 'and the time it arrived is added');
    assert.equal(lines(join(dir, 'quotes.jsonl')).length, 25, 'every raw quote, not the coalesced stream');

    const rec = await get(master, 'test', '/v1/recorder');
    assert.equal(rec.state, 'recording');
    assert.deepEqual((rec.symbols as Record<string, unknown>).RGTI, { trades: 1, quotes: 25, bars: 1 });
    const standby = await get(other, 'dev', '/v1/recorder');
    assert.equal(standby.state, 'standby');
    assert.match(String(standby.message), /TEST master .* is recording/);

    const tapes = await get(master, 'test', '/v1/tapes');
    assert.equal((tapes.tapes as { symbol: string }[])[0]!.symbol, 'RGTI');
    const cli = spawnSync(process.execPath, ['--import', 'tsx', 'tools/tapes.ts'], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TP_HOME: home } });
    assert.match(cli.stdout, /2026-12-21 +SIP +RGTI +1 trades, 25 quotes, 1 bars/);

    // The recording instance stops: its coverage closes and the standby takes over the lock.
    await master.stop();
    const segs = lines(join(home, 'store', 'tapes', 'sip', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()), 'segments.jsonl'));
    assert.deepEqual(segs.map((s) => s.event), ['start', 'stop']);
    assert.equal(segs[1]!.note, 'master stopping');
    const end = Date.now() + 4000;
    let st = '';
    while (Date.now() < end && st !== 'idle') {
      st = String((await get(other, 'dev', '/v1/recorder')).state);
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(st, 'idle', 'the DEV master holds the lock now (idle: it has no symbols to watch)');
    master = await spawnService('master', 'test', home, env);
    assert.equal((await get(master, 'test', '/v1/recorder')).state, 'standby');
  } finally {
    await master.stop();
    await other.stop();
    await mock.stop();
  }
});

test('TP_RECORD=0 turns the recorder off', async () => {
  const home = tempHome();
  const master = await spawnService('master', 'test', home, { TP_RECORD: '0' });
  try {
    const r = await fetch(`${master.base}/v1/recorder`, { headers: { authorization: `Bearer ${tokenFor(master.root, 'test', 'master')}` } });
    assert.equal(((await r.json()) as { state: string }).state, 'off');
    assert.equal(existsSync(join(home, 'store', 'recorder.lock')), false);
  } finally {
    await master.stop();
  }
});
