/**
 * Broker profiles for the order engine and the mode guard (ADR-0002): DEV and TEST never accept a live
 * account, whatever the configuration says. Each profile names the credential item holding its keys
 * (broker.<id>, ADR-0010); the status reports whether that item holds keys, never the keys.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrokerProfile, type Mode, type ProfileStatus, z } from '@tp/contracts';
import { cellUser, practiceAllowed } from '@tp/instance';

/** The simulator's account (0.16.0, ADR-0023): built in, last, in DEV and TEST; it needs no keys of its own. */
export const SIM_PROFILE: BrokerProfile = { id: 'sim', broker: 'sim', account: 'paper', credentialRef: 'broker.sim' };

/** The configured profiles, and in DEV and TEST the simulator's account after them. */
export function withSim(mode: Mode, profiles: BrokerProfile[]): BrokerProfile[] {
  return !practiceAllowed(mode) || profiles.some((p) => p.id === SIM_PROFILE.id) ? profiles : [...profiles, SIM_PROFILE];
}

/**
 * A cell's policy (0.20.0, ADR-0027): `<root>/config/policy.json`. In a user's cell live trading is off until the
 * owner turns it on for that person ("paper first, live later"); without the file, a user's cell is paper only.
 * The owner's own instance has no policy file and keeps today's rules.
 */
export function loadPolicy(root: string, user: string | undefined = cellUser()): { live: boolean } {
  const file = join(root, 'config', 'policy.json');
  if (existsSync(file)) {
    const p = z.object({ live: z.boolean() }).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (p.success) return p.data;
    return { live: false };
  }
  return { live: !user };
}

export function guardProfiles(mode: Mode, profiles: BrokerProfile[], hasKeys: (credentialRef: string) => boolean = () => false, policy: { live: boolean } = { live: true }): ProfileStatus[] {
  return profiles.map((p) => {
    // The simulator is reached with the platform's record token, which the order engine holds.
    const keys = hasKeys(p.broker === 'sim' ? 'token.record' : p.credentialRef) ? ('present' as const) : ('missing' as const);
    if (p.broker === 'sim') {
      return !practiceAllowed(mode)
        ? { id: p.id, broker: p.broker, account: p.account, accepted: false, reason: 'the simulator runs in DEV and TEST, and on the hosted platform', keys }
        : { id: p.id, broker: p.broker, account: p.account, accepted: true, keys };
    }
    if (p.account === 'live' && mode !== 'prod') {
      return { id: p.id, broker: p.broker, account: p.account, accepted: false, reason: `live accounts are not allowed in ${mode}`, keys };
    }
    if (p.account === 'live' && !policy.live) {
      return { id: p.id, broker: p.broker, account: p.account, accepted: false, reason: 'live trading is off for this person (paper first; the owner turns it on)', keys };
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
