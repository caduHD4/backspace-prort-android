import React from 'react';
import { isAvatarFrame, type AvatarFrame, type User } from '@backspace/shared';
import { getAvatarGradient, getSpaceGradient } from '../../utils/gradients';
import { useStaticAvatar } from '../../utils/staticAvatar';
import { PresenceIndicator } from './PresenceIndicator';
import { AvatarFrameArt, ART_FRAME_ACCENTS, isArtFrame } from './avatarFrameArt';
import './avatarFrames.css';

interface AvatarProps {
  src?: string | null;
  name: string;
  size?: number;
  status?: 'online' | 'idle' | 'dnd' | 'offline' | null;
  className?: string;
  onClick?: (e: React.MouseEvent) => void;
  user?: User;
  userId?: string;
  ring?: { width: number; color: string };
  avatarColor?: string | null;
  /**
   * Which gradient family the initials fallback is painted from. A space's
   * icon is `space`, so it matches the space sidebar and every other space
   * icon (`getSpaceGradient`); people use `user`, the default.
   */
  palette?: 'user' | 'space';
  animate?: boolean;
  /**
   * Presence the avatar's surrounding frame is tinted with. Purely presentational
   * (read by themes through `data-frame-status`); it draws nothing by itself and
   * is independent of `status`, which controls the dot.
   */
  frameStatus?: 'online' | 'idle' | 'dnd' | 'offline' | null;
  /**
   * The animated decorative frame. Left out, it is the one `user` wears; pass
   * `null` to draw none even for a user who has one (the settings preview
   * does, to show an unsaved choice).
   */
  frame?: AvatarFrame | null;
  /**
   * When the frame moves. `hover` (lists of people) keeps it still until the
   * pointer is over the avatar or over the nearest ancestor marked
   * `data-avatar-row`, so a column of frames does not animate all at once.
   */
  frameMotion?: 'always' | 'hover';
}

/** Ring thickness for a frame around an avatar of `size` px. */
export function avatarFrameWidth(size: number): number {
  return Math.max(2, Math.min(5, Math.round(size * 0.075)));
}

/**
 * Below this outer size an elaborate frame's art is not drawn: it would be
 * smaller than a thumbnail. A plain ring in its accent colour is drawn
 * instead. Above it the whole scene is drawn, whatever the surface.
 */
const ART_FRAME_MIN_SIZE = 24;

/**
 * Below this outer size the avatar sits in a list row or a message gutter,
 * where the art (it spans twice the avatar) would land on the text beside it.
 * Such an avatar makes room for it instead; see `avatarFrameRoom`.
 */
const ART_FRAME_ROOM_BELOW = 48;

/** Below this outer size a classic ring drops its decorative second layer. */
const CLASSIC_FULL_MIN_SIZE = 48;

/**
 * The horizontal room, in px on each side, a small avatar wearing an elaborate
 * frame keeps clear so the art does not cover the name next to it. Zero for no
 * frame, a classic ring, a tiny avatar (ring only) and a large avatar (a
 * profile picture, which has its own space around it).
 */
export function avatarFrameRoom(frame: string | null | undefined, outerSize: number): number {
  if (!isAvatarFrame(frame) || !isArtFrame(frame)) return 0;
  if (outerSize < ART_FRAME_MIN_SIZE || outerSize >= ART_FRAME_ROOM_BELOW) return 0;
  return Math.round(outerSize / 2);
}

/**
 * The decorative frame itself. Classic frames are CSS rings
 * (`avatarFrames.css`); elaborate ones are SVG scenes twice the avatar's size
 * (`avatarFrameArt.tsx`). Either way it is absolutely positioned around the
 * avatar box, so it never changes the layout around it.
 */
