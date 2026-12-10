interface PinIconProps {
  /** A pinned message shows the filled pin. */
  filled?: boolean;
  size?: number;
  className?: string;
}

/** The pin mark: outlined for the action and the channel button, filled for a message that is pinned. */
export function PinIcon({ filled = false, size = 20, className }: PinIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6z" />
      <path d="M12 15v6" />
    </svg>
  );
}
