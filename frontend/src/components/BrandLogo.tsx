import logo from '../assets/aiware-os.svg?no-inline';

type BrandLogoProps = {
  size?: number;
  animated?: boolean;
};

export default function BrandLogo({ size = 32, animated = false }: BrandLogoProps) {
  return (
    <span className={animated ? 'brand-logo brand-logo-enter' : 'brand-logo'} aria-hidden="true">
      <img src={logo} alt="" width={size} height={size} />
    </span>
  );
}
