# CSV and TSV Preview

Open a `.csv` or `.tsv` file to read it as a table in the editor. Scroll in
either direction with the scrollbars or arrow keys. The header stays in view
when scrolling vertically and always uses the first record. Click a column
heading to sort a table with up to 250,000 data rows.

With the preview focused, press **Ctrl+F** (**Cmd+F** on macOS) to open Find.
Matches are highlighted in place. Press **Enter** or **Shift+Enter** to move
between them, or **Esc** to close Find. The preview tracks up to 10,000 matches.

The preview accepts UTF-8 and files with a UTF-16 byte-order mark. It supports
quoted separators, escaped quotes, and line breaks inside quoted cells.
Embedded line breaks are indicated within the single-line cells.
The native status bar shows data dimensions, encoding, separator and read-only
status. It also shows the address of the selected cell.

The renderer starts when the preview is displayed and exits when the tab is
closed. This extension requires a Loog build with file preview protocol 2.
