/** Home (0.18.0): one obvious next step, the whole path, and what is happening now. */
import { useEffect, useState } from 'react';
import { get, when, type Post } from './api';
import type { Ctx } from './App';
import { Avatar } from './bits';
import { Icon } from './icons';
import { ToolTiles } from './Tools';

export function Home({ ctx }: { ctx: Ctx }) {
  const [posts, setPosts] = useState<Post[]>([]);
  useEffect(() => {
    const load = () => get<{ posts: Post[] }>('/api/posts').then((r) => setPosts(r.posts.slice(0, 3)));
    load();
    return ctx.on((e) => (e.type === 'post' || e.type === 'post-update' ? load() : undefined));
  }, []);
  const next = ctx.steps.find((s) => !s.done);
  const done = ctx.steps.filter((s) => s.done).length;
  const onlineMembers = [...ctx.members.values()].filter((m) => ctx.online.has(m.id) && m.id !== ctx.me.id);
  const unread = Object.values(ctx.unread).reduce((a, b) => a + b, 0);

  return (
    <div className="page">
      <h1 className="hello">Hi {ctx.me.name}</h1>
      {ctx.me.role === 'owner' && (
        <section className="home-tools">
          <div className="eyebrow">Your tools</div>
          <ToolTiles ctx={ctx} compact />
        </section>
      )}
      {next ? (
        <section className="card next">
          <div className="eyebrow">Your next step</div>
          <h2>{next.title}</h2>
          <p className="muted">{next.why}</p>
          <button className="btn primary big" onClick={() => ctx.go(next.go)}>
            {next.title} →
          </button>
        </section>
      ) : (
        <section className="card next done">
          <div className="eyebrow">All steps done</div>
          <h2>You know your way around.</h2>
          <p className="muted">Practise together, keep your milestones moving, and cheer the others on.</p>
          <button className="btn primary big" onClick={() => ctx.go('practice')}>
            Go to practice →
          </button>
        </section>
      )}

      <div className="grid2">
        <section className="card">
          <h3>
            Start here <span className="muted small">{done} of {ctx.steps.length} done</span>
          </h3>
          <ol className="steps">
            {ctx.steps.map((s, i) => (
              <li key={s.id} className={s.done ? 'step done' : s === next ? 'step now' : 'step'}>
                <span className="num" aria-hidden="true">
                  {s.done ? <Icon name="check" /> : i + 1}
                </span>
                <span className="grow">
                  <span className="step-title">{s.title}</span>
                  <span className="muted small">{s.why}</span>
                </span>
                {s.done ? (
                  <span className="ok small">Done</span>
                ) : (
                  <button className="btn" onClick={() => ctx.go(s.go)}>
                    Go
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>

        <section className="card">
          <h3>Happening now</h3>
          <div className="now-list">
            <button className="now-item" onClick={() => ctx.go('chat')}>
              <Icon name="chat" />
              <span className="grow">{unread ? `${unread} new message${unread === 1 ? '' : 's'} in chat` : 'Chat is quiet. Start a conversation.'}</span>
              <span aria-hidden="true">→</span>
            </button>
            <div className="now-item static">
              <Icon name="people" />
              <span className="grow">
                {onlineMembers.length ? (
                  <>
                    Online: {onlineMembers.map((m) => m.name).join(', ')}
                  </>
                ) : (
                  'Nobody else is online right now.'
                )}
              </span>
            </div>
          </div>
          <h3 className="mt">Latest on the feed</h3>
          {posts.length ? (
            <div className="mini-posts">
              {posts.map((p) => {
                const who = ctx.members.get(p.memberId);
                return (
                  <button key={p.id} className="mini-post" onClick={() => ctx.go('feed')}>
                    <Avatar m={who} />
                    <span className="grow">
                      <b>{who?.name ?? 'a former member'}</b> <span className="muted small">{when(p.ts)}</span>
                      <span className="clip">{p.kind === 'milestone' ? `Reached: ${p.milestone?.title}` : p.text || 'shared a practice trade'}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="muted">Nothing yet. Share the first lesson or win.</p>
          )}
        </section>
      </div>
    </div>
  );
}
