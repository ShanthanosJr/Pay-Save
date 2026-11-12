import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_labels.dart';
import '../../core/platform/analytics.dart';
import '../../core/platform/platform_api.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_back_header.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_card.dart';
import '../../core/widgets/ps_forest_page.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_section.dart';
import '../../core/widgets/ps_status_badge.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';

String supportCategoryLabel(AppLocalizations l10n, SupportCategory c) => switch (c) {
      SupportCategory.payment => l10n.supportCatPayment,
      SupportCategory.circle => l10n.supportCatCircle,
      SupportCategory.account => l10n.supportCatAccount,
      SupportCategory.safety => l10n.supportCatSafety,
      SupportCategory.appProblem => l10n.supportCatApp,
      SupportCategory.other => l10n.supportCatOther,
    };

/// Help centre in three languages, a contact form, and my requests (CF-OP-03).
class SupportScreen extends ConsumerWidget {
  const SupportScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final cfg = ref.watch(remoteConfigProvider).value;
    final tickets = ref.watch(supportTicketsProvider);
    final faq = [
      (l10n.faqMoneyQ, l10n.faqMoneyA),
      (l10n.faqPendingQ, l10n.faqPendingA),
      (l10n.faqMistakeQ, l10n.faqMistakeA),
      (l10n.faqScamQ, l10n.faqScamA),
      (l10n.faqLostPhoneQ, l10n.faqLostPhoneA),
      (l10n.faqDeleteQ, l10n.faqDeleteA),
    ];

    return Scaffold(
      body: PsForestPage(
        header: PsBackHeader(title: l10n.supportTitle, backLabel: l10n.backLabel),
        children: [
          PsSectionHeader(title: l10n.faqTitle),
          PsCard(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            child: Column(children: [
              for (final (q, a) in faq)
                ExpansionTile(
                  title: Text(q, style: AppText.headline),
                  childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                  expandedAlignment: Alignment.centerLeft,
                  shape: const Border(),
                  children: [Text(a, style: AppText.body)],
                ),
            ]),
          ),
          const SizedBox(height: AppSpace.xxl),
          PsSectionHeader(title: l10n.supportContactTitle),
          if (cfg?.supportWhatsapp != null)
            PsListRow(
              icon: Icons.chat_rounded,
              tone: PsBadgeTone.mint,
              title: l10n.supportWhatsapp,
              subtitle: l10n.supportWhatsappHint,
              showChevron: true,
              onTap: () => launchUrl(Uri.parse('https://wa.me/${cfg!.supportWhatsapp}'), mode: LaunchMode.externalApplication),
            ),
          if (cfg?.supportEmail != null)
            PsListRow(
              icon: Icons.mail_rounded,
              tone: PsBadgeTone.mint,
              title: l10n.supportEmail,
              subtitle: cfg!.supportEmail,
              showChevron: true,
              onTap: () => launchUrl(Uri(scheme: 'mailto', path: cfg.supportEmail)),
            ),
          const SizedBox(height: AppSpace.m),
          const _ContactForm(),
          const SizedBox(height: AppSpace.xxl),
          PsSectionHeader(title: l10n.supportMyRequests),
          ...tickets.when(
            loading: () => [const LinearProgressIndicator(color: AppColors.forest600)],
            error: (e, _) => [Text(messageFor(l10n, e), style: AppText.footnote)],
            data: (list) => list.isEmpty
                ? [Text(l10n.supportNoRequests, style: AppText.footnote)]
                : [
                    for (final t in list)
                      PsListRow(
                        icon: t.status == 'answered' ? Icons.mark_chat_read_rounded : Icons.support_agent_rounded,
                        tone: t.status == 'answered' ? PsBadgeTone.forest : PsBadgeTone.mint,
                        title: '${t.reference} · ${supportCategoryLabel(l10n, t.category)}',
                        subtitle: [shortDate(l10n, t.createdAt), t.reply ?? t.message].join(' · '),
                        trailing: PsStatusPill(
                          label: switch (t.status) {
                            'answered' => l10n.supportAnswered,
                            'closed' => l10n.supportClosed,
                            _ => l10n.supportOpen,
                          },
                          tone: t.status == 'answered' ? PsPillTone.success : PsPillTone.info,
                          filled: false,
                        ),
                      ),
                  ],
          ),
        ],
      ),
    );
  }
}

class _ContactForm extends ConsumerStatefulWidget {
  const _ContactForm();

  @override
  ConsumerState<_ContactForm> createState() => _ContactFormState();
}

class _ContactFormState extends ConsumerState<_ContactForm> {
  final _message = TextEditingController();
  SupportCategory? _category;
  bool _sending = false;

  @override
  void dispose() {
    _message.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _sending = true);
    try {
      final app = await ref.read(appInfoProvider.future);
      final t = await ref.read(platformApiProvider).createTicket(
            category: _category!,
            message: _message.text.trim(),
            app: app,
          );
      ref.read(analyticsProvider).track('support_ticket_created', {'category': supportCategoryWire(_category!)});
      ref.invalidate(supportTicketsProvider);
      _message.clear();
      setState(() => _category = null);
      messenger.showSnackBar(SnackBar(content: Text(l10n.supportSentToast(t.reference))));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PsCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          const PsIconBadge(icon: Icons.support_agent_rounded, tone: PsBadgeTone.mint, size: 36),
          const SizedBox(width: AppSpace.m),
          Expanded(child: Text(l10n.supportFormTitle, style: AppText.headline)),
        ]),
        const SizedBox(height: AppSpace.m),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final c in SupportCategory.values)
            ChoiceChip(
              label: Text(supportCategoryLabel(l10n, c)),
              selected: _category == c,
              onSelected: (_) => setState(() => _category = c),
              showCheckmark: true,
              materialTapTargetSize: MaterialTapTargetSize.padded,
              selectedColor: AppColors.mint,
            ),
        ]),
        const SizedBox(height: AppSpace.m),
        PsTextField(
          label: l10n.supportMessageLabel,
          hint: l10n.supportMessageHint,
          controller: _message,
          maxLines: 5,
          inputFormatters: [LengthLimitingTextInputFormatter(2000)],
        ),
        const SizedBox(height: AppSpace.s),
        Text(l10n.supportPrivacy, style: AppText.caption),
        const SizedBox(height: AppSpace.l),
        ValueListenableBuilder(
          valueListenable: _message,
          builder: (_, v, _) => PsButton(
            label: l10n.supportSend,
            icon: Icons.send_rounded,
            loading: _sending,
            onPressed: _category != null && v.text.trim().length >= 10 && !_sending ? _send : null,
          ),
        ),
      ]),
    );
  }
}
