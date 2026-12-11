import path from 'node:path';
import {openDatabase} from './database.mjs';
import {SqliteView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview((source, size, colors) => new SqliteView(openDatabase(source), size,
  {name: path.basename(source.path), size: source.length}, colors));
