declare module 'docx-preview' {
  interface RenderOptions {
    className?: string;
    inWrapper?: boolean;
    ignoreWidth?: boolean;
    ignoreHeight?: boolean;
    ignoreFonts?: boolean;
    breakPages?: boolean;
    ignoreLastRenderedPageBreak?: boolean;
    experimental?: boolean;
    trimXmlDeclaration?: boolean;
    debug?: boolean;
    renderHeaders?: boolean;
    renderFooters?: boolean;
    renderFootnotes?: boolean;
    renderEndnotes?: boolean;
    useBase64URL?: boolean;
    renderAltChunks?: boolean;
  }

  // Only the fields of the parsed document model that this app uses.
  export interface WordElement {
    char?: string | null;
    children?: WordElement[];
  }

  export interface WordPart {
    body?: WordElement;
    rootElement?: WordElement;
    notes?: WordElement[];
  }

  export interface WordDocument {
    parts: WordPart[];
  }

  export function parseAsync(
    document: Blob | ArrayBuffer,
    options?: RenderOptions
  ): Promise<WordDocument>;

  export function renderDocument(
    document: WordDocument,
    bodyContainer: HTMLElement,
    styleContainer?: HTMLElement,
    options?: RenderOptions
  ): Promise<void>;

  export function renderAsync(
    document: Blob | ArrayBuffer,
    bodyContainer: HTMLElement,
    styleContainer?: HTMLElement,
    options?: RenderOptions
  ): Promise<void>;

  export function renderDocx(
    document: Blob | ArrayBuffer,
    bodyContainer: HTMLElement,
    styleContainer?: HTMLElement,
    options?: RenderOptions
  ): Promise<void>;
}