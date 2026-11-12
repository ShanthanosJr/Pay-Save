import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import type { CreateReportDto } from './reports.dto';

/**
 * Members flag people and circles for the safety team (reviewed in the
 * back office, C3). Reporting never tells the reported person who it was.
 */
@Injectable()
export class ReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async create(
    reporterId: string,
    dto: CreateReportDto,
  ): Promise<{ id: string }> {
    const userId = dto.targetUserId?.toLowerCase();
    const circleId = dto.targetCircleId?.toLowerCase();
    if (!userId === !circleId)
      throw new AppException(
        400,
        'INVALID_REPORT_TARGET',
        'Report one person or one circle',
      );
    if (userId === reporterId)
      throw new AppException(
        400,
        'INVALID_REPORT_TARGET',
        'You cannot report yourself',
      );

    if (userId) {
      const { rowCount } = await this.pool.query(
        'SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL',
        [userId],
      );
      if (!rowCount)
        throw new AppException(404, 'NOT_FOUND', 'Person not found');
    } else {
      // only people who were in or invited to a circle can see it to report it
      const { rowCount } = await this.pool.query(
        `SELECT 1 FROM circle_members WHERE circle_id = $1 AND user_id = $2
         UNION ALL
         SELECT 1 FROM circle_invitations WHERE circle_id = $1 AND invitee_id = $2`,
        [circleId, reporterId],
      );
      if (!rowCount)
        throw new AppException(404, 'CIRCLE_NOT_FOUND', 'Circle not found');
    }

    try {
      const { rows } = await this.pool.query<{ id: string }>(
        `INSERT INTO user_reports (reporter_id, target_user_id, target_circle_id, reason, details)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          reporterId,
          userId ?? null,
          circleId ?? null,
          dto.reason,
          dto.details || null,
        ],
      );
      return { id: rows[0].id };
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new AppException(
          409,
          'ALREADY_REPORTED',
          'You already reported this. Our team will look at it',
        );
      throw err;
    }
  }
}
