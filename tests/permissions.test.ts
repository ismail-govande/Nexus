import { beforeAll, describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
const P = await import('../packages/permissions/index.js');
const { getDb } = await import('../packages/database/index.js');

const owner: import('../packages/permissions/index.js').Actor = { kind: 'user', id: 'u1', role: 'owner' };
const viewer: import('../packages/permissions/index.js').Actor = { kind: 'user', id: 'u2', role: 'viewer' };
const agent: import('../packages/permissions/index.js').Actor = { kind: 'agent', id: 'lead-hunter', onBehalfOf: { id: 'u1', role: 'owner' } };
const scheduler: import('../packages/permissions/index.js').Actor = { kind: 'scheduler', id: 'daily' };

beforeAll(() => {
  getDb();
});

describe('permissions', () => {
  it('lets agents and the scheduler read, write and research', () => {
    expect(() => P.assertCan(agent, 'leads.run')).not.toThrow();
    expect(() => P.assertCan(scheduler, 'leads.run')).not.toThrow();
  });
  it('blocks viewers from writing', () => {
    expect(() => P.assertCan(viewer, 'leads.update')).toThrow(P.PermissionError);
  });
  it('never lets an agent or the scheduler take external actions', () => {
    const externals = Object.entries(P.ACTIONS).filter(([, r]) => r === 'external').map(([a]) => a as import('../packages/permissions/index.js').Action);
    for (const a of externals) {
      expect(() => P.assertCan(agent, a), a).toThrow(P.PermissionError);
      expect(() => P.assertCan(scheduler, a), a).toThrow(P.PermissionError);
    }
  });
});

describe('approvals', () => {
  const payload = { to: 'x@example.com', body: 'Hello' };
  const external = Object.entries(P.ACTIONS).find(([, r]) => r === 'external')![0] as import('../packages/permissions/index.js').Action;

  it('only a human can decide', () => {
    const a = P.requestApproval(agent, external, 'x', 'send', payload);
    expect(() => P.decideApproval(agent, a.id, 'approved')).toThrow(/human/);
    expect(() => P.decideApproval(scheduler, a.id, 'approved')).toThrow(/human/);
    expect(P.decideApproval(owner, a.id, 'approved').status).toBe('approved');
  });
  it('cannot be consumed before approval', () => {
    const a = P.requestApproval(agent, external, 'x', 'send', payload);
    expect(() => P.consumeApproval(a.id, external, payload)).toThrow(/pending/);
  });
  it('is bound to the exact payload', () => {
    const a = P.requestApproval(agent, external, 'x', 'send', payload);
    P.decideApproval(owner, a.id, 'approved');
    expect(() => P.consumeApproval(a.id, external, { ...payload, body: 'Changed' })).toThrow(/Content changed/);
    expect(P.consumeApproval(a.id, external, { body: 'Hello', to: 'x@example.com' }).status).toBe('consumed');
  });
  it('is single use', () => {
    const a = P.requestApproval(agent, external, 'x', 'send', payload);
    P.decideApproval(owner, a.id, 'approved');
    P.consumeApproval(a.id, external, payload);
    expect(() => P.consumeApproval(a.id, external, payload)).toThrow();
  });
  it('rejected approvals cannot be used', () => {
    const a = P.requestApproval(agent, external, 'x', 'send', payload);
    P.decideApproval(owner, a.id, 'rejected');
    expect(() => P.consumeApproval(a.id, external, payload)).toThrow(/rejected/);
  });
  it('canonical JSON ignores key order', () => {
    expect(P.payloadHash({ a: 1, b: [1, 2] })).toBe(P.payloadHash({ b: [1, 2], a: 1 }));
  });
});
