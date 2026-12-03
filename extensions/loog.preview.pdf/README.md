# PDF Preview

Open a PDF file from the workspace or the Open File dialog. Loog opens it in a
read-only editor tab. The pages form one column that scrolls continuously with
the mouse wheel, the arrow keys or by dragging the page. Click a page thumbnail
to go to that page; the thumbnails and the page number follow the page in view.
At 100% the first page fits the preview whole, and the other pages are drawn at
the same scale.

Move the pointer to the right edge of the preview to show the toolbar. A short
bar at the edge marks where it is. The toolbar hides a moment after the pointer
leaves, and shows once when the file opens.
From top to bottom it has: show or hide the page thumbnails, previous page, the
current page over the page count, next page, zoom in, the zoom percentage
(select it to fit the page), zoom out, fit the width or the page, and rotate.
The toolbar is left out when the preview is too short to hold it.

| Key | Action |
| --- | --- |
| Wheel, `↑` `↓` | Scroll |
| `Home` `End` | Go to the start or the end |
| `PageUp` `PageDown`, `←` `→` | Previous or next page |
| `Ctrl` + `+` / `-` / `0`, or `Ctrl` + wheel | Zoom in, zoom out, fit the page |
| `+` `-` `0` | The same without `Ctrl` |
| `F` | Fit the width, or the page again |
| `S` | Show or hide the page thumbnails |
| `R` | Rotate the page by 90 degrees |

The status bar names the file type only.

Preview rendering runs locally, with the bundled PDF.js and the Node.js runtime
extension. Password-protected PDFs are reported as unavailable.

The renderer starts when a PDF preview is displayed. Closing the preview tab
ends its renderer.

Requires Loog 0.3.306 or later.

## Links

A `loog://open?path=<file>&target=<place>` link opens the file in this preview at a place. The target is `key=value` pairs joined by `&`, each key and value percent-encoded:

| Key | Meaning | Example |
| --- | --- | --- |
| `page` | the page number from 1 | `page=5` |

A page the file does not have is said in the status bar and the view stays where it was.

Copy Loog Link in the tab menu (or the L key where the preview has a link button) puts a link to the current place on the clipboard.

## Opening as text

The tab's context menu, the file tree's context menu and the command palette offer **Open as Text**, which shows the file as text, and then **Open as Document** to come back. The option is there while this extension is installed and enabled; when it is disabled or removed, the file opens as text. Needs Loog 0.3.306 or later.
