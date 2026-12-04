import {buildCanvasPreview} from '../../scripts/lib/preview/build.mjs';

await buildCanvasPreview(import.meta.dirname, ['render.mjs', 'workbook.mjs', 'sheet.mjs', 'spool.mjs', 'view.mjs'], [
  {
    name: 'xlsx',
    url: 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',
    hash: '8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8',
    files: ['LICENSE', 'package.json', 'xlsx.mjs'],
  },
  {
    name: 'yauzl',
    url: 'https://registry.npmjs.org/yauzl/-/yauzl-3.4.0.tgz',
    hash: 'ec962fa3205d4be5849f0fc3bebd0492b0abe8acf402656fd80490531fa8ba88',
  },
  {
    name: 'pend',
    url: 'https://registry.npmjs.org/pend/-/pend-1.2.0.tgz',
    hash: 'a12f279b25a9df710b52a9892bad00bdeeb862a9b5d1e4f4db77131129436d7f',
  },
]);
