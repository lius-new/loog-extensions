import {buildCanvasPreview} from '../../scripts/lib/preview/build.mjs';

await buildCanvasPreview(import.meta.dirname, ['render.mjs', 'table.mjs', 'view.mjs']);
