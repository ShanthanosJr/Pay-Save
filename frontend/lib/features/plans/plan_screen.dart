import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_labels.dart';
import '../../core/format/money.dart';
import '../../core/platform/platform_api.dart';
import '../../core/plans/plans_api.dart';
import '../../core/statements/file_sharer.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_back_header.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_card.dart';
import '../../core/widgets/ps_forest_page.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_section.dart';
import '../../core/widgets/ps_skeleton.dart';
import '../../core/widgets/ps_status_badge.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';

String planName(AppLocalizations l10n, Plan p) => switch (p.code) {
      'free' => l10n.planFreeName,
      'pro' => l10n.planProName,
      _ => p.name,
    };

/// The in-app buy buttons; off until the app-store billing position is settled (ADR-0005).
const billingFlag = 'billing_in_app';

String periodLabel(AppLocalizations l10n, PurchasePeriod p) =>
    p == PurchasePeriod.year ? l10n.planPeriodYear : l10n.planPeriodMonth;

/// Status as icon + word, never colour alone.
Widget paymentStatusPill(AppLocalizations l10n, String status) => switch (status) {
      'paid' => PsStatusPill(label: l10n.payStatusPaid, tone: PsPillTone.success, icon: Icons.check_circle_rounded),
      'pending' => PsStatusPill(label: l10n.payStatusPending, tone: PsPillTone.info, icon: Icons.schedule_rounded),
      'chargedback' =>
        PsStatusPill(label: l10n.payStatusChargedback, tone: PsPillTone.danger, icon: Icons.undo_rounded),
      'failed' => PsStatusPill(label: l10n.payStatusFailed, tone: PsPillTone.warning, icon: Icons.error_outline_rounded),
      _ => PsStatusPill(label: l10n.payStatusCancelled, tone: PsPillTone.neutral, icon: Icons.block_rounded),
    };

/// Settings → Your plan: what the plan allows, what is used, and promo codes.
/// Joining and paying are always free; plans only change what an organizer can run.
class PlanScreen extends ConsumerStatefulWidget {
  const PlanScreen({super.key});

  @override
  ConsumerState<PlanScreen> createState() => _PlanScreenState();
}

class _PlanScreenState extends ConsumerState<PlanScreen> {
  final _code = TextEditingController();
  bool _redeeming = false;
  PurchasePeriod? _buying;
  bool _sentToPayHere = false;

  /// Back from the browser: the payment may have landed meanwhile.
  late final _lifecycle = AppLifecycleListener(onResume: _refresh);

  @override
  void initState() {
    super.initState();
    _lifecycle;
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _code.dispose();
    super.dispose();
  }

  void _refresh() {
    ref.invalidate(myPlanProvider);
    ref.invalidate(billingOrdersProvider);
  }

