# CSV and TSV Preview

Open a `.csv` or `.tsv` file to read it as a table in the editor. Scroll in
either direction with the scrollbars or arrow keys. The header stays in view
when scrolling vertically. Use **First row as headers** for files without a
header row.

The preview accepts UTF-8 and files with a UTF-16 byte-order mark. It supports
quoted separators, escaped quotes, and line breaks inside quoted cells.
Embedded line breaks are indicated within the single-line cells.

The renderer starts when the preview is displayed and exits when the tab is
closed. This extension requires a Loog release with file preview support.
