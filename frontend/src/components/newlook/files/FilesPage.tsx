import React, { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import SkeletonLoader from '../../SkeletonLoader';
import Notice from '../Notice';
import { useLoad } from '../useLoad';
import FileList from './FileList';
import type { FileListKind } from './fileLists';
import FileSheet from './FileSheet';
import OpenFile from './OpenFile';
import '../controls.css';
import '../ListPage.css';
import './Files.css';

interface FilesPageProps {
  kind: FileListKind;
  groupId: number;
  canManage: boolean;
  // The site admin's "Viewing as" control.
  viewingAs?: React.ReactNode;
}

// A group's scripts or documents in the new look: the list, or the one that is
// in the address. It needs a key by group and kind.
const FilesPage: React.FC<FilesPageProps> = ({ kind, groupId, canManage, viewingAs }) => {
  const [searchParams] = useSearchParams();
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(
    useCallback(async () => (await kind.load(groupId)).data ?? [], [kind, groupId]),
    version,
  );
  // Until the list without it is there.
  const [deleted, setDeleted] = useState<number[]>([]);
  const files = data?.filter(({ id }) => !deleted.includes(id));

  // Both are for Back from an open one.
  const [search, setSearch] = useState('');
  const listScroll = useRef<number | null>(null);

  const [adding, setAdding] = useState(false);
  const openId = searchParams.get('file');
  // Also one just deleted, until Back has brought the list.
  const open = data?.find(({ id }) => String(id) === openId);

  return (
    <div className={`nl-page nl-list ${openId ? 'nl-open-file' : ''}`}>
      {viewingAs}
      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {failed ? (
        <div className="nl-card nl-list__message" role="alert">
          <p>Couldn't load the {kind.one}s. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !files ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>
      ) : openId ? (
        <OpenFile
          key={openId}
          kind={kind}
          groupId={groupId}
          file={open}
          canManage={canManage}
          onChanged={reload}
          onDeleted={(id) => {
            setDeleted([...deleted, id]);
            reload();
          }}
        />
      ) : (
        <FileList
          kind={kind}
          groupId={groupId}
          files={files}
          canManage={canManage}
          search={search}
          onSearch={setSearch}
          scroll={listScroll}
          onAdd={() => setAdding(true)}
        />
      )}
      {adding && files && (
        <FileSheet kind={kind} groupId={groupId} files={files} onSaved={reload} onClose={() => setAdding(false)} />
      )}
    </div>
  );
};

export default FilesPage;
