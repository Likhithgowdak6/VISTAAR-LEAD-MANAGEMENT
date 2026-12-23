/** Whether someone has put away the setup steps on Home, remembered per workspace on this device. */
const key = (organizationId: string) => `aiware-setup-hidden:${organizationId}`;

export const setupStepsHidden = (organizationId: string): boolean => {
  try { return localStorage.getItem(key(organizationId)) === 'true'; } catch { return false; }
};

export const hideSetupSteps = (organizationId: string) => {
  try { localStorage.setItem(key(organizationId), 'true'); } catch { /* Storage is optional. */ }
};

export const showSetupSteps = (organizationId: string) => {
  try { localStorage.removeItem(key(organizationId)); } catch { /* Storage is optional. */ }
};
