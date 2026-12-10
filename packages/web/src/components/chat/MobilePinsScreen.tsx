import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { MobileScreenHeader } from '../layout/MobileScreenHeader';
import { useJumpStore } from '../../stores/jumpStore';
import { useUIStore } from '../../stores/uiStore';
import { PinnedMessagesList } from './PinnedMessagesList';

interface MobilePinsScreenProps {
  params?: Record<string, string>;
}

/**
 * The pinned messages of a space channel as a pushed screen (the phone's
 * counterpart of the header popover). Jumping to a pin pops the screen first,
 * so the chat underneath is the open conversation and its list takes the
 * request, instead of a second copy of the chat being pushed on top.
 */
export function MobilePinsScreen({ params }: MobilePinsScreenProps) {
  const { t } = useTranslation('chat');
  const channelId = params?.channelId;
  const spaceId = params?.spaceId;
  const popMobileScreen = useUIStore((s) => s.popMobileScreen);
  const requestJump = useJumpStore((s) => s.requestJump);

  const jump = useCallback((messageId: string) => {
    if (!channelId || !spaceId) return;
    popMobileScreen();
    requestJump({ kind: 'channel', spaceId, channelId }, messageId);
  }, [channelId, spaceId, popMobileScreen, requestJump]);

  return (
    <div className="flex flex-col h-full bg-surface-base">
      <MobileScreenHeader title={t('pins.title')} />
      <div className="flex-1 min-h-0 overflow-y-auto">
        {channelId && <PinnedMessagesList channelId={channelId} onJump={jump} />}
      </div>
    </div>
  );
}
