import React, { useCallback, useState } from 'react';
import { authApi } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import SkeletonLoader from '../../SkeletonLoader';
import { useLoad } from '../useLoad';
import { draftOf } from './draft';
import SettingsForm from './SettingsForm';
import '../controls.css';
import './Settings.css';

interface SettingsPageProps {
  // Whether the new look was turned on just now, on today's page.
  justSwitched?: boolean;
  // Called when the switch between the looks was used and the choice is saved.
  onSwitch?: () => void;
}

// My settings in the new look.
const SettingsPage: React.FC<SettingsPageProps> = ({ justSwitched, onSwitch }) => {
  const [version, setVersion] = useState(0);
  const { updateUser } = useAuth();
  // useAuth's user can be as old as the last reload, so it gets what is loaded here.
  const load = useCallback(async () => {
    const { data } = await authApi.getCurrentUser();
    updateUser(data.public_id, draftOf(data));
    return data;
  }, [updateUser]);
  const { data: user, failed } = useLoad(load, version);

  return (
    <div className="nl-page nl-settings">
      {/* On phones the header above shows it. */}
      <h1 className="nl-settings__heading">My settings</h1>
      {user ? (
        <SettingsForm user={user} justSwitched={justSwitched} onSwitch={onSwitch} />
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
