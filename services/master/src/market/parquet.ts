/**
 * Parquet through hyparquet and hyparquet-writer (pure JavaScript; ADR-0019), with ZSTD from Node's own zlib.
 * The rest of the platform sees only these two functions.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

export interface ParquetColumn {
  name: string;
  type: 'INT64' | 'DOUBLE' | 'STRING' | 'BOOLEAN';
  nullable: boolean;
  data: unknown[];
}

/** Times and other integers move in small steps: delta-encoded they shrink to a few bits each. */
const ENCODING: Partial<Record<ParquetColumn['type'], string>> = { INT64: 'DELTA_BINARY_PACKED' };

/** Rows per row group: about a minute of a busy symbol's quotes, so a reader can skip what it does not need. */
const ROW_GROUP = 100_000;

export async function writeParquet(file: string, columns: ParquetColumn[]): Promise<void> {
  const { parquetWriteBuffer } = (await import('hyparquet-writer')) as unknown as {
    parquetWriteBuffer: (o: Record<string, unknown>) => ArrayBuffer;
  };
  const buf = parquetWriteBuffer({
    columnData: columns.map((c) => ({ name: c.name, data: c.data, type: c.type, nullable: c.nullable, ...(ENCODING[c.type] ? { encoding: ENCODING[c.type] } : {}) })),
    codec: 'ZSTD',
    compressors: { ZSTD: (input: Uint8Array) => new Uint8Array(zstdCompressSync(input)) },
    rowGroupSize: ROW_GROUP,
  });
  writeFileSync(file, new Uint8Array(buf));
}

export async function readParquet(file: string, names: string[]): Promise<{ columns: Record<string, unknown[]>; rows: number }> {
  const hp = (await import('hyparquet')) as unknown as {
    parquetMetadata: (b: ArrayBuffer) => { num_rows: bigint | number; schema: { name: string }[] };
    parquetRead: (o: Record<string, unknown>) => Promise<void>;
  };
  const b = readFileSync(file);
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const meta = hp.parquetMetadata(ab);
  const present = new Set(meta.schema.map((s) => s.name));
  const want = names.filter((n) => present.has(n));
  const columns: Record<string, unknown[]> = {};
  await hp.parquetRead({
    file: ab,
    metadata: meta,
    columns: want,
    rowFormat: 'array',
    compressors: { ZSTD: (input: Uint8Array) => new Uint8Array(zstdDecompressSync(input)) },
    onComplete: (rows: unknown[][]) => {
      want.forEach((n, i) => (columns[n] = rows.map((r) => r[i])));
    },
  });
  return { columns, rows: Number(meta.num_rows) };
}
