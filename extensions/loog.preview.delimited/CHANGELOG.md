# Changelog

## 0.2.2

- Follow Loog's current theme in the grid, empty state, and Find controls, including when the preview is already open. Requires Loog 0.3.309 or later.

## 0.2.1

- Changed Find to skip blocks of rows that cannot hold the text, judging from the file as it lies. A search that finds nothing through 5 million rows takes about half a second instead of about eleven.

## 0.2.0

- Added opening at a cell a `loog://` link names (`row=N&column=M`), and copying a link to the selected cell from the tab menu.
- Changed the required Loog version to 0.3.306, which sends the place a link names to a preview and takes the place it reports.

## 0.1.0

- Added read-only CSV and TSV previews with sticky headers and two-axis scrolling.
- Added column sorting from an icon at the end of each heading, in-table Find,
  and file details in the native status bar.
- Added column selection by clicking a heading, and Shift-click to extend a
  selection of cells, rows or columns.
- Added copying the selection as tab-separated text with Ctrl+C, and zooming
  rows, text and columns with Ctrl++, Ctrl+- and Ctrl with the wheel.
- Added dragging that goes on outside the table and the window, for selections
  and scrollbars.
- Added column widths fitted to the content, changed by dragging a heading
  border and fitted again by double-clicking it.
- Added an expanded card for the selected cell, showing long text and line breaks
  in full.
- Added range, row and column selection with the pointer and the keyboard.
- Changed the scrollbars to rounded overlays that take no space, with a stronger
  look while pressed.
- Changed the sort, Find and line break marks from characters to drawn icons.
- Added **Open as Text** and **Open as Table** for the file, named by the preview's label in the manifest.
- Changed the Find box to edit like a text field: a selection by dragging or with Shift, double-click to select it all, and copy, cut and paste; a space can be typed in it.
- Changed CSV and TSV previews to index files in chunks and read cells from the file as needed.
