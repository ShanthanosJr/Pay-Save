import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/error_messages.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_icon_badge.dart';
import '../core/widgets/ps_list_row.dart';
import '../core/widgets/ps_section.dart';
import '../core/widgets/ps_status_badge.dart';
import '../core/widgets/ps_text_field.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_widgets.dart';

/// Promo codes that give Organizer Pro for a number of days (admins only).
class PromosPage extends ConsumerStatefulWidget {
  const PromosPage({super.key});

  @override
  ConsumerState<PromosPage> createState() => _PromosPageState();
}

class _PromosPageState extends ConsumerState<PromosPage> {
  late Future<List<Promo>> _promos = ref.read(adminApiProvider).promos();
  final _form = GlobalKey<FormState>();
  final _code = TextEditingController();
  final _days = TextEditingController(text: '180');
  final _max = TextEditingController();
  final _note = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    for (final c in [_code, _days, _max, _note]) {
      c.dispose();
    }
    super.dispose();
  }

  void _reload() => setState(() {
    _promos = ref.read(adminApiProvider).promos();
  });

  Future<void> _create() async {
    if (!_form.currentState!.validate()) return;
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    try {
      await ref
          .read(adminApiProvider)
          .createPromo(
            code: _code.text.trim().toUpperCase(),
            planCode: 'pro',
            days: int.parse(_days.text),
            maxRedemptions: int.tryParse(_max.text),
            note: _note.text.trim().isEmpty ? null : _note.text.trim(),
          );
      _code.clear();
      _max.clear();
      _note.clear();
      if (mounted) consoleToast(context, l10n.consolePromoCreatedToast);
      _reload();
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Widget _status(AppLocalizations l10n, Promo p) {
    if (p.disabledAt != null) {
      return PsStatusPill(label: l10n.consolePromoDisabled, tone: PsPillTone.neutral, icon: Icons.block_rounded);
    }
    if (p.expiresAt != null && p.expiresAt!.isBefore(DateTime.now())) {
      return PsStatusPill(label: l10n.consolePromoExpired, tone: PsPillTone.neutral, icon: Icons.event_busy_rounded);
    }
    if (p.maxRedemptions != null && p.redeemed >= p.maxRedemptions!) {
      return PsStatusPill(label: l10n.consolePromoUsedUp, tone: PsPillTone.warning, icon: Icons.inventory_rounded);
    }
    return PsStatusPill(label: l10n.consolePromoLive, tone: PsPillTone.success, icon: Icons.check_circle_rounded);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return ConsolePage(
      title: l10n.consolePromos,
      subtitle: l10n.consolePromosHint,
      children: [
        PsCard(
          child: Form(
            key: _form,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(l10n.consolePromoNew, style: AppText.headline),
                const SizedBox(height: AppSpace.m),
                Wrap(
                  spacing: AppSpace.m,
                  runSpacing: AppSpace.m,
                  children: [
                    SizedBox(
                      width: 220,
                      child: PsTextField(
                        label: l10n.promoLabel,
                        hint: l10n.promoHint,
                        controller: _code,
                        inputFormatters: [
                          FilteringTextInputFormatter.allow(RegExp('[A-Za-z0-9]')),
                          LengthLimitingTextInputFormatter(20),
                        ],
                        validator: (v) =>
                            RegExp(r'^[A-Za-z0-9]{4,20}$').hasMatch(v ?? '') ? null : l10n.consolePromoCodeRule,
                      ),
                    ),
                    SizedBox(
                      width: 140,
                      child: PsTextField(
                        label: l10n.consoleGrantDays,
                        controller: _days,
                        keyboardType: TextInputType.number,
                        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                        validator: (v) {
                          final n = int.tryParse(v ?? '');
                          return n == null || n < 1 || n > 730 ? l10n.consoleDaysRange : null;
                        },
                      ),
                    ),
                    SizedBox(
                      width: 180,
                      child: PsTextField(
                        label: l10n.consolePromoMax,
                        hint: l10n.consolePromoMaxHint,
                        controller: _max,
                        keyboardType: TextInputType.number,
                        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: AppSpace.m),
                PsTextField(label: l10n.consolePromoNote, controller: _note, maxLength: 300),
                const SizedBox(height: AppSpace.m),
                Align(
                  alignment: Alignment.centerLeft,
                  child: PsButton(
                    label: l10n.consolePromoCreate,
                    icon: Icons.add_rounded,
                    expand: false,
                    loading: _saving,
                    onPressed: _saving ? null : _create,
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: AppSpace.xxl),
        PsSectionHeader(title: l10n.consolePromoList),
        FutureBuilder<List<Promo>>(
          future: _promos,
          builder: (context, snap) => ConsoleAsync<List<Promo>>(
            value: snap,
            onRetry: _reload,
            isEmpty: (d) => d.isEmpty,
            empty: l10n.consolePromosEmpty,
            builder: (promos) => Column(
              children: [
                for (final p in promos)
                  PsListRow(
                    icon: Icons.redeem_rounded,
                    tone: PsBadgeTone.mint,
                    title: p.code,
                    subtitle: [
                      l10n.consolePromoLine(p.days),
                      p.maxRedemptions == null
                          ? l10n.consolePromoUsedNoCap(p.redeemed)
                          : l10n.consolePromoUsed(p.redeemed, p.maxRedemptions!),
                      if (p.note != null) p.note!,
                    ].join(' · '),
                    trailing: _status(l10n, p),
                  ),
              ],
            ),
          ),
        ),
        const SizedBox(height: AppSpace.s),
        Text(l10n.consolePromoAudit, style: AppText.caption.copyWith(color: AppColors.inkSubtle)),
      ],
    );
  }
}
