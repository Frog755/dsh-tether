import { endpointsFromHostRoutes } from './client.ts';
import type { HostEndpoint, HostRoutes } from './types.ts';

// Generic builds learn routes from the pairing invitation and authenticated instance metadata.
const BOOTSTRAP_HOST_ROUTES: Record<string, HostRoutes> = {};

export function getBootstrapEndpoints(instanceId: string): HostEndpoint[] {
  const routes = BOOTSTRAP_HOST_ROUTES[instanceId];
  return routes ? endpointsFromHostRoutes(routes) : [];
}
