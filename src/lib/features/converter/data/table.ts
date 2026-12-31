import Papa from "papaparse";
import { DataConversionError } from "./errors";
import { isWorkbookFormat } from "./formats";
import {
  parseHtmlTable,
  parseSpreadsheetTable,
  serializeHtmlTable,
  serializeSpreadsheetTable,
} from "./spreadsheet";
import {
  XML_FORMAT,
  YAML_FORMAT,
  type DataCell,
  type DataFormat,
  type DataTable,
  type DelimitedDataFormat,
} from "./types";

export async function convertTable(
  sourceFormat: DataFormat,
  targetFormat: DataFormat,
  sourceData: string | ArrayBuffer,
  worksheetName?: string,
): Promise<string | Uint8Array> {
  const table = isWorkbookFormat(sourceFormat)
    ? await parseSpreadsheetTable(toArrayBuffer(sourceData), worksheetName)
    : sourceFormat === "text/html"
      ? await parseHtmlTable(toText(sourceData))
      : sourceFormat === "application/json"
        ? parseJsonTable(toText(sourceData))
        : sourceFormat === YAML_FORMAT
          ? parseYamlTable(toText(sourceData))
          : sourceFormat === XML_FORMAT
            ? parseXmlTable(toText(sourceData))
            : parseDelimitedTable(sourceFormat, toText(sourceData));

  if (isWorkbookFormat(targetFormat)) {
    return serializeSpreadsheetTable(table, targetFormat);
  }
  if (targetFormat === "text/html") {
    return serializeHtmlTable(table);
  }
  if (targetFormat === "application/json") {
    return serializeJsonTable(table);
  }
  if (targetFormat === YAML_FORMAT) {
    return serializeYamlTable(table);
  }
  if (targetFormat === XML_FORMAT) {
    return serializeXmlTable(table);
  }
  return serializeDelimitedTable(targetFormat, table);
}

function toText(data: string | ArrayBuffer): string {
  if (typeof data !== "string") {
    throw new DataConversionError("data-invalid-input");
  }
  return data;
}

function toArrayBuffer(data: string | ArrayBuffer): ArrayBuffer {
  if (typeof data === "string") {
    throw new DataConversionError("data-invalid-input");
  }
  return data;
}

function parseDelimitedTable(
  format: DelimitedDataFormat,
  sourceText: string,
): DataTable {
  const result = Papa.parse<string[]>(sourceText, {
    delimiter: format === "text/tab-separated-values" ? "\t" : "",
    dynamicTyping: false,
    skipEmptyLines: "greedy",
  });

  if (result.errors.length > 0 || result.data.length === 0) {
    throw new DataConversionError("data-invalid-input");
  }

  const headers = result.data[0]?.map((header) => header.trim()) ?? [];
  if (
    headers.length === 0 ||
    headers.some((header) => header.length === 0) ||
    new Set(headers).size !== headers.length
  ) {
    throw new DataConversionError("data-invalid-headers");
  }

  const rows = result.data.slice(1).map((row) => {
    if (row.length > headers.length) {
      throw new DataConversionError("data-invalid-input");
    }
    return headers.map((_, index) => row[index] ?? "");
  });

  return { headers, rows };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function flattenRecord(
  input: Record<string, unknown>,
  prefix = "",
  out: Record<string, DataCell> = {},
): Record<string, DataCell> {
  for (const [key, val] of Object.entries(input)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      out[fullKey] = val;
    } else if (Array.isArray(val)) {
      const primitiveOnly = val.every(
        (item) =>
          item === null ||
          typeof item === "string" ||
          typeof item === "number" ||
          typeof item === "boolean",
      );
      out[fullKey] = primitiveOnly
        ? val.map((item) => (item === null ? "" : String(item))).join(", ")
        : JSON.stringify(val);
    } else if (isPlainObject(val)) {
      flattenRecord(val, fullKey, out);
    } else {
      out[fullKey] = String(val);
    }
  }
  return out;
}

function recordsToTable(records: Record<string, DataCell>[]): DataTable {
  const headers = [
    ...new Set(records.flatMap((record) => Object.keys(record))),
  ];
  if (records.length > 0 && headers.length === 0) {
    throw new DataConversionError("data-json-structure-unsupported");
  }
  return {
    headers,
    rows: records.map((record) =>
      headers.map((header) => record[header] ?? null),
    ),
  };
}

function parseJsonTable(sourceText: string): DataTable {
  let value: unknown;
  try {
    value = JSON.parse(sourceText);
  } catch {
    throw new DataConversionError("data-invalid-input");
  }

  const list = Array.isArray(value)
    ? value
    : isPlainObject(value)
      ? [value]
      : null;

  if (!list || !list.every(isPlainObject)) {
    throw new DataConversionError("data-json-structure-unsupported");
  }

  return recordsToTable(list.map((item) => flattenRecord(item)));
}

