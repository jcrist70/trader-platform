/** Milestones (0.18.0): yours with their progress, suggestions to pick from, your own, and others' to cheer. */
import { useEffect, useState } from 'react';
import { del, get, post, type Milestone, type Suggestion } from './api';
import type { Ctx } from './App';
import { Icon } from './icons';

interface Data {
  mine: Milestone[];
  suggestions: Suggestion[];
  metrics: { id: string; unit: string }[];
  reachedByOthers: (Milestone & { who: string })[];
}

const METRIC_LABEL: Record<string, string> = {
  'messages-sent': 'Messages I send in chat',
  'posts-shared': 'Posts I share',
  'post-mortems': 'Practice trades I share as post-mortems',
  'helped-others': 'Replies I write to others',
  'cheered-others': 'Cheers I give others',
  'days-active': 'Days I show up',
  'sessions-finished': 'Practice sessions I finish',
  'sessions-rules-kept': 'Practice sessions with every rule kept',
  'sessions-positive': 'Practice sessions in the green',
  'trades-no-fast-reentry': 'Practice trades with no fast re-entry after a loss',
  'competitions-finished': 'Competitions I finish',
  'two-trade-sessions': 'Practice sessions with two trades or fewer',
};

export function Milestones({ ctx }: { ctx: Ctx }) {
  const [d, setD] = useState<Data | null>(null);
  const [own, setOwn] = useState({ title: '', metric: 'sessions-finished', target: '5' });
  const [showOwn, setShowOwn] = useState(false);
  const load = () => get<Data>('/api/milestones').then(setD);
  useEffect(() => {
    void load();
    return ctx.on((e) => (e.type === 'milestone-reached' ? void load() : undefined));
  }, []);
  if (!d) return <div className="page muted">Loading…</div>;
  const add = async (body: unknown, msg: string) => {
    try {
      await post('/api/milestones', body);
      ctx.say(msg);
      await load();
      ctx.refresh();
    } catch (err) {
      ctx.say((err as Error).message);
    }
  };
  const groups = [...new Set(d.suggestions.map((s) => s.group))];
  const active = d.mine.filter((m) => !m.reached);
  const reached = d.mine.filter((m) => m.reached);

  return (
    <div className="page">
      <h1>Milestones</h1>
      <p className="muted">Pick goals and the platform keeps count for you, from what you actually do. Nobody can type progress in, so every milestone means something.</p>

      <section className="card">
        <h3>Your milestones</h3>
        {!d.mine.length ? <p className="muted">None yet. Pick one from the suggestions below: "Say hello in chat" is an easy first one.</p> : null}
        <div className="ms-list">
          {active.map((m) => (
            <div key={m.id} className="ms">
              <div className="grow">
                <div className="ms-title">{m.title}</div>
                <div className="muted small">{m.why}</div>
                <div className="bar" role="img" aria-label={`${m.progress} of ${m.target} ${m.unit}`}>
                  <div style={{ width: `${Math.round((m.progress / m.target) * 100)}%` }} />
                </div>
                <div className="small">
                  {m.progress} of {m.target} {m.unit}
                </div>
              </div>
              <button className="link small" onClick={() => del(`/api/milestones/${encodeURIComponent(m.id)}`).then(load)}>
                Remove
              </button>
            </div>
          ))}
          {reached.map((m) => (
            <div key={m.id} className="ms reached-ms">
              <Icon name="star" />
              <div className="grow">
                <div className="ms-title">{m.title}</div>
                <div className="muted small">Reached {new Date(m.reachedAt!).toLocaleDateString()} · measured by the platform</div>
              </div>
              {m.sharedAt ? (
                <span className="muted small">Shared</span>
              ) : (
                <button
                  className="btn gold"
                  onClick={() =>
                    post(`/api/milestones/${encodeURIComponent(m.id)}/share`, { alsoWins: true }).then(
                      () => {
                        ctx.say('Shared on the feed and in #wins.');
                        void load();
                      },
                      (e) => ctx.say((e as Error).message),
                    )
                  }
                >
                  Share
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="row">
          <h3 className="grow">Suggestions</h3>
          <button className="btn" onClick={() => setShowOwn(!showOwn)} aria-expanded={showOwn}>
            {showOwn ? 'Close' : 'Write your own'}
          </button>
        </div>
        {showOwn ? (
          <form
            className="own"
            onSubmit={(e) => {
              e.preventDefault();
              void add({ title: own.title, metric: own.metric, target: Number(own.target) }, 'Milestone added.').then(() => setOwn({ ...own, title: '' }));
            }}
          >
            <label className="field">
              Name it
              <input value={own.title} onChange={(e) => setOwn({ ...own, title: e.target.value })} placeholder="e.g. A week of calm, planned trades" required maxLength={120} />
            </label>
            <label className="field">
              What to count
              <select value={own.metric} onChange={(e) => setOwn({ ...own, metric: e.target.value })}>
                {d.metrics.map((m) => (
                  <option key={m.id} value={m.id}>
                    {METRIC_LABEL[m.id] ?? m.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              How many
              <input type="number" min={1} max={1000} value={own.target} onChange={(e) => setOwn({ ...own, target: e.target.value })} required />
            </label>
            <button className="btn primary">Add milestone</button>
          </form>
        ) : null}
        {groups.map((g) => (
          <div key={g} className="sug-group">
            <div className="eyebrow">{g}</div>
            <div className="sug-grid">
              {d.suggestions
                .filter((s) => s.group === g)
                .map((s) => (
                  <div key={s.id} className="sug">
                    <div className="ms-title">{s.title}</div>
                    <div className="muted small grow">{s.why}</div>
                    <div className="row">
                      <span className="small muted">
                        You're at {Math.min(s.now, s.target)} of {s.target}
                      </span>
                      <div className="spacer" />
                      {s.taken ? (
                        <span className="ok small">Added</span>
                      ) : (
                        <button className="btn" onClick={() => void add({ suggestion: s.id }, `Added: ${s.title}`)}>
                          Add
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        ))}
      </section>

      {d.reachedByOthers.length ? (
        <section className="card">
          <h3>Reached by others</h3>
          <div className="ms-list">
            {d.reachedByOthers.map((m) => (
              <div key={m.id} className="ms reached-ms">
                <Icon name="star" />
                <div className="grow">
                  <b>{m.who}</b>: {m.title}
                </div>
                <button className="btn" onClick={() => ctx.go('feed')}>
                  Congratulate on the feed
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
