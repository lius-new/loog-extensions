import {openDocx} from './docx.mjs';
import {DocxView} from './view.mjs';
import {runPreview} from './worker.mjs';

console.log = (...args) => console.error(...args);
await runPreview(async (source, size, palette) => new DocxView(await openDocx(source), size, palette));
