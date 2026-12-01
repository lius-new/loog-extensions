import {decode, DelimitedTable} from './table.mjs';
import {DelimitedView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview((bytes, size) => {
  const format = process.argv[2];
  if (format !== 'csv' && format !== 'tsv') throw new Error('Unknown table format.');
  return new DelimitedView(new DelimitedTable(decode(bytes), format), format, size);
});
