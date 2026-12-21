import BrandLogo from './BrandLogo';

type Props = {
  label?: string;
  fullScreen?: boolean;
};

export default function BrandLoader({ label = 'Loading…', fullScreen = false }: Props) {
  return (
    <div className={fullScreen ? 'crm grid min-h-dvh place-items-center bg-canvas' : ''}>
      <div role="status" className="brand-loader">
        <div className="brand-loader-emblem" aria-hidden="true">
          <span className="brand-loader-orbit" />
          <BrandLogo size={52} />
        </div>
        <span className="brand-loader-wordmark">Aiware Os</span>
        <span className="brand-loader-label">{label}</span>
      </div>
    </div>
  );
}
