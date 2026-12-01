import {cellAddress, dimensionsText, readOnlyStatus, TableView} from './table-view.mjs';

export class DelimitedView extends TableView {
  constructor(table, size, {format, encoding}) {
    super(table, size, {hasHeader: true});
    this.sortColumn = null;
    this.sortDirection = 1;
    this.fileType = format.toUpperCase();
    this.separator = format === 'tsv' ? '制表符分隔' : '逗号分隔';
    this.encoding = encoding.toUpperCase();
  }

  status() {
    const {rowCount, columnCount} = this.table;
    const labels = [dimensionsText(Math.max(0, rowCount - 1), columnCount), this.encoding, this.separator];
    if (this.selected) labels.push(cellAddress({...this.selected, row: this.table.sourceRow(this.selected.row)}));
    return readOnlyStatus(this.fileType, labels.join(' · '));
  }

  headerPointer(column) {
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
