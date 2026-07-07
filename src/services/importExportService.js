import { csv } from '../utils.js';

export class ImportExportService {
  parse(content, format) {
    if (format === 'json') {
      const rows = JSON.parse(content);
      if (!Array.isArray(rows)) throw new Error('JSON import must be an array of objects.');
      return rows;
    }
    if (format !== 'csv') throw new Error('Only JSON and CSV imports are supported.');
    const lines = String(content).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
    if (!lines.length) return [];
    const headers = this.csvLine(lines[0]);
    return lines.slice(1).map((line) => {
      const values = this.csvLine(line);
      if (values.length !== headers.length) throw new Error('A CSV row has a different number of columns than its header.');
      return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
    });
  }

  export(rows, format) {
    return format === 'csv' ? csv(rows) : JSON.stringify(rows, null, 2);
  }

  csvLine(line) {
    const values = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted && ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = !quoted;
      } else if (ch === ',' && !quoted) {
        values.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    values.push(current);
    return values;
  }
}
