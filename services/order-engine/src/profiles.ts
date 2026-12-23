/**
 * Broker profiles for the order engine and the mode guard (ADR-0002): DEV and TEST never accept a live
 * account, whatever the configuration says. Each profile names the credential item holding its keys
 * (broker.<id>, ADR-0010); the status reports whether that item holds keys, never the keys.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrokerProfile, type Mode, type ProfileStatus, z } from '@tp/contracts';

/** The simulator's account (0.16.0, ADR-0023): built in, last, in DEV and TEST; it needs no keys of its own. */
export const SIM_PROFILE: BrokerProfile = { id: 'sim', broker: 'sim', account: 'paper', credentialRef: 'broker.sim' };

/** The configured profiles, and in DEV and TEST the simulator's account after them. */
export function withSim(mode: Mode, profiles: BrokerProfile[]): BrokerProfile[] {
  return mode === 'prod' || profiles.some((p) => p.id === SIM_PROFILE.id) ? profiles : [...profiles, SIM_PROFILE];
}

export function guardProfiles(mode: Mode, profiles: BrokerProfile[], hasKeys: (credentialRef: string) => boolean = () => false): ProfileStatus[] {
  return profiles.map((p) => {
    // The simulator is reached with the platform's record token, which the order engine holds.
    const keys = hasKeys(p.broker === 'sim' ? 'token.record' : p.credentialRef) ? ('present' as const) : ('missing' as const);
    if (p.broker === 'sim') {
      return mode === 'prod'
        ? { id: p.id, broker: p.broker, account: p.account, accepted: false, reason: 'the simulator runs in DEV and TEST only', keys }
        : { id: p.id, broker: p.broker, account: p.account, accepted: true, keys };
    }
    if (p.account === 'live' && mode !== 'prod') {
      return { id: p.id, broker: p.broker, account: p.account, accepted: false, reason: `live accounts are not allowed in ${mode}`, keys };
    }
    return { id: p.id, broker: p.broker, account: p.account, accepted: true, keys };
  });
}

/** `<root>/config/profiles.json`: an array of BrokerProfile. Missing file means no profiles. */
export function loadProfiles(root: string): BrokerProfile[] {
  const file = join(root, 'config', 'profiles.json');
  if (!existsSync(file)) return [];
  return z.array(BrokerProfile).parse(JSON.parse(readFileSync(file, 'utf8')));
}
