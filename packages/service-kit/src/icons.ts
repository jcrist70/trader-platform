/**
 * Tab icons (0.24.5): each screen has its own color and mark, so its browser tab is known at a glance. Drawn as
 * SVG and put in the page itself (a data URL), so they need no route and pass the gateway like the page does.
 */
export type IconName = 'community' | 'trader' | 'tutor' | 'stat' | 'studies' | 'agent' | 'desk' | 'platform';

const W = 'fill="#fff"';
const MARKS: Record<IconName, { bg: string; mark: string }> = {
  // People: a head and shoulders, with a second person behind.
  community: { bg: '#2563eb', mark: `<circle cx="20.5" cy="11" r="3.6" fill="#bfdbfe"/><path d="M14 25c.6-4.4 3.3-6.8 6.5-6.8S26.4 20.6 27 25z" fill="#bfdbfe"/><circle cx="13" cy="11.5" r="4.4" ${W}/><path d="M4.6 26c.7-5.4 4-8.3 8.4-8.3s7.7 2.9 8.4 8.3z" ${W}/>` },
  // Two candles, one up and one down: live trading.
  trader: { bg: '#dc2626', mark: `<rect x="7.5" y="10" width="6" height="11" rx="1" ${W}/><rect x="10" y="6" width="1.2" height="19" ${W}/><rect x="18.5" y="13" width="6" height="7" rx="1" fill="none" stroke="#fff" stroke-width="1.6"/><rect x="21" y="7" width="1.2" height="6" ${W}/><rect x="21" y="20" width="1.2" height="5" ${W}/>` },
  // Play: a recorded session replayed.
  tutor: { bg: '#d97706', mark: `<path d="M11 7.5v17a1 1 0 0 0 1.5.9l13.2-8.5a1 1 0 0 0 0-1.7L12.5 6.6A1 1 0 0 0 11 7.5z" ${W}/>` },
  // Bars rising: statistics.
  stat: { bg: '#7c3aed', mark: `<rect x="6" y="17" width="5" height="9" rx="1" ${W}/><rect x="13.5" y="11" width="5" height="15" rx="1" ${W}/><rect x="21" y="6" width="5" height="20" rx="1" ${W}/>` },
  // A lens over a line: trendstat's studies (tradeStat's Studies page, 0.24.7).
  studies: { bg: '#db2777', mark: `<path d="M5 24l5-5 4 3 4-6" fill="none" stroke="#fbcfe8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="19" cy="12" r="6" fill="none" stroke="#fff" stroke-width="2.8"/><path d="M23.5 16.5l4 4" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>` },
  // A robot's head: Trade Agent (0.24.8).
  agent: { bg: '#0284c7', mark: `<rect x="15" y="4" width="2" height="5" rx="1" ${W}/><circle cx="16" cy="4.5" r="2" ${W}/><rect x="6" y="9" width="20" height="16" rx="5" ${W}/><circle cx="12" cy="16" r="2.4" fill="#0284c7"/><circle cx="20" cy="16" r="2.4" fill="#0284c7"/><rect x="12" y="20.5" width="8" height="1.8" rx=".9" fill="#0284c7"/>` },
  // Four panes: the desk.
  desk: { bg: '#059669', mark: `<rect x="6" y="6" width="9" height="9" rx="1.5" ${W}/><rect x="17" y="6" width="9" height="9" rx="1.5" ${W}/><rect x="6" y="17" width="9" height="9" rx="1.5" ${W}/><rect x="17" y="17" width="9" height="9" rx="1.5" ${W}/>` },
  // A rising line: the platform's own pages (status, sign-in, starting, certificate).
  platform: { bg: '#0e7490', mark: `<path d="M5 22l7-7 5 4 10-10" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M21 8h6v6" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` },
};

/** The icon as SVG. */
export function iconSvg(name: IconName): string {
  const { bg, mark } = MARKS[name];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/>${mark}</svg>`;
}

/** The icon as a data URL, for an <img> or a tab icon set from the page. */
export function iconUrl(name: IconName): string {
  return `data:image/svg+xml,${encodeURIComponent(iconSvg(name))}`;
}

/** `<link rel="icon">` for a page's head. */
export function iconLink(name: IconName): string {
  return `<link rel="icon" type="image/svg+xml" href="${iconUrl(name)}">`;
}
