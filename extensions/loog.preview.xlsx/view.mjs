import {colors, fill, text, type} from './chrome.mjs';
import {drawIcon} from './icons.mjs';
import {cellAddress, dimensionsText, readOnlyStatus, TableView} from './table-view.mjs';

const tabsHeight = 29;
const tabsLeft = 46;

export class WorkbookView extends TableView {
  constructor(workbook, size) {
    super(workbook.worksheet(0), size, {toolbarHeight: 28, tabsHeight});
    this.workbook = workbook;
    this.sheet = 0;
    this.firstTab = 0;
    this.positions = new Map();
    this.selected = this.initialCell();
  }

  initialCell() {
    return this.table.rowCount && this.table.columnCount ? {row: 0, column: 0} : null;
  }

  status() {
    const labels = [dimensionsText(this.table.rowCount, this.table.columnCount)];
    const several = this.selectionSize();
    if (several) labels.push('已选 ' + several);
    if (this.zoomText) labels.push(this.zoomText);
    if (this.notice) labels.push(this.notice);
    return readOnlyStatus('XLSX', labels.join(' · '));
  }

  sheetTabs() {
    const tabs = [];
    let x = tabsLeft;
    for (let index = this.firstTab; x < this.size.width && index < this.workbook.sheets.length; index++) {
      const {name} = this.workbook.sheets[index];
      const naturalWidth = Math.max(56, Math.min(148, 20 + name.length * 10));
      const width = Math.min(naturalWidth, this.size.width - x);
      if (tabs.length && width < 32) break;
      tabs.push({index, name, left: x, width});
      x += width;
    }
    return tabs;
  }

  revealSheetTab() {
    if (!this.sheetTabs().some(tab => tab.index === this.sheet)) this.firstTab = this.sheet;
  }

  resize(size) {
    super.resize(size);
    this.revealSheetTab();
  }

  select(index) {
    if (index === this.sheet || !this.workbook.sheets[index]) return false;
    const table = this.workbook.worksheet(index);
    this.positions.set(this.sheet, {x: this.x, y: this.y, selected: this.selected, columns: this.columns});
    this.sheet = index;
    this.revealSheetTab();
    // A sheet comes back with the column widths it was left with.
    const saved = this.positions.get(index);
    this.setTable(table, saved?.columns);
    this.selected = saved ? saved.selected : this.initialCell();
    this.scroll(saved?.x ?? 0, saved?.y ?? 0);
    this.updateFind();
    return true;
  }

  tabsPointer(x) {
    if (x < tabsLeft) return this.select(this.sheet + (x < tabsLeft / 2 ? -1 : 1));
    const tab = this.sheetTabs().find(item => x >= item.left && x < item.left + item.width);
    return tab ? this.select(tab.index) : false;
  }

  paintToolbar(context, {toolbar}) {
    const {width} = this.size;
    if (!toolbar) return;
    fill(context, colors.chrome, 0, 0, width, toolbar);
    fill(context, colors.line, 0, toolbar - 1, width, 1);
    if (toolbar < 19) return;
    const address = this.selected ? cellAddress(this.selected) : '';
    const value = this.selected ? this.table.formula(this.selected) : '';
    const y = toolbar / 2;
    const addressWidth = 54;
    const formulaWidth = 30;
    fill(context, colors.line, addressWidth, 0, 1, toolbar);
    fill(context, colors.line, addressWidth + formulaWidth, 0, 1, toolbar);
    type(context, 11, 600);
    text(context, colors.accent, address, 8, y, addressWidth - 14);
    text(context, colors.muted, 'ƒx', addressWidth + 8, y, formulaWidth - 12);
    type(context, 11);
    text(context, colors.text, value, addressWidth + formulaWidth + 9, y, width - addressWidth - formulaWidth - 16);
  }

  paintTabs(context, {tabs: top}) {
    const {width, height: bottom} = this.size;
    const height = bottom - top;
    if (height <= 0) return;
    fill(context, colors.chrome, 0, top, width, height);
    fill(context, colors.line, 0, top, width, 1);
    if (height < 16) return;

    const y = top + height / 2;
    drawIcon(context, 'left', 14, y, this.sheet > 0 ? colors.text : colors.dim);
    drawIcon(context, 'right', 34, y, this.sheet + 1 < this.workbook.sheets.length ? colors.text : colors.dim);
    for (const {index, name, left, width: tabWidth} of this.sheetTabs()) {
      const selected = index === this.sheet;
      if (selected) {
        fill(context, colors.surface, left, top + 1, tabWidth, height - 1);
        fill(context, colors.accent, left + 1, bottom - 2, tabWidth - 2, 2);
      }
      fill(context, colors.line, left, top, 1, height);
      type(context, 11, selected ? 600 : 400);
      text(context, selected ? colors.text : colors.muted, name, left + 9, y, tabWidth - 16);
    }
  }
}
