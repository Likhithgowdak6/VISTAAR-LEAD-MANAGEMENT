/**
 * Feature access on the client. The SERVER decides; this only hides what the server would refuse.
 *
 * Every feature-gated screen asks `useFeature(key)`. A stale answer can only ever hide too much
 * for a moment or show a control whose request then comes back FEATURE_LOCKED - at which point
 * the auth context re-reads access and the control disappears.
 */
import { useAuth } from '../auth/AuthContext';
import { FEATURE_CATALOG, type FeatureKey } from './featureCatalog';

export type { FeatureKey } from './featureCatalog';

export const FEATURE_LABELS: Record<string, string> = Object.fromEntries(
  FEATURE_CATALOG.features.map((feature) => [feature.key, feature.label]),
);

/** Tolerates a context without `hasFeature` (older test doubles): absent means allowed. */
export const featureAllowed = (auth: { hasFeature?: (key: string) => boolean } | null | undefined, key: FeatureKey) =>
  typeof auth?.hasFeature === 'function' ? auth.hasFeature(key) : true;

export const useFeature = (key: FeatureKey): boolean => featureAllowed(useAuth() as { hasFeature?: (key: string) => boolean }, key);

/** One reader for several keys, for screens that gate more than one control. */
export const useFeatures = (): ((key: FeatureKey) => boolean) => {
  const auth = useAuth() as { hasFeature?: (key: string) => boolean };
  return (key: FeatureKey) => featureAllowed(auth, key);
};
