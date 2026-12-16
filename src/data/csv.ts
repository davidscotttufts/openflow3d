// Reading CSV text, for the event log and the operations import.

/** The delimiter of a CSV header line: the most frequent of comma, semicolon and tab outside quotes. */
export function delimiterOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in counts) counts[c]!++;
  }
  const [best, n] = Object.entries(counts).sort((x, y) => y[1] - x[1])[0]!;
  return n > 0 ? best : ',';
}

/** CSV rows with the 1-based line each starts on. Throws on an unclosed quote. */
export function csvRows(text: string, sep: string, who: string): { cells: string[]; line: number }[] {
  const rows: { cells: string[]; line: number }[] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  let line = 1;
  let rowLine = 1;
  let quoteLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else {
        if (c === '\n') line++;
        cell += c;
      }
    } else if (c === '"') (q = true), (quoteLine = line);
    else if (c === sep) row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x !== '')) rows.push({ cells: row, line: rowLine });
      row = [];
      cell = '';
      rowLine = ++line;
    } else cell += c;
  }
  if (q) throw new Error(`${who}: line ${quoteLine}: a quoted field is never closed`);
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push({ cells: row, line: rowLine });
  return rows;
}
