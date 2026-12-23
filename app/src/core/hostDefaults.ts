import { endpointsFromHostRoutes } from './client.ts';
import type { HostEndpoint, HostRoutes } from './types.ts';

/**
 * Non-secret bootstrap channel directory populated from the host's managed configuration.
 * Ensures a phone that is currently offline (e.g. switched to 5G after an old quick tunnel
 * rotated) can still reach the host immediately and then pull live channel updates from
 * `/api/companion/v1/instance` with zero manual configuration on the phone.
 */
const BOOTSTRAP_HOST_ROUTES: Record<string, HostRoutes> = {
  'dsh-9292': {
    lan: 'https://192.168.110.75:39841',
    easytier: 'https://10.91.91.91:39841',
    relay: 'https://bridge-9292.frog755.cc.cd',
    tunnel: 'https://underlying-tanks-markets-dean.trycloudflare.com',
  },
  'dsh-19292': {
    lan: 'https://192.168.110.75:39842',
    easytier: 'https://10.91.91.91:39842',
    relay: 'https://bridge-19292.frog755.cc.cd',
    tunnel: 'https://advantage-assembled-lesser-affairs.trycloudflare.com',
  },
};

export function getBootstrapEndpoints(instanceId: string): HostEndpoint[] {
  const routes = BOOTSTRAP_HOST_ROUTES[instanceId];
  return routes ? endpointsFromHostRoutes(routes) : [];
}
