import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useShellTitle } from '../../../hooks/useShellTitle';
import { groupViewPath } from '../../../utils/groupView';
import { DownloadIcon } from '../icons';
import Notice from '../Notice';
import { useGoBack } from '../useGoBack';
import { useIsDesktop } from '../useIsDesktop';
import { useLoad } from '../useLoad';
import DeleteFile from './DeleteFile';
import type { FileListKind, GroupFile } from './fileLists';
import FilePreview from './FilePreview';
import FileSheet from './FileSheet';
import FullScreenFile from './FullScreenFile';
import { closeFile, openFile, saveFile } from './fileContent';

interface OpenFileProps {
  kind: FileListKind;
  groupId: number;
  // Undefined when the list doesn't have it.
  file: GroupFile | undefined;
  canManage: boolean;
  onChanged: () => void;
  onDeleted: (id: number) => void;
}

const Reader: React.FC<{ file: GroupFile; onRetry: () => void }> = ({ file, onRetry }) => {
  const isDesktop = useIsDesktop();
  const [attempt, setAttempt] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  // Another address is another file, also after an edit.
  const { file_url, file_name } = file;
  const { data, failed } = useLoad(
    useCallback((signal) => openFile({ file_url, file_name }, signal), [file_url, file_name]),
    attempt,
  );
  const content = data?.content;
  useEffect(() => () => closeFile(content), [content]);

  if (failed) {
    return (
      <div className="nl-card nl-list__message" role="alert">
        <p>Couldn't load the file. Check your connection. It may also have been changed or deleted.</p>
        <button
          type="button"
          className="nl-button"
          onClick={() => {
            setAttempt(attempt + 1);
            onRetry(); // the list knows whether it still exists
          }}
        >
          Try again
        </button>
      </div>
    );
  }
  const buttons = (
    <div className="nl-open-file__buttons">
      <button type="button" className="nl-button" disabled={!data} onClick={() => data && saveFile(data.blob, file_name)}>
        <DownloadIcon />
        Download
      </button>
      {content !== null && (
        <button type="button" className="nl-button" disabled={!content} onClick={() => setFullScreen(true)}>
          Open full screen
        </button>
      )}
    </div>
  );
  return (
    <>
      {/* A page is taller than a desktop's screen. */}
      {isDesktop && buttons}
      {content ? (
        <FilePreview content={content} onOpen={() => setFullScreen(true)} />
      ) : data ? (
        <Notice tone="info"><p>This file can't be shown here. Download it to open it in another app.</p></Notice>
      ) : (
        <div className="nl-file-preview nl-file-preview--loading" role="status">Opening the file…</div>
      )}
      {!isDesktop && buttons}
      {fullScreen && content && (
        <FullScreenFile title={file.title} content={content} onClose={() => setFullScreen(false)} />
      )}
    </>
  );
};

// One script or document, on a page of its own.
const OpenFile: React.FC<OpenFileProps> = ({ kind, groupId, file, canManage, onChanged, onDeleted }) => {
  const goBack = useGoBack();
  const [editing, setEditing] = useState(false);
  useShellTitle(file?.title);
  const list = groupViewPath(groupId, kind.view);

  if (!file) {
    return (
      <div className="nl-card nl-list__message">
        <p>This {kind.one} isn't here. It may have been deleted.</p>
        <Link to={list} replace className="nl-text-button">See all {kind.one}s</Link>
      </div>
    );
  }

  return (
    <>
      <h1 className="nl-list__title nl-open-file__title">{file.title}</h1>
      {file.description && <p className="nl-open-file__about">{file.description}</p>}
      <Reader file={file} onRetry={onChanged} />
      {canManage && (
        <>
          <div className="nl-open-file__buttons nl-open-file__buttons--manage">
            {kind.update && <button type="button" className="nl-button" onClick={() => setEditing(true)}>Edit</button>}
            <DeleteFile
              kind={kind}
              groupId={groupId}
              file={file}
              onUnknown={onChanged}
              onDeleted={() => {
                onDeleted(file.id);
                goBack(list);
              }}
            />
          </div>
          <span className="nl-card__meta">
            {kind.update ? 'Edit and Delete show for group admins only.' : 'Delete shows for group admins only.'}
          </span>
        </>
      )}
      {editing && (
        <FileSheet kind={kind} groupId={groupId} file={file} files={[]} onSaved={onChanged} onClose={() => setEditing(false)} />
      )}
    </>
  );
};

export default OpenFile;
