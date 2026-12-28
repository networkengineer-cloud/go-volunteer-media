import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { settingsApi } from '../../../../api/client';
import { useSiteSettings } from '../../../../hooks/useSiteSettings';
import DeveloperTab from '../../../admin/DeveloperTab';
import SkeletonLoader from '../../../SkeletonLoader';
import { orNull } from '../../orNull';
import { useLoad } from '../../useLoad';
import SiteAnnouncements from './SiteAnnouncements';
import SiteForm from './SiteForm';
import '../../controls.css';
import '../Admin.css';
import './Site.css';

const loadSettings = async () => (await settingsApi.getAll()).data;
const loadIsDevelopment = async () =>
  (await orNull(api.get<{ is_development: boolean }>('/environment')))?.is_development ?? false;

// The name, time zone and picture of the site, and announcements to everyone.
const SitePage: React.FC = () => {
  const { refetch } = useSiteSettings();
  const [searchParams] = useSearchParams();
  const [version, setVersion] = useState(0);
  const { data: settings, failed } = useLoad(loadSettings, version);
  const { data: isDevelopment } = useLoad(loadIsDevelopment, 0);

  const tabs = [['settings', 'Settings'], ['announcements', 'Announcements'], ...(isDevelopment ? [['developer', 'Developer']] : [])];
  const tab = tabs.find(([name]) => name === searchParams.get('tab'))?.[0] ?? 'settings';

  return (
    <div className="nl-page nl-admin-form nl-site">
      <h1 className="nl-admin-form__heading">Site settings</h1>
      <nav className="nl-tabs nl-site__tabs" aria-label="Site settings">
        {tabs.map(([name, label]) => (
          <Link
            key={name}
            to={name === 'settings' ? '?' : `?tab=${name}`}
            replace // so that Back leaves the page
            className="nl-tabs__tab"
            aria-current={name === tab ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {/* Both stay, as leaving a tab would lose what was typed. */}
      <div className="nl-site__tab" hidden={tab !== 'settings'}>
        {settings ? <SiteForm settings={settings} onSaved={refetch} /> : failed ? (
          <div className="nl-card nl-site__message" role="alert">
            <p>Couldn't load the settings. Check your connection.</p>
            <button type="button" className="nl-button" onClick={() => setVersion((v) => v + 1)}>Try again</button>
          </div>
        ) : <div aria-busy="true"><SkeletonLoader variant="comment" count={3} /></div>}
      </div>
      <div className="nl-site__tab" hidden={tab !== 'announcements'}><SiteAnnouncements /></div>
      {tab === 'developer' && <DeveloperTab />}
    </div>
  );
};

export default SitePage;
