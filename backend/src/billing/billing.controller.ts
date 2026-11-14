import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import {
  renderMessagePage,
  renderPayPage,
  renderReceiptPdf,
} from './billing-render';
import { CheckoutDto } from './billing.dto';
import { BillingService } from './billing.service';

/** A signed-in person buys Pro and reads their receipts. */
@Controller('billing')
@UseGuards(JwtAuthGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Post('checkout')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto) {
    return this.billing.createCheckout(user.id, dto.planCode, dto.period);
  }

  @Get('orders')
  async orders(@CurrentUser() user: AuthUser) {
    return { orders: await this.billing.orders(user.id) };
  }

  @Get('orders/:id/receipt')
  async receipt(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const r = await this.billing.receipt(user.id, id);
    const pdf = await renderReceiptPdf(r);
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="pay-and-save-${r.order.receiptNo}.pdf"`,
        'Content-Length': String(pdf.length),
        'Cache-Control': 'private, no-store',
      })
      .end(pdf);
  }
}

function sendPage(
  res: Response,
  status: number,
  page: { html: string; csp: string },
): void {
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // PayHere checks the merchant's approved domain from the referrer, so
      // send the origin only: never the path, which carries the pay token.
      'Referrer-Policy': 'origin',
      'Content-Security-Policy': page.csp,
    })
    .send(page.html);
}

/**
 * Pages the browser sees around PayHere's checkout, and PayHere's own
 * server notification. No sign-in: the pay link carries its own token and
 * the notification its own signature.
 */
@Controller('billing')
export class BillingGatewayController {
  constructor(private readonly billing: BillingService) {}

  @Get('pay/:orderId')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async pay(
    @Param('orderId') orderId: string,
    @Query('t') token: string,
    @Res() res: Response,
  ): Promise<void> {
    const form = await this.billing.checkoutForm(orderId, token);
    sendPage(
      res,
      form ? 200 : 410,
      form ? renderPayPage(form) : renderMessagePage('invalid'),
    );
  }

  @Get('return')
  returned(@Res() res: Response): void {
    sendPage(res, 200, renderMessagePage('return'));
  }

  @Get('cancel')
  cancelled(@Res() res: Response): void {
    sendPage(res, 200, renderMessagePage('cancel'));
  }

  /** PayHere posts application/x-www-form-urlencoded here after each payment event. */
  @Post('payhere/notify')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async notify(
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    const ok = await this.billing.handleNotify(body ?? {});
    res
      .status(ok ? 200 : 400)
      .type('text/plain')
      .send(ok ? 'OK' : 'REJECTED');
  }
}
