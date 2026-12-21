type BrandLogoProps = {
  size?: number;
  animated?: boolean;
};

export default function BrandLogo({ size = 32, animated = false }: BrandLogoProps) {
  return (
    <span className={animated ? 'brand-logo brand-logo-enter' : 'brand-logo'} aria-hidden="true">
      <img src="/favicon.svg" alt="" width={size} height={size} />
    </span>
  );
}
