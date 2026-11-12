import { createHash } from 'node:crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import {
  createLedgerExportStore,
  NoLedgerExportStore,
  S3LedgerExportStore,
} from './ledger-export.store';
import { previousDay } from './ledger-export.service';

describe('ledger export store', () => {
  it('stores nothing without a bucket', () => {
    const store = createLedgerExportStore({ bucket: '', region: '' });
    expect(store).toBeInstanceOf(NoLedgerExportStore);
    expect(store.location).toBe('none');
  });

  it('puts with a SHA-256 checksum, as Object Lock buckets require', async () => {
    const sent: PutObjectCommand[] = [];
    const store = new S3LedgerExportStore('exports', {
      send: (cmd: PutObjectCommand) => {
        sent.push(cmd);
        return Promise.resolve({});
      },
    } as never);
    const body = Buffer.from('{"a":1}\n');
    const sha256 = createHash('sha256').update(body).digest('hex');
    await store.put({
      key: 'ledger/2026/11/11/entries.jsonl.gz',
      body,
      contentType: 'application/x-ndjson',
      contentEncoding: 'gzip',
      sha256,
    });
    expect(store.location).toBe('s3://exports');
    expect(sent[0].input).toMatchObject({
      Bucket: 'exports',
      Key: 'ledger/2026/11/11/entries.jsonl.gz',
      ChecksumAlgorithm: 'SHA256',
      ChecksumSHA256: createHash('sha256').update(body).digest('base64'),
      ContentEncoding: 'gzip',
    });
  });

  it('steps back one calendar day across month and year ends', () => {
    expect(previousDay('2026-03-01')).toBe('2026-02-28');
    expect(previousDay('2028-03-01')).toBe('2028-02-29');
    expect(previousDay('2027-01-01')).toBe('2026-12-31');
  });
});
