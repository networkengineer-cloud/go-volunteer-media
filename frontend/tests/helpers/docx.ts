import JSZip from 'jszip';

const NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
].join(' ');
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export const paragraph = (text: string) => `<w:p><w:r><w:t>${escape(text)}</w:t></w:r></w:p>`;

// Text in a color. Word only writes hex digits there, but nothing makes a file do so.
export const colored = (color: string, text: string) =>
  `<w:p><w:r><w:rPr><w:color w:val="${escape(color)}"/></w:rPr><w:t>${escape(text)}</w:t></w:r></w:p>`;

export const bold = (text: string) => `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${escape(text)}</w:t></w:r></w:p>`;

export const italic = (text: string) => `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>${escape(text)}</w:t></w:r></w:p>`;

// In a hidden paragraph, which Tab skips.
export const hiddenLinkToPlace = (name: string, text: string) =>
  linkToPlace(name, text).replace('<w:p>', '<w:p><w:pPr><w:vanish/></w:pPr>');

// An old-style (VML) rectangle.
export const shape = (style: string) =>
  `<w:p><w:r><w:pict><v:rect style="${escape(style)}" fillcolor="red"/></w:pict></w:r></w:p>`;

export const place = (name: string, text: string) =>
  `<w:p><w:bookmarkStart w:id="1" w:name="${name}"/><w:r><w:t>${escape(text)}</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>`;

export const linkToPlace = (name: string, text: string) =>
  `<w:p><w:hyperlink w:anchor="${name}"><w:r><w:t>${escape(text)}</w:t></w:r></w:hyperlink></w:p>`;

// A table with one row, its columns as wide as given, in twips (1440 is an inch).
export const table = (cells: string[], width: number) =>
  `<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblW w:w="${width * cells.length}" w:type="dxa"/></w:tblPr>` +
  `<w:tblGrid>${cells.map(() => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
  `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(cell)}</w:tc>`).join('')}</w:tr></w:tbl>`;

// What comes after it is on a new page.
export const pageBreak = `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;

const EMUS_PER_INCH = 914400;

// A green picture of the given size in inches. Its file is a square, as it is cropped, or
// stretched: Word shows it in the given size whatever the file is.
export const picture = (width: number, height: number) => {
  const size = `cx="${width * EMUS_PER_INCH}" cy="${height * EMUS_PER_INCH}"`;
  return (
    `<w:p><w:r><w:drawing><wp:inline><wp:extent ${size}/><wp:docPr id="1" name="Picture"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr id="0" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="picture"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
  );
};

const SQUARE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgyA75DwADAAGrbSHOGQAAAABJRU5ErkJggg==';

interface DocxParts {
  // Made with the functions above.
  body: string[];
  // Links to elsewhere, by their text. They come after the body.
  links?: Record<string, string>;
  // The color of a style that every paragraph has.
  styleColor?: string;
  // Rules of its own for the HTML that mammoth makes of it.
  styleMap?: string;
}

// A Word file. What it says isn't checked, so it can be one that Word would never write.
export async function makeDocx({ body, links = {}, styleColor, styleMap }: DocxParts): Promise<Buffer> {
  const linkXml = Object.keys(links).map(
    (text, i) => `<w:p><w:hyperlink r:id="link${i}"><w:r><w:t>${escape(text)}</w:t></w:r></w:hyperlink></w:p>`,
  );
  const linkTargets = Object.values(links).map(
    (href, i) => `<Relationship Id="link${i}" Type="${RELATIONSHIPS}/hyperlink" Target="${escape(href)}" TargetMode="External"/>`,
  );
  const color = styleColor === undefined ? '' : `<w:rPr><w:color w:val="${escape(styleColor)}"/></w:rPr>`;
  const xml = (content: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${content}`;
  const relationships = (content: string) =>
    xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`);

  const zip = new JSZip();
  zip.file('[Content_Types].xml', xml(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>',
  ));
  zip.file('_rels/.rels', relationships(`<Relationship Id="doc" Type="${RELATIONSHIPS}/officeDocument" Target="word/document.xml"/>`));
  zip.file('word/_rels/document.xml.rels', relationships(
    `<Relationship Id="picture" Type="${RELATIONSHIPS}/image" Target="media/picture.png"/>` +
      `<Relationship Id="styles" Type="${RELATIONSHIPS}/styles" Target="styles.xml"/>${linkTargets.join('')}`,
  ));
  zip.file('word/media/picture.png', SQUARE_PNG, { base64: true });
  zip.file('word/styles.xml', xml(
    `<w:styles ${NAMESPACES}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${color}</w:style></w:styles>`,
  ));
  zip.file('word/document.xml', xml(
    `<w:document ${NAMESPACES}><w:body>${body.join('')}${linkXml.join('')}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  ));
  if (styleMap !== undefined) zip.file('mammoth/style-map', styleMap);
  return zip.generateAsync({ type: 'nodebuffer' });
}
