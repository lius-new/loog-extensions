import {Workbook} from './workbook.mjs';
import {WorkbookView} from './view.mjs';
import {runPreview} from './worker.mjs';

await runPreview(async (source, size) => {
  const workbook = await Workbook.open(source);
  try {
    return new WorkbookView(workbook, size, await workbook.load(0));
  } catch (error) {
    workbook.close();
    throw error;
  }
});
