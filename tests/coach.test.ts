/**
 * The coach (0.19.0): conversations per person (one per session, and general ones), what the coach may read
 * (the person's switches, nothing past their clock, others only once revealed), the providers' formats, the
 * owner's choice of AI, errors in plain words, and the Tutor's embedded page.
 */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { openSecretStore } from '@tp/instance';
import { onThisMac } from '../services/community/src/coach.ts';
import { spawnService, tempHome, tokenFor } from './helpers.ts';

class Browser {
  cookie = '';
  constructor(readonly base: string) {}
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T; headers: Headers }> {
    const r = await fetch(this.base + path, {
      method,
      headers: { ...(method !== 'GET' ? { 'x-tpc': '1' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await r.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { html: text };
    }
    return { status: r.status, body: parsed as T, headers: r.headers };
  }
}

/** A stand-in for the providers: records each request and answers in that provider's format. */
async function mockAi(): Promise<{ url: string; seen: { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[]; status: { code: number; window: number }; close(): Promise<void> }> {
  const seen: { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = [];
  const status = { code: 200, window: Infinity };
  const srv: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      // Anthropic's system blocks (0.27.0), kept as they came, and as one text for the checks below.
      if (Array.isArray(body.system)) {
        body.blocks = body.system;
        body.system = (body.system as { text: string }[]).map((x) => x.text).join('\n\n');
      }
      seen.push({ path: req.url ?? '', headers: req.headers, body });
      res.statusCode = status.code;
      res.setHeader('content-type', req.url === '/v1/messages' && status.code === 200 ? 'text/event-stream' : 'application/json');
      if (status.code !== 200) return res.end(JSON.stringify({ error: { message: 'nope' } }));
      if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
        const anthropic = 'x-api-key' in req.headers;
        return res.end(JSON.stringify({ data: anthropic ? [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] : [{ id: 'gpt-4.1' }, { id: 'gpt-4o-audio-preview' }, { id: 'text-embedding-3-small' }, { id: 'o3' }] }));
      }
      if (req.method === 'GET' && req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5:7b' }] }));
      const answer = `Answer ${seen.length}: **wait** after a loss.\n\n- one\n- two`;
      if (req.url === '/v1/messages') {
        // Like the real API: a model's own output limit, then a streamed answer (thinking first, then text).
        if (Number(body.max_tokens) > 64000) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `max_tokens: ${body.max_tokens} > 64000, which is the maximum allowed number of output tokens for ${body.model}` } }));
        }
        if (String(body.system).length + JSON.stringify(body.messages).length > status.window) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1200000 tokens > 1000000 maximum' } }));
        }
        const sse = (o: unknown) => res.write(`event: x\ndata: ${JSON.stringify(o)}\n\n`);
        sse({ type: 'message_start', message: { usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 900, output_tokens: 1 } } });
        sse({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
        sse({ type: 'content_block_stop', index: 0 });
        const quiet = String((body.messages as { content: string }[]).at(-1)?.content) === 'think too long';
        if (!quiet) {
          sse({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
          for (const part of answer.match(/.{1,7}/gs) ?? []) sse({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: part } });
          sse({ type: 'content_block_stop', index: 1 });
        }
        sse({ type: 'message_delta', delta: { stop_reason: quiet ? 'max_tokens' : 'end_turn' }, usage: { output_tokens: 42 } });
        sse({ type: 'message_stop' });
        return res.end();
      }
      else if (req.url === '/v1/chat/completions') res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
      else res.end(JSON.stringify({ message: { content: answer } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen, status, close: () => new Promise((r) => srv.close(() => r())) };
}

test('coach: conversations, what it reads, providers', async () => {
  const ai = await mockAi();
  const svc = await spawnService('community', 'test', tempHome(), { TP_PRACTICE_CLOCK: 'manual', TP_AI_BASE_URL: ai.url });
  try {
    const token = tokenFor(svc.root, 'test', 'community');
    const admin = (path: string, body?: unknown) =>
      fetch(svc.base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => (await r.json()) as Record<string, unknown>);
    const base = ((await admin('/v1/community')) as { lan: { local: string } }).lan.local;
    const owner = new Browser(base);
    const { code } = (await admin('/v1/community/setup', {})) as { code: string };
    await owner.call('POST', '/api/setup', { code, name: 'jcrist', passcode: 'secret-123' });
    const inv = (await owner.call<{ invite: { code: string } }>('POST', '/api/invites', {})).body.invite.code;
    const anna = new Browser(base);
    await anna.call('POST', '/api/join', { code: inv, name: 'Anna', passcode: 'anna-pass' });

    type Ov = { ready: { ok: boolean; why?: string }; config: { provider: string; model: string }; threads: { id: string; title: string; sessionId: string | null }[]; sessions: { id: string }[] };
    type Th = { thread: { id: string; title: string; sessionId?: string; messages: { role: string; text: string; from?: string }[] }; reply?: { text: string } };
    let ov = (await anna.call<Ov>('GET', '/api/coach')).body;
    assert.equal(ov.ready.ok, false);
    assert.match(ov.ready.why!, /Add your own in My account, or ask the owner/, 'says how to set it up (0.22.1)');
    assert.deepEqual(ov.config, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
    const general = (await anna.call<Th>('POST', '/api/coach/threads', {})).body.thread;
    assert.equal((await anna.call('POST', `/api/coach/threads/${general.id}/messages`, { text: 'hi' })).status, 409, 'no key: not set up');

    // The owner adds the key in Settings, on this Mac: stored, checked, never sent back.
    type Models = { models: { id: string; label: string }[]; live: boolean; note?: string; keys: { anthropic: boolean; openai: boolean } };
    const known = (await owner.call<Models>('GET', '/api/coach/models?provider=anthropic')).body;
    assert.deepEqual([known.live, known.keys.anthropic, known.models[0]!.id], [false, false, 'claude-sonnet-5-5'], 'the usual models until there is a key');
    assert.match(known.note!, /Add an Anthropic key/);
    assert.equal((await anna.call('PUT', '/api/coach/keys/anthropic', { key: 'sk-test-key' })).status, 403, 'the owner only');
    assert.equal((await owner.call('PUT', '/api/coach/keys/anthropic', { key: 'short' })).status, 400);
    const added = await owner.call<{ stored: boolean; accepted: boolean; ready: { ok: boolean } }>('PUT', '/api/coach/keys/anthropic', { key: 'sk-test-key' });
    assert.deepEqual([added.status, added.body.stored, added.body.accepted, added.body.ready.ok], [200, true, true, true]);
    assert.ok(!JSON.stringify(added.body).includes('sk-test-key'), 'never sent back');
    assert.equal(openSecretStore('test', svc.root, { TP_SECRET_STORE: 'file' }).get('ai.anthropic'), 'sk-test-key', 'in the credential store');
    const live = (await owner.call<Models>('GET', '/api/coach/models?provider=anthropic')).body;
    assert.deepEqual([live.live, live.models.map((m) => m.label)], [true, ['Claude Sonnet 5.5 (claude-sonnet-5-5)', 'Claude Opus 5.5 (claude-opus-5-5)']], 'Anthropic’s own list');
    assert.equal((await anna.call('GET', '/api/coach/models')).status, 403);
    // The owner's key answers a member only when the owner lets them use it (0.22.1).
    assert.equal((await anna.call<Ov>('GET', '/api/coach')).body.ready.ok, false, "the owner's key is not everyone's");
    const annaId = (await owner.call<{ members: { id: string; name: string }[] }>('GET', '/api/members')).body.members.find((m) => m.name === 'Anna')!.id;
    assert.equal((await anna.call('PUT', `/api/members/${annaId}/ai`, { use: { anthropic: true } })).status, 403, 'the owner decides');
    assert.equal((await owner.call('PUT', `/api/members/${annaId}/ai`, { use: { anthropic: true, openai: true } })).status, 200);
    assert.deepEqual((await anna.call<{ ready: { ok: boolean; source: string } }>('GET', '/api/coach')).body.ready, { ok: true, source: 'owner' });
    // Keys are added only from the platform's own Mac, never over the Wi-Fi.
    assert.equal(onThisMac({ socket: { remoteAddress: '127.0.0.1' } }), true);
    assert.equal(onThisMac({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), true);
    assert.equal(onThisMac({ socket: { remoteAddress: '::1' } }), true);
    assert.equal(onThisMac({ socket: { remoteAddress: '192.168.1.20' } }), false);
    assert.equal(onThisMac({ socket: { remoteAddress: '::ffff:192.168.1.20' } }), false);

    // A session played part-way: the coach sees her trades and the candles up to her clock, never past it.
    const sid = (await owner.call<{ session: { id: string } }>('POST', '/api/practice', { minutes: 30 })).body.session.id;
    await anna.call('POST', `/api/practice/${sid}/join`);
    await anna.call('POST', `/api/practice/${sid}/play`, { to: 300 });
    await anna.call('POST', `/api/practice/${sid}/order`, { action: 'long' });
    await anna.call('POST', `/api/practice/${sid}/play`, { to: 600 });
    await anna.call('POST', `/api/practice/${sid}/order`, { action: 'flatten' });
    ov = (await anna.call<Ov>('GET', '/api/coach')).body;
    assert.deepEqual(ov.sessions.map((s) => s.id), [sid], 'the sessions she took part in');
    const t1 = (await anna.call<Th>('POST', '/api/coach/threads', { sessionId: sid })).body.thread;
    assert.equal((await anna.call<Th>('POST', '/api/coach/threads', { sessionId: sid })).body.thread.id, t1.id, 'one conversation per session');
    assert.equal((await owner.call('POST', '/api/coach/threads', { sessionId: 'nope' })).status, 404);
    // The answer as it is written (0.20.3), to Anna's own screens only.
    const deltas: { thread: string; text: string }[] = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie: anna.cookie, origin: base } });
    const others: unknown[] = [];
    const wsOwner = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie: owner.cookie, origin: base } });
    ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as { type: string; thread: string; text: string };
      if (m.type === 'coach-delta') deltas.push(m);
    });
    wsOwner.on('message', (d) => {
      const m = JSON.parse(String(d)) as { type: string };
      if (m.type === 'coach-delta') others.push(m);
    });
    await Promise.all([new Promise((r) => ws.on('open', r)), new Promise((r) => wsOwner.on('open', r))]);
    const a1 = await anna.call<Th>('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'How did I do?' });
    assert.equal(a1.status, 200);
    assert.match(a1.body.reply!.text, /^Answer \d+: \*\*wait\*\*/);
    await new Promise((r) => setTimeout(r, 300));
    ws.close();
    wsOwner.close();
    assert.ok(deltas.length >= 1 && deltas.every((d) => d.thread === t1.id && a1.body.reply!.text.startsWith(d.text)), 'the answer arrives as it is written');
    assert.equal(others.length, 0, "nobody else sees someone's coach answer");
    const req1 = ai.seen.at(-1)!;
    assert.equal(req1.path, '/v1/messages');
    assert.equal(ai.seen.at(-2)!.body.max_tokens, 128000, 'first asks for the most');
    assert.equal(req1.body.stream, true, 'streamed, as the API advises for long answers');
    assert.equal(req1.headers['x-api-key'], 'sk-test-key');
    assert.match(String(req1.body.system), /Trend Stats findings \(trendstat/, 'trendstat’s findings, allowed by default (0.20.3)');
    assert.match(String(req1.body.system), /trendstat-CLAIMS\.md/);
    assert.equal(req1.body.model, 'claude-sonnet-5-5');
    assert.equal(req1.body.max_tokens, 64000, 'then exactly the model’s own maximum, as the API names it: no limit of ours');
    assert.equal(req1.body.output_config, undefined, 'the model’s own effort unless the owner chooses one');
    const system = String(req1.body.system);
    assert.match(system, /Never give buy or sell calls/);
    assert.match(system, /Their trades:\n1\. long 1,000 sh: in 9:35 @ [\d.]+, out 9:40 @ [\d.]+/);
    assert.match(system, /up to their clock \(they have not seen past it/);
    assert.doesNotMatch(system, /\n9:4[1-9] |\n9:5\d /, 'no candle past 9:40, where her clock stands');
    assert.deepEqual(req1.body.messages, [{ role: 'user', content: 'How did I do?' }]);

    // Thinking used everything up: said in plain words, and nothing kept.
    const long = await anna.call<{ error: string }>('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'think too long' });
    assert.equal(long.status, 502);
    assert.match(long.body.error, /no text \(it stopped with "max_tokens"\)/);
    assert.equal(ai.seen.at(-1)!.body.max_tokens, 64000, 'the model’s maximum is remembered');

    // The owner may choose the effort.
    await owner.call('PUT', '/api/coach/config', { provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'max' });
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'Deeper?' });
    assert.deepEqual(ai.seen.at(-1)!.body.output_config, { effort: 'max' });
    await owner.call('PUT', '/api/coach/config', { provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'default' });

    // The conversation goes on; the history is sent along.
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'And the exit?' });
    assert.deepEqual((ai.seen.at(-1)!.body.messages as { role: string }[]).map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user'], 'the whole conversation');

    // Private: nobody else sees or writes in her conversations.
    assert.equal((await owner.call('GET', `/api/coach/threads/${t1.id}`)).status, 404);
    assert.equal((await owner.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'x' })).status, 404);
    assert.deepEqual((await owner.call<Ov>('GET', '/api/coach')).body.threads, []);

    // Her switches: her record off, nothing of it is sent.
    await anna.call('PUT', '/api/me/ai', { own: false });
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'Again?' });
    assert.doesNotMatch(String(ai.seen.at(-1)!.body.system), /Their trades/);
    assert.match(String(ai.seen.at(-1)!.body.system), /switched off access to their own record/);
    await anna.call('PUT', '/api/me/ai', { own: true });
    await anna.call('PUT', '/api/me/ai', { trendstat: false });
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'And the research?' });
    assert.doesNotMatch(String(ai.seen.at(-1)!.body.system), /trendstat's findings/, 'off: not sent');
    await anna.call('PUT', '/api/me/ai', { trendstat: true });
    // Headlines (0.20.4): only when she allows news.
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'Any news?', news: '- Dec 9, 09:41 ET · RGTI wins a contract (benzinga)' });
    assert.doesNotMatch(String(ai.seen.at(-1)!.body.system), /RGTI wins a contract/, 'news is off by default');
    await anna.call('PUT', '/api/me/ai', { news: true });
    await anna.call('POST', `/api/coach/threads/${t1.id}/messages`, { text: 'Any news?', news: '- Dec 9, 09:41 ET · RGTI wins a contract (benzinga)' });
    assert.match(String(ai.seen.at(-1)!.body.system), /Headlines for the day they are practising[\s\S]*RGTI wins a contract/);
    await anna.call('PUT', '/api/me/ai', { news: false });

    // From the Tutor: what is on its screen goes along, marked as such.
    const tut = (await anna.call<Th>('POST', '/api/coach/threads', { title: 'Tutor' })).body.thread;
    const a2 = await anna.call<Th>('POST', `/api/coach/threads/${tut.id}/messages`, { text: 'What do you see?', from: 'tutor', screen: 'Tutor: RGTI on 2026-12-09, replay time 09:45 ET.' });
    assert.equal(a2.body.thread.messages[0]!.from, 'tutor');
    assert.match(String(ai.seen.at(-1)!.body.system), /What is on their Tutor screen now[^]*RGTI on 2026-12-09/);

    // Chats (0.27.0): as many as she wants, each its own history, the same ones in the community, the Tutor and Trade Agent.
    type Chat = { thread: Omit<Th['thread'], 'messages'> & { messages: { role: string; text: string; from?: string; at?: string; by?: string }[] } };
    type Sum = { threads: { id: string; title: string; tools: boolean; at: string | null }[] };
    const seenBy = async (who: Browser) => {
      const got: { type: string; thread?: string }[] = [];
      const s = new WebSocket(`${base.replace('http', 'ws')}/api/ws`, { headers: { cookie: who.cookie, origin: base } });
      s.on('message', (d) => got.push(JSON.parse(String(d)) as { type: string }));
      await new Promise((r) => s.on('open', r));
      return { got, close: () => s.close() };
    };
    const [hers, his] = [await seenBy(anna), await seenBy(owner)];
    const ask = (id: string, text: string, more: object = {}) => anna.call<Chat>('POST', `/api/coach/threads/${id}/messages`, { text, ...more });
    const bb = (await anna.call<Chat>('POST', '/api/coach/threads', {})).body.thread;
    const orb = (await anna.call<Chat>('POST', '/api/coach/threads', {})).body.thread;
    assert.notEqual(bb.id, orb.id);
    const a3 = await ask(bb.id, 'Why did it go short?', { from: 'agent', screen: 'Trade Agent: RGTI on 2026-12-09, replay time 10:31 ET, strategy BB Fade.\nThe log: 09:54 ENTER SHORT' });
    assert.equal(a3.body.thread.title, 'Why did it go short?', 'named by its first question');
    const q3 = a3.body.thread.messages[0]!;
    assert.deepEqual([q3.from, q3.by, q3.at], ['agent', annaId, 'Trade Agent: RGTI on 2026-12-09, replay time 10:31 ET, strategy BB Fade.']);
    assert.match(String(ai.seen.at(-1)!.body.system), /What is on their Trade Agent screen now[^]*09:54 ENTER SHORT/);
    await ask(orb.id, 'Is the opening range too wide?', { from: 'tutor', screen: 'Tutor: NVDA on 2026-12-10, replay time 09:36 ET.' });
    // Going on with the first one from the community: its own history only, with where each question was asked.
    await ask(bb.id, 'And the exit there?');
    const msgs = (ai.seen.at(-1)!.body.messages as { role: string; content: string }[]).filter((m) => m.role === 'user').map((m) => m.content);
    assert.deepEqual(msgs, ['[Trade Agent: RGTI on 2026-12-09, replay time 10:31 ET, strategy BB Fade.]\nWhy did it go short?', 'And the exit there?']);
    const sum = (await anna.call<Sum>('GET', '/api/coach')).body.threads;
    assert.deepEqual(sum.slice(0, 2).map((t) => [t.id, t.tools]), [[bb.id, true], [orb.id, true]], 'the latest first; a tool’s tab opens the latest asked from a tool');
    assert.equal(sum.find((t) => t.id === tut.id)!.tools, true, 'the Tutor’s chat from before counts too');
    assert.equal((await anna.call<Chat>('PUT', `/api/coach/threads/${bb.id}`, { title: 'Bollinger fades' })).body.thread.title, 'Bollinger fades');
    assert.equal((await owner.call('PUT', `/api/coach/threads/${bb.id}`, { title: 'x' })).status, 404, 'hers to name');
    assert.equal((await anna.call('PUT', `/api/coach/threads/${bb.id}`, { title: ' ' })).status, 400);

    // A strategy goes on with its own chat (0.38.0): told by the editor, found for chats from before by what is in them.
    type About = { threads: { id: string; strategies: string[]; named: string[] }[] };
    const about = async (id: string) => (await anna.call<About>('GET', '/api/coach')).body.threads.find((t) => t.id === id)!;
    await ask(orb.id, 'Shorter range?', { from: 'agent', screen: 'Strategy editor in Trade Agent: "Opening "range", 5", not saved yet.\nThe strategy' });
    assert.deepEqual([(await about(orb.id)).strategies, (await about(orb.id)).named], [[], ['Opening "range", 5']], 'by its name, until it is told which one');
    assert.deepEqual([(await about(bb.id)).strategies, (await about(bb.id)).named], [[], []], 'a chat that is about none');
    assert.equal((await anna.call('PUT', `/api/coach/threads/${orb.id}`, { strategy: 'my-aa11' })).status, 200, 'saved while they talked');
    await ask(orb.id, 'And ten minutes?', { from: 'agent', screen: 'Strategy editor in Trade Agent: "Opening ten", version 1, saved.', strategy: 'my-bb22' });
    assert.deepEqual((await about(orb.id)).strategies, ['my-aa11', 'my-bb22'], 'saved as a new one, it is about both');
    assert.equal((await owner.call('PUT', `/api/coach/threads/${orb.id}`, { strategy: 'my-cc33' })).status, 404, 'hers only');
    await anna.call('PUT', `/api/coach/threads/${orb.id}`, { strategy: '../x' });
    assert.equal((await about(orb.id)).strategies.length, 2, 'only what can be an id');
    await ask(bb.id, 'Go on');

    // Her other chats go along: all of them by default; the owner sets how much, per person and for himself.
    const chatsSent = () => /## Your other chats with them[^]*?(?=\n\n## What|$)/.exec(String(ai.seen.at(-1)!.body.system))?.[0] ?? '';
    assert.match(chatsSent(), /### "Is the opening range too wide\?"[^]*Anna: \[Tutor: NVDA[^]*Is the opening range[^]*How did I do\?/);
    assert.doesNotMatch(chatsSent(), /left out/, 'no limit unless the owner sets one');
    const blocks = ai.seen.at(-1)!.body.blocks as { text: string; cache_control?: unknown }[];
    assert.deepEqual(blocks[0]!.cache_control, { type: 'ephemeral' }, 'what stays the same is kept by Anthropic');
    assert.match(blocks[0]!.text, /Your other chats/);
    type People = { owner: { id: string; others: number | null }; members: { id: string; others: number | null; month: { questions: number; read: number; cached: number; written: number } }[] };
    const people = async () => (await owner.call<People>('GET', '/api/members/ai')).body;
    const month = (await people()).members.find((m) => m.id === annaId)!.month;
    assert.ok(month.questions > 5 && month.read === month.questions * 1000 && month.cached === month.questions * 900 && month.written === month.questions * 42, JSON.stringify(month));
    assert.equal((await anna.call('PUT', `/api/members/${annaId}/ai`, { others: 5 })).status, 403, 'the owner sets it');
    assert.equal((await owner.call('PUT', `/api/members/${annaId}/ai`, { others: -1 })).status, 400);
    await owner.call('PUT', `/api/members/${annaId}/ai`, { others: 40 });
    await ask(bb.id, 'Limited?');
    assert.match(chatsSent(), /older ones left out/);
    assert.ok(chatsSent().length < 400, 'about 40 tokens of them');
    await owner.call('PUT', `/api/members/${annaId}/ai`, { others: 0 });
    await ask(bb.id, 'None?');
    assert.equal(chatsSent(), '');
    await owner.call('PUT', `/api/members/${annaId}/ai`, { others: null });
    const me0 = (await people()).owner;
    assert.equal(me0.others, null);
    assert.equal((await owner.call<{ others: number }>('PUT', `/api/members/${me0.id}/ai`, { others: 200000 })).body.others, 200000, 'for himself too');
    // Her own switch; and her whole record switched off.
    await anna.call('PUT', '/api/me/ai', { chats: false });
    await ask(bb.id, 'Switched off?');
    assert.equal(chatsSent(), '');
    // What is sent without the other chats: room for that and a little more, below.
    const bare = String(ai.seen.at(-1)!.body.system).length + JSON.stringify(ai.seen.at(-1)!.body.messages).length;
    await anna.call('PUT', '/api/me/ai', { chats: true, own: false });
    await ask(bb.id, 'Off?', { from: 'agent', screen: 'Trade Agent: hidden' });
    assert.doesNotMatch(String(ai.seen.at(-1)!.body.system), /Your other chats|Trade Agent: hidden/);
    await anna.call('PUT', '/api/me/ai', { own: true });
    // Longer than the model reads: less of the other chats until it fits, never less of this one.
    await ask(orb.id, `A long one ${'x'.repeat(30_000)}`);
    const sizes = () => ai.seen.map((x) => String(x.body.system).length);
    ai.status.window = bare + 8_000;
    const at0 = ai.seen.length;
    assert.equal((await ask(bb.id, 'Does it fit?')).status, 200);
    assert.ok(ai.seen.length - at0 >= 2 && sizes().at(-1)! < sizes()[at0]!, 'asked again with less');
    assert.equal((ai.seen.at(-1)!.body.messages as unknown[]).length, (ai.seen[at0]!.body.messages as unknown[]).length);
    ai.status.window = 10;
    const tooLong = await anna.call<{ error: string }>('POST', `/api/coach/threads/${bb.id}/messages`, { text: 'Now?' });
    assert.deepEqual([tooLong.status, /longer than the model can read/.test(tooLong.body.error)], [502, true]);
    ai.status.window = Infinity;
    // Never anyone else's.
    const ownerChat = (await owner.call<Chat>('POST', '/api/coach/threads', {})).body.thread;
    await owner.call('POST', `/api/coach/threads/${ownerChat.id}/messages`, { text: 'Mine' });
    assert.doesNotMatch(String(ai.seen.at(-1)!.body.system), /Your other chats|opening range/);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(hers.got.some((e) => e.type === 'coach-thread' && e.thread === bb.id), 'her other screens are told');
    assert.ok(!his.got.some((e) => e.thread === bb.id), 'nobody else is');
    hers.close();
    his.close();

    // The owner chooses the AI; the format follows.
    assert.equal((await anna.call('PUT', '/api/coach/config', { provider: 'openai' })).status, 403);
    assert.equal((await owner.call<{ ready: { ok: boolean } }>('PUT', '/api/coach/config', { provider: 'openai', model: 'gpt-test' })).body.ready.ok, false, 'no OpenAI key yet');
    assert.equal((await owner.call('PUT', '/api/coach/keys/openai', { key: 'sk-oa-0123456789' })).status, 200);
    const oa = (await owner.call<Models>('GET', '/api/coach/models?provider=openai')).body;
    assert.deepEqual(oa.models.map((m) => m.id), ['gpt-4.1', 'o3'], 'chat models only');
    const ol = (await owner.call<Models>('GET', '/api/coach/models?provider=ollama')).body;
    assert.deepEqual(ol.models.map((m) => m.id), ['llama3.1:8b', 'qwen2.5:7b'], 'what Ollama has installed');
    await anna.call('POST', `/api/coach/threads/${general.id}/messages`, { text: 'hi' });
    assert.equal(ai.seen.at(-1)!.path, '/v1/chat/completions');
    assert.equal(ai.seen.at(-1)!.headers.authorization, 'Bearer sk-oa-0123456789');
    assert.equal((ai.seen.at(-1)!.body.messages as { role: string }[])[0]!.role, 'system');
    await owner.call('PUT', '/api/coach/config', { provider: 'ollama', model: 'llama-test' });
    await anna.call('POST', `/api/coach/threads/${general.id}/messages`, { text: 'hi again' });
    assert.deepEqual([ai.seen.at(-1)!.path, ai.seen.at(-1)!.body.model, ai.seen.at(-1)!.body.stream], ['/api/chat', 'llama-test', false]);

    // Errors in plain words; nothing is kept from a failed ask.
    await owner.call('PUT', '/api/coach/config', { provider: 'anthropic' });
    ai.status.code = 401;
    const before = (await anna.call<Th>('GET', `/api/coach/threads/${general.id}`)).body.thread.messages.length;
    const bad = await anna.call<{ error: string }>('POST', `/api/coach/threads/${general.id}/messages`, { text: 'hm' });
    assert.equal(bad.status, 502);
    assert.match(bad.body.error, /did not accept the key/);
    assert.equal((await anna.call<Th>('GET', `/api/coach/threads/${general.id}`)).body.thread.messages.length, before);
    ai.status.code = 200;

    // Her own key comes first (0.22.1); the owner cannot remove it; without it, the owner's again (allowed).
    const askKey = async () => {
      assert.equal((await anna.call('POST', `/api/coach/threads/${general.id}/messages`, { text: 'whose key?' })).status, 200);
      return ai.seen.at(-1)!.headers['x-api-key'];
    };
    assert.equal((await anna.call('PUT', '/api/me/ai-keys/anthropic', { key: 'sk-anna-own-key' })).status, 200);
    assert.equal(openSecretStore('test', svc.root, { TP_SECRET_STORE: 'file' }).get(`ai.anthropic-${annaId}`), 'sk-anna-own-key', 'under her own name');
    const mineNow = (await anna.call<{ mine: { keys: { anthropic: { by: string; end: string } } } }>('GET', '/api/coach')).body.mine;
    assert.deepEqual([mineNow.keys.anthropic.by, mineNow.keys.anthropic.end], ['self', '-key']);
    assert.ok(!JSON.stringify(mineNow).includes('sk-anna'), 'never sent back');
    assert.equal(await askKey(), 'sk-anna-own-key');
    assert.equal((await owner.call('DELETE', `/api/members/${annaId}/ai-keys/anthropic`)).status, 400, 'her own key is hers');
    assert.equal((await anna.call('DELETE', '/api/me/ai-keys/anthropic')).status, 200);
    assert.equal(await askKey(), 'sk-test-key', "the owner's, which she may use");
    // A key the owner gives her: hers to use, the owner's to take back.
    assert.equal((await owner.call('PUT', `/api/members/${annaId}/ai-keys/anthropic`, { key: 'sk-given-to-anna' })).status, 200);
    assert.equal(await askKey(), 'sk-given-to-anna');
    const listed = (await owner.call<{ members: { id: string; use: { anthropic?: boolean }; keys: { anthropic?: { by: string } } }[] }>('GET', '/api/members/ai')).body.members.find((m) => m.id === annaId)!;
    assert.deepEqual([listed.use.anthropic, listed.keys.anthropic?.by], [true, 'owner']);
    assert.equal((await owner.call('DELETE', `/api/members/${annaId}/ai-keys/anthropic`)).status, 200);
    await owner.call('PUT', `/api/members/${annaId}/ai`, { use: { anthropic: false } });
    assert.equal((await anna.call('POST', `/api/coach/threads/${general.id}/messages`, { text: 'still?' })).status, 409, 'no key of her own, and not the owner’s');
    await owner.call('PUT', `/api/members/${annaId}/ai`, { use: { anthropic: true } });

    // Asking counts for Start here; a conversation can be deleted.
    assert.equal((await anna.call<{ startHere: { id: string; done: boolean }[] }>('GET', '/api/me')).body.startHere.find((s) => s.id === 'coach')!.done, true);
    assert.equal((await anna.call('DELETE', `/api/coach/threads/${tut.id}`)).status, 200);
    assert.equal((await anna.call('GET', `/api/coach/threads/${tut.id}`)).status, 404);

    // The Tutor frames /embed/coach only: from the master's own address, nothing else.
    const page = await anna.call('GET', '/embed/coach');
    assert.equal(page.headers.get('x-frame-options'), null);
    assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'self';/, 'no master running here: only pages of this same address (the gateway, 0.20.0) may frame it');
    assert.equal((await anna.call('GET', '/coach')).headers.get('x-frame-options'), 'DENY', 'every other page stays unframable');
  } finally {
    await svc.stop();
    await ai.close();
  }
});
