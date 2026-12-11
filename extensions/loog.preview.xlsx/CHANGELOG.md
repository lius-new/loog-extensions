# Changelog

## 0.3.1

- Follow Loog's current theme in the spreadsheet grid, sheet tabs, and Find controls, including when the preview is already open. Requires Loog 0.3.309 or later.

## 0.3.0

- Removed the limits on the size of a workbook: 128 MiB of expanded XML and 4096 parts. A worksheet of a million rows opens in about a second.
- Changed worksheets to be read where they lie. Only the rows on screen are parsed, a large sheet is unpacked into a temporary file, and Find skips cells that cannot match, so the memory a sheet takes no longer grows with its size.
- Changed a worksheet to be read when its tab is first chosen, not all at once when the file opens.

## 0.2.0

- Added opening at a worksheet and cell or range a `loog://` link names (`sheet=…&cell=…`), and copying a link to the active cell from the tab menu.
- Changed the required Loog version to 0.3.306, which sends the place a link names to a preview and takes the place it reports.

## 0.1.0

- Added read-only `.xlsx` previews with worksheet tabs, formatted cell values,
  and two-axis scrolling.
- Added a formula bar, worksheet Find, and active sheet dimensions in the
  native status bar.
- Added column widths fitted to the content and changed by dragging, range, row
  and column selection, and an expanded card for long cell text.
- Changed the scrollbars to rounded overlays that take no space, and the Find
  and sheet tab arrows from characters to drawn icons.
- Added Shift-click to extend a selection, copying the selection with Ctrl+C,
  zooming with Ctrl++, Ctrl+- and Ctrl with the wheel, and dragging that goes on
  outside the grid and the window.
- Added **Open as Text** and **Open as Spreadsheet** for the file, named by the preview's label in the manifest.
- Changed the Find box to edit like a text field: a selection by dragging or with Shift, double-click to select it all, and copy, cut and paste; a space can be typed in it.
