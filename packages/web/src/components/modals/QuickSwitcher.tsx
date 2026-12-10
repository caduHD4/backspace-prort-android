import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { DmChannel } from '@backspace/shared';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../stores/uiStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { useChatStore } from '../../stores/chatStore';
import { useInstanceStore } from '../../stores/instanceStore';
import { useUnreadCountStore } from '../../stores/unreadCountStore';
import { useSelfIdentity } from '../../stores/authStore';
import { formatDmHeaderName } from '../../utils/dmFormatters';
import { isMine, userDisplayName } from '../../utils/identity';
import {
  buildSwitcherItems,
  emptyQueryItems,
  filterSwitcherItems,
  isItemAvailable,
  type SwitcherItem,
  type SwitcherKind,
} from '../../utils/quickSwitcherItems';

const ESC_LABEL = 'Esc';
const MAX_RESULTS = 50;
const MAX_SUGGESTIONS = 10;

/**
 * Ctrl/Cmd+K: jump to a channel, DM or space by typing part of its name. The
 * shortcut itself lives in `hooks/useAppShortcuts.ts`; this is the dialog,
 * mounted on the desktop layout only (the mobile shell has its own
 * navigation and no hardware shortcuts).
 */
export function QuickSwitcher() {
  const { t } = useTranslation('search');
  const isOpen = useUIStore((s) => s.activeModal === 'quickSwitcher');
  const closeModal = useUIStore((s) => s.closeModal);
  return (
    <Modal isOpen={isOpen} onClose={closeModal} title={t('switcher.title')} maxWidth="max-w-xl">
      <SwitcherBody onClose={closeModal} />
    </Modal>
  );
}

function KindGlyph({ kind }: { kind: SwitcherKind }) {
  if (kind === 'voice') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
      </svg>
    );
  }
  const glyph = kind === 'text' ? '#' : kind === 'dm' ? '@' : '*';
  return <span aria-hidden="true" className="text-base font-semibold leading-none">{glyph}</span>;
}

