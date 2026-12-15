import React from 'react';

interface GesLogoProps {
  variant?: 'default' | 'inverse';
  showTagline?: boolean;
  size?: 'sm' | 'md';
}

export const GesLogo: React.FC<GesLogoProps> = ({
  variant = 'default',
  showTagline = false,
  size = 'md',
}) => {
  const isInverse = variant === 'inverse';
  const dim =
    size === 'sm' ? 'h-7 w-7 sm:h-8 sm:w-8' : 'h-10 w-10';

  return (
    <div
      className={`inline-flex items-center shrink-0 ${
        size === 'sm' ? 'gap-1.5 sm:gap-2.5' : 'gap-2.5'
      }`}
    >
      <svg
        viewBox="0 0 48 48"
        className={`${dim} shrink-0`}
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M24 6L4 15.5L24 25L44 15.5L24 6Z"
          className={
            isInverse
              ? 'fill-[#D4A373] dark:fill-[#D4A373]'
              : 'fill-[#5C3A21] dark:fill-[#D4A373]'
          }
        />
        <path
          d="M11 21V31.5C11 35.6 16.8 39 24 39C31.2 39 37 35.6 37 31.5V21L24 27.2L11 21Z"
          className={
            isInverse
              ? 'fill-white dark:fill-white'
              : 'fill-[#2B1810] dark:fill-[#F5ECE3]'
          }
        />
        <path
          d="M41 18V29"
          className={
            isInverse
              ? 'stroke-[#D4A373] dark:stroke-[#D4A373]'
              : 'stroke-[#5C3A21] dark:stroke-[#D4A373]'
          }
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <circle
          cx="41"
          cy="31"
          r="2.5"
          className={
            isInverse
              ? 'fill-[#D4A373] dark:fill-[#D4A373]'
              : 'fill-[#5C3A21] dark:fill-[#D4A373]'
          }
        />
      </svg>

      <div className="leading-none min-w-0">
        <span
          className={`block font-extrabold tracking-tight whitespace-nowrap ${
            size === 'sm'
              ? 'text-sm sm:text-lg'
              : 'text-lg sm:text-xl'
          } ${isInverse ? 'text-white' : 'text-[#2B1810] dark:text-white'}`}
        >
          Public Admin
        </span>
        {showTagline && (
          <span
            className={`mt-0.5 block text-[10px] font-semibold tracking-wide whitespace-nowrap ${
              isInverse
                ? 'text-[#EADBC8] dark:text-[#C9B29F]'
                : 'text-[#6F4E37] dark:text-[#C9B29F]'
            }`}
          >
            Audio · Video · Lecture Notes
          </span>
        )}
      </div>
    </div>
  );
};
