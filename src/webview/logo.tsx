import type { ReactElement } from "react";

const B_LETTER = "M253.74,298.66c-72.13,0-115.07,45.94-119.79,50.23-4.72,4.29-13.31,4.72-13.31-5.37v-168.67H9.01v412.98c73,0,84.36-73.42,101.97-73.42s32.63,75.78,135.89,75.78,144.69-60.33,144.69-151.78-65.69-139.76-137.82-139.76h0Z";
const STAR_SHARP = "M214.28,361.89C217.56,425.85,232.32,440.61,296.28,443.89C232.32,447.17,217.56,461.93,214.28,525.89C210.99,461.93,196.24,447.17,132.28,443.89C196.24,440.61,210.99,425.85,214.28,361.89Z";
const STAR_BOLD = "M214.28,357.89C222.88,416.37,241.8,435.29,300.28,443.89C241.8,452.49,222.88,471.41,214.28,529.89C205.68,471.41,186.76,452.49,128.28,443.89C186.76,435.29,205.68,416.37,214.28,357.89Z";

const SLICES = ["M16 6L18.6 10.5H13.4Z", "M10.97 14.7H21.03L23.22 18.5H8.78Z", "M6.35 22.7H25.65L27.85 26.5H4.15Z"];

/** Prism's logo: a glass triangle cut into three slices. The stroke rounds the corners; the slices take the text color. */
export function PrismLogo({ size, className }: { size: number; className?: string }): ReactElement {
  return (
    <svg className={className ? `logo ${className}` : "logo"} width={size} height={size} viewBox="0 0 32 32" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      {SLICES.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export function Logo({ size, bold = size < 32, className }: { size: number; bold?: boolean; className?: string }): ReactElement {
  return (
    <svg className={className ? `logo ${className}` : "logo"} width={size} height={size} viewBox="-20 162 440 440" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d={B_LETTER + (bold ? STAR_BOLD : STAR_SHARP)} />
    </svg>
  );
}
