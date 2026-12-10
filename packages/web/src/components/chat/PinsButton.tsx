import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFloatingPosition } from '../../hooks/useFloatingPosition';
import { useJumpStore } from '../../stores/jumpStore';
import { Tooltip } from '../ui/Tooltip';
import { PinIcon } from '../ui/PinIcon';
import { PinnedMessagesList } from './PinnedMessagesList';

interface PinsButtonProps {
  channelId: string;
  spaceId: string;
}

/**
 * Channel header button for the pinned messages of a space text channel.
 * Opens a `.glass` popover under the button; the list is read from the
 * channel's instance the first time it opens. Jumping to a pin closes the
 * popover and hands the message to the list (stores/jumpStore.ts), as search
 * results do. A phone has a pushed screen instead (`MobilePinsScreen`).
 */
export function PinsButton({ channelId, spaceId }: PinsButtonProps) {
  const { t } = useTranslation('chat');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const requestJump = useJumpStore((s) => s.requestJump);
  const { style } = useFloatingPosition(buttonRef, popoverRef, { placement: 'bottom', offset: 8, enabled: open });

  // Another channel's pins are another list.
  useEffect(() => {
    setOpen(false);
  }, [channelId]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const jump = useCallback((messageId: string) => {
    requestJump({ kind: 'channel', spaceId, channelId }, messageId);
    setOpen(false);
  }, [requestJump, spaceId, channelId]);

  return (
    <>
      <Tooltip content={t('pins.title')} position="top"><button data-icon-motion="press"
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={t('pins.title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`w-8 h-8 flex items-center justify-center transition-colors rounded-[6px] ${open ? 'text-txt-primary bg-interactive-active' : 'text-txt-tertiary hover:text-txt-primary hover:bg-interactive-hover'}`}
      >
        <PinIcon size={20} />
      </button></Tooltip>
      {open && createPortal(
        <div
          ref={popoverRef}
          style={style}
          role="dialog"
          aria-label={t('pins.title')}
          className="w-[420px] max-h-[500px] glass rounded-lg shadow-xl flex flex-col animate-fade-in"
        >
          <div className="px-3 py-2.5 border-b border-wash/[0.07] text-ui-label font-semibold text-txt-primary">
            {t('pins.title')}
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden min-h-0">
            <PinnedMessagesList channelId={channelId} onJump={jump} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
