/**
 * The Node copy of the catalog and the resolver, held to the Python originals.
 *
 * Parity is checked against crm-api/app/feature_catalog.json when the monorepo is checked out
 * together (it is in CI and on a laptop); a Docker build of this directory alone skips that case.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  enabledFeatureKeys,
  resolveUserFeatures,
  resolveWorkspaceFeatures,
} from '../modules/organizations/feature-access.service.js';
import { FEATURE_CATALOG, FEATURE_KEYS } from './features.js';

const canonical = fileURLToPath(new URL('../../../crm-api/app/feature_catalog.json', import.meta.url));
const plan = (key: 'basic' | 'mid' | 'max') => FEATURE_CATALOG.defaultPlans.find((entry) => entry.key === key)!;

describe('catalog parity', () => {
  it.skipIf(!existsSync(canonical))('is identical to the Python catalog', () => {
    expect(JSON.parse(JSON.stringify(FEATURE_CATALOG))).toEqual(JSON.parse(readFileSync(canonical, 'utf8')));
  });
});

describe('workspace decision', () => {
  it('follows the plan', () => {
    const decision = resolveWorkspaceFeatures({ saasPlan: 'basic' }, plan('basic'));
    expect(decision.whatsapp).toEqual({ enabled: true, reason: 'plan' });
    expect(decision.instagram).toEqual({ enabled: false, reason: 'not_in_plan' });
  });

  it.each([undefined, 'beta', 'growth', 'enterprise'])('keeps everything for off-catalog plan %s', (saasPlan) => {
    expect(enabledFeatureKeys(resolveWorkspaceFeatures({ saasPlan }, null))).toEqual([...FEATURE_KEYS]);
  });

  it('locks win over the plan, unlocks add to it', () => {
    expect(resolveWorkspaceFeatures({ saasPlan: 'max', featureOverrides: { instagram: 'lock' } }, plan('max')).instagram)
      .toEqual({ enabled: false, reason: 'workspace_lock' });
    expect(resolveWorkspaceFeatures({ saasPlan: 'basic', featureOverrides: { instagram: 'unlock' } }, plan('basic')).instagram)
      .toEqual({ enabled: true, reason: 'workspace_unlock' });
  });

  it('switches off dependents of a locked parent, and never smuggles a parent in', () => {
    const locked = resolveWorkspaceFeatures({ saasPlan: 'max', featureOverrides: { billing: 'lock' } }, plan('max'));
    expect(locked.quotes.reason).toBe('dependency');
    expect(locked.recurring_invoices.reason).toBe('dependency');
    const child = resolveWorkspaceFeatures({ saasPlan: 'basic', featureOverrides: { quotes: 'unlock' } }, plan('basic'));
    expect(child.quotes.enabled).toBe(false);
  });

  it('ignores malformed overrides and cannot lock a core feature', () => {
    const decision = resolveWorkspaceFeatures({ saasPlan: 'basic', featureOverrides: { leads: 'lock', instagram: 'grant', nope: 'unlock' } }, plan('basic'));
    expect(decision.leads.enabled).toBe(true);
    expect(decision.instagram.enabled).toBe(false);
  });
});

describe('user decision', () => {
  it('turns off dependent features when a user is denied the parent', () => {
    const workspace = resolveWorkspaceFeatures({ saasPlan: 'max' }, plan('max'));
    const user = resolveUserFeatures(workspace, { featureOverrides: { billing: 'deny', quotes: 'permit' } });
    expect(user.billing).toEqual({ enabled: false, reason: 'user_deny' });
    expect(user.quotes).toEqual({ enabled: false, reason: 'dependency' });
    expect(user.recurring_invoices).toEqual({ enabled: false, reason: 'dependency' });
    expect(workspace.quotes.enabled).toBe(true);
  });

  it('deny hides a feature for one person; permit cannot beat a workspace lock', () => {
    const workspace = resolveWorkspaceFeatures({ saasPlan: 'max', featureOverrides: { instagram: 'lock' } }, plan('max'));
    const user = resolveUserFeatures(workspace, { featureOverrides: { instagram: 'permit', ai_knowledge: 'deny' } });
    expect(user.instagram).toEqual({ enabled: false, reason: 'workspace_lock' });
    expect(user.ai_knowledge).toEqual({ enabled: false, reason: 'user_deny' });
    expect(user.whatsapp.enabled).toBe(true);
  });
});
