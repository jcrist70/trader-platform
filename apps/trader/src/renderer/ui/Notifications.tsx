import { useTraderStore } from '../store';

export function Notifications() {
  const notifications = useTraderStore((s) => s.notifications);

  return (
    <section className="notifications-panel" aria-label="Notifications">
      <h2 className="notifications-panel__title">Notifications</h2>
      <div className="notifications-scroll" role="log" aria-live="polite">
        {notifications.length === 0 ? (
          <div className="notification notification--empty">No notifications yet.</div>
        ) : (
          notifications.map((n) => (
            <div key={n.id} className={`notification ${n.kind}`}>
              <div className="notification__message">{n.message}</div>
              <div className="notification__time">
                {new Date(n.ts).toLocaleTimeString()}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
