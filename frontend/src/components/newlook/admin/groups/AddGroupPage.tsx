import React, { useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShellHeaderContext } from '../../../../contexts/ShellHeaderContext';
import { useGoBack } from '../../useGoBack';
import { useLoad } from '../../useLoad';
import GroupForm from './GroupForm';
import { loadGroups } from './groups';
import '../../controls.css';
import '../Admin.css';
import './Groups.css';

const AddGroupPage: React.FC = () => {
  const navigate = useNavigate();
  const goBack = useGoBack();
  const { refreshGroups } = useContext(ShellHeaderContext);
  // Only to say early that a name is taken. The server refuses it too.
  const { data: groups } = useLoad(loadGroups, 0);

  return (
    <div className="nl-page nl-admin-form">
      <h1 className="nl-admin-form__heading">Add group</h1>
      <GroupForm
        others={groups ?? []}
        onChanged={refreshGroups}
        onSaved={(id) => navigate(`/admin/groups?group=${id}`, { replace: true })}
        onCancel={() => goBack('/admin/groups')}
      />
    </div>
  );
};

export default AddGroupPage;
