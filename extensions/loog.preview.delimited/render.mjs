import {decode, DelimitedTable, encodingOf} from './table.mjs';
import {DelimitedView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview((source, size) => {
  const bytes = source.all();
  const format = process.argv[2];
  if (format !== 'csv' && format !== 'tsv') throw new Error('Unknown table format.');
  const encoding = encodingOf(bytes);
  return new DelimitedView(new DelimitedTable(decode(bytes, encoding), format), size, {format, encoding});
});
