import {cellAddress, dimensionsText, readOnlyStatus, TableView} from './table-view.mjs';

export class DelimitedView extends TableView {
  constructor(table, size, {format, encoding, colors}) {
    super(table, size, {hasHeader: true, colors});
    this.sortColumn = null;
    this.sortDirection = 1;
    this.fileType = format.toUpperCase();
    this.separator = format === 'tsv' ? '制表符分隔' : '逗号分隔';
    this.encoding = encoding.toUpperCase();
  }

  status() {
    const {rowCount, columnCount} = this.table;
    const labels = [dimensionsText(Math.max(0, rowCount - 1), columnCount), this.encoding, this.separator];
    const several = this.selectionSize();
    if (several) labels.push('已选 ' + several);
    else if (this.selected) labels.push(cellAddress({...this.selected, row: this.table.sourceRow(this.selected.row)}));
    if (this.zoomText) labels.push(this.zoomText);
    if (this.notice) labels.push(this.notice);
    return readOnlyStatus(this.fileType, labels.join(' · '));
  }

  /** Sorting reorders the rows on screen; a link names the row of the file. */
  displayRow(record) {
    if (record === 0 || !this.table.order) return record;
    const at = this.table.order.findIndex(item => item.row === record);
    return at < 0 ? -1 : at + 1;
  }

  /** Every heading has a sort icon, unless there are too many rows to sort. */
  canSort() {
    return this.table.sortable;
  }

  /** The sort icon of a heading: a first press sorts upward, the next downward. */
  sortPointer(column) {
    const direction = this.sortColumn === column ? -this.sortDirection : 1;
    if (!this.table.sort(column, direction)) return false;
    this.sortColumn = column;
    this.sortDirection = direction;
    this.selected = null;
    this.scroll(this.x, 0);
    this.updateFind();
    return true;
  }
}
