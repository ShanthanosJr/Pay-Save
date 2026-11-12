import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/platform/analytics.dart';
import '../../core/platform/platform_api.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_logo.dart';
import '../../l10n/gen/app_localizations.dart';

Future<void> openStore(String? url) async {
  if (url == null) return;
  await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
}

/// Blocks the app when this version is below the supported minimum (a
/// security fix, or an API the old app cannot use). Offline = never blocks.
class ForceUpdateGate extends ConsumerWidget {
  const ForceUpdateGate({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cfg = ref.watch(remoteConfigProvider).value;
    final blocked = cfg?.updateRequired ?? false;
    if (blocked) {
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => ref.read(analyticsProvider).track('update_prompt_shown', {'required': true}),
      );
    }
    return Stack(children: [
      ExcludeSemantics(excluding: blocked, child: child),
      if (blocked) Positioned.fill(child: _UpdateRequired(storeUrl: cfg!.storeUrl)),
    ]);
  }
}

class _UpdateRequired extends StatelessWidget {
  const _UpdateRequired({this.storeUrl});

  final String? storeUrl;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Material(
      child: DecoratedBox(
        decoration: const BoxDecoration(gradient: AppColors.headerGradient),
        child: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(AppSpace.screen),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 380),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const PsLogo(),
                  const SizedBox(height: AppSpace.xxxl),
                  const Icon(Icons.system_update_rounded, size: 56, color: AppColors.onForest),
                  const SizedBox(height: AppSpace.l),
                  Text(
                    l10n.updateRequiredTitle,
                    textAlign: TextAlign.center,
                    style: AppText.title.copyWith(color: AppColors.onForest),
                  ),
                  const SizedBox(height: AppSpace.s),
                  Text(
                    l10n.updateRequiredBody,
                    textAlign: TextAlign.center,
                    style: AppText.body.copyWith(color: AppColors.onForestMuted),
                  ),
                  const SizedBox(height: AppSpace.xxl),
                  if (storeUrl != null)
                    PsButton(
                      label: l10n.updateNow,
                      icon: Icons.download_rounded,
                      variant: PsButtonVariant.light,
                      onPressed: () => openStore(storeUrl),
                    ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Service notices on Home: a status banner (e.g. SMS delays) and a
/// gentle "new version available". Icon + words, never colour alone.
class AppNotices extends ConsumerStatefulWidget {
  const AppNotices({super.key});

  @override
  ConsumerState<AppNotices> createState() => _AppNoticesState();
}

class _AppNoticesState extends ConsumerState<AppNotices> {
  bool _hideUpdate = false;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final cfg = ref.watch(remoteConfigProvider).value;
    if (cfg == null) return const SizedBox.shrink();
    final banner = cfg.statusBanner;
    final text = banner?.forLanguage(l10n.localeName) ?? '';
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (text.isNotEmpty)
        _Notice(
          icon: banner!.warning ? Icons.warning_amber_rounded : Icons.info_outline_rounded,
          color: banner.warning ? AppColors.warning : AppColors.info,
          background: banner.warning ? AppColors.warningSoft : AppColors.infoSoft,
          title: banner.warning ? l10n.noticeWarning : l10n.noticeInfo,
          body: text,
        ),
      if (cfg.updateAvailable && !_hideUpdate)
        _Notice(
          icon: Icons.system_update_rounded,
          color: AppColors.forest700,
          background: AppColors.mintSoft,
          title: l10n.updateAvailableTitle,
          body: l10n.updateAvailableBody,
          action: cfg.storeUrl == null ? null : (l10n.updateNow, () => openStore(cfg.storeUrl)),
          onClose: () => setState(() => _hideUpdate = true),
        ),
    ]);
  }
}

class _Notice extends StatelessWidget {
  const _Notice({
    required this.icon,
    required this.color,
    required this.background,
    required this.title,
    required this.body,
    this.action,
    this.onClose,
  });

  final IconData icon;
  final Color color;
  final Color background;
  final String title;
  final String body;
  final (String, VoidCallback)? action;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(top: AppSpace.m),
      padding: const EdgeInsets.fromLTRB(14, 12, 4, 12),
      decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(AppRadii.small)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, color: color),
        const SizedBox(width: AppSpace.s),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: AppText.label),
            const SizedBox(height: 2),
            Text(body, style: AppText.footnote.copyWith(color: AppColors.ink)),
            if (action != null)
              TextButton(
                style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(0, AppSpace.minTouch)),
                onPressed: action!.$2,
                child: Text(action!.$1, style: AppText.label.copyWith(color: color)),
              ),
          ]),
        ),
        if (onClose != null)
          IconButton(
            tooltip: MaterialLocalizations.of(context).closeButtonTooltip,
            constraints: const BoxConstraints(minWidth: AppSpace.minTouch, minHeight: AppSpace.minTouch),
            onPressed: onClose,
            icon: const Icon(Icons.close_rounded, size: 20),
          ),
      ]),
    );
  }
}
