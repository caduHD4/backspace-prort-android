import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../stores/uiStore';
import { useKeybindStore, BINDABLE_ACTIONS } from '../../stores/keybindStore';
import { isElectronMac } from '../../platform/platform';
import { isMacPlatform } from '../../utils/appShortcuts';
import {
  NAVIGATION_SHORTCUTS,
  MESSAGE_SHORTCUTS,
  type KeyToken,
} from '../../utils/shortcutCatalog';

type ShortcutsT = TFunction<['settings', 'common']>;

/** The label a key token is drawn with on this platform. */
function keyLabel(t: ShortcutsT, token: KeyToken, mac: boolean): string {
  switch (token) {
    case 'mod': return mac ? t('settings:keybinds.key.cmd') : t('settings:keybinds.key.ctrl');
    case 'alt': return mac ? t('settings:keybinds.key.option') : t('settings:keybinds.key.alt');
    case 'shift': return t('settings:keybinds.key.shift');
    case 'esc': return 'Esc';
    case 'up': return '↑';
    case 'down': return '↓';
    default: return token;
  }
}

function Keys({ labels }: { labels: readonly string[] }) {
  return (
    <span className="flex items-center gap-1 flex-shrink-0">
      {labels.map((label, index) => (
        <kbd
          key={`${label}-${index}`}
          className="min-w-[1.5rem] px-1.5 py-0.5 rounded bg-wash/[0.08] text-ui-caption font-mono text-center text-txt-primary"
        >
          {label}
        </kbd>
      ))}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-4 px-3 py-2 rounded-lg bg-wash/[0.03]">
      <span className="text-sm text-txt-primary min-w-0">{label}</span>
      {children}
    </li>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">{title}</h3>
      <ul className="space-y-1.5">{children}</ul>
    </section>
  );
}

/**
 * The keyboard shortcut reference (Ctrl/Cmd+/, and "View all shortcuts" in the
 * Keybinds settings). The fixed shortcuts come from `utils/shortcutCatalog.ts`;
 * the voice keybinds are read from `keybindStore`, so the dialog shows what the
 * user bound, or that an action is not bound.
 */
export function ShortcutsHelpModal() {
  const { t } = useTranslation(['settings', 'common']);
  const isOpen = useUIStore((s) => s.activeModal === 'shortcuts');
  const closeModal = useUIStore((s) => s.closeModal);
  const keybinds = useKeybindStore((s) => s.keybinds);
  const mac = isMacPlatform() || isElectronMac();

  return (
    <Modal isOpen={isOpen} onClose={closeModal} title={t('settings:shortcuts.title')} maxWidth="max-w-lg" mobileStyle="sheet">
      <div className="space-y-5">
        <Section title={t('settings:shortcuts.section.navigation')}>
          {NAVIGATION_SHORTCUTS.map((shortcut) => (
            <Row key={shortcut.id} label={t(`settings:shortcuts.action.${shortcut.id}`)}>
              <Keys labels={shortcut.keys.map((token) => keyLabel(t, token, mac))} />
            </Row>
          ))}
        </Section>
        <p className="text-xs text-txt-tertiary px-1 -mt-3">{t('settings:shortcuts.navigationNote')}</p>

        <Section title={t('settings:shortcuts.section.voice')}>
          {BINDABLE_ACTIONS.map((action) => {
            const keybind = keybinds.find((kb) => kb.actionId === action.id);
            return (
              <Row key={action.id} label={t(`settings:keybinds.action.${action.id}`)}>
                {keybind
                  ? <Keys labels={keybind.displayLabel.split(' + ')} />
                  : <span className="text-xs text-txt-tertiary">{t('settings:keybinds.row.notBound')}</span>}
              </Row>
            );
          })}
        </Section>
        <p className="text-xs text-txt-tertiary px-1 -mt-3">{t('settings:shortcuts.voiceNote')}</p>

        <Section title={t('settings:shortcuts.section.messages')}>
          {MESSAGE_SHORTCUTS.map((shortcut) => (
            <Row key={shortcut.id} label={t(`settings:shortcuts.action.${shortcut.id}`)}>
              <Keys labels={shortcut.keys.map((token) => keyLabel(t, token, mac))} />
            </Row>
          ))}
        </Section>
      </div>
    </Modal>
  );
}
