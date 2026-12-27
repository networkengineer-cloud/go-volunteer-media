import { useNavigate } from 'react-router-dom';
import { authApi } from '../api/client';
import { groupViewPath } from '../utils/groupView';
import type { GroupView } from '../utils/groupView';
import { useAuth } from './useAuth';

// Goes to another group and makes it the one to open next time.
export function useSwitchGroup() {
  const navigate = useNavigate();
  const { setDefaultGroupId } = useAuth();

  return async (groupId: number, view: GroupView = 'activity') => {
    try {
      await authApi.setDefaultGroup(groupId);
      setDefaultGroupId(groupId);
    } catch (error) {
      console.error('Failed to set default group:', error);
    }
    navigate(groupViewPath(groupId, view));
  };
}
