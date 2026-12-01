# PDF Preview

Open a PDF file from the workspace or the Open File dialog. Loog opens it in a
read-only editor tab. Click a page thumbnail or use the left and right arrow
keys to navigate. Press `+` or `-` to zoom and `0` to fit the page.
The status bar offers the same zoom controls. Select the percentage to fit
the page again.
Preview rendering runs locally, with the bundled PDF.js and the Node.js runtime
extension. Password-protected PDFs are reported as unavailable.

The renderer starts when a PDF preview is displayed. Closing the preview tab
ends its renderer.

Requires a Loog build with file preview protocol 2.
