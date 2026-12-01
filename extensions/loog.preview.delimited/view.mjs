import {colors, fill, TableView, text} from './table-view.mjs';

export class DelimitedView extends TableView {
  constructor(table, format, size) {
    super(table, size, {hasHeader: true});
    this.format = format;
  }

  button() {
    const width = Math.min(168, Math.max(24, this.size.width - 16));
    return {width, left: Math.max(0, this.size.width - width - 8)};
  }

  toolbarPointer(x, y, {toolbar}) {
    const {left, width} = this.button();
    if (!this.table.rowCount || x < left || x >= left + width || y < 7 || y >= toolbar - 7) return false;
    this.hasHeader = !this.hasHeader;
    this.scroll(this.x, 0);
    return true;
  }

  paintToolbar(context, {toolbar, dataRows}) {
    const {left, width} = this.button();
    text(context, colors.text,
      `${this.format.toUpperCase()}  ·  ${dataRows.toLocaleString('en-US')} rows  ·  ${this.table.columnCount.toLocaleString('en-US')} columns`,
      12, toolbar / 2, left - 22);
    if (this.table.rowCount && toolbar >= 26) {
      fill(context, colors.header, left, 7, width, toolbar - 14);
      fill(context, this.hasHeader ? colors.accent : colors.thumb, left + 8, Math.floor(toolbar / 2) - 4, 8, 8);
      text(context, colors.headerText, 'First row as headers', left + 23, toolbar / 2, width - 29);
    }
  }
}