export function AvatarFrameOverlay({ frame, size, motion = 'always' }: { frame: AvatarFrame; size: number; motion?: 'always' | 'hover' }) {
  if (isArtFrame(frame)) {
    if (size >= ART_FRAME_MIN_SIZE) return <AvatarFrameArt frame={frame} motion={motion} />;
    return (
      <span
        aria-hidden="true"
        className="af"
        data-accent=""
        data-small=""
        data-motion={motion}
        style={{ '--af-w': `${avatarFrameWidth(size)}px`, '--af-accent': ART_FRAME_ACCENTS[frame] } as React.CSSProperties}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="af"
      data-frame={frame}
      data-small={size < CLASSIC_FULL_MIN_SIZE ? '' : undefined}
      data-motion={motion}
      style={{ '--af-w': `${avatarFrameWidth(size)}px` } as React.CSSProperties}
    />
  );
}

/**
 * Builds a CSS radial-gradient mask that punches a circular hole in the avatar
 * where the status dot sits. The hole reveals the parent background, creating
 * a true cutout effect on any surface — no border-color matching needed.
 *
 * Prototype reference (.m-dot): 12px box with 3px border (border-box) = 6px
 * visible color, positioned at bottom:-2 right:-2 → center 4px from corner.
 */
function buildCutoutMask(avatarSize: number, ringWidth: number = 0): string {
  const outerSize = avatarSize + ringWidth * 2;
  const { dot, gap, inset } = getDotMetrics(avatarSize, ringWidth);
  const cx = outerSize - inset;
  const cy = outerSize - inset;
  const r = dot / 2 + gap;
  return `radial-gradient(circle at ${cx}px ${cy}px, transparent ${r}px, black ${r + 0.5}px)`;
}

/** Returns visible dot diameter, gap width, and center inset from outer edge. */
function getDotMetrics(avatarSize: number, ringWidth: number = 0) {
  let dot: number, gap: number, avatarInset: number;
  if (avatarSize <= 24) {
    dot = 7; gap = 2; avatarInset = 3;
  } else if (avatarSize <= 48) {
    dot = 9; gap = 2; avatarInset = 4;
  } else {
    dot = Math.round(avatarSize * 0.15);
    gap = Math.round(avatarSize * 0.05);
    avatarInset = Math.round(avatarSize * 0.10);
  }
  return { dot, gap, inset: avatarInset + ringWidth };
}

export function Avatar({ src, name, size = 40, status, className = '', onClick, user, userId, ring, avatarColor, palette = 'user', animate = false, frameStatus, frame, frameMotion = 'always' }: AvatarProps) {
  const imageUrl = src ? ((src.startsWith('http') || src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('/')) ? src : `/api/uploads/${src}`) : null;
  const displayedSrc = useStaticAvatar(imageUrl, animate || palette === 'space');
  const initials = name.charAt(0).toUpperCase();
  const fontPx = Math.round(size * 0.4);
  const gradient = palette === 'space'
    ? getSpaceGradient(userId, name, avatarColor)
    : getAvatarGradient(userId ?? user?.homeUserId ?? user?.id, name, avatarColor ?? user?.avatarColor);

  const frameId = frame !== undefined ? frame : user?.avatarFrame;
  const activeFrame = isAvatarFrame(frameId) ? frameId : null;

  const ringWidth = ring?.width ?? 0;
  const outerSize = size + ringWidth * 2;
  const room = avatarFrameRoom(activeFrame, outerSize);

  // Only compute mask when status dot is visible
  const cutoutMask = status ? buildCutoutMask(size, ringWidth) : undefined;
  const maskStyle: React.CSSProperties | undefined = cutoutMask
    ? { maskImage: cutoutMask, WebkitMaskImage: cutoutMask }
    : undefined;

  const { dot: dotDiameter, inset: dotInset } = getDotMetrics(size, ringWidth);

  return (
    <div data-icon-motion-target="" data-icon-motion={onClick ? 'press' : undefined}
      data-avatar
      data-frame-status={frameStatus ?? undefined}
      className={`relative inline-flex flex-shrink-0 ${onClick ? 'cursor-pointer' : ''} ${className}`}
      style={{ width: outerSize, height: outerSize, ...(room > 0 ? { marginLeft: room, marginRight: room } : undefined) }}
      onClick={onClick}
    >
      {/* Inner masked circle — ring background + avatar content */}
      <div
        className="w-full h-full rounded-full"
        style={{
          padding: ringWidth,
          backgroundColor: ring?.color,
          ...maskStyle,
        }}
      >
        {displayedSrc ? (
          <img
            key={displayedSrc}
            src={displayedSrc}
            alt={name}
            loading="lazy"
            className="w-full h-full rounded-full object-cover"
            onError={(e) => {
              (e.target as HTMLImageElement).style.display = 'none';
              const parent = (e.target as HTMLImageElement).parentElement;
              if (parent) {
                const fallback = parent.querySelector('.avatar-fallback') as HTMLElement;
                if (fallback) fallback.style.display = 'flex';
              }
            }}
          />
        ) : null}
        <div
          className={`avatar-fallback w-full h-full rounded-full flex items-center justify-center font-bold text-white ${displayedSrc ? 'hidden' : 'flex'}`}
          style={{ background: gradient.gradient, fontSize: fontPx, ...(displayedSrc ? { display: 'none' } : {}) }}
        >
          {initials}
        </div>
      </div>
      {activeFrame && <AvatarFrameOverlay frame={activeFrame} size={outerSize} motion={frameMotion} />}
      {/* Status dot — outside the masked div so it isn't clipped */}
      {status && (
        <span
          className="absolute flex items-center justify-center rounded-full bg-surface-channel"
          style={{
            width: dotDiameter,
            height: dotDiameter,
            bottom: dotInset - dotDiameter / 2,
            right: dotInset - dotDiameter / 2,
          }}
        >
          <PresenceIndicator status={status} size={dotDiameter} />
        </span>
      )}
    </div>
  );
}
