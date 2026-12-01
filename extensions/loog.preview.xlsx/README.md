# Excel Preview

Open an `.xlsx` file to read its visible worksheets in the editor. Choose a
sheet from the tabs at the bottom and scroll with the wheel, scrollbars, or
arrow keys. Column letters stay visible when scrolling vertically. Select a
cell to see its address and formula or value above the grid.

With the preview focused, press **Ctrl+F** (**Cmd+F** on macOS) to find values
in the current sheet. **Enter** and **Shift+Enter** move through highlights,
and **Esc** closes Find. The preview tracks up to 10,000 matches.
The native status bar shows the current worksheet's dimensions and read-only
status.

The grid shows cell values and number formats, including dates, percentages,
and cached formula results. A formula without a cached result is shown as
formula text when available. The preview is read-only and displays cell data
in a uniform grid. Excel layout, charts, and images are outside its scope.

The renderer starts when the preview is shown and exits when the tab is
closed. Worksheets are parsed when selected. This requires a Loog build with
file preview protocol 2. Encrypted workbooks and archives with more than 128 MiB
of workbook XML are reported as unavailable.
