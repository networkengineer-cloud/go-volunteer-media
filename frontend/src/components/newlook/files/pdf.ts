import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = worker;

export const openPdf = async (blob: Blob): Promise<PDFDocumentProxy> =>
  pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
