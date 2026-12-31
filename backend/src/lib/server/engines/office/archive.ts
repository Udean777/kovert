import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync, zipSync, type Unzipped } from "fflate";
import { ProcessorError } from "../../contract/errors.js";

const MAX_ENTRIES = 10_000;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_RELATIONSHIP_BYTES = 1024 * 1024;
const WIDE_SHEET_MIN_COLUMNS = 9;
const OFFICE_DOCUMENTS = {
  docx: "word/document.xml",
  pptx: "ppt/presentation.xml",
  xlsx: "xl/workbook.xml",
} as const;

export type OfficeFormat = keyof typeof OFFICE_DOCUMENTS;

export function officeFormat(filename: string): OfficeFormat {
  const extension = path.extname(filename).toLowerCase().slice(1);
  if (extension === "docx" || extension === "pptx" || extension === "xlsx") {
    return extension;
  }
  throw new ProcessorError(415, "UNSUPPORTED_FILE_TYPE");
}

export async function validateOfficeArchive(
  inputPath: string,
  format: OfficeFormat,
): Promise<void> {
  try {
    const data = await readFile(inputPath);
    let entryCount = 0;
    let totalSize = 0;
    const names = new Set<string>();
    const files = unzipSync(data, {
      filter: (file) => {
        entryCount += 1;
        totalSize += file.originalSize;
        if (
          entryCount > MAX_ENTRIES ||
          totalSize > MAX_UNCOMPRESSED_BYTES ||
          file.originalSize > MAX_ENTRY_BYTES
        ) {
          throw new ProcessorError(413, "DOCUMENT_TOO_COMPLEX");
        }
        if (names.has(file.name)) {
          throw new ProcessorError(422, "FILE_CONTENT_MISMATCH");
        }
        names.add(file.name);
        assertPassiveEntry(file.name);
        if (file.name.toLowerCase().endsWith(".rels") && file.originalSize > MAX_RELATIONSHIP_BYTES) {
          throw new ProcessorError(413, "DOCUMENT_TOO_COMPLEX");
        }
        return shouldExtract(file.name, format);
      },
    });

    const documentPart = OFFICE_DOCUMENTS[format];
    if (!names.has("[Content_Types].xml") || !names.has(documentPart)) {
      throw new ProcessorError(422, "FILE_CONTENT_MISMATCH");
    }

    for (const [name, content] of Object.entries(files)) {
      const lowered = name.toLowerCase();
      const xml = strFromU8(content).toLowerCase();
      if (lowered.endsWith(".rels") && /targetmode\s*=\s*["']\s*external\s*["']/u.test(xml)) {
        throw new ProcessorError(415, "EXTERNAL_RESOURCES_UNSUPPORTED");
      }
      if (
        format === "xlsx" &&
        lowered.startsWith("xl/worksheets/") &&
        lowered.endsWith(".xml") &&
        /(?:webservice|dde|rtd)\s*\(/u.test(xml)
      ) {
        throw new ProcessorError(415, "EXTERNAL_RESOURCES_UNSUPPORTED");
      }
      if (
        lowered === "[content_types].xml" &&
        hasMacroEnabledMainPart(xml, format)
      ) {
        throw new ProcessorError(415, "UNSUPPORTED_ACTIVE_CONTENT");
      }
    }
  } catch (error) {
    if (error instanceof ProcessorError) throw error;
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH", { cause: error });
  }
}

function shouldExtract(name: string, format: OfficeFormat): boolean {
  const lowered = name.toLowerCase();
  return (
    lowered === "[content_types].xml" ||
    name === OFFICE_DOCUMENTS[format] ||
    lowered.endsWith(".rels") ||
    (format === "xlsx" && lowered.startsWith("xl/worksheets/") && lowered.endsWith(".xml"))
  );
}

function assertPassiveEntry(name: string): void {
  const lowered = name.toLowerCase();
  if (
    lowered.endsWith("vbaproject.bin") ||
    lowered.startsWith("xl/externallinks/") ||
    lowered.startsWith("xl/macrosheets/") ||
    lowered === "xl/connections.xml" ||
    lowered.startsWith("xl/querytables/") ||
    lowered.startsWith("xl/webqueries/")
  ) {
    throw new ProcessorError(415, "UNSUPPORTED_ACTIVE_CONTENT");
  }
}

export async function configureWideXlsxPrinting(inputPath: string): Promise<void> {
  let normalizedPath: string | undefined;
  try {
    const data = await readFile(inputPath);
    const files = unzipSync(data, {
      filter: (file) => {
        if (file.originalSize > MAX_ENTRY_BYTES) {
          throw new ProcessorError(413, "DOCUMENT_TOO_COMPLEX");
        }
        return true;
      },
    });
    const workbook = files["xl/workbook.xml"];
    const relationships = files["xl/_rels/workbook.xml.rels"];
    if (!workbook || !relationships) return;

    const relationshipTargets = parseRelationshipTargets(strFromU8(relationships));
    const sheetRelationships = parseSheetRelationships(strFromU8(workbook));
    let changed = false;
    for (const relationshipId of sheetRelationships) {
      const target = relationshipTargets.get(relationshipId);
      const entryName = target && normalizeWorkbookTarget(target);
      if (!entryName || !files[entryName]) continue;
      const currentXml = strFromU8(files[entryName]);
      const adjusted = configureWorksheet(currentXml);
      if (adjusted !== currentXml) {
        files[entryName] = Buffer.from(adjusted, "utf8");
        changed = true;
      }
    }
    if (!changed) return;

    normalizedPath = `${inputPath}.normalized`;
    const normalized = zipSync(files as Unzipped, { level: 6 });
    await writeFile(normalizedPath, normalized, { mode: 0o600 });
    await rename(normalizedPath, inputPath);
  } catch (error) {
    if (error instanceof ProcessorError) throw error;
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH", { cause: error });
  } finally {
    if (normalizedPath) await unlink(normalizedPath).catch(() => undefined);
  }
}

function parseRelationshipTargets(xml: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?\s*>/gu)) {
    const id = xmlAttribute(match[1] ?? "", "Id");
    const target = xmlAttribute(match[1] ?? "", "Target");
    if (id && target) result.set(id, target);
  }
  return result;
}

