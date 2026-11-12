import { Logger } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { LedgerExportConfig } from '../config/app-config';

export const LEDGER_EXPORT_STORE = Symbol('LEDGER_EXPORT_STORE');

export interface ExportObject {
  key: string;
  body: Buffer;
  contentType: string;
  contentEncoding?: string;
  /** Hex SHA-256 of `body`; the store checks it on arrival where it can. */
  sha256: string;
}

/** Where the nightly export goes. Writes only; nothing ever reads it back. */
export interface LedgerExportStore {
  /** e.g. s3://bucket, or 'none'. Stored on the ledger_exports row. */
  readonly location: string;
  put(o: ExportObject): Promise<void>;
}

/**
 * The bucket has Object Lock with a default retention, so every object is
 * write-once for that period. A retry of the same day writes a new version
 * of the same key; the earlier version stays locked too.
 */
export class S3LedgerExportStore implements LedgerExportStore {
  readonly location: string;

  constructor(
    private readonly bucket: string,
    private readonly s3: Pick<S3Client, 'send'>,
  ) {
    this.location = `s3://${bucket}`;
  }

  async put(o: ExportObject): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: o.key,
        Body: o.body,
        ContentType: o.contentType,
        ContentEncoding: o.contentEncoding,
        // Object Lock buckets need an integrity checksum on every put
        ChecksumAlgorithm: 'SHA256',
        ChecksumSHA256: Buffer.from(o.sha256, 'hex').toString('base64'),
      }),
    );
  }
}

/** Development: the chain is still re-walked, the files are only logged. */
export class NoLedgerExportStore implements LedgerExportStore {
  readonly location = 'none';
  private readonly logger = new Logger('LedgerExport');

  put(o: ExportObject): Promise<void> {
    this.logger.debug(`would write ${o.key} (${o.body.length} bytes)`);
    return Promise.resolve();
  }
}

export function createLedgerExportStore(
  cfg: LedgerExportConfig,
): LedgerExportStore {
  if (!cfg.bucket) return new NoLedgerExportStore();
  return new S3LedgerExportStore(
    cfg.bucket,
    new S3Client(cfg.region ? { region: cfg.region } : {}),
  );
}
