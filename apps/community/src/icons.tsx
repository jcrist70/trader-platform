/** Line icons (0.18.0), drawn inline so they take the text colour. */
const PATHS: Record<string, string> = {
  home: 'M3 11l9-7 9 7M5 10v10h14V10',
  chat: 'M4 5h16v11H8l-4 4z',
  feed: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  practice: 'M4 19V9M9 19V5M14 19v-7M19 19V8',
  star: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z',
  strategies: 'M4 5h6v4H4zM14 15h6v4h-6zM7 9v4a3 3 0 0 0 3 3h4M4 19h3M17 5h3M17 8h3',
  coach: 'M12 3a7 7 0 0 1 7 7c0 3-2 5-4 6v3H9v-3c-2-1-4-3-4-6a7 7 0 0 1 7-7zM9 22h6',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20c0-3.5 3-6 7-6s7 2.5 7 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14c2.5.6 4 2.8 4 6',
  check: 'M5 12l5 5 9-10',
  tools: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6zM9 12l2 2 4-4',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}
