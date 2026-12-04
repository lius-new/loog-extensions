# SQLite Preview

Open a `.sqlite`, `.sqlite3`, `.db` or `.db3` file to browse its tables and views in the editor. The
file is opened read only by SQLite itself, which comes with Loog's Node runtime, so there is nothing to
install. It is never loaded whole: the preview asks SQLite for the rows in view, so a database of any size
opens at once.

## The window

A **navigator** on the left is a tree. At the top is the file (its name, size and SQLite version), which
opens the **Overview**; below it are the tables and the views with their row counts. The arrow in front of
a table opens it out without showing it, and the table that is shown opens out by itself. An open table
lists its columns with their types (a key marks the primary key, an arrow a column that points to another
table), and below them the tables it points to and the tables that point to it (each with its own
icon), its indexes and its triggers. Press a column to go to it in the grid, where it is lit for a
moment; press a table in that list to open it.
A name that is too long for the navigator, or for a card of the Overview (its name, the column names and
the values shown), runs on to the edge of its room and is cut off there, with no ellipsis; rest the
pointer on it for a moment to see all of it in a tip.
Drag the divider on the navigator's right edge to make it narrower or wider (180 to 480 px, and never so
wide that the page has less than 320 px).
Above the page a header shows where you are: **Back** (also **Alt+←**) returns one step along the way you
came, the name and size of what is shown, and a switch for the page's two views. In a window narrower than
720 px the navigator is replaced by the name in the header, which opens the same list.

If a `-wal` file with changes sits next to the database, a bar at the top says so: those changes are not in
what SQLite reads from the file alone.

## Overview

The Overview shows what the file is (size, SQLite version, encoding, page size, journal mode) and counts of
its tables, views, relationships, indexes and rows, then one **card** for each table and view, the largest
first and the views last. A card has the table's name and row count, its first rows (up to three, with
the first columns), and the tables it points to and that point to it as chips; press the card or a chip
to open that table. A table's count is an estimate (`≈500`, the largest rowid) until it has been counted;
tables with fewer than five million estimated rows are counted one after the other in the background,
larger ones when you open them.

The **Diagram** switch (next to **Cards**) draws each table as a card with its columns and a line for each foreign key, laid
out so that what is referred to is at the left. Press a card to select it and light up what it is connected
to, press twice (or **Open table**) to open it. Drag the background to move, **Ctrl** and the wheel to
zoom around the pointer, the wheel to scroll, **0** or the fit button to fit the window.

## Tables and views

The grid works like the CSV and Excel previews: scroll with the wheel, scrollbars or arrow keys, drag a
heading's border to change a column's width, select cells, rows and columns, **Ctrl+C** to copy as
tab-separated text, **Ctrl++**, **Ctrl+-** and **Ctrl+0** to zoom, and **Ctrl+F** for Find (every row that
is shown, read once from the first to the last; a few seconds for a few million rows). Headings are one line with the column's name; the types are in the
navigator and in the **Schema** view. Select a cell with a long
text to see it in full in a card next to it. NULL and blobs are shown in a fainter colour; a blob is shown
by its size, not its bytes. The **Schema** switch shows the table's `CREATE` statement, its columns,
indexes and what refers to it; a name that is a link opens that table. The **⋯** menu copies the statement
or all rows.

### The filter box

The box above the grid (**Ctrl+L** puts the cursor in it) narrows the rows that are shown. Press
**Enter** to apply what you typed, **Esc** to put back what was applied, and the **×** to clear it.

- Words and numbers, such as `oslo` or `2024`, show the rows with that text in any column, ignoring case.
- Anything with an operator, a quote or a keyword, such as `total > 700 AND status = 'paid'`, is a condition
  that SQLite evaluates as the `WHERE` of the query. If it is wrong, the box shows SQLite's message and
  the grid stays as it was. A condition is one expression: a `;` is refused.

The heading's arrow sorts by that column, upward on the first press and downward on the next. SQLite does the
sorting and counting. On a very large table with no index for the column, that can take a while, and the
preview cannot be used until it is done.

### The record panel

Press a row number, press a cell twice, or press **Ctrl+Enter** on a selected row to see that row in a
panel beside the grid (below it, in a narrow window): every column in full. The panel
follows the selected row, and **Esc** (or its **×**) closes it. Columns that hold a foreign key are drawn
in the accent colour.

- A value that is a foreign key shows the row it points to. Press it to show that record in the panel;
  **Back** at the top of the panel returns, one step at a time.
- **Referenced by** lists the rows of other tables that point to this one, five at a time. Press one to
  show it, **All N →** to open its table filtered to exactly those rows, and **Count** to count them.
- **Show in table** opens the record's table and goes to its row.

A lookup that would read a large table without an index is not done by itself: the panel says so and
waits for **Look up**, because SQLite cannot be interrupted while it reads.

## What it does not do

The preview is read only. It reports a file that is not a SQLite database, is empty or is encrypted as
unavailable. SQLite cannot be interrupted while it works, so there is no progress bar or **Cancel**: while
it counts a very large table, sorts it by a column with no index or looks something up in it, the preview
waits for it and cannot be used. That is why the counts of large tables are not made until you open them.

## Links

A `loog://open?path=<file>&target=<place>` link opens the file in this preview at a place. The target is `key=value` pairs joined by `&`, each key and value percent-encoded:

| Key | Meaning | Example |
| --- | --- | --- |
| `table` | a table or view of the database | `table=orders` |
| `row` | the rowid of a row; a table without rowids and a view are linked by name and column only | `table=orders&row=250` |
| `column` | the name of a column | `table=orders&row=250&column=status` |

The row is the rowid, which stays the same when the rows are sorted or filtered. A link shows the table in its own order, without a filter, with the row selected and the record panel open. What the database does not have is said in the status bar.

Copy Loog Link in the tab menu (or the L key where the preview has a link button) puts a link to the current place on the clipboard.

## Opening as text

The tab's context menu, the file tree's context menu and the command palette offer **Open as Text**, and
then **Open as Database** to come back. The option is there while this extension is installed and enabled.
Needs Loog 0.3.306 or later.