  Future<void> _buy(PurchasePeriod period) async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _buying = period);
    try {
      final url = await ref.read(plansApiProvider).checkout('pro', period);
      await ref.read(externalLinkOpenerProvider)(url);
      if (mounted) setState(() => _sentToPayHere = true);
    } catch (err) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, err))));
    } finally {
      if (mounted) setState(() => _buying = null);
    }
  }

  Future<void> _receipt(BillingOrder o) async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final bytes = await ref.read(plansApiProvider).receipt(o.id);
      await ref.read(fileSharerProvider)(bytes, name: 'pay-and-save-${o.receiptNo}.pdf', mimeType: 'application/pdf');
    } catch (err) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, err))));
    }
  }

  Future<void> _redeem() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final code = _code.text.trim();
    if (code.isEmpty) return;
    setState(() => _redeeming = true);
    try {
      final e = await ref.read(plansApiProvider).redeemPromo(code);
      _code.clear();
      ref.invalidate(myPlanProvider);
      messenger.showSnackBar(SnackBar(
        content: Text(l10n.promoRedeemedToast(planName(l10n, e.plan), longDate(l10n, e.until ?? DateTime.now()))),
      ));
    } catch (err) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, err))));
    } finally {
      if (mounted) setState(() => _redeeming = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final async = ref.watch(myPlanProvider);
    final e = async.value;
    final catalogue = ref.watch(planCatalogueProvider).value ?? const <Plan>[];
    final pro = catalogue.where((p) => p.code == 'pro').firstOrNull;
    final canBuy = featureOn(ref, billingFlag) && pro?.priceMonthMinor != null && pro?.priceYearMinor != null;
    final orders = canBuy ? (ref.watch(billingOrdersProvider).value ?? const <BillingOrder>[]) : const <BillingOrder>[];

    return Scaffold(
      body: PsForestPage(
        header: PsBackHeader(title: l10n.planTitle, backLabel: l10n.backLabel),
        children: [
          if (e == null && async.hasError) ...[
            Text(messageFor(l10n, async.error!), style: AppText.body),
            const SizedBox(height: AppSpace.m),
            PsButton(
              label: l10n.retryLabel,
              variant: PsButtonVariant.secondary,
              compact: true,
              expand: false,
              onPressed: () => ref.invalidate(myPlanProvider),
            ),
          ] else if (e == null)
            const PsSkeletonRows(count: 4, leading: PsSkeletonLeading.badge)
          else ...[
            PsCard(
              child: Row(children: [
                PsIconBadge(
                  icon: e.plan.isFree ? Icons.eco_rounded : Icons.workspace_premium_rounded,
                  tone: e.plan.isFree ? PsBadgeTone.mint : PsBadgeTone.forest,
                ),
                const SizedBox(width: AppSpace.m),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(planName(l10n, e.plan), style: AppText.headline),
                    const SizedBox(height: 2),
                    Text(
                      e.until == null ? l10n.planFreeForever : l10n.planUntil(longDate(l10n, e.until!)),
                      style: AppText.footnote,
                    ),
                  ]),
                ),
              ]),
            ),
            const SizedBox(height: AppSpace.m),
            Text(l10n.planMembersAlwaysFree, style: AppText.callout),
            const SizedBox(height: AppSpace.xl),
            PsSectionHeader(title: l10n.planUsageTitle),
            PsListRow(
              icon: Icons.groups_rounded,
              tone: PsBadgeTone.mint,
              title: l10n.planCirclesUsed,
              subtitle: e.plan.maxActiveCircles == null
                  ? l10n.planCountUnlimited(e.activeCircles)
                  : l10n.planCountOf(e.activeCircles, e.plan.maxActiveCircles!),
            ),
            PsListRow(
              icon: Icons.person_add_rounded,
              tone: PsBadgeTone.mint,
              title: l10n.planMembersPerCircle,
              subtitle: e.plan.maxMembersPerCircle == null
                  ? l10n.planUnlimited
                  : l10n.planUpTo(e.plan.maxMembersPerCircle!),
            ),
            PsListRow(
              icon: Icons.sms_rounded,
              tone: e.smsSkippedThisMonth > 0 ? PsBadgeTone.warning : PsBadgeTone.mint,
              title: l10n.planSmsThisMonth,
              subtitle: e.smsSkippedThisMonth > 0
                  ? l10n.planSmsSkipped(e.smsThisMonth, e.plan.smsPerMonth, e.smsSkippedThisMonth)
                  : l10n.planCountOf(e.smsThisMonth, e.plan.smsPerMonth),
            ),
            if (e.plan.isFree && pro != null) ...[
              const SizedBox(height: AppSpace.xl),
              PsSectionHeader(title: l10n.planProTitle),
              PsCard(
                color: AppColors.mintSoft,
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final line in [
                    l10n.planProUnlimited,
                    l10n.planProSms(pro.smsPerMonth),
                    l10n.planProReports,
                    l10n.planProBadge,
                  ])
                    Padding(
                      padding: const EdgeInsets.only(bottom: AppSpace.s),
                      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        const Icon(Icons.check_rounded, size: 20, color: AppColors.forest700),
                        const SizedBox(width: AppSpace.s),
                        Expanded(child: Text(line, style: AppText.callout)),
                      ]),
                    ),
                  if (pro.priceMonthMinor != null && pro.priceYearMinor != null)
                    Text(
                      l10n.planProPrice(formatLkr(pro.priceMonthMinor!), formatLkr(pro.priceYearMinor!)),
                      style: AppText.headline,
                    ),
                  if (!canBuy) ...[
                    const SizedBox(height: AppSpace.xs),
                    Text(l10n.planBuyingSoon, style: AppText.footnote),
                  ],
                ]),
              ),
            ],
            if (canBuy) ...[
              const SizedBox(height: AppSpace.xl),
              PsSectionHeader(title: e.plan.isFree ? l10n.planBuyTitleFree : l10n.planBuyTitlePro),
              PsButton(
                label: l10n.planBuyMonth(formatLkr(pro!.priceMonthMinor!)),
                icon: Icons.lock_rounded,
                loading: _buying == PurchasePeriod.month,
                onPressed: _buying != null ? null : () => _buy(PurchasePeriod.month),
              ),
              const SizedBox(height: AppSpace.m),
              PsButton(
                label: l10n.planBuyYear(formatLkr(pro.priceYearMinor!)),
                icon: Icons.lock_rounded,
                variant: PsButtonVariant.secondary,
                loading: _buying == PurchasePeriod.year,
                onPressed: _buying != null ? null : () => _buy(PurchasePeriod.year),
              ),
              const SizedBox(height: AppSpace.s),
              Text(_sentToPayHere ? l10n.planBuyOpened : l10n.planBuyNote, style: AppText.footnote),
            ],
            if (orders.isNotEmpty) ...[
              const SizedBox(height: AppSpace.xl),
              PsSectionHeader(title: l10n.planPaymentsTitle),
              for (final o in orders)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpace.m),
                  child: PsCard(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [
                        Expanded(
                          child: Text(l10n.planPaymentItem(periodLabel(l10n, o.period)), style: AppText.headline),
                        ),
                        paymentStatusPill(l10n, o.status),
                      ]),
                      const SizedBox(height: AppSpace.xs),
                      Text(
                        l10n.planPaymentDetail(formatLkr(o.amountMinor), longDate(l10n, o.paidAt ?? o.createdAt)),
                        style: AppText.footnote,
                      ),
                      if (o.hasReceipt) ...[
                        Text(l10n.planPaymentReceiptNo(o.receiptNo!), style: AppText.footnote),
                        const SizedBox(height: AppSpace.s),
                        PsButton(
                          label: l10n.planReceiptShare,
                          icon: Icons.receipt_long_rounded,
                          variant: PsButtonVariant.secondary,
                          compact: true,
                          expand: false,
                          onPressed: () => _receipt(o),
                        ),
                      ],
                    ]),
                  ),
                ),
            ],
            const SizedBox(height: AppSpace.xl),
            PsSectionHeader(title: l10n.promoTitle),
            PsTextField(
              label: l10n.promoLabel,
              hint: l10n.promoHint,
              controller: _code,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _redeem(),
            ),
            const SizedBox(height: AppSpace.m),
            PsButton(
              label: l10n.promoRedeem,
              icon: Icons.redeem_rounded,
              loading: _redeeming,
              onPressed: _redeeming ? null : _redeem,
            ),
          ],
        ],
      ),
    );
  }
}
