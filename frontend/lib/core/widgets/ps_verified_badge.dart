import 'package:flutter/material.dart';

import '../theme/app_colors.dart';

import '../../l10n/gen/app_localizations.dart';
import 'ps_status_badge.dart';

/// "Verified" pill for a person whose NIC and selfie were matched (tier 1+).
/// Icon and word, never colour alone.
class PsVerifiedBadge extends StatelessWidget {
  const PsVerifiedBadge({super.key, this.compact = false});

  /// Icon only, with the word kept for screen readers (dense lists).
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (compact) {
      return Tooltip(
        message: l10n.identityVerified,
        child: Semantics(
          label: l10n.identityVerified,
          child: const ExcludeSemantics(child: Icon(Icons.verified_user_rounded, size: 18, color: AppColors.success)),
        ),
      );
    }
    return PsStatusPill(
      label: l10n.identityVerified,
      tone: PsPillTone.success,
      icon: Icons.verified_user_rounded,
      filled: false,
    );
  }
}
