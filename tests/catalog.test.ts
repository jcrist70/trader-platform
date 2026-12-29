/**
 * The catalog lists, the summaries count (0.24.0): the list comes from the folders at once; a tape is counted
 * when it is written (or when asked for), once, kept beside the store under paths relative to it; a tape that
 * grew is brought up to date from where its summary ended; compaction writes the Parquet's summary from its
 * rows; a Parquet without one is counted from its footer.
 */
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BuiltinCatalog } from '../services/master/src/catalog/catalog.ts';
import { extend, indexPath, readSummary } from '../services/master/src/catalog/summary.ts';
import { compactSymbolDay } from '../services/master/src/market/tape.ts';
import { tempHome } from './helpers.ts';

const DAY = '2026-12-08';
const at = (sec: number) => new Date(Date.parse(`${DAY}T14:30:00.000Z`) + sec * 1000).toISOString();
const trade = (s: number) => JSON.stringify({ rx: at(s), type: 'trade', symbol: 'RGTI', price: 12 + (s % 50) / 100, size: 100, ts: at(s), exchange: 'V' });
const quote = (s: number) => JSON.stringify({ rx: at(s), type: 'quote', symbol: 'RGTI', bid: 12, bidSize: 1, ask: 12.01, askSize: 1, ts: at(s) });

function writeStore(store: string, symbol = 'RGTI', from = 0, n = 600): string {
  const dir = join(store, 'tapes', 'sip', DAY, symbol);
  mkdirSync(dir, { recursive: true });
  const t: string[] = [];
  const q: string[] = [];
  for (let s = from; s < from + n; s++) {
    t.push(trade(s).replace('"RGTI"', `"${symbol}"`));
    q.push(quote(s).replace('"RGTI"', `"${symbol}"`));
  }
  appendFileSync(join(dir, 'trades.jsonl'), t.join('\n') + '\n');
  appendFileSync(join(dir, 'quotes.jsonl'), q.join('\n') + '\n');
  writeFileSync(join(store, 'tapes', 'sip', DAY, 'segments.jsonl'), [JSON.stringify({ event: 'start', ts: at(-60), mode: 'test', note: '' }), JSON.stringify({ event: 'stop', ts: at(3600), mode: 'test', note: '' })].join('\n') + '\n');
  return dir;
}

test('catalog (0.24.0): listed at once, counted when asked or written, kept beside the store, brought up to date', async () => {
  const store = join(tempHome(), 'store');
  const dir = writeStore(store);
  writeStore(store, 'AAPL');
  const before = process.env.TP_CATALOG_CHEAP_BYTES;
  process.env.TP_CATALOG_CHEAP_BYTES = '0';
  try {
    const cat = new BuiltinCatalog(() => store);
    // Listed: days, symbols, sizes; nothing counted, nothing written.
    const listed = await cat.rows();
    assert.deepEqual(listed.map((r) => [r.symbol, r.counted, r.trades?.counted]), [['AAPL', false, false], ['RGTI', false, false]]);
    assert.ok(listed[0]!.bytes > 100_000);
    assert.equal(listed[0]!.tradeCoverage, Math.round((3600 / 23_400) * 1000) / 1000, 'until counted: how much of the session is held');
    assert.equal(existsSync(join(store, 'index')), false, 'listing reads no tape');

    // Opened: that row is counted, once, and kept.
    const one = (await cat.rows({ symbol: 'RGTI', day: DAY }, { count: true }))[0]!;
    assert.deepEqual([one.counted, one.trades!.records, one.quotes!.records, one.trades!.rthMinutes, one.trades!.first, one.trades!.last], [true, 600, 600, 10, at(0), at(599)]);
    assert.equal(one.tradeCoverage, Math.round((10 / 390) * 1000) / 1000);
    assert.ok(existsSync(indexPath(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`)));
    const again = await cat.rows();
    assert.deepEqual(again.map((r) => [r.symbol, r.counted]), [['AAPL', false], ['RGTI', true]], 'the other stays uncounted');

    // A tape that grew: only the new lines are read (the summary moves from where it ended).
    const was = readSummary(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`)!;
    appendFileSync(join(dir, 'trades.jsonl'), [trade(600), trade(601)].join('\n') + '\n');
    const grown = await extend(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`, 1000);
    assert.equal(grown!.records, 602, 'two lines read (a limit of 1000 bytes: the whole tape is far more)');
    assert.ok(grown!.bytes > was.bytes);
    // A half-written last line waits for the next time.
    appendFileSync(join(dir, 'trades.jsonl'), trade(602).slice(0, 40));
    assert.equal((await extend(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`))!.records, 602);
    appendFileSync(join(dir, 'trades.jsonl'), trade(602).slice(40) + '\n');
    assert.equal((await extend(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`))!.records, 603);
    // Another file under the same name (its first bytes differ): counted afresh.
    writeFileSync(join(dir, 'trades.jsonl'), [trade(100), trade(101), trade(102)].join('\n').replace(/"price":12\.\d+/g, '"price":99') + '\n');
    assert.equal((await extend(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`))!.records, 3);

    // Moved (the Mac to AWS): the summaries are relative to the store, and still count.
    const moved = join(tempHome(), 'elsewhere', 'store');
    cpSync(store, moved, { recursive: true });
    assert.equal((await new BuiltinCatalog(() => moved).rows({ symbol: 'RGTI' }))[0]!.counted, true);

    // Compaction: the Parquet's summary from the rows in hand; the JSON-lines summaries go.
    writeFileSync(join(dir, 'trades.jsonl'), Array.from({ length: 600 }, (_, s) => trade(s)).join('\n') + '\n');
    await compactSymbolDay(dir, 'RGTI');
    const pq = readSummary(store, `tapes/sip/${DAY}/RGTI/trades.parquet`)!;
    assert.deepEqual([pq.records, pq.minutes?.length, pq.first, pq.last], [600, 10, at(0), at(599)]);
    assert.equal(existsSync(indexPath(store, `tapes/sip/${DAY}/RGTI/trades.jsonl`)), false);
    const compacted = (await cat.rows({ symbol: 'RGTI' }))[0]!;
    assert.deepEqual([compacted.counted, compacted.trades!.compacted, compacted.trades!.records, compacted.trades!.rthMinutes], [true, true, 600, 10]);

    // A Parquet compacted before 0.24.0 (no summary): its footer's row count, no column read; coverage from the gaps.
    rmSync(indexPath(store, `tapes/sip/${DAY}/RGTI/trades.parquet`));
    const footer = (await cat.rows({ symbol: 'RGTI' }))[0]!;
    assert.deepEqual([footer.trades!.counted, footer.trades!.records], [true, 600]);
    assert.equal(footer.tradeCoverage, Math.round((3600 / 23_400) * 1000) / 1000);
    assert.ok(JSON.parse(readFileSync(indexPath(store, `tapes/sip/${DAY}/RGTI/trades.parquet`), 'utf8')).records === 600, 'and kept');
  } finally {
    if (before === undefined) delete process.env.TP_CATALOG_CHEAP_BYTES;
    else process.env.TP_CATALOG_CHEAP_BYTES = before;
  }
});
