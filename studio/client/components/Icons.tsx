type IconProps = {
  readonly className?: string;
};

const baseIconProps = {
  'aria-hidden': true,
  focusable: false,
} as const;

export const StudioMark = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 32 32"
    fill="none"
  >
    <rect
      x="2.5"
      y="5.5"
      width="27"
      height="21"
      rx="5.5"
      stroke="currentColor"
      strokeWidth="1.8"
    />
    <path
      d="M13.5 11.5L21 16L13.5 20.5V11.5Z"
      fill="currentColor"
    />
  </svg>
);

export const ArrowRightIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M4 10H16M16 10L11 5M16 10L11 15"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const ArrowLeftIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M16 10H4M4 10L9 5M4 10L9 15"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const CheckIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M4.5 10.5L8 14L15.5 6.5"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AlertIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M10 3.5L17 15.5H3L10 3.5Z"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    />
    <path
      d="M10 8V11.5M10 13.6V13.7"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
  </svg>
);

export const FilmIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <rect
      x="2.75"
      y="4.25"
      width="14.5"
      height="11.5"
      rx="2.25"
      stroke="currentColor"
      strokeWidth="1.6"
    />
    <path
      d="M7 4.5V15.5M13 4.5V15.5M3 8H7M3 12H7M13 8H17M13 12H17"
      stroke="currentColor"
      strokeWidth="1.3"
    />
  </svg>
);

export const LayersIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M10 3L17 6.8L10 10.6L3 6.8L10 3Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M3.5 10.2L10 13.7L16.5 10.2M3.5 13.5L10 17L16.5 13.5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const ShieldIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M10 2.8L16 5.2V9.4C16 13.1 13.6 15.7 10 17.2C6.4 15.7 4 13.1 4 9.4V5.2L10 2.8Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M7.2 10.1L9.2 12.1L12.8 8.3"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SparkIcon = ({className}: IconProps) => (
  <svg
    {...baseIconProps}
    className={className}
    viewBox="0 0 20 20"
    fill="none"
  >
    <path
      d="M10 2.5L11.8 7.7L17 9.5L11.8 11.3L10 16.5L8.2 11.3L3 9.5L8.2 7.7L10 2.5Z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);
