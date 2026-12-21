/**
 * Broker profiles for the order engine and the mode guard (ADR-0002): DEV and TEST never accept a live
 * account, whatever the configuration says. Each profile names the credential item holding its keys
 * (broker.<id>, ADR-0010); the status reports whether that item holds keys, never the keys.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrokerProfile, type Mode, type ProfileStatus, z } from '@tp/contracts';

export function guardProfiles(mode: Mode, profiles: BrokerProfile[], hasKeys: (credentialRef: string) => boolean = () => false): ProfileStatus[] {
  return profiles.map((p) => {
    const keys = hasKeys(p.credentialRef) ? ('present' as const) : ('missing' as const);
    if (p.account === 'live' && mode !== 'prod') {
      return { id: p.id, account: p.account, accepted: false, reason: `live accounts are not allowed in ${mode}`, keys };
    }
    return { id: p.id, account: p.account, accepted: true, keys };
  });
}

/** `<root>/config/profiles.json`: an array of BrokerProfile. Missing file means no profiles. */
export function loadProfiles(root: string): BrokerProfile[] {
  const file = join(root, 'config', 'profiles.json');
  if (!existsSync(file)) return [];
  return z.array(BrokerProfile).parse(JSON.parse(readFileSync(file, 'utf8')));
}
