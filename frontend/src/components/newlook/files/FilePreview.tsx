import React, { useLayoutEffect, useState } from 'react';
import { useWidth } from '../useWidth';
import type { FileContent } from './openFile';
import PdfPage from './PdfPage';
import WordText from './WordText';

interface FilePreviewProps {
  content: FileContent;
  onOpen: () => void;
}

// The first page of a script or document. The rest is a tap away, full screen.
const FilePreview: React.FC<FilePreviewProps> = ({ content, onOpen }) => {
  const { ref, element, width } = useWidth();
  const [isCut, setIsCut] = useState(false);
  useLayoutEffect(() => {
    if (content.kind === 'word' && element) setIsCut(element.scrollHeight > element.clientHeight);
  }, [content, element, width]);

  return (
    // A shortcut for the button below, which keyboards and screen readers use.
    <div
      className="nl-file-preview"
      role="presentation"
      onClick={(e) => !(e.target as Element).closest('a') && onOpen()}
    >
      {content.kind === 'pdf' ? (
        <>
          <div ref={ref}><PdfPage pdf={content.pdf} number={1} width={width} /></div>
          <span className="nl-file-preview__more">Page 1 of {content.pdf.numPages}</span>
        </>
      ) : (
        <>
          {/* What is cut off can't be reached from here. */}
          <div ref={ref} className="nl-file-preview__text" inert={isCut}><WordText text={content.text} /></div>
          {isCut && <span className="nl-file-preview__more">Open full screen to read the rest.</span>}
        </>
      )}
    </div>
  );
};

export default FilePreview;
