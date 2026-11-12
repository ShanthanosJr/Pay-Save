import { Module } from '@nestjs/common';
import { CirclesModule } from '../circles/circles.module';
import { TokensModule } from '../auth/tokens.module';
import { UsersModule } from '../users/users.module';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';

@Module({
  imports: [TokensModule, UsersModule, CirclesModule],
  controllers: [AccountController],
  providers: [AccountService],
})
export class AccountModule {}
