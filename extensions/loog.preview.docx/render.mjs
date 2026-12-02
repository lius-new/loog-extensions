import {openDocx} from './docx.mjs';
import {DocxView} from './view.mjs';
import {runPreview} from './worker.mjs';

console.log = (...args) => console.error(...args);
await runPreview(async (bytes, size) => new DocxView(await openDocx(bytes), size));
