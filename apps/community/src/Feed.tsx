/** Feed (0.18.0): lessons, wins and questions, with cheers and replies. */
import { useEffect, useState } from 'react';
import { del, get, post, when, type Post } from './api';
import type { Ctx } from './App';
import { Avatar, Card } from './bits';
import { Icon } from './icons';

export function Feed({ ctx }: { ctx: Ctx }) {
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const load = () => get<{ posts: Post[] }>('/api/posts').then((r) => setPosts(r.posts));
  useEffect(() => {
    void load();
    return ctx.on((e) => {
      const p = e.post as Post | undefined;
      if (e.type === 'post' && p) setPosts((xs) => (xs?.some((x) => x.id === p.id) ? xs : [p, ...(xs ?? [])]));
      if (e.type === 'post-update' && p) setPosts((xs) => xs?.map((x) => (x.id === p.id ? p : x)) ?? null);
      if (e.type === 'post-removed') setPosts((xs) => xs?.filter((x) => x.id !== e.id) ?? null);
    });
  }, []);
  const share = async () => {
    const text = draft.trim();
    if (!text) return;
    try {
      const r = await post<{ post: Post }>('/api/posts', { text });
      setPosts((xs) => (xs?.some((x) => x.id === r.post.id) ? xs : [r.post, ...(xs ?? [])]));
      setDraft('');
      ctx.say('Posted.');
      ctx.refresh();
    } catch (err) {
      ctx.say((err as Error).message);
    }
  };
  const swap = (p: Post) => setPosts((xs) => xs?.map((x) => (x.id === p.id ? p : x)) ?? null);

  return (
    <div className="page narrow">
      <h1>Feed</h1>
      <p className="muted">Share what you learned, a win, or a question. Everyone in the community sees it.</p>
      <section className="card composer-card">
        <label htmlFor="feed-box" className="sr">
          Write a post
        </label>
        <textarea id="feed-box" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What did you see today? What would you do differently? What went well?" />
        <div className="row">
          <span className="muted small">Practice trades can be shared from Practice, after a session.</span>
          <div className="spacer" />
          <button className="btn primary" onClick={() => void share()} disabled={!draft.trim()}>
            Post
          </button>
        </div>
      </section>
      {posts === null ? <p className="muted">Loading…</p> : !posts.length ? <p className="muted">Nothing here yet. Be the first to post.</p> : null}
      {(posts ?? []).map((p) => {
        const who = ctx.members.get(p.memberId);
        const cheered = p.reactions.includes(ctx.me.id);
        const ms = p.kind === 'milestone';
        return (
          <article key={p.id} className={ms ? 'card post milestone' : 'card post'}>
            <header className="row">
              <Avatar m={who} />
              <div className="grow">
                <b>{who?.name ?? 'a former member'}</b>
                <div className="muted small">{when(p.ts)}</div>
              </div>
              {p.memberId === ctx.me.id || ctx.me.role === 'owner' ? (
                <button className="link small" onClick={() => del(`/api/posts/${p.id}`).then(() => setPosts((xs) => xs?.filter((x) => x.id !== p.id) ?? null))}>
                  Remove
                </button>
              ) : null}
            </header>
            {ms ? (
              <div className="ms-head">
                <Icon name="star" /> <span className="eyebrow gold">Milestone reached</span>
                <h3>{p.milestone?.title}</h3>
              </div>
            ) : null}
            {p.text ? <p className="post-text">{p.text}</p> : null}
            {p.card ? <Card c={p.card} /> : null}
            <div className="row">
              <button className={cheered ? 'chip on' : 'chip'} aria-pressed={cheered} onClick={() => post<{ post: Post }>(`/api/posts/${p.id}/react`).then((r) => swap(r.post))}>
                {ms ? 'Congratulate' : 'Cheer'}
                {p.reactions.length ? ` · ${p.reactions.length}` : ''}
              </button>
              <button className="chip" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
                {p.comments.length ? `${p.comments.length} ${p.comments.length === 1 ? 'reply' : 'replies'}` : 'Reply'}
              </button>
            </div>
            {open === p.id ? (
              <div className="replies">
                {p.comments.map((c) => {
                  const cw = ctx.members.get(c.memberId);
                  return (
                    <div key={c.id} className="reply">
                      <Avatar m={cw} size="sm" />
                      <div className="grow">
                        <b>{cw?.name ?? 'a former member'}</b> <span className="muted small">{when(c.ts)}</span>
                        <div>{c.text}</div>
                      </div>
                    </div>
                  );
                })}
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!reply.trim()) return;
                    post<{ post: Post }>(`/api/posts/${p.id}/comments`, { text: reply }).then(
                      (r) => {
                        swap(r.post);
                        setReply('');
                        ctx.refresh();
                      },
                      (err) => ctx.say((err as Error).message),
                    );
                  }}
                >
                  <label htmlFor={`reply-${p.id}`} className="sr">
                    Your reply
                  </label>
                  <input id={`reply-${p.id}`} className="grow" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" />
                  <button className="btn" disabled={!reply.trim()}>
                    Reply
                  </button>
                </form>
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
