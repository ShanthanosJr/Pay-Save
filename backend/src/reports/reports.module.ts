import { Module } from '@nestjs/common';
import { TokensModule } from '../auth/tokens.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [TokensModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
