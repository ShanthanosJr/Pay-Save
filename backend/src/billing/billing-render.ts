import { randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { formatLkr } from '../reminders/reminder-templates';
import type { CheckoutForm, ReceiptData } from './billing.service';

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

/** The standard PDF fonts cover Latin-1 only. */
const latin = (s: string) => s.replace(/[^\x20-\x7e\xa0-\xff]/g, '?');

const PAGE_STYLE =
  'body{font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:0 auto;padding:32px 16px;color:#121517;background:#fff;text-align:center}' +
  'h1{font-size:22px}button{font:inherit;min-height:48px;padding:0 24px;border-radius:24px;border:0;background:#121517;color:#fff;cursor:pointer}' +
  'p{color:#41484c}';

function page(title: string, body: string, csp: string, nonce?: string) {
  return {
    csp,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${PAGE_STYLE}</style></head><body>${body}${
      nonce
        ? `<script nonce="${nonce}">document.getElementById('pay').submit()</script>`
        : ''
    }</body></html>`,
  };
}

/**
 * Hands the browser to PayHere: a hidden signed form, sent at once (or by
 * the button without JavaScript). The page may post only to PayHere.
 */
export function renderPayPage(form: CheckoutForm): {
  html: string;
  csp: string;
} {
  const nonce = randomBytes(16).toString('base64');
  const origin = new URL(form.action).origin;
  const inputs = Object.entries(form.fields)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
  return page(
    'Pay&Save · Payment',
    `<h1>Taking you to PayHere…</h1><p>Pay&amp;Save never sees your card details.</p>
<form id="pay" method="post" action="${esc(form.action)}">${inputs}<button type="submit">Continue to PayHere</button></form>`,
    `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action ${origin} https://*.payhere.lk; base-uri 'none'; frame-ancestors 'none'`,
    nonce,
  );
}

const STATIC_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function renderMessagePage(kind: 'return' | 'cancel' | 'invalid') {
  const text = {
    return: [
      'Thank you',
      'PayHere is confirming your payment. Go back to the Pay&amp;Save app: Organizer Pro switches on within a minute, and your receipt appears under Your plan.',
    ],
    cancel: [
      'Payment cancelled',
      'Nothing was charged. Go back to the Pay&amp;Save app to try again whenever you like.',
    ],
    invalid: [
      'This payment link has expired',
      'Go back to the Pay&amp;Save app and start again from Your plan.',
    ],
  }[kind];
  return page(
    `Pay&Save · ${kind}`,
    `<h1>${text[0]}</h1><p>${text[1]}</p>`,
    STATIC_CSP,
  );
}

const PERIOD = { month: '1 month', year: '1 year' } as const;

export function renderReceiptPdf(r: ReceiptData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const o = r.order;
    const doc = new PDFDocument({
      size: 'A5',
      margin: 40,
      info: { Title: `Pay&Save receipt ${o.receiptNo}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc
      .fillColor('#1F5A45')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text('Pay&Save');
    doc.fillColor('#000').fontSize(13).text('Receipt', { paragraphGap: 8 });
    const field = (label: string, value: string) => {
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(`${label}: `, { continued: true });
      doc.font('Helvetica').text(latin(value));
    };
    field('Receipt number', o.receiptNo ?? '');
    field('Paid', `${(o.paidAt ?? '').replace('T', ' ').slice(0, 16)} UTC`);
    field('Billed to', r.holderName);
    if (r.holderEmail) field('Email', r.holderEmail);
    doc.moveDown();
    field('Item', `Organizer Pro, ${PERIOD[o.period]}`);
    // the total with its parts (AGENTS.md rule 6)
    field(
      'Amount',
      `1 x ${formatLkr(o.amountMinor)} = ${formatLkr(o.amountMinor)}`,
    );
    field(
      'Paid with',
      `PayHere${o.paymentMethod ? ` (${o.paymentMethod})` : ''}`,
    );
    field('PayHere payment id', r.providerPaymentId);
    if (o.status === 'chargedback')
      field('Status', 'Charged back; the plan period was ended');
    doc.moveDown();
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#555')
      .text(
        'This is a receipt for Pay&Save service fees. Pay&Save never holds or moves circle money; contributions are paid between members.',
      );
    doc.end();
  });
}
