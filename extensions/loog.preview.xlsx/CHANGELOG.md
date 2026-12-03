# Changelog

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
