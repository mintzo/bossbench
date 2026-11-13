import React from 'react';
import type { ProviderStatus } from '../../../contracts/src/index';
import { providerNames } from '../model';
import { Icon } from './primitives';

export function ProviderConnections({ providers, onRefresh, busy = false }: { providers: ProviderStatus[]; onRefresh?: () => void; busy?: boolean }) {
  return <section className="settings-section provider-connections"><div className="section-heading"><h3>Agent connections</h3>{onRefresh && <button className="text-button" disabled={busy} onClick={onRefresh}><Icon name="retry" size={13}/> Refresh connections</button>}</div>
    <p className="intro-copy">Bossbench uses agents installed on this Mac. Sign in through the agent’s own setup, then refresh its connection here.</p>
    {providers.filter(provider => provider.id !== 'fake').map(provider => <div className={`connection-card ${provider.ready ? 'connection-ready' : ''}`} key={provider.id}>
      <div><span className={`status-dot ${provider.ready ? 'green' : 'amber'}`}/><strong>{providerNames[provider.id]}</strong><span>{provider.ready ? 'Ready' : provider.installed ? 'Needs setup' : 'Not installed'}</span></div>
      <p>{provider.message || (provider.ready ? 'Connected and available for project work.' : provider.installed ? 'Finish the agent’s sign-in or configuration, then refresh.' : `Install ${providerNames[provider.id]}, complete its sign-in, then refresh.`)}</p>
      {provider.version && <small>Installed version {provider.version}</small>}
    </div>)}
  </section>;
}
