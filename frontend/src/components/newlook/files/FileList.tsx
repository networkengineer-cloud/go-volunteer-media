import React, { useLayoutEffect, useState } from 'react';
import { Link, useNavigationType } from 'react-router-dom';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { getFile } from '../../../api/client';
import { groupFilePath } from '../../../utils/groupView';
import { fileKind, fileSize } from '../fileKind';
import HeaderAction from '../HeaderAction';
import { DownloadIcon, FileIcon, ForwardIcon, PlusIcon } from '../icons';
import ListTop from '../ListTop';
import { dayWritten } from '../noteTime';
import type { FileListKind, GroupFile } from './fileLists';
import { saveFile } from './fileContent';

interface FileListProps {
  kind: FileListKind;
  groupId: number;
  files: GroupFile[];
  canManage: boolean;
  search: string;
  onSearch: (search: string) => void;
  // How far down the list was when one was opened.
  scroll: React.RefObject<number | null>;
  onAdd: () => void;
}

const DownloadButton: React.FC<{ file: GroupFile }> = ({ file }) => {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      saveFile((await getFile(file.file_url)).data, file.file_name);
    } catch (error) {
      console.error('Failed to download:', error);
      toast.showError(`Couldn't download ${file.title}. Please try again.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="nl-button nl-files__download" aria-label={`Download ${file.title}`} aria-busy={busy} onClick={download}>
      <DownloadIcon />
    </button>
  );
};

const FileList: React.FC<FileListProps> = ({ kind, groupId, files, canManage, search, onSearch, scroll, onAdd }) => {
  const timeZone = useShelterTimeZone();
  const navigationType = useNavigationType();
  useLayoutEffect(() => {
    if (navigationType === 'POP' && scroll.current !== null) window.scrollTo(0, scroll.current);
    scroll.current = null;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only when Back brings the list back

  const isDocuments = kind.view === 'documents';
  const wanted = search.trim().toLowerCase();
  const shown = files.filter(({ title, description, file_name }) =>
    `${title}\n${description}\n${file_name}`.toLowerCase().includes(wanted),
  );
  const total = `${files.length} ${files.length === 1 ? kind.one : `${kind.one}s`}`;

  return (
    <>
      <ListTop
        title={kind.title}
        count={wanted ? `${shown.length} of ${total}` : total}
        action={canManage && (
          <HeaderAction
            label={`${kind.verb} a ${kind.one}`}
            shortLabel={kind.verb}
            icon={<PlusIcon />}
            onClick={onAdd}
          />
        )}
        search={{ label: `Search ${kind.one}s`, value: search, onChange: onSearch }}
      />
      {shown.length === 0 ? (
        <div className="nl-card nl-list__message">
          <p>{wanted ? `No ${kind.one}s match “${search.trim()}”.` : `No ${kind.one}s in this group yet.`}</p>
        </div>
      ) : (
        <ul className="nl-list__rows">
          {shown.map((file) => (
            <li key={file.id} className="nl-list__row">
              <span className="nl-files__icon"><FileIcon /></span>
              <span className="nl-list__what">
                <Link
                  to={groupFilePath(groupId, kind.view, file.id)}
                  className="nl-list__open"
                  onClick={() => {
                    scroll.current = window.scrollY;
                  }}
                >
                  {file.title}
                </Link>
                {file.description && <span className="nl-files__about">{file.description}</span>}
                <span className="nl-card__meta">
                  {isDocuments
                    ? [fileKind(file.file_name), fileSize(file.file_size), dayWritten(file.created_at, timeZone)].join(' · ')
                    : fileKind(file.file_name)}
                </span>
              </span>
              {isDocuments ? <DownloadButton file={file} /> : <span className="nl-list__chevron"><ForwardIcon /></span>}
            </li>
          ))}
        </ul>
      )}
      {isDocuments && shown.length > 0 && (
        <p className="nl-list__hint nl-card__meta">
          Tap a document to read it here.{canManage && ' You can delete it from there.'}
        </p>
      )}
    </>
  );
};

export default FileList;
