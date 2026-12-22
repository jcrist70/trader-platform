import type { CSSProperties } from 'react';
import { useTraderStore } from '../store';

/** The platform's version, set when the master builds this page (apps/trader/build.ts). */
declare const __TP_VERSION__: string;

function profileLabel(
  accountLabel: string | null,
  account: { friendlyName: string | null; accountNumber: string } | null,
): string {
  if (account?.friendlyName) return account.friendlyName;
  if (accountLabel) return accountLabel;
  if (account?.accountNumber) return account.accountNumber;
  return 'Account';
}

export function AppHeader() {
  const controlProfile = useTraderStore((s) => s.controlProfile);
  const availableProfiles = useTraderStore((s) => s.availableProfiles);
  const accountAccentColor = useTraderStore((s) => s.accountAccentColor);
  const accountHeaderBgColor = useTraderStore((s) => s.accountHeaderBgColor);
  const accountLabel = useTraderStore((s) => s.accountLabel);
  const account = useTraderStore((s) => s.account);

  const label = profileLabel(accountLabel, account);
  const mode = account?.isPaper === false ? 'Live' : 'Paper';
  const dual = availableProfiles.length > 1;

  return (
    <header
      className="app-header"
      style={
        {
          '--account-accent': accountAccentColor,
          '--account-header-bg': accountHeaderBgColor,
        } as CSSProperties
      }
      data-account-profile={controlProfile}
      data-control-profile={controlProfile}
    >
      <div className="app-header__brand">
        <h1 className="app-header__title">Live Trader {__TP_VERSION__}</h1>
        {dual ? (
          <span className="app-header__controlling" data-control-profile={controlProfile}>
            CONTROLLING · Account {controlProfile}
          </span>
        ) : (
          <span className="app-header__profile">Profile {controlProfile}</span>
        )}
      </div>
      <div className="app-header__account">
        <span className="app-header__mode">{mode}</span>
        <span className="app-header__name">{label}</span>
      </div>
    </header>
  );
}
