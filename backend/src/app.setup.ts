import { INestApplication } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import helmet from 'helmet';
import { APP_CONFIG } from './config/app-config';
import type { AppConfig } from './config/app-config';
import { requestContext } from './observability/request-context';
import { initSentry, SentryExceptionFilter } from './observability/sentry';

export function configureApp(app: INestApplication): void {
  const cfg = app.get<AppConfig>(APP_CONFIG);
  initSentry(cfg.observability);
  app.use(requestContext);
  app.use(helmet());
  app.useGlobalFilters(
    new SentryExceptionFilter(app.get(HttpAdapterHost).httpAdapter),
  );
  if (cfg.corsOrigins === '*' || cfg.corsOrigins.length > 0) {
    app.enableCors({
      origin: cfg.corsOrigins,
      exposedHeaders: ['X-Request-Id'],
    });
  }
}