function parseYamlScalar(raw: string): DataCell {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
  }
  if (/^-?\d+(\.\d+)?$/u.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseYamlTable(sourceText: string): DataTable {
  const lines = sourceText.split(/\r?\n/u);
  const records: Record<string, DataCell>[] = [];
  let current: Record<string, DataCell> | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed === "---" || trimmed === "...") {
      continue;
    }

    if (trimmed.startsWith("- ")) {
      if (current) records.push(current);
      current = {};
      const rest = trimmed.slice(2).trim();
      const colonIdx = rest.indexOf(":");
      if (colonIdx > 0) {
        const key = rest.slice(0, colonIdx).trim();
        const val = rest.slice(colonIdx + 1);
        current[key] = parseYamlScalar(val);
      }
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx > 0) {
      if (!current) current = {};
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1);
      current[key] = parseYamlScalar(val);
    }
  }

  if (current) records.push(current);
  if (records.length === 0) {
    throw new DataConversionError("data-invalid-input");
  }
  return recordsToTable(records);
}

function formatYamlValue(cell: DataCell): string {
  if (cell === null || cell === undefined) return "null";
  if (typeof cell === "boolean" || typeof cell === "number") return String(cell);
  const text = String(cell);
  if (
    text === "" ||
    /[:#\-\n\r"']/u.test(text) ||
    /^(true|false|null|~|\d+(\.\d+)?)$/iu.test(text) ||
    text !== text.trim()
  ) {
    return JSON.stringify(text);
  }
  return text;
}

function serializeYamlTable(table: DataTable): string {
  return table.rows
    .map((row) =>
      table.headers
        .map((header, idx) => {
          const prefix = idx === 0 ? "- " : "  ";
          return `${prefix}${header}: ${formatYamlValue(row[idx] ?? null)}`;
        })
        .join("\n"),
    )
    .join("\n");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function safeXmlTag(header: string): string {
  const cleaned = header.replace(/[^A-Za-z0-9_.-]/gu, "_");
  return /^[A-Za-z_]/u.test(cleaned) ? cleaned : `col_${cleaned}`;
}

function stripXmlComments(input: string): string {
  let current = input;
  while (true) {
    const start = current.indexOf("<!--");
    if (start === -1) return current;
    const end = current.indexOf("-->", start + 4);
    if (end === -1) {
      throw new DataConversionError("data-invalid-input");
    }
    current = current.slice(0, start) + current.slice(end + 3);
  }
}

function parseXmlTable(sourceText: string): DataTable {
  const stripped = stripXmlComments(
    sourceText.replace(/<\?xml[\s\S]*?\?>/giu, ""),
  ).trim();

  const rootMatch = /^<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/u.exec(
    stripped,
  );
  if (!rootMatch) {
    throw new DataConversionError("data-invalid-input");
  }

  const inner = rootMatch[2];
  const rowRegex = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gu;
  const fieldRegex = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gu;
  const records: Record<string, DataCell>[] = [];

  for (const rowMatch of inner.matchAll(rowRegex)) {
    const rowBody = rowMatch[2];
    const record: Record<string, DataCell> = {};
    for (const fieldMatch of rowBody.matchAll(fieldRegex)) {
      record[fieldMatch[1]] = unescapeXml(fieldMatch[2].trim());
    }
    if (Object.keys(record).length > 0) {
      records.push(record);
    }
  }

  if (records.length === 0) {
    throw new DataConversionError("data-invalid-input");
  }
  return recordsToTable(records);
}

function serializeXmlTable(table: DataTable): string {
  const tags = table.headers.map(safeXmlTag);
  const rowsXml = table.rows
    .map((row) => {
      const cells = tags
        .map((tag, idx) => {
          const val = row[idx];
          const text = val === null || val === undefined ? "" : escapeXml(String(val));
          return `    <${tag}>${text}</${tag}>`;
        })
        .join("\n");
      return `  <row>\n${cells}\n  </row>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n${rowsXml}\n</rows>\n`;
}

function serializeJsonTable(table: DataTable): string {
  const records = table.rows.map((row) =>
    Object.fromEntries(
      table.headers.map((header, index) => [header, row[index]]),
    ),
  );
  return JSON.stringify(records, null, 2);
}

function serializeDelimitedTable(
  format: DelimitedDataFormat,
  table: DataTable,
): string {
  return Papa.unparse(
    { fields: table.headers, data: table.rows },
    {
      delimiter: format === "text/tab-separated-values" ? "\t" : ",",
      newline: "\r\n",
    },
  );
}
