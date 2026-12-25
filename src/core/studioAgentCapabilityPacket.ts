import { createHash } from 'node:crypto';
import { matchesStudioAgentCapabilityPacketContract } from './studioTaskRouteContracts.js';

export const STUDIO_AGENT_CAPABILITY_PACKET_SCHEMA_VERSION =
  'workspai.agent-capability-packet.v1' as const;
export const STUDIO_AGENT_CAPABILITY_PACKET_CONTRACT_PATH =
  'contracts/workspace-intelligence/agent-capability-packet.v1.json' as const;
export const STUDIO_AGENT_CAPABILITY_PACKET_MINIMUM_CLI_VERSION = '0.86.0' as const;

export type StudioAgentCapabilityPacket = Record<string, unknown> & {
  schemaVersion: typeof STUDIO_AGENT_CAPABILITY_PACKET_SCHEMA_VERSION;
  status: string;
  route: Record<string, unknown>;
  capabilities: Array<Record<string, unknown>>;
  budget: Record<string, unknown>;
  integrity: Record<string, unknown>;
};

export type StudioAgentCapabilityPacketBudgetInspection = {
  status: 'exact' | 'self-reference-underreported';
  reportedBytes: number;
  serializedBytes: number;
};

/**
 * Measure the actual packet before trusting its declared budget. CLI 0.86.2
 * reports the exact final serialized wire size. Preserve the narrow
 * self-referential undercount exception only for explicitly identified older
 * supported CLI versions; new producer versions must satisfy exact accounting.
 */
export function inspectStudioAgentCapabilityPacketBudget(
  value: unknown,
  expectedMaxBytes: number,
  allowLegacySelfReferenceUndercount = false
): StudioAgentCapabilityPacketBudgetInspection | undefined {
  if (
    !Number.isSafeInteger(expectedMaxBytes) ||
    expectedMaxBytes < 1024 ||
    expectedMaxBytes > 24_576 ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return undefined;
  }
  const packet = value as Record<string, unknown>;
  const budget = packet.budget;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)) {
    return undefined;
  }
  const fields = budget as Record<string, unknown>;
  const reportedBytes = fields.usedBytes;
  if (
    fields.maxBytes !== expectedMaxBytes ||
    fields.accounting !== 'utf8-json-with-newline' ||
    !Number.isSafeInteger(reportedBytes) ||
    Number(reportedBytes) < 1 ||
    Number(reportedBytes) > expectedMaxBytes
  ) {
    return undefined;
  }
  const serializedBytes = Buffer.byteLength(`${JSON.stringify(packet)}\n`, 'utf8');
  if (serializedBytes > expectedMaxBytes) {
    return undefined;
  }
  if (reportedBytes === serializedBytes) {
    return { status: 'exact', reportedBytes, serializedBytes };
  }
  if (!allowLegacySelfReferenceUndercount) {
    return undefined;
  }

  const initialPacket = {
    ...packet,
    budget: { ...fields, usedBytes: 0 },
  };
  const initiallyMeasuredBytes = Buffer.byteLength(`${JSON.stringify(initialPacket)}\n`, 'utf8');
  const decimalWidthGrowth = String(reportedBytes).length - 1;
  if (
    reportedBytes === initiallyMeasuredBytes &&
    serializedBytes === initiallyMeasuredBytes + decimalWidthGrowth
  ) {
    return { status: 'self-reference-underreported', reportedBytes, serializedBytes };
  }
  return undefined;
}