function SwitcherBody({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['search', 'spaces']);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const spaces = useSpaceStore((s) => s.spaces);
  const spaceChannelIndex = useSpaceStore((s) => s.spaceChannelIndex);
  const channelPermissions = useSpaceStore((s) => s.channelPermissions);
  const dmChannels = useSpaceStore((s) => s.dmChannels);
  const channelOriginMap = useSpaceStore((s) => s.channelOriginMap);
  const unreadChannels = useChatStore((s) => s.unreadChannels);
  const currentChannelId = useChatStore((s) => s.currentChannelId);
  const unreadCounts = useUnreadCountStore((s) => s.counts);
  const instances = useInstanceStore((s) => s.instances);
  const lastChannelPerSpace = useUIStore((s) => s.lastChannelPerSpace);
  const self = useSelfIdentity();

  const items = useMemo(() => buildSwitcherItems({
    spaces,
    spaceChannelIndex,
    channelPermissions,
    dmChannels,
    channelOriginMap,
    unreadChannels,
    unreadCounts,
    dmTitle: (dm: DmChannel) => formatDmHeaderName(dm, { self, origin: channelOriginMap.get(dm.id) ?? '' }),
    dmParticipants: (dm: DmChannel) => dm.members
      .filter((member) => !isMine(member, channelOriginMap.get(dm.id) ?? '', self))
      .map(userDisplayName),
    originLabel: (origin: string) => {
      if (!origin) return null;
      const instance = instances.find((inst) => inst.origin === origin);
      if (instance) return instance.label;
      try { return new URL(origin).host; } catch { return origin; }
    },
  }), [spaces, spaceChannelIndex, channelPermissions, dmChannels, channelOriginMap, unreadChannels, unreadCounts, instances, self]);

  const suggesting = query.trim().length === 0;
  const results = useMemo<SwitcherItem[]>(() => (
    suggesting
      ? emptyQueryItems({ items, lastChannelPerSpace, currentId: currentChannelId, limit: MAX_SUGGESTIONS })
      : filterSwitcherItems(items, query).slice(0, MAX_RESULTS)
  ), [suggesting, items, lastChannelPerSpace, currentChannelId, query]);

  const active = results.length === 0 ? -1 : Math.min(selected, results.length - 1);

  useEffect(() => {
    const row = active >= 0 ? listRef.current?.children.item(active) : null;
    if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const open = (item: SwitcherItem): void => {
    if (!isItemAvailable(item, instances)) {
      const instance = instances.find((inst) => inst.origin === item.origin);
      useUIStore.getState().addToast(
        t('spaces:sidebar.space.reconnecting', { instance: instance?.label || t('spaces:sidebar.space.remoteInstance') }),
        'warning',
        4000,
      );
      return;
    }
    if (item.kind === 'space') {
      // The same steps as a click on the space in the space sidebar.
      useSpaceStore.getState().setCurrentSpace(item.id);
      useUIStore.getState().setShowDms(false);
    }
    onClose();
    navigate(item.route);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSelected((active + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = active >= 0 ? results[active] : undefined;
      if (item) open(item);
    }
  };

  const optionId = (index: number) => `quick-switcher-option-${index}`;

  return (
    <div className="flex flex-col gap-3">
      <input
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls="quick-switcher-list"
        aria-activedescendant={active >= 0 ? optionId(active) : undefined}
        aria-label={t('search:switcher.inputLabel')}
        autoFocus
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
        onKeyDown={onKeyDown}
        placeholder={t('search:switcher.placeholder')}
        className="input-search w-full"
      />

      {suggesting && results.length > 0 && (
        <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider -mb-1">
          {t('search:switcher.suggested')}
        </div>
      )}

      <ul
        id="quick-switcher-list"
        ref={listRef}
        role="listbox"
        aria-label={t('search:switcher.listLabel')}
        className="max-h-[calc(50*var(--app-vh))] overflow-y-auto scrollbar-thin space-y-0.5 -mx-1 px-1"
      >
        {results.map((item, index) => (
          <li
            key={item.key}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            onMouseMove={() => { if (index !== active) setSelected(index); }}
            onClick={() => open(item)}
            className={`flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer transition-colors ${
              index === active ? 'bg-wash/[0.08]' : 'hover:bg-wash/[0.04]'
            }`}
          >
            <span
              className="w-7 h-7 flex items-center justify-center rounded-md bg-wash/[0.06] text-txt-secondary flex-shrink-0"
              title={t(`search:switcher.kind.${item.kind}`)}
            >
              <KindGlyph kind={item.kind} />
              <span className="sr-only">{t(`search:switcher.kind.${item.kind}`)}</span>
            </span>
            <span className={`text-sm truncate ${item.unread ? 'font-semibold text-txt-primary' : 'text-txt-primary'}`}>
              {item.title}
            </span>
            {item.subtitle && (
              <span className="text-xs text-txt-tertiary truncate min-w-0">{item.subtitle}</span>
            )}
            <span className="flex-1" />
            {item.unread && (
              <>
                {item.unreadCount > 0 ? (
                  <span aria-hidden="true" className="min-w-[18px] h-[18px] px-1 rounded-full bg-notification text-surface-base text-ui-micro leading-[18px] font-bold text-center">
                    {item.unreadCount > 99 ? '99+' : item.unreadCount}
                  </span>
                ) : (
                  <span aria-hidden="true" className="w-2 h-2 rounded-full bg-notification flex-shrink-0" />
                )}
                <span className="sr-only">{t('search:switcher.unread')}</span>
              </>
            )}
          </li>
        ))}
        {results.length === 0 && !suggesting && (
          <li role="presentation" className="px-3 py-6 text-center text-sm text-txt-tertiary">
            {t('search:switcher.empty')}
          </li>
        )}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-2 text-ui-caption text-txt-tertiary">
        <span>{t('search:switcher.prefixTip')}</span>
        <span className="flex items-center gap-3">
          <span><kbd className="font-mono">↑↓</kbd> {t('search:switcher.hint.navigate')}</span>
          <span><kbd className="font-mono">↵</kbd> {t('search:switcher.hint.open')}</span>
          <span><kbd className="font-mono">{ESC_LABEL}</kbd> {t('search:switcher.hint.close')}</span>
        </span>
      </div>
    </div>
  );
}
