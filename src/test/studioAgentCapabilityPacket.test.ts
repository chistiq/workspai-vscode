import { describe, expect, it } from 'vitest';
import { inspectStudioAgentCapabilityPacketBudget } from '../core/studioAgentCapabilityPacket.js';

function packet(payload: string, maxBytes = 8192) {
  return {
    payload,
    budget: {
      maxBytes,
      usedBytes: 0,
      accounting: 'utf8-json-with-newline',
    },
  };
}

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(`${JSON.stringify(value)}\n`, 'utf8');
}

describe('Studio Agent capability packet byte budget', () => {
  it('accepts an exact fixed-point byte count', () => {
    const value = packet('project 🧭 scope');
    while (value.budget.usedBytes !== serializedBytes(value)) {
      value.budget.usedBytes = serializedBytes(value);
    }

    expect(inspectStudioAgentCapabilityPacketBudget(value, 8192)).toEqual({
      status: 'exact',
      reportedBytes: value.budget.usedBytes,
      serializedBytes: value.budget.usedBytes,
    });
  });

  it('recognizes only the CLI one-pass self-reference undercount', () => {
    const value = packet('x'.repeat(1500));
    const reportedBytes = serializedBytes(value);
    value.budget.usedBytes = reportedBytes;
    const actualBytes = serializedBytes(value);

    expect(actualBytes).toBeGreaterThan(reportedBytes);
    expect(inspectStudioAgentCapabilityPacketBudget(value, 8192, true)).toEqual({
      status: 'self-reference-underreported',
      reportedBytes,
      serializedBytes: actualBytes,
    });
  });

  it('rejects a legacy self-reference undercount when the pinned producer must be exact', () => {
    const value = packet('x'.repeat(1500));
    value.budget.usedBytes = serializedBytes(value);

    expect(serializedBytes(value)).toBeGreaterThan(value.budget.usedBytes);
    expect(inspectStudioAgentCapabilityPacketBudget(value, 8192)).toBeUndefined();
  });

  it('rejects a mismatch that does not match the CLI one-pass calculation', () => {
    const value = packet('x'.repeat(1500));
    value.budget.usedBytes = serializedBytes(value) + 1;

    expect(inspectStudioAgentCapabilityPacketBudget(value, 8192, true)).toBeUndefined();
  });

  it('rejects the packet when the actual serialized bytes exceed the limit', () => {
    const maxBytes = 1024;
    const emptyPacket = packet('', maxBytes);
    const payloadBytes = maxBytes - serializedBytes(emptyPacket);
    const value = packet('x'.repeat(payloadBytes), maxBytes);
    value.budget.usedBytes = serializedBytes(value);

    expect(value.budget.usedBytes).toBe(maxBytes);
    expect(serializedBytes(value)).toBeGreaterThan(maxBytes);
    expect(inspectStudioAgentCapabilityPacketBudget(value, maxBytes)).toBeUndefined();
  });
});
