import {DelimitedTable} from './table.mjs';
import {DelimitedView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview((source, size, colors) => {
  const format = process.argv[2];
  if (format !== 'csv' && format !== 'tsv') throw new Error('Unknown table format.');
  const table = new DelimitedTable(source, format);
  return new DelimitedView(table, size, {format, encoding: table.encoding, colors});
});
