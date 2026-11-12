import { Controller, Get, HttpCode, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';

@Controller('health')
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Liveness: the process answers. Never touches dependencies. */
  @Get()
  @HttpCode(200)
  check(): { status: string } {
    return { status: 'ok' };
  }

  /** Readiness: the load balancer sends traffic only when the database answers. */
  @Get('ready')
  async ready(): Promise<{ status: string }> {
    try {
      await this.pool.query('SELECT 1');
      return { status: 'ready' };
    } catch {
      throw new AppException(503, 'NOT_READY', 'Database unavailable');
    }
  }
}
