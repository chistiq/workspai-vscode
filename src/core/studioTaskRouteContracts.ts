import Ajv2020 from 'ajv/dist/2020.js';
import lifecycle from '../../contracts/project-lifecycle-context.v1.json';
import bootstrapReceipt from '../../contracts/workspace-intelligence/agent-bootstrap-receipt.v1.json';
import bootstrapView from '../../contracts/workspace-intelligence/agent-bootstrap-view.v1.json';
import taskContext from '../../contracts/workspace-intelligence/agent-task-context.v1.json';
import taskRoute from '../../contracts/workspace-intelligence/agent-task-route.v1.json';
import topology from '../../contracts/workspace-intelligence/workspace-dependency-graph.v1.json';
import graphView from '../../contracts/workspace-intelligence/workspace-graph-search-view.v1.json';
import graph from '../../contracts/workspace-intelligence/workspace-knowledge-graph.v1.json';
import capabilityCatalog from '../../contracts/workspace-intelligence/agent-capability-catalog.v1.json';
import capabilityPacket from '../../contracts/workspace-intelligence/agent-capability-packet.v1.json';

// Compile on first use so extension activation does not need to initialize schema validation.
let validator: Ajv2020 | undefined;

function getValidator(): Ajv2020 {
  validator ??= new Ajv2020({
    strict: false,
    validateFormats: false,
    schemas: [
      lifecycle,
      bootstrapReceipt,
      bootstrapView,
      taskContext,
      taskRoute,
      graphView,
      graph,
      topology,
      capabilityCatalog,
      capabilityPacket,
    ],
  });
  return validator;
}

export function matchesStudioTaskRouteContract(
  value: unknown,
  contract: 'route' | 'lifecycle'
): boolean {
  const schema = contract === 'route' ? taskRoute : lifecycle;
  return getValidator().validate(schema.$id, value) === true;
}

export function matchesStudioAgentCapabilityPacketContract(value: unknown): boolean {
  return getValidator().validate(capabilityPacket.$id, value) === true;
}