function canonicalJson(value: unknown): string {
  const ancestors = new Set<object>();
  const assertWellFormedUnicode = (text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      const codeUnit = text.charCodeAt(index);
      if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
        const next = text.charCodeAt(index + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) {
          throw new Error('Capability packet contains invalid Unicode.');
        }
        index += 1;
      } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
        throw new Error('Capability packet contains invalid Unicode.');
      }
    }
  };
  const encode = (item: unknown, inArray = false): string | undefined => {
    if (item === null) {
      return 'null';
    }
    if (typeof item === 'string') {
      assertWellFormedUnicode(item);
      return JSON.stringify(item);
    }
    if (typeof item === 'boolean' || typeof item === 'number') {
      if (typeof item === 'number' && !Number.isFinite(item)) {
        return 'null';
      }
      return JSON.stringify(item);
    }
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
      if (inArray) {
        return 'null';
      }
      return undefined;
    }
    if (typeof item !== 'object') {
      throw new Error('Capability packet is not JSON serializable.');
    }
    if (ancestors.has(item)) {
      throw new Error('Capability packet contains a cycle.');
    }
    ancestors.add(item);
    try {
      if (Array.isArray(item)) {
        return `[${item.map((entry) => encode(entry, true) ?? 'null').join(',')}]`;
      }
      const fields: string[] = [];
      for (const key of Object.keys(item).sort()) {
        assertWellFormedUnicode(key);
        const encoded = encode((item as Record<string, unknown>)[key]);
        if (encoded !== undefined) {
          fields.push(`${JSON.stringify(key)}:${encoded}`);
        }
      }
      return `{${fields.join(',')}}`;
    } finally {
      ancestors.delete(item);
    }
  };
  return encode(value) ?? 'null';
}

/** Validate the mirrored v1 contract, serialized budget and RFC 8785 payload digest. */
export function validateStudioAgentCapabilityPacket(
  value: unknown,
  expectedMaxBytes: number,
  allowLegacySelfReferenceUndercount = false
): value is StudioAgentCapabilityPacket {
  if (
    !Number.isSafeInteger(expectedMaxBytes) ||
    expectedMaxBytes < 1024 ||
    expectedMaxBytes > 24_576 ||
    !matchesStudioAgentCapabilityPacketContract(value)
  ) {
    return false;
  }
  const packet = value as StudioAgentCapabilityPacket;
  if (
    packet.schemaVersion !== STUDIO_AGENT_CAPABILITY_PACKET_SCHEMA_VERSION ||
    !inspectStudioAgentCapabilityPacketBudget(
      packet,
      expectedMaxBytes,
      allowLegacySelfReferenceUndercount
    ) ||
    packet.integrity.algorithm !== 'sha256' ||
    packet.integrity.canonicalization !== 'RFC8785' ||
    typeof packet.integrity.payloadHash !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(packet.integrity.payloadHash)
  ) {
    return false;
  }
  const unsigned = Object.fromEntries(
    Object.entries(packet).filter(([key]) => key !== 'integrity')
  );
  const expectedHash = createHash('sha256').update(canonicalJson(unsigned), 'utf8').digest('hex');
  return expectedHash === packet.integrity.payloadHash;
}

/** These are adapters, not additional authority; every name is checked against the live tool set. */
export const STUDIO_AGENT_CAPABILITY_TOOL_CANDIDATES: Readonly<Record<string, readonly string[]>> =
  {
    'source.inspect': ['inspect-source'],
    'source.search': ['search-workspace', 'search-code-context'],
    'graph.access': ['query-workspace-graph'],
    'lifecycle.select': ['plan-project-lifecycle'],
    'lifecycle.test': ['run-workspace-command', 'editor-task'],
    'lifecycle.review': ['inspect-source', 'inspect-workspace-changes'],
  };

export function projectStudioCapabilityToolCandidates(packet: StudioAgentCapabilityPacket) {
  return packet.capabilities.flatMap((capability) => {
    const binding = capability.binding as Record<string, unknown>;
    if (binding.protocol !== 'agent-task-route' || typeof binding.actionId !== 'string') {
      return [];
    }
    const candidates = STUDIO_AGENT_CAPABILITY_TOOL_CANDIDATES[binding.actionId];
    return candidates?.length ? [{ capabilityId: capability.id, candidates: [...candidates] }] : [];
  });
}
