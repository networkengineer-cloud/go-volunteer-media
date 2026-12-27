import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getFile } from '../../../api/client';
import { extensionOf } from '../fileKind';
import type { GroupFile } from './fileLists';

export type FileContent = { kind: 'pdf'; pdf: PDFDocumentProxy } | { kind: 'word'; text: DocumentFragment };

export interface OpenedFile {
  blob: Blob;
  // Null when it can't be shown here. It can still be downloaded.
  content: FileContent | null;
}

// What reads the files is large, so it is loaded on opening one.
async function read(blob: Blob, fileName: string): Promise<FileContent | null> {
  const extension = extensionOf(fileName);
  if (extension === 'pdf') return { kind: 'pdf', pdf: await (await import('./pdf')).openPdf(blob) };
  if (extension === 'docx') return { kind: 'word', text: await (await import('./word')).openWord(blob) };
  return null;
}

export async function openFile({ file_url, file_name }: Pick<GroupFile, 'file_url' | 'file_name'>, signal: AbortSignal): Promise<OpenedFile> {
  const { data: blob } = await getFile(file_url, { signal });
  const content = await read(blob, file_name).catch((error) => {
    console.error('Failed to show the file:', error);
    return null;
  });
  if (signal.aborted) closeFile(content);
  return { blob, content };
}

// A PDF holds a worker until it is let go.
export const closeFile = (content: FileContent | null | undefined) => {
  if (content?.kind === 'pdf') void content.pdf.destroy();
};

export function saveFile(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Safari reads it only after this.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
