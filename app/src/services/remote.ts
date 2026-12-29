import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { installRelay } from '../core/remote.ts';
import { createRecordStore } from '../core/recordStore.ts';

export type RemoteHost = { deviceId: string; name: string; online: boolean };
const store = createRecordStore(SecureStore, Crypto.randomUUID);
const key = 'tether.remote.v1';

async function createService() {
  // Load Noise only for users who choose the relay.
  const { Account } = require('../../../host-plugin/remote/account.js');
  const { RemoteClient } = require('../../../host-plugin/remote/client.js');
  const raw = await store.get(key);
  const account = new Account({
    role: 'client', rng: Crypto.getRandomBytes, uuid: Crypto.randomUUID,
    state: raw ? JSON.parse(raw) : null,
    save: (next: unknown) => store.set(key, JSON.stringify(next)),
  });
  const client = new RemoteClient(account);
  return { account, client };
}

let service: ReturnType<typeof createService> | undefined;
const getService = () => service ??= createService().catch(error => { service = undefined; throw error; });

installRelay(async (...args) => (await getService()).client.request(...args));

export async function remoteHosts(login?: { email: string; password: string; enroll?: boolean; active?: () => boolean }): Promise<RemoteHost[] | null> {
  const { account, client } = await getService();
  if (login) {
    await account.login({ email: login.email, password: login.password, name: 'Tether Android' },
      { enroll: login.enroll, active: login.active });
    client.close();
  }
  if (!account.state) return null;
  return account.directory();
}

export type Provider = { id: string; displayName: string };
export type LoginSession = { qrId: string; scanUrl: string; expiresAt: number };

export async function remoteProviders(): Promise<Provider[]> {
  return (await getService()).account.providers();
}

export async function startRemoteLogin(provider: Provider): Promise<LoginSession> {
  return (await getService()).account.startLogin(provider.id);
}

export async function pollRemoteLogin(session: LoginSession, active: () => boolean, enroll = false): Promise<boolean> {
  const { account, client } = await getService();
  if (!active() || !await account.pollLogin(session, 'Tether Android', active, enroll)) return false;
  client.close();
  return true;
}
