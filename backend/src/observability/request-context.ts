import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

const logger = new Logger('Http');
const VALID_ID = /^[\w-]{8,64}$/;

/**
 * Gives every request an id (kept from a load balancer if it sent one),
 * returns it as X-Request-Id, and logs one line per request: method, route
 * pattern, status, duration. Never bodies, query strings or tokens.
 */
export function requestContext(
  req: Request & { id?: string },
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.header('x-request-id');
  const id = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/health' || req.path === '/health/ready') return;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const route =
      (req.route as { path?: string } | undefined)?.path !== undefined
        ? `${req.baseUrl}${(req.route as { path: string }).path}`
        : 'unmatched';
    const line = `${req.method} ${route} ${res.statusCode} ${ms.toFixed(1)}ms id=${id}`;
    if (res.statusCode >= 500) logger.error(line);
    else if (res.statusCode >= 400) logger.warn(line);
    else logger.log(line);
  });
  next();
}
