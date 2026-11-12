import 'package:flutter/material.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../l10n/gen/app_localizations.dart';

final _accountNumber = RegExp(r'(?:\d[\s-]?){8,}');
final _link = RegExp(r'(https?://|www\.|\b[a-z0-9-]+\.(lk|com|net|org|ly|me|io|xyz)\b)', caseSensitive: false);
const _phrases = [
  // English
  'send money', 'send the money', 'pay me', 'pay to this', 'new account', 'my new number', 'different account',
  'transfer to', 'deposit to', 'otp', 'pin number', 'one time password', 'pay outside', 'urgent payment',
  // Sinhala: account, send money, deposit, OTP code
  'ගිණුම', 'මුදල් එවන්න', 'සල්ලි එවන්න', 'තැන්පත්', 'කේතය',
  // Tamil: account, send money, deposit, code
  'கணக்கு', 'பணம் அனுப்ப', 'வைப்பு', 'குறியீடு',
];

/// A message that asks for money, carries an account number or a link, or
/// mentions a one-time code: the shapes "pay outside the app" scams take.
bool looksLikePaymentRequest(String text) {
  final t = text.toLowerCase();
  return _accountNumber.hasMatch(t) || _link.hasMatch(t) || _phrases.any(t.contains);
}

/// Shown under a message from someone else that [looksLikePaymentRequest].
class ScamWarning extends StatelessWidget {
  const ScamWarning({super.key, this.onReport});

  final VoidCallback? onReport;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Container(
      margin: const EdgeInsets.only(top: AppSpace.xs, bottom: AppSpace.s),
      padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
      decoration: BoxDecoration(
        color: AppColors.warningSoft,
        borderRadius: BorderRadius.circular(AppRadii.small),
      ),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Padding(
          padding: EdgeInsets.only(top: 2),
          child: Icon(Icons.gpp_maybe_rounded, size: 20, color: AppColors.warning),
        ),
        const SizedBox(width: AppSpace.s),
        Expanded(child: Text(l10n.scamWarning, style: AppText.footnote.copyWith(color: AppColors.ink))),
        if (onReport != null)
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(AppSpace.minTouch, AppSpace.minTouch)),
            onPressed: onReport,
            child: Text(l10n.reportAction, style: AppText.label.copyWith(color: AppColors.warning)),
          ),
      ]),
    );
  }
}
