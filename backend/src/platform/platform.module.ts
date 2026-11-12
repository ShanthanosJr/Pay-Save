import { Module } from '@nestjs/common';
import { TokensModule } from '../auth/tokens.module';
import {
  AccountDeletionPageController,
  AppConfigController,
  EventsController,
  SupportController,
} from './platform.controller';
import { PlatformService } from './platform.service';

@Module({
  imports: [TokensModule],
  controllers: [
    AppConfigController,
    SupportController,
    EventsController,
    AccountDeletionPageController,
  ],
  providers: [PlatformService],
})
export class PlatformModule {}
