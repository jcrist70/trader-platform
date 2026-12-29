import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { lanAddresses } from '../services/community/src/lan.ts';

test('family addresses: no VM bridges, tunnels or self-assigned ones; a fixed one first', () => {
  const list = lanAddresses(47545);
  for (const u of list) assert.doesNotMatch(u, /169\.254\.|192\.168\.64\.1:/, u);
  const bad = Object.entries(networkInterfaces()).filter(([n]) => /^(bridge|utun|docker|llw|awdl)/.test(n)).flatMap(([, l]) => (l ?? []).map((a) => a.address));
  for (const ip of bad) assert.ok(!list.some((u) => u.includes(`//${ip}:`)), ip);
  process.env.TP_COMMUNITY_ADDRESS = 'http://192.168.1.20';
  try {
    assert.equal(lanAddresses(47545)[0], 'http://192.168.1.20:47545');
  } finally {
    delete process.env.TP_COMMUNITY_ADDRESS;
  }
});

test('the hosted platform (0.21.1): one public address for every link', () => {
  process.env.TP_PUBLIC_URL = 'https://trader.example.com/';
  try {
    assert.deepEqual(lanAddresses(47545), ['https://trader.example.com']);
  } finally {
    delete process.env.TP_PUBLIC_URL;
  }
});
