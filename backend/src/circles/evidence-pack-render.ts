import PDFDocument from 'pdfkit';
import { formatLkr } from '../reminders/reminder-templates';
import type { EvidencePack } from './defaults.service';

/** The standard PDF fonts cover Latin-1 only. */
const latin = (s: string) => s.replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const when = (iso: string) => `${iso.replace('T', ' ').slice(0, 16)} UTC`;

const STATUS: Record<string, string> = {
  verified: 'Paid (verified)',
  recorded: 'Recorded, not verified',
  due: 'Not paid yet',
  overdue: 'Not paid (overdue)',
  receives: 'Received the pot',
};

const KIND: Record<string, string> = {
  reminder_due: 'Reminder: payment due',
  reminder_overdue: 'Reminder: payment overdue',
  organizer_nudge: 'Reminder from the organizer',
};

/**
 * One member's evidence pack (CF-CE-11): the terms they signed, what they
 * paid and received cycle by cycle, every reminder that reached them and
 * the defaults marked, pinned to the circle's hash chain. In English only:
 * it is meant for a Mediation Board, a lawyer or the police.
 */
export function renderEvidencePack(p: EvidencePack): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: { Title: `Pay&Save evidence pack ${p.circle.publicCode}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const green = '#1F5A45';
    const field = (label: string, value: string) => {
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(`${label}: `, { continued: true });
      doc.font('Helvetica').text(latin(value));
    };
    const section = (title: string) => {
      doc.moveDown(0.8);
      if (doc.y > 720) doc.addPage();
      doc.fillColor(green).font('Helvetica-Bold').fontSize(12).text(title);
      doc.fillColor('#000').moveDown(0.3);
    };
    const table = (cols: number[], rows: string[][]) => {
      rows.forEach((cells, r) => {
        const y = doc.y;
        doc.font(r === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
        cells.forEach((c, i) =>
          doc.text(latin(c), cols[i], y, {
            width: cols[i + 1] ? cols[i + 1] - cols[i] - 6 : 545 - cols[i],
          }),
        );
        doc.x = 50;
        doc.moveDown(0.35);
        if (doc.y > 760) doc.addPage();
      });
    };
    const lkr = (minor: number | null) =>
      minor === null ? '—' : formatLkr(minor);

    doc.fillColor(green).font('Helvetica-Bold').fontSize(20).text('Pay&Save');
    doc
      .fillColor('#000')
      .fontSize(14)
      .text('Evidence pack: seettu payments', { paragraphGap: 8 });
    field('Member', p.member.name);
    field('Circle', `${p.circle.name} (${p.circle.publicCode})`);
    field('Organizer', p.circle.organizer);
    field('Prepared', `${when(p.generatedAt)} by ${p.generatedBy}`);
    doc
      .moveDown(0.4)
      .font('Helvetica')
      .fontSize(9)
      .text(
        'Pay&Save records payments members make to each other. It does not hold or move money. ' +
          "Every entry below is on the circle's shared, append-only record that each member can see.",
      );

    section('1. What the members agreed');
    const c = p.circle;
    field(
      'Contribution',
      `${formatLkr(c.contributionMinor)} per turn, ${c.interval}${c.intervalDays ? ` (every ${c.intervalDays} days)` : ''}`,
    );
    field(
      'Turns',
      `${c.plannedCycles}, order: ${c.turnRule.replace('_', ' ')}`,
    );
    field(
      'Who is paid',
      c.collectionMode === 'via_organizer'
        ? 'Members pay the organizer, who hands over the pot'
        : "Members pay that turn's recipient directly",
    );
    if (c.firstDueDate) field('First payment due', c.firstDueDate);
    field(
      'Grace period',
      c.graceDays === 0 ? 'None' : `${c.graceDays} days after each due date`,
    );
    field(
      'Late fee',
      c.lateFeeMinor === 0
        ? 'None'
        : `${formatLkr(c.lateFeeMinor)}, into that cycle's pot`,
    );
    if (p.agreement) {
      field(
        'Agreement signed',
        `${when(p.agreement.signedAt)} in the app (${p.agreement.reference})`,
      );
      field('Terms fingerprint', p.agreement.termsHash);
      doc
        .font('Helvetica')
        .fontSize(9)
        .text(
          'Signed electronically under the Electronic Transactions Act No. 19 of 2006.',
        );
    } else {
      field('Agreement signed', 'No signature on record');
    }

    section('2. Payments, cycle by cycle');
    table(
      [50, 95, 165, 255, 385, 470],
      [
        ['Cycle', 'Due', 'Owed', 'Status', 'Reference', 'Paid'],
        ...p.cycles.map((x) => [
          String(x.number),
          x.dueDate,
          x.recipient ? '—' : lkr(x.dueMinor),
          STATUS[x.status] ?? x.status,
          x.reference ?? '—',
          x.amountMinor === null
            ? '—'
            : `${lkr(x.amountMinor)}${x.lateFeeMinor ? ` + fee ${lkr(x.lateFeeMinor)}` : ''}`,
        ]),
      ],
    );

    section('3. Pot received by the member');
    if (p.payoutsReceived.length === 0)
      doc.font('Helvetica').fontSize(9).text('None yet.');
    else
      table(
        [50, 110, 230, 340],
        [
          ['Cycle', 'Amount', 'Reference', 'Member confirmed receipt'],
          ...p.payoutsReceived.map((x) => [
            String(x.cycleNumber),
            lkr(x.amountMinor),
            x.reference,
            x.confirmedAt ? when(x.confirmedAt) : 'Not confirmed',
          ]),
        ],
      );

    section('4. Reminders that reached the member');
    if (p.reminders.length === 0)
      doc.font('Helvetica').fontSize(9).text('None.');
    else
      table(
        [50, 110, 300],
        [
          ['Cycle', 'Sent', 'Reminder'],
          ...p.reminders.map((r) => [
            String(r.cycleNumber),
            when(r.sentAt),
            KIND[r.kind] ?? r.kind,
          ]),
        ],
      );

    section('5. Defaults marked by the organizer');
    if (p.defaults.length === 0)
      doc.font('Helvetica').fontSize(9).text('None.');
    else
      table(
        [50, 95, 170, 290, 400],
        [
          ['Cycle', 'Owed', 'Marked', 'Reference', 'Note'],
          ...p.defaults.map((d) => [
            String(d.cycleNumber),
            lkr(d.amountMinor),
            when(d.markedAt),
            d.reference,
            d.note ?? '',
          ]),
        ],
      );

    section('6. Summary');
    field('Paid in (verified)', formatLkr(p.totals.paidMinor));
    field('Pot received', formatLkr(p.totals.receivedMinor));
    field('Owed on marked defaults', formatLkr(p.totals.owedMinor));

    section('7. Checking this record');
    doc
      .font('Helvetica')
      .fontSize(9)
      .text(
        `The circle's record is a hash chain. At the time of this pack its latest entry is number ${p.chainHead.seq} with hash:`,
      );
    doc.font('Courier').fontSize(8).text(p.chainHead.hash);
    doc
      .font('Helvetica')
      .fontSize(9)
      .moveDown(0.3)
      .text(
        'Issuing this pack was itself recorded on that chain together with the SHA-256 fingerprint of this file, ' +
          'so a printed or forwarded copy can be checked against the record any member holds.',
      );
    doc.end();
  });
}
