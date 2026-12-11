# Changelog

## 0.2.2

- Follow Loog's current theme in the SQLite navigator, overview, diagram, schema, and data grid, including when the preview is already open. Requires Loog 0.3.309 or later.

## 0.2.1

- Removed the limit of 200,000 rows on Find. It now looks through every row that is shown, reading them once instead of block by block, so a search through a table of millions of rows takes seconds and does not slow down the further it goes.

## 0.2.0

- Added opening at a table, row and column a `loog://` link names (`table=…&row=…&column=…`), and copying a link to the selected row or column from the tab menu.
- Changed the required Loog version to 0.3.306, which sends the place a link names to a preview and takes the place it reports.

## 0.1.0

- Added read-only previews of SQLite files (`.sqlite`, `.sqlite3`, `.db`, `.db3`): a navigator with the
  tables and views, rows read in blocks from the file as they are scrolled to, never loaded whole.
- Added a navigator tree in which a table opens out into its columns with their types, what it points
  to and what points to it, its indexes and its triggers; pressing a column goes to it in the grid.
  Column headings show only the name, the navigator's width can be dragged, and a name that is too long, in the navigator or on an Overview card, is cut off at the edge of its room and shown in full in a tip.
- Added a filter box that takes text to find in every column or a condition SQLite evaluates, with
  the engine's own message when a condition is wrong, and sorting by a heading.
- Added an Overview with the file's facts and a card for each table and view (row count, first rows,
  the tables it is related to), and a Diagram of the tables with a line for each foreign key.
- Added a record panel for a row with links along foreign keys, the rows that refer to it, Back and
  Show in table, and a Schema view of a table with its statement, columns, indexes and references.
- Added Back along the way you came, and a notice when a write-ahead log sits next to the file.
- Added NULL and blobs shown for what they are, the table's row count in the native status bar, and
  the grid's selection, copy, column widths, zoom, Find and expanded card for long text.
