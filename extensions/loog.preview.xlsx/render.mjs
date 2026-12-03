import {Workbook} from './workbook.mjs';
import {WorkbookView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview(async (source, size) => new WorkbookView(await Workbook.open(source), size));
