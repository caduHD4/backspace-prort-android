// Dev-only workbench for the animated avatar frames. Nothing in the app imports
// this file; `dev-avatar-frames.html` is its only entry. It shows every frame
// at the sizes the app draws avatars at, so they can be judged and screenshotted
// without booting an instance. Elaborate frames draw art up to half the
// avatar's size beyond each edge, so their cells get room for it.
import { createRoot } from 'react-dom/client';
import { AVATAR_FRAMES, type AvatarFrame } from '@backspace/shared';
import { Avatar } from '../components/ui/Avatar';
import { isArtFrame } from '../components/ui/avatarFrameArt';
import '../styles/globals.css';
import { initializeReducedMotion } from '../platform/reducedMotion';

const SIZES = [20, 32, 40, 56, 80, 120];

function cellPadding(frame: AvatarFrame, size: number): number {
  return isArtFrame(frame) ? Math.max(8, Math.ceil(size / 2) + 6) : 8;
}

function Workbench() {
  return (
    <div style={{ height: 'calc(100 * var(--app-vh))', overflowY: 'auto', boxSizing: 'border-box', background: 'rgb(var(--bg-chat))', padding: 40, display: 'flex', flexDirection: 'column', gap: 28 }}>
      <h1 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text-primary))' }}>Avatar frames — design workbench</h1>
      {AVATAR_FRAMES.map((frame) => (
        <div key={frame} data-row={frame} style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <span style={{ width: 80, fontSize: 12, color: 'rgb(var(--text-tertiary))' }}>{frame}</span>
          {SIZES.map((size) => (
            <div key={size} style={{ padding: cellPadding(frame, size), lineHeight: 0 }}>
              <Avatar src={null} name="Ana" size={size} userId="1" frame={frame} status={size >= 32 && size <= 56 ? 'online' : null} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// The app sets this in main.tsx; the CSS reads it instead of the media query.
initializeReducedMotion();
createRoot(document.getElementById('root')!).render(<Workbench />);
