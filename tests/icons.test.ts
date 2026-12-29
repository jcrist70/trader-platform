/** Tab icons (0.24.5): every page the platform serves names its own icon, and no two screens share one. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { iconLink } from '@tp/service-kit/icons';
import { communityHtml } from '../apps/community/build.ts';
import { statHtml } from '../apps/stat/build.ts';
import { traderHtml } from '../apps/trader/build.ts';
import { tutorHtml } from '../apps/tutor/build.ts';
import { spawnService, tempHome } from './helpers.ts';

test('each screen has its own tab icon, and the platform’s pages carry one too', async () => {
  const screens = { community: communityHtml(), stat: statHtml(), trader: traderHtml(), tutor: tutorHtml() } as const;
  for (const [name, html] of Object.entries(screens)) assert.ok(html.includes(iconLink(name as keyof typeof screens)), `${name} names its icon`);
  const links = new Set(['community', 'trader', 'tutor', 'stat', 'studies', 'desk', 'platform'].map((n) => iconLink(n as 'desk')));
  assert.equal(links.size, 7, 'seven different icons');
  const master = await spawnService('master', 'test', tempHome());
  try {
    for (const [path, name] of [['/', 'platform'], ['/desk', 'desk'], ['/signin', 'platform']] as const) {
      const html = await (await fetch(`${master.base}${path}`)).text();
      assert.ok(html.includes(iconLink(name)), `${path} carries the ${name} icon`);
    }
  } finally {
    await master.stop();
  }
});