function parseSheetRelationships(xml: string): string[] {
  const relationships: string[] = [];
  for (const match of xml.matchAll(/<sheet\b([^>]*)\/?\s*>/gu)) {
    const id = xmlAttribute(match[1] ?? "", "r:id");
    if (id) relationships.push(id);
  }
  return relationships;
}

function xmlAttribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, "u").exec(attributes);
  return match?.[2]?.replaceAll("&amp;", "&");
}

function hasMacroEnabledMainPart(xml: string, format: OfficeFormat): boolean {
  const mainPart = `/${OFFICE_DOCUMENTS[format]}`.toLowerCase();
  for (const match of xml.matchAll(/<override\b([^>]*)\/?\s*>/gu)) {
    const attributes = match[1] ?? "";
    const partName = xmlAttribute(attributes, "partname")?.toLowerCase();
    const contentType = xmlAttribute(attributes, "contenttype")?.toLowerCase() ?? "";
    if (partName === mainPart && contentType.includes("macroenabled")) return true;
  }
  return false;
}

function normalizeWorkbookTarget(target: string): string {
  const cleanTarget = target.replaceAll("\\", "/");
  if (cleanTarget.startsWith("/")) return path.posix.normalize(cleanTarget.slice(1));
  return path.posix.normalize(path.posix.join("xl", cleanTarget));
}

function configureWorksheet(xml: string): string {
  const dimension = /<dimension\b[^>]*\bref=["']([^"']+)["'][^>]*\/?\s*>/u.exec(xml)?.[1];
  if (!dimension) return xml;
  const lastCell = dimension.split(":").at(-1) ?? "";
  const column = /^\$?([A-Z]+)/iu.exec(lastCell)?.[1]?.toUpperCase() ?? "";
  if (columnNumber(column) < WIDE_SHEET_MIN_COLUMNS) return xml;
  if (/<pageSetup\b[^>]*\bscale=["'][^"']+["']/u.test(xml)) return xml;

  let result = xml;
  const pageSetup = /<pageSetup\b([^>]*)\/?\s*>/u;
  if (pageSetup.test(result)) {
    result = result.replace(pageSetup, (_whole, attributes: string) => {
      let values = attributes.trim();
      const fitWidth = /\bfitToWidth=["']([^"']+)["']/u.exec(values)?.[1];
      values = setXmlAttribute(values, "orientation", "landscape", false);
      if (!fitWidth || fitWidth === "0") {
        values = setXmlAttribute(values, "fitToWidth", "1", true);
        values = setXmlAttribute(values, "fitToHeight", "0", true);
      }
      return `<pageSetup${values ? ` ${values}` : ""}/>`;
    });
  } else {
    result = result.replace(/<\/worksheet\s*>/u, '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>');
  }

  const setup = /<pageSetUpPr\b([^>]*)\/?\s*>/u;
  if (setup.test(result)) {
    result = result.replace(setup, (_whole, attributes: string) => {
      const normalized = setXmlAttribute(attributes.trim(), "fitToPage", "1", true);
      return `<pageSetUpPr${normalized}/>`;
    });
  } else if (/<sheetPr\b/u.test(result)) {
    result = result.replace(/<sheetPr\b([^>]*)>/u, '<sheetPr$1><pageSetUpPr fitToPage="1"/>');
  } else {
    result = result.replace(/<worksheet\b([^>]*)>/u, '<worksheet$1><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
  }
  return result;
}

function setXmlAttribute(attributes: string, name: string, value: string, overwrite: boolean): string {
  const matcher = new RegExp(`\\b${name}=["'][^"']*["']`, "u");
  if (matcher.test(attributes)) {
    return overwrite ? attributes.replace(matcher, `${name}="${value}"`) : attributes;
  }
  return `${attributes}${attributes ? " " : ""}${name}="${value}"`;
}

function columnNumber(value: string): number {
  let column = 0;
  for (const character of value) {
    const code = character.charCodeAt(0) - 64;
    if (code < 1 || code > 26) return 0;
    column = column * 26 + code;
  }
  return column;
}
