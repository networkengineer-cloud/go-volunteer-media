import React from 'react';
import { userProfileApi } from '../../../api/client';
import type { UserProfile } from '../../../api/client';
import SkeletonLoader from '../../SkeletonLoader';
import { usePagedList } from '../usePagedList';
import ProfileView from './ProfileView';
import '../controls.css';
import './Profile.css';

// Someone's profile in the new look. It needs a key by person.
const ProfilePage: React.FC<{ userId: string }> = ({ userId }) => {
  // A list of one, for the place on the page that it remembers.
  const { page, error, reload } = usePagedList({
    source: userId,
    fetchPage: async ({ signal }) => {
      const { data } = await userProfileApi.getWithAllAnimals(userId, signal);
      return { items: [data], total: 1, hasMore: false };
    },
    keyOf: (profile: UserProfile) => profile.id,
  });

  return (
    <div className="nl-page nl-profile">
      {page ? (
        <ProfileView profile={page.items[0]} />
      ) : error ? (
        <div className="nl-card nl-profile__message" role="alert">
          <p>Couldn't open this profile. {error}</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>
      )}
    </div>
  );
};

export default ProfilePage;
