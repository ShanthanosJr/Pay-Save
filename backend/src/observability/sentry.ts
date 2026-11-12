import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import * as Sentry from '@sentry/node';
import type { ObservabilityConfig } from '../config/app-config';

let enabled = false;

/** Error reporting, off unless SENTRY_DSN is set. Never sends personal data. */
export function initSentry(cfg: ObservabilityConfig): void {
  if (!cfg.sentryDsn || enabled) return;
  Sentry.init({
    dsn: cfg.sentryDsn,
    environment: cfg.environment,
    release: cfg.release,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend(event) {
      // request bodies can hold NIC numbers, phones, passwords
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
          delete event.request.headers.authorization;
          delete event.request.headers.cookie;
        }
      }
      delete event.user;
      return event;
    },
  });
  enabled = true;
}

/** Reports unexpected failures (5xx and non-HTTP errors), then answers as usual. */
@Catch()
export class SentryExceptionFilter
  extends BaseExceptionFilter
  implements ExceptionFilter
{
  catch(exception: unknown, host: ArgumentsHost): void {
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    if (enabled && status >= 500) {
      const req = host.switchToHttp().getRequest<{ id?: string }>();
      Sentry.withScope((scope) => {
        if (req?.id) scope.setTag('request_id', req.id);
        Sentry.captureException(exception);
      });
    }
    super.catch(exception, host);
  }
}
