import { PDFDocument } from 'pdf-lib';

/**
 * Visualize: one page of a document as its own small PDF, to show the model the page as printed.
 * Text taken out of a PDF loses most notation (formulas, symbols, what a figure shows), so for
 * maths and science the model has to see the page, not only read its extracted words.
 */

/** A page heavier than this (full-page photographs, scans) is left out; the text still goes. */
export const MAX_PAGE_PDF_BYTES = 4_000_000;

/** Page `pageNumber` (from 1) of `pdf` as a one-page PDF, or null when it cannot be cut or is too heavy. */
export const cutPage = async (
  pdf: Buffer,
  pageNumber: number,
): Promise<Buffer | null> => {
  const source = await PDFDocument.load(pdf, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  if (
    !Number.isInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > source.getPageCount()
  )
    return null;
  const single = await PDFDocument.create();
  const [page] = await single.copyPages(source, [pageNumber - 1]);
  single.addPage(page);
  const bytes = Buffer.from(await single.save());
  return bytes.length <= MAX_PAGE_PDF_BYTES ? bytes : null;
};
