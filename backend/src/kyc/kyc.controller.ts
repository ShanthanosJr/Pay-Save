import {
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  PayloadTooLargeException,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Observable } from 'rxjs';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { AppException } from '../common/errors/app.exception';
import { KycService, MAX_KYC_IMAGE_BYTES } from './kyc.service';

@Injectable()
class KycUploadInterceptor extends FileFieldsInterceptor(
  [
    { name: 'nicFront', maxCount: 1 },
    { name: 'nicBack', maxCount: 1 },
    { name: 'selfie', maxCount: 1 },
  ],
  { limits: { fileSize: MAX_KYC_IMAGE_BYTES, files: 3 } },
) {
  async intercept(
    ctx: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await super.intercept(ctx, next);
    } catch (err) {
      if (err instanceof PayloadTooLargeException)
        throw new AppException(413, 'IMAGE_TOO_LARGE', 'Photo is too large');
      throw err;
    }
  }
}

type Uploaded = Partial<
  Record<'nicFront' | 'nicBack' | 'selfie', Express.Multer.File[]>
>;

@Controller('users/me/kyc')
@UseGuards(JwtAuthGuard)
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Get()
  state(@CurrentUser() user: AuthUser) {
    return this.kyc.state(user.id);
  }

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(KycUploadInterceptor)
  verify(@CurrentUser() user: AuthUser, @UploadedFiles() files: Uploaded) {
    return this.kyc.verify(user.id, {
      nicFront: files?.nicFront?.[0]?.buffer,
      nicBack: files?.nicBack?.[0]?.buffer,
      selfie: files?.selfie?.[0]?.buffer,
    });
  }
}
