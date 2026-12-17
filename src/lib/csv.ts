import Papa, { type ParseResult } from 'papaparse';

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const NEUTRALIZED_FORMULA_REGEX = /^'[=+\-@\t\r]/;

/**
 * OWASP CSV / Formula Injection neutralization:
 * Prefixes cells starting with '=', '+', '-', '@', '\t', or '\r' with a single quote.
 */
export function neutralizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (FORMULA_PREFIX_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Restores a previously quote-neutralized cell value during CSV re-import.
 */
export function unneutralizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (NEUTRALIZED_FORMULA_REGEX.test(str)) {
    return str.slice(1);
  }
  return str;
}

/**
 * Serializes column headings strictly on line 1 followed by neutralized rows via Papa Parse.
 */
export function unparseCsvWithLine1Headers(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const safeHeaders = headers.map((h) => neutralizeCsvCell(h));
  const safeRows = rows.map((row) => row.map((cell) => neutralizeCsvCell(cell)));
  return Papa.unparse(
    {
      fields: safeHeaders,
      data: safeRows,
    },
    {
      quotes: true,
      newline: '\r\n',
    }
  );
}

/**
 * Parses CSV text with column headings on line 1 using Papa Parse.
 */
export function parseCsvWithHeaders<T = Record<string, string>>(csvText: string): ParseResult<T> {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  return Papa.parse<T>(cleanText, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (header) => unneutralizeCsvCell(header),
    transform: (value) => unneutralizeCsvCell(value),
  });
}

/**
 * Builds and downloads a UTF-8 CSV file whose first line is strictly the header row.
 */
export function downloadCsvWithLine1Headers(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const csvString = unparseCsvWithLine1Headers(headers, rows);
  const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return csvString;
}
