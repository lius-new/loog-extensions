import {colors, fill, TableView, text} from './table-view.mjs';

const tabsTop = 36;
const tabsHeight = 28;
const tabsLeft = 36;

export class WorkbookView extends TableView {
  constructor(workbook, size) {
    super(workbook.worksheet(0), size, {toolbarHeight: 70});
    this.workbook = workbook;
    this.sheet = 0;
    this.firstTab = 0;
    this.positions = new Map();
  }

  sheetTabs() {
    const tabs = [];
    const end = this.size.width - tabsLeft;
    let x = tabsLeft;
    for (let index = this.firstTab; x < end && index < this.workbook.sheets.length; index++) {
      const {name} = this.workbook.sheets[index];
      const naturalWidth = Math.max(78, Math.min(184, 22 + name.length * 12));
      const width = Math.min(naturalWidth, end - x);
      if (tabs.length && width < 38) break;
      tabs.push({index, name, left: x, width});
      x += width + 3;
    }
    return {tabs, end, more: (tabs.at(-1)?.index ?? this.firstTab) + 1 < this.workbook.sheets.length};
  }

  select(index) {
    if (index === this.sheet) return false;
    const table = this.workbook.worksheet(index);
    this.positions.set(this.sheet, {x: this.x, y: this.y});
    this.table = table;
    this.sheet = index;
    const {x, y} = this.positions.get(index) ?? {x: 0, y: 0};
    this.scroll(x, y);
    return true;
  }

  toolbarPointer(x, y) {
    if (y < tabsTop || y >= tabsTop + tabsHeight) return false;
    const {tabs, end, more} = this.sheetTabs();
    if (x < tabsLeft && this.firstTab > 0) {
      this.firstTab--;
      return true;
    }
    if (x >= end && more) {
      this.firstTab++;
      return true;
    }
    const tab = tabs.find(item => x >= item.left && x < item.left + item.width);
    return tab ? this.select(tab.index) : false;
  }

  paintToolbar(context, {toolbar, dataRows}) {
    const {width} = this.size;
    const name = this.workbook.sheets[this.sheet].name;
    const rows = dataRows.toLocaleString('en-US');
    const columns = this.table.columnCount.toLocaleString('en-US');
    text(context, colors.text, `${name}  ·  ${rows} rows  ·  ${columns} columns`, 12, Math.min(18, toolbar / 2), width - 24);
    if (toolbar < tabsTop + tabsHeight) return;

    const {tabs, end, more} = this.sheetTabs();
    if (this.firstTab > 0) text(context, colors.accent, '‹', 14, tabsTop + tabsHeight / 2, 14);
    if (more) text(context, colors.accent, '›', end + 12, tabsTop + tabsHeight / 2, 14);
    for (const {index, name: tabName, left, width: tabWidth} of tabs) {
      const selected = index === this.sheet;
      fill(context, selected ? '#2c493f' : colors.even, left, tabsTop, tabWidth, tabsHeight);
      if (selected) fill(context, '#88d9ab', left, tabsTop + tabsHeight - 2, tabWidth, 2);
      text(context, selected ? '#e0f8e9' : colors.muted, tabName, left + 10, tabsTop + tabsHeight / 2, tabWidth - 20);
    }
  }
}
