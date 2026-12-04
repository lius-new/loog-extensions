# Excel Preview

Open an `.xlsx` file to read its visible worksheets in the editor. Choose a
sheet from the tabs at the bottom and scroll with the wheel, scrollbars, or
arrow keys. Column letters stay visible when scrolling vertically. Select a
cell to see its address and formula or value above the grid.

Columns are fitted to their content when a sheet opens. Drag the right border of
a column letter to change a width, or double-click the border to fit it. Drag
over cells to select a range, click a row number or a column letter to select a
row or a column, and use **Shift** with a click or the arrow keys to extend a
selection. A drag goes on when the pointer leaves the grid or the window.
Select a cell with long text to see it in full in a card next to it. The
scrollbars lie over the grid without taking space from it.

**Ctrl+C** (**Cmd+C** on macOS) copies the selection as tab-separated text, in a
form that pastes into a spreadsheet. **Ctrl++**, **Ctrl+-**, **Ctrl+0** and
**Ctrl** with the wheel change the size of rows, text and columns between 50%
and 300%. Copying needs a Loog build that takes copied text from previews.

With the preview focused, press **Ctrl+F** (**Cmd+F** on macOS) to find values
in the current sheet. **Enter** and **Shift+Enter** move through highlights,
and **Esc** closes Find. The preview tracks up to 10,000 matches. The Find box edits like a text field: click or drag to select, double-click to select it all, and **Ctrl+C**, **Ctrl+X** and **Ctrl+V** copy, cut and paste.
System input methods, including Chinese Pinyin, update the search when you
confirm the composition.
The native status bar shows the current worksheet's dimensions and read-only
status.

The grid shows cell values and number formats, including dates, percentages,
and cached formula results. A formula without a cached result is shown as
formula text when available. The preview is read-only and displays cell data
in a uniform grid. Excel layout, charts, and images are outside its scope.

The renderer starts when the preview is shown and exits when the tab is
closed. This requires a Loog build with file preview protocol 2. Encrypted
workbooks are reported as unavailable.

Workbooks of any size open. A worksheet is read when its tab is first chosen:
its XML is unpacked once into memory, or into a temporary file for a large
sheet (about as large as the XML, removed when the preview closes), and only the
rows on screen are parsed, so a million rows take little more memory than ten.
Find reads every cell of the sheet and takes a few seconds on a sheet that
large.

## Links

A `loog://open?path=<file>&target=<place>` link opens the file in this preview at a place. The target is `key=value` pairs joined by `&`, each key and value percent-encoded:

| Key | Meaning | Example |
| --- | --- | --- |
| `sheet` | the name of a worksheet | `sheet=Sheet1` |
| `cell` | a cell or a range | `cell=B7`, `cell=A1:C9` |

Without `sheet` the worksheet on screen is meant. `row` and `column` as in the CSV preview are read too. What the workbook does not have is said in the status bar.

Copy Loog Link in the tab menu (or the L key where the preview has a link button) puts a link to the current place on the clipboard.

## Opening as text

The tab's context menu, the file tree's context menu and the command palette offer **Open as Text**, which shows the file as text, and then **Open as Spreadsheet** to come back. The option is there while this extension is installed and enabled; when it is disabled or removed, the file opens as text. Needs Loog 0.3.306 or later.
