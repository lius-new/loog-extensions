# Changelog

## 0.2.2

- Follow Loog's current theme in the Word preview controls and around the page while preserving document colors. Requires Loog 0.3.309 or later.

## 0.2.1

- Removed the toolbar button for copying a link to the current place. The **L** shortcut still copies the link.

## 0.2.0

- Added opening at a heading or a page a `loog://` link names (`heading=…`, `n=…`, `page=N`), and copying a link to the place in view, from the tab menu, the **L** key or a button on the toolbar.
- Changed the required Loog version to 0.3.306, which sends the place a link names to a preview and takes the place it reports.

## 0.1.0

- Added read-only `.docx` previews: the pages of a document in one scrolling column, with the document's own page sizes, fonts, paragraphs, lists, tables, pictures, headers and footers.
- Added a sidebar that lists the pages or the outline of headings, with the heading being read highlighted, headings that fold with an arrow that is always shown, and page numbers.
- Added a toolbar at the right edge, marked by a short bar, that appears when the pointer reaches it: the sidebar and the switch between pages and outline, previous and next page, zoom, fit width and Find.
- Added selecting text by dragging, by word with a double-click and by paragraph with a triple-click, with Ctrl+A to select all and Ctrl+C to copy it, a tab between the cells of a table row.
- Added selecting with the keys: Shift with the arrow keys, Home and End extends the selection by character, word, line and to the ends of the line and of the document.
- Added Find, with the box, keys and colours of the CSV preview, over the text of the document.
- Added `Ctrl` with `+`, `-` and `0`, and `Ctrl` with the mouse wheel, to zoom.
- Added **Open as Text** and **Open as Document** for the file, named by the preview's label in the manifest.
