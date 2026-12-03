# Word Preview

Open a `.docx` file from the workspace or the Open File dialog. Loog shows it in
a read-only editor tab as pages: A4, Letter or whatever size the document uses,
in one continuous column that scrolls with the mouse wheel, the arrow keys or by
dragging the page by a margin or a blank place (a drag that starts on text selects
it). At 100% the first page fits the preview whole, and the other pages are drawn
at the same scale.

The sidebar lists either the **pages** or the **outline**. The outline is the
document's headings (levels 1 to 3, from its heading styles), each with its page
number; the heading you are reading is highlighted as you scroll, and a click
scrolls to a heading. A heading that has subheadings has an arrow beside it that folds or unfolds them.
A document without heading styles has no outline, and its button is dimmed.
In a narrow tab the sidebar opens over the pages and closes after a click.

Move the pointer to the right edge of the preview to show the toolbar. A short
bar at the edge marks where it is. The toolbar hides a moment after the pointer
leaves, and shows once when the file opens. From top to bottom it has: show or
hide the sidebar, switch it between pages and outline, previous page, the
current page over the page count, next page, zoom in, the zoom percentage
(select it to fit the page), zoom out, fit the width or the page, and Find. The
toolbar is left out when the preview is too short to hold it.

| Key | Action |
| --- | --- |
| Wheel, `↑` `↓` | Scroll |
| `Home` `End` | Go to the start or the end |
| `PageUp` `PageDown`, `←` `→` | Previous or next page |
| `Ctrl` + `+` / `-` / `0`, or `Ctrl` + wheel | Zoom in, zoom out, fit the page |
| `+` `-` `0` | The same without `Ctrl` |
| `F` | Fit the width, or the page again |
| `S` | Show or hide the sidebar |
| `O` | Switch the sidebar between the pages and the outline |
| `Ctrl` + `F` | Find |
| `Ctrl` + `A` | Select all the text |
| `Ctrl` + `C` | Copy the selected text |
| `Esc` | Clear the selection |
| `Shift` + `←` `→` | Extend the selection by a character |
| `Ctrl` + `Shift` + `←` `→` | Extend it by a word (`Alt` on macOS) |
| `Shift` + `↑` `↓` | Extend it by a line, in the same column |
| `Shift` + `Home` `End` | Extend it to the start or the end of the line (`Cmd` + `Shift` + `←` `→` on macOS) |
| `Ctrl` + `Shift` + `Home` `End` | Extend it to the start or the end of the document (`Cmd` + `Shift` + `↑` `↓` on macOS) |

## Selecting and copying

Press on text and drag to select it. **Double-click** selects a word and **triple-click**
a paragraph, and dragging after either goes on by words or by paragraphs.
**Shift** with a click extends the selection from where it began. Holding the
pointer above or below the preview while dragging keeps scrolling and selecting,
across pages. A press away from text, or **Esc**, clears the selection. The
selection is tinted over the text.

The keys work the same way: a click on text places a caret that is not drawn, and
**Shift** with the arrow keys, **Home** and **End** moves the end of the selection
that is not fixed, as the table above lists, scrolling to keep it in view. A word
is selected to its end. With nothing selected, **Shift** with an arrow starts at
the top of the view. The keys without **Shift** still scroll and turn the pages.

**Ctrl+C** (**Cmd+C** on macOS) copies the selected text, with a line break between
paragraphs and between the lines of a manual line break, and a tab between the cells
of a table row, so that a table pastes into a spreadsheet. List numbers, headers,
footers and pictures are not part of the copied text. Copying needs a Loog build that takes
copied text from previews. **Ctrl+A** selects all the text of the document.

## Find

With the preview focused, press **Ctrl+F** (**Cmd+F** on macOS) or use the Find
button of the toolbar. Type to search the text of the document, ignoring case.
**Enter** or **↓** goes to the next match and **Shift+Enter** or **↑** to the
previous one; **Esc** closes Find. The count shows the current match and the
number of matches, and the preview tracks up to 10,000 of them. Matches are
tinted on the pages and the current one stands out. Page headers and footers are
not searched. The Find box edits like a text field: click or drag to select,
double-click to select it all, and **Ctrl+C**, **Ctrl+X** and **Ctrl+V** copy,
cut and paste. System input methods, including Chinese Pinyin, update the search
when you confirm the composition.

## What is shown

Paragraphs with their fonts, sizes, colors, bold, italic, underline, strike
through, highlight, alignment, indents, tabs with leaders and line spacing;
numbered and bulleted lists; tables with their column widths, borders, shading,
cells merged across columns, and heading rows that repeat on the next page; pictures (PNG, JPEG,
GIF, BMP, WebP); page headers and footers with page numbers; page breaks and
sections with their own page sizes.

Tracked changes are shown as their final text: an insertion is in and a deletion
is out. Charts, diagrams, shapes, text boxes and pictures in other formats keep
their size on the page and show a stand-in with their description and "not
drawn". Comments, footnotes and endnotes, columns, floating text wrapping, and
right-to-left layout are not shown, and a picture placed freely on a page is
drawn in the line it is anchored to.

Fonts that are not installed are replaced by a similar one, so a line can break
in another place than it does in Word and the page numbers can differ. The
preview is read-only.

The renderer starts when a document is shown and exits when the tab is closed.
This requires a Loog build with file preview protocol 2. Password-protected
files, legacy `.doc` files and archives with more than 128 MiB of document XML
are reported as unavailable. A document is read in full when it opens, and very
long ones are laid out up to 3,000 pages.

## Links

A `loog://open?path=<file>&target=<place>` link opens the file in this preview at a place. The target is `key=value` pairs joined by `&`, each key and value percent-encoded:

| Key | Meaning | Example |
| --- | --- | --- |
| `heading` | the heading as the outline shows it; `n` picks the nth heading of that name | `heading=Scope`, `heading=Notes&n=2` |
| `page` | the page number from 1 | `page=3` |

A heading wins over a page when both are given and the document has the heading. What the document does not have is said in the status bar and the view stays where it was.

Copy Loog Link in the tab menu (or the L key where the preview has a link button) puts a link to the current place on the clipboard.

## Opening as text

The tab's context menu, the file tree's context menu and the command palette offer **Open as Text**, which shows the file as text, and then **Open as Document** to come back. The option is there while this extension is installed and enabled; when it is disabled or removed, the file opens as text. Needs Loog 0.3.306 or later.
