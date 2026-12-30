/**
 * The community's state (0.18.0, ADR-0026): members, invitations, sessions, rooms, messages, posts and
 * milestones, kept in one JSON file in the instance (state/community.json), written atomically a moment
 * after each change. Sized for a household or a small group; a database replaces it when the community is
 * hosted (ADR-0025).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { replaceFile } from '@tp/instance';

export type Role = 'owner' | 'member';

/** What the coach may read for this member (0.19.0); each one the member can switch off. */
export interface AiAccess {
  own: boolean;
  community: boolean;
  trendstat: boolean;
  news: boolean;
  /** Their other chats with the coach (0.27.0); on unless switched off. */
  chats?: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: Role;
  color: string;
  passHash: string;
  salt: string;
  createdAt: string;
  ai: AiAccess;
  /** The coach's keys for this person (0.22.1): may they use the owner's key, per provider (the owner decides). */
  aiUse?: Partial<Record<'anthropic' | 'openai', boolean>>;
  /** Their own key per provider (never the key): added by themselves, or given by the owner. */
  aiKeys?: Partial<Record<'anthropic' | 'openai', { by: 'self' | 'owner'; setAt: string; end: string }>>;
  /** How much of their other chats the coach reads with a question, in tokens (0.27.0, the owner's setting); absent: no limit. */
  aiOthers?: number;
  /** 2-step sign-in (0.23.0): on since; the recovery codes' hashes (each used once); the last code's step. */
  mfa?: { since: string; recovery: string[]; last?: number };
}

export interface Invite {
  code: string;
  forName?: string;
  /** A new passcode for this member (0.21.1), not a new member. */
  resetFor?: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedBy?: string;
}

export interface Session {
  hash: string;
  memberId: string;
  createdAt: string;
  lastSeen: string;
  /** 2-step (0.23.0): signed in with the passcode, waiting for the code (or for the person to set it up). */
  pending?: 'code' | 'enroll';
  /** When this sign-in last gave a 2-step code. */
  mfaAt?: string;
}

export interface Room {
  id: string;
  name: string;
  topic: string;
  createdAt: string;
}

/** A practice trade as shared: a snapshot, so later changes to the session do not change the post. */
export interface TradeCard {
  sessionId: string;
  sessionName: string;
  symbol: string;
  side: 'long' | 'short';
  entry: number;
  exit: number;
  resultPct: number;
  heldMin: number;
  keptRules: boolean;
  /** 0.18.3: shares, how many entries built the position, and the result in dollars. */
  qty?: number;
  entries?: number;
  pnl?: number;
}

export interface Message {
  id: string;
  roomId: string;
  memberId: string;
  ts: string;
  text: string;
  card?: TradeCard;
  /** A celebration the platform posted (a milestone reached), not a member's words. */
  celebrate?: { milestoneId: string; title: string };
  reactions: string[];
}

export interface Comment {
  id: string;
  memberId: string;
  ts: string;
  text: string;
}

export interface Post {
  id: string;
  memberId: string;
  ts: string;
  kind: 'text' | 'trade' | 'milestone' | 'result';
  text: string;
  card?: TradeCard;
  milestone?: { id: string; title: string };
  reactions: string[];
  comments: Comment[];
}

export interface Milestone {
  id: string;
  memberId: string;
  title: string;
  why: string;
  metric: string;
  target: number;
  createdAt: string;
  reachedAt?: string;
  sharedAt?: string;
}

export interface State {
  version: 1;
  members: Member[];
  invites: Invite[];
  sessions: Session[];
  rooms: Room[];
  messages: Message[];
  posts: Post[];
  milestones: Milestone[];
  /** Last read message time per member and room. */
  reads: Record<string, Record<string, string>>;
  /** A one-time code for the owner's first sign-in, or to reset the owner's passcode (from pnpm community). */
  setup?: { hash: string; expiresAt: string };
  /** Practice sessions and competitions (0.18.1) and coach conversations (0.19.0) keep their own fields. */
  [extra: string]: unknown;
}

export const DEFAULT_ROOMS: Omit<Room, 'createdAt'>[] = [
  { id: 'family', name: 'family', topic: 'Everyone, everything. Say hello.' },
  { id: 'practice', name: 'practice', topic: 'Plans before a session, what happened after.' },
  { id: 'wins', name: 'wins', topic: 'Money wins and process wins, equally.' },
  { id: 'post-mortems', name: 'post-mortems', topic: 'What happened, what you did, what you would change.' },
];

export function emptyState(now = new Date().toISOString()): State {
  return { version: 1, members: [], invites: [], sessions: [], rooms: DEFAULT_ROOMS.map((r) => ({ ...r, createdAt: now })), messages: [], posts: [], milestones: [], reads: {} };
}

export class Store {
  state: State;
  private timer: NodeJS.Timeout | undefined;

  /** The folder the state lives in (recorded practice days sit beside it, 0.18.2). */
  get dir(): string {
    return dirname(this.file);
  }

  constructor(private readonly file: string) {
    this.state = existsSync(file) ? { ...emptyState(), ...(JSON.parse(readFileSync(file, 'utf8')) as State) } : emptyState();
  }

  /** Save soon (changes come in bursts). */
  changed(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.state));
    replaceFile(`${this.file}.tmp`, this.file);
  }
}
