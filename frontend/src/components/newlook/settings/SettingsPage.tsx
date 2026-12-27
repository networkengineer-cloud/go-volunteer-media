import React, { useCallback, useState } from 'react';
import { authApi } from '../../../api/client';
import SkeletonLoader from '../../SkeletonLoader';
import { useLoad } from '../useLoad';
import SettingsForm from './SettingsForm';
import '../controls.css';
import './Settings.css';

interface SettingsPageProps {
  // Whether the new look was turned on just now, on today's page.
  justSwitched?: boolean;
}

// My settings in the new look.
const SettingsPage: React.FC<SettingsPageProps> = ({ justSwitched }) => {
  const [version, setVersion] = useState(0);
  // Not useAuth's user, which can be as old as the last reload.
  const { data: user, failed } = useLoad(useCallback(async () => (await authApi.getCurrentUser()).data, []), version);

  return (
    <div className="nl-page nl-settings">
      {/* On phones the header above shows it. */}
      <h1 className="nl-settings__heading">My settings</h1>
      {user ? (
        <SettingsForm user={user} justSwitched={justSwitched} />
      ) : failed ? (
        <div className="nl-card nl-settings__message" role="alert">
          <p>Couldn't load your settings.</p>
          <button type="button" className="nl-button" onClick={() => setVersion(version + 1)}>Try again</button>
        </div>
      ) : (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={3} /></div>
      )}
    </div>
  );
};

export default SettingsPage;
