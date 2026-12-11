# CSV and TSV Preview

Open a `.csv` or `.tsv` file to read it as a table in the editor. Scroll in
either direction with the wheel, the scrollbars or the arrow keys. The header
stays in view when scrolling vertically and always uses the first record.

## Headings and columns

- Click the sort icon at the end of a heading to sort a table with up to
  250,000 data rows: the first click sorts upward, the next downward. A heading
  has no sort icon in a table with more rows.
- Click the name of a heading to select the whole column. **Shift**-click another
  heading to select the columns between, or drag across headings.
- Columns are fitted to their content when the file opens, up to a limit for long
  text. Drag the right border of a heading to change a width, or double-click the
  border to fit the column to its heading and the rows in view.

## Long text

A cell shows one line of its text. Select a cell whose text is longer, or has
line breaks, and the whole text opens in a card next to it, wrapped. Scroll the
card with the wheel while the pointer is over it, and press **Esc** to close it.
A line break inside a cell is drawn as a small icon in the single-line view.

## Selection

- Click a cell, or drag to select a range. **Shift**-click extends the selection
  from the cell it started at. Click a row number to select the row, and the
  corner above the numbers to select everything.
- A drag goes on when the pointer leaves the table, even out of the window: it
  scrolls the table while the pointer is beyond an edge, and also moves a
  scrollbar thumb as far as the pointer goes.
- With a cell selected the arrow keys move the selection and **Shift** with an
  arrow extends it. **Ctrl** with an arrow goes to the edge, **Home** and
  **End** to the ends of the row, **Tab** and **Enter** step through cells.
- **Ctrl+A** selects all, **Ctrl+Space** the column and **Shift+Space** the row.
  **Esc** clears the selection.
- Without a selection the arrow keys scroll.

The status bar shows the address of the selected cell, or the size of a range.

## Copy and zoom

- **Ctrl+C** (**Cmd+C** on macOS) copies the selection as tab-separated text, the
  way a spreadsheet does, so it pastes into one. A cell with a tab, a line break
  or a quote is quoted. Selecting a column or everything copies the heading too.
  The copy stops at 16 MiB, which the status bar says. This needs a Loog build
  that takes copied text from previews.
- **Ctrl++**, **Ctrl+-** and **Ctrl+0**, or **Ctrl** with the wheel, change the
  size of rows, text and columns between 50% and 300% in steps of 10, and go
  back to 100%. The status bar shows the size when it is not 100%.

## Find

With the preview focused, press **Ctrl+F** (**Cmd+F** on macOS) to open Find.
Matches are highlighted in place. Press **Enter** or **Shift+Enter** to move
between them, or **Esc** to close Find. The preview tracks up to 10,000 matches.
The Find box edits like a text field: click to place the caret, drag or use **Shift** with an arrow, **Home** or **End** to select, double-click to select it all, and **Ctrl+C**, **Ctrl+X** and **Ctrl+V** copy, cut and paste (pasting needs a Loog build that offers the clipboard to previews).
The Find box supports system input methods, including Chinese Pinyin. Searches
update when you confirm the composition.

## Scrollbars

The scrollbars lie over the table without taking space from it. A thumb is
rounded and looks stronger while it is pressed.

## Files

The preview accepts UTF-8 and files with a UTF-16 byte-order mark. It supports
quoted separators, escaped quotes, and line breaks inside quoted cells.
Opening a table scans the file in chunks to index its rows. Scrolling reads the
rows in view from the file. Find scans the file for matches.
The native status bar shows data dimensions, encoding, separator and read-only
status.

The renderer starts when the preview is displayed and exits when the tab is
closed. This extension requires a Loog build with file preview protocol 2.

## Links

A `loog://open?path=<file>&target=<place>` link opens the file in this preview at a place. The target is `key=value` pairs joined by `&`, each key and value percent-encoded:

| Key | Meaning | Example |
| --- | --- | --- |
| `row` | the row number shown beside the row, from 1 (row 1 is the heading row); the row of the file, whatever the sorting | `row=100` |
| `column` | the column number from 1, or its letters | `column=3`, `column=C` |

A row alone selects its first cell; a column alone selects that column of the row that is selected. What the table does not have is said in the status bar.

Copy Loog Link in the tab menu (or the L key where the preview has a link button) puts a link to the current place on the clipboard.

## Opening as text

The tab's context menu, the file tree's context menu and the command palette offer **Open as Text**, which shows the file as text, where it can be edited, and then **Open as Table** to come back. The option is there while this extension is installed and enabled; when it is disabled or removed, the file opens as text. Needs Loog 0.3.309 or later.
