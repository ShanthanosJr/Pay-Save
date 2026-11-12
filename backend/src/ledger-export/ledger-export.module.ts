import { Module } from '@nestjs/common';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { LedgerExportService } from './ledger-export.service';
import {
  createLedgerExportStore,
  LEDGER_EXPORT_STORE,
} from './ledger-export.store';

/** Nightly copy of the ledger to write-once storage, with a chain re-walk. */
@Module({
  providers: [
    LedgerExportService,
    {
      provide: LEDGER_EXPORT_STORE,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => createLedgerExportStore(cfg.ledgerExport),
    },
  ],
  exports: [LedgerExportService],
})
export class LedgerExportModule {}
