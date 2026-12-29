/** Chat (0.18.0): rooms on the left, the conversation, and the message box always in view at the bottom. */
import { useEffect, useRef, useState } from 'react';
import { get, post, when, type Message, type Room } from './api';
import type { Ctx } from './App';
import { Avatar, Card } from './bits';
import { Icon } from './icons';

export function Chat({ ctx }: { ctx: Ctx }) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const roomId = ctx.arg ?? 'family';
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const loadRooms = () => get<{ rooms: Room[] }>('/api/rooms').then((r) => setRooms(r.rooms));
  useEffect(() => {
    void loadRooms();
  }, []);
  useEffect(() => {
    setMessages([]);
    get<{ messages: Message[] }>(`/api/rooms/${roomId}/messages`).then((r) => setMessages(r.messages));
    void post(`/api/rooms/${roomId}/read`).then(() => {
      void loadRooms();
      ctx.refresh();
    });
    box.current?.focus();
  }, [roomId]);
  useEffect(
    () =>
      ctx.on((e) => {
        const m = e.message as Message | undefined;
        if (e.type === 'message' && m) {
          if (m.roomId === roomId) {
            setMessages((xs) => (xs.some((x) => x.id === m.id) ? xs : [...xs, m]));
            void post(`/api/rooms/${roomId}/read`);
          } else void loadRooms();
        }
        if (e.type === 'message-update' && m) setMessages((xs) => xs.map((x) => (x.id === m.id ? m : x)));
      }),
    [roomId],
  );
  // Braces: scrollIntoView returns a promise in newer browsers, and an effect may only return a clean-up function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const r = await post<{ message: Message }>(`/api/rooms/${roomId}/messages`, { text });
      setMessages((xs) => (xs.some((x) => x.id === r.message.id) ? xs : [...xs, r.message]));
      setDraft('');
      ctx.refresh();
    } catch (err) {
      ctx.say((err as Error).message);
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };
  const react = (m: Message) => post<{ message: Message }>(`/api/messages/${m.id}/react`).then((r) => setMessages((xs) => xs.map((x) => (x.id === m.id ? r.message : x))));
  const room = rooms.find((r) => r.id === roomId);

  return (
    <div className="chat">
      <nav className="rooms" aria-label="Rooms">
        <div className="eyebrow">Rooms</div>
        {rooms.map((r) => (
          <button key={r.id} className={r.id === roomId ? 'room on' : 'room'} aria-current={r.id === roomId ? 'page' : undefined} onClick={() => ctx.go('chat', r.id)}>
            <span className="grow"># {r.name}</span>
            {r.unread && r.id !== roomId ? <span className="badge">{r.unread}</span> : null}
          </button>
        ))}
      </nav>
      <section className="conversation">
        <header className="conv-head">
          <h2># {room?.name ?? roomId}</h2>
          <span className="muted small">{room?.topic}</span>
        </header>
        <div className="messages" aria-live="polite">
          {!messages.length ? <p className="muted empty">No messages yet. Say hello below.</p> : null}
          {messages.map((m) => {
            const who = ctx.members.get(m.memberId);
            const mine = m.reactions.includes(ctx.me.id);
            if (m.celebrate)
              return (
                <div key={m.id} className="celebrate">
                  <Icon name="star" />
                  <span className="grow">{m.celebrate.title}</span>
                  <button className={mine ? 'chip on' : 'chip'} aria-pressed={mine} onClick={() => void react(m)}>
                    Cheer{m.reactions.length ? ` · ${m.reactions.length}` : ''}
                  </button>
                </div>
              );
            return (
              <div key={m.id} className={m.memberId === ctx.me.id ? 'msg mine' : 'msg'}>
                <Avatar m={who} />
                <div className="grow">
                  <div>
                    <b>{who?.name ?? 'a former member'}</b> <span className="muted small">{when(m.ts)}</span>
                  </div>
                  {m.text ? <p className="msg-text">{m.text}</p> : null}
                  {m.card ? <Card c={m.card} /> : null}
                  {m.reactions.length || m.memberId !== ctx.me.id ? (
                    <button className={mine ? 'chip on' : 'chip'} aria-pressed={mine} onClick={() => void react(m)}>
                      +1{m.reactions.length ? ` · ${m.reactions.length}` : ''}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
          <div ref={end} />
        </div>
        <div className="composer">
          <label htmlFor="chat-box" className="sr">
            Message # {room?.name ?? roomId}
          </label>
          <textarea
            id="chat-box"
            ref={box}
            rows={2}
            value={draft}
            placeholder={`Message #${room?.name ?? roomId} · Enter sends, Shift+Enter for a new line`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button className="btn primary" onClick={() => void send()} disabled={!draft.trim() || sending}>
            Send
          </button>
        </div>
      </section>
    </div>
  );
}
