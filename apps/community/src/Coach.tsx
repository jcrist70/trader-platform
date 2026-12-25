/** Coach (0.18.0 placeholder): the AI coach arrives in 0.18.3. */
import type { Ctx } from './App';

export function Coach({ ctx }: { ctx: Ctx }) {
  return (
    <div className="page narrow">
      <h1>Coach</h1>
      <section className="card next">
        <div className="eyebrow">Coming soon</div>
        <h2>Talk about how it went</h2>
        <p className="muted">Ask about your sessions, your habits, a strategy idea or what trendstat found. The coach reads only what you allow in your settings, and it does not give buy or sell calls or predictions.</p>
        <button className="btn" onClick={() => ctx.go('settings')}>
          Choose what it may read →
        </button>
      </section>
    </div>
  );
}
