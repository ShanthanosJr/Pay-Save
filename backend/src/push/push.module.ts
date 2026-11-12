import { Global, Module } from '@nestjs/common';
import { TokensModule } from '../auth/tokens.module';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { PushController } from './push.controller';
import { PushService } from './push.service';
import { createPushTransport } from './push.transports';
import { PUSH_TRANSPORT } from './push.types';

/** Push to phones through FCM, fed by the transactional `push_outbox`. */
@Global()
@Module({
  imports: [TokensModule],
  controllers: [PushController],
  providers: [
    PushService,
    {
      provide: PUSH_TRANSPORT,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => createPushTransport(cfg.push),
    },
  ],
  exports: [PushService],
})
export class PushModule {}
