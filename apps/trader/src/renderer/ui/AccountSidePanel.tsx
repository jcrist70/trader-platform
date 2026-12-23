import { useTraderStore } from '../store';
import { Controls } from './Controls';
import { Indicators } from './Indicators';

export function AccountSidePanel() {
  const availableProfiles = useTraderStore((s) => s.availableProfiles);
  const controlProfile = useTraderStore((s) => s.controlProfile);
  // NONDESTRUCTIVE 2026-10-09 — previously also subscribed here:
  //   const accountLabel = useTraderStore((s) => s.accountLabel);
  //   const account = useTraderStore((s) => s.account);
  // Their only consumer was the "You are controlling" banner removed below.
  // Dropping the subscriptions also stops this panel re-rendering on every
  // account poll (15s) for a string it no longer displays.

  const dual = availableProfiles.length > 1;
  // NONDESTRUCTIVE 2026-10-09 — fed the removed banner only:
  //   const activeMeta = availableProfiles.find((p) => p.id === controlProfile);
  //   const displayName =
  //     account?.friendlyName ?? accountLabel ?? activeMeta?.label ?? `Account ${controlProfile}`;

  return (
    <aside
      className={`account-side-panel${dual ? ' account-side-panel--dual' : ''}`}
      data-control-profile={controlProfile}
      aria-label="Trading controls"
    >
      {/* Platform 0.15.4: the account switch moved into the Account card (Indicators.tsx), at the owner's request. */}

      {/*
        NONDESTRUCTIVE 2026-10-09 — removed, previously rendered here:

          {dual ? (
            <div
              className="account-side-panel__banner"
              data-control-profile={controlProfile}
              role="status"
            >
              <span className="account-side-panel__banner-kicker">You are controlling</span>
              <strong className="account-side-panel__banner-title">
                Account {controlProfile} · {displayName}
              </strong>
            </div>
          ) : null}

        Redundant: the header already shifts background shade per profile and
        the account tab above carries an ACTIVE badge, so this was a third copy
        of the same fact occupying permanent vertical space in the sidebar.
        The `data-control-profile` attribute stays on the panel and the body,
        so the accent styling that depends on it is unaffected.
      */}

      <div className="account-side-panel__body" data-control-profile={controlProfile}>
        <Controls />
        <Indicators />
      </div>
    </aside>
  );
}
