/**
 * The AI Knowledge routes refuse a workspace without the `ai_knowledge` feature, beside the
 * permission check rather than instead of it. Auth and the controllers are stubbed; the real
 * requireFeature runs against the organisation row placed on `req.auth`.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const state = vi.hoisted(() => ({ organization: {} as Record<string, unknown> }));

vi.mock('../../middleware/auth.middleware.js', () => ({
  authenticateRequest: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as { auth: unknown }).auth = { organization: state.organization, user: {} };
    next();
  },
  requirePasswordChanged: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAiKnowledgeManage: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

const listKnowledge = vi.fn((_req: express.Request, res: express.Response) => {
  res.json({ items: [] });
});

vi.mock('./ai-knowledge.controller.js', () => ({
  listKnowledge,
  createKnowledge: listKnowledge,
  optimizeKnowledge: listKnowledge,
  archiveKnowledge: listKnowledge,
  updateKnowledge: listKnowledge,
  deleteKnowledge: listKnowledge,
}));

const { default: aiKnowledgeRouter } = await import('./ai-knowledge.routes.js');

const app = () => {
  const instance = express();
  instance.use(express.json());
  instance.use('/api/v1/ai/knowledge', aiKnowledgeRouter);
  instance.use(
    (error: { statusCode?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error.statusCode ?? 500).json({ code: error.code });
    },
  );
  return instance;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AI Knowledge entitlement', () => {
  it('refuses with FEATURE_LOCKED when the workspace has AI Knowledge locked', async () => {
    state.organization = { saasPlan: 'legacy', featureOverrides: { ai_knowledge: 'lock' } };

    const response = await request(app()).get('/api/v1/ai/knowledge');

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('FEATURE_LOCKED');
    expect(listKnowledge).not.toHaveBeenCalled();
  });

  it('serves the request once unlocked', async () => {
    state.organization = { saasPlan: 'legacy', featureOverrides: {} };

    const response = await request(app()).get('/api/v1/ai/knowledge');

    expect(response.status).toBe(200);
    expect(listKnowledge).toHaveBeenCalledTimes(1);
  });
});
