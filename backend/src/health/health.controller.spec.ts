import { Test, TestingModule } from '@nestjs/testing';
import { PG_POOL } from '../database/database.module';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let healthController: HealthController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PG_POOL, useValue: { query: () => Promise.resolve() } },
      ],
    }).compile();

    healthController = app.get<HealthController>(HealthController);
  });

  describe('check', () => {
    it('should return { status: "ok" }', () => {
      expect(healthController.check()).toEqual({ status: 'ok' });
    });
  });

  describe('ready', () => {
    it('is ready when the database answers', async () => {
      await expect(healthController.ready()).resolves.toEqual({
        status: 'ready',
      });
    });
  });
});
