import {buildCanvasPreview} from '../../scripts/lib/preview/build.mjs';

// SQLite itself is the `node:sqlite` module of the pinned Node runtime, so nothing else is bundled.
await buildCanvasPreview(import.meta.dirname, [
  'render.mjs', 'database.mjs', 'view.mjs', 'ui.mjs', 'overview.mjs', 'panel.mjs', 'grid.mjs',
  'navigator.mjs', 'header.mjs', 'diagram.mjs', 'schema.mjs',
]);
