import { groupDocumentsApi, scriptsApi } from '../../../api/client';
import type { GroupDocument, Script } from '../../../api/client';

// Scripts and documents are the same pages with other words.
export type GroupFile = Script | GroupDocument;

export interface FileListKind {
  view: 'protocols' | 'documents';
  title: string;
  one: string;
  verb: string; // for a new one
  extensions: string[];
  fileHint: string;
  load: (groupId: number) => Promise<{ data: GroupFile[] | null }>;
  create: (groupId: number, form: FormData) => Promise<unknown>;
  // Documents can't be changed, and are listed in the order they came.
  update?: (groupId: number, id: number, form: FormData) => Promise<unknown>;
  remove: (groupId: number, id: number) => Promise<unknown>;
}

export const SCRIPTS: FileListKind = {
  view: 'protocols',
  title: 'Scripts',
  one: 'script',
  verb: 'Add',
  extensions: ['pdf', 'docx'],
  fileHint: 'Up to 20 MB.',
  load: scriptsApi.getAll,
  create: scriptsApi.create,
  update: scriptsApi.update,
  remove: scriptsApi.delete,
};

export const DOCUMENTS: FileListKind = {
  view: 'documents',
  title: 'Documents',
  one: 'document',
  verb: 'Upload',
  extensions: ['pdf', 'docx', 'xlsx'],
  fileHint: 'Up to 20 MB. Word and Excel files are turned into PDFs.',
  load: groupDocumentsApi.getAll,
  create: groupDocumentsApi.upload,
  remove: groupDocumentsApi.delete,
};
