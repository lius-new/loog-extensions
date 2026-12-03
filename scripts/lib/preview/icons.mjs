// Line icons for the preview chrome, drawn as canvas paths so they do not depend on fonts
// or on the glyphs a font happens to have. Each is centred on (0, 0) in a box of about 10 px.

const paths = {
  up(c) { c.moveTo(-3.5, 1.5); c.lineTo(0, -2); c.lineTo(3.5, 1.5); },
  down(c) { c.moveTo(-3.5, -1.5); c.lineTo(0, 2); c.lineTo(3.5, -1.5); },
  left(c) { c.moveTo(1.5, -3.5); c.lineTo(-2, 0); c.lineTo(1.5, 3.5); },
  right(c) { c.moveTo(-1.5, -3.5); c.lineTo(2, 0); c.lineTo(-1.5, 3.5); },
  close(c) { c.moveTo(-3, -3); c.lineTo(3, 3); c.moveTo(3, -3); c.lineTo(-3, 3); },
  // An arrow with a stem: the column is sorted from small to large (up) or the other way (down).
  'sort-up'(c) { c.moveTo(0, 4); c.lineTo(0, -4); c.moveTo(-3, -1); c.lineTo(0, -4); c.lineTo(3, -1); },
  'sort-down'(c) { c.moveTo(0, -4); c.lineTo(0, 4); c.moveTo(-3, 1); c.lineTo(0, 4); c.lineTo(3, 1); },
  // A line break inside a cell: down, then back to the left, with an arrow head.
  return(c) { c.moveTo(4, -3); c.lineTo(4, 1); c.lineTo(-3, 1); c.moveTo(-1, -1); c.lineTo(-3, 1); c.lineTo(-1, 3); },
  // A database: a drum with two rings.
  database(c) {
    c.moveTo(5, -4.2);
    c.ellipse(0, -4.2, 5, 2, 0, 0, Math.PI * 2);
    c.moveTo(-5, -4.2); c.lineTo(-5, 4.2); c.bezierCurveTo(-5, 5.3, -2.8, 6.2, 0, 6.2); c.bezierCurveTo(2.8, 6.2, 5, 5.3, 5, 4.2); c.lineTo(5, -4.2);
    c.moveTo(-5, 0); c.bezierCurveTo(-5, 1.1, -2.8, 2, 0, 2); c.bezierCurveTo(2.8, 2, 5, 1.1, 5, 0);
  },
  table(c) {
    c.rect(-6, -5, 12, 10);
    c.moveTo(-6, -1.5); c.lineTo(6, -1.5); c.moveTo(-6, 2); c.lineTo(6, 2); c.moveTo(-1.8, -5); c.lineTo(-1.8, 5);
  },
  // An eye: a view shows rows it does not own.
  view(c) {
    c.moveTo(-6.2, 0); c.bezierCurveTo(-4, -4.2, 4, -4.2, 6.2, 0); c.bezierCurveTo(4, 4.2, -4, 4.2, -6.2, 0);
    c.moveTo(1.8, 0); c.arc(0, 0, 1.8, 0, Math.PI * 2);
  },
  // A key: a primary key column. An arrow with a stem: a column that points at another table.
  key(c) { c.moveTo(-1.5, 1.5); c.arc(-3, 3, 2.4, 0, Math.PI * 2); c.moveTo(-1.3, 1.3); c.lineTo(4.5, -4.5); c.moveTo(2.5, -2.5); c.lineTo(4, -1); c.moveTo(0.8, -0.8); c.lineTo(2, 0.4); },
  pointer(c) { c.moveTo(-4.5, 0); c.lineTo(4.5, 0); c.moveTo(1, -3.5); c.lineTo(4.5, 0); c.lineTo(1, 3.5); },
  // A relationship, seen from a table: it points at another one (a dot, then a head), or another one
  // points at it (a head, then a dot).
  refers(c) { c.moveTo(-5.5, 0); c.arc(-4, 0, 1.5, Math.PI, Math.PI * 3); c.moveTo(-2.5, 0); c.lineTo(5, 0); c.moveTo(2, -3); c.lineTo(5, 0); c.lineTo(2, 3); },
  referred(c) { c.moveTo(5.5, 0); c.arc(4, 0, 1.5, 0, Math.PI * 2); c.moveTo(2.5, 0); c.lineTo(-5, 0); c.moveTo(-2, -3); c.lineTo(-5, 0); c.lineTo(-2, 3); },
  lines(c) { c.moveTo(-4.5, -3.5); c.lineTo(4.5, -3.5); c.moveTo(-4.5, 0); c.lineTo(1.5, 0); c.moveTo(-4.5, 3.5); c.lineTo(-1.5, 3.5); },
  bolt(c) { c.moveTo(1.5, -5.5); c.lineTo(-3, 1); c.lineTo(0, 1); c.lineTo(-1.5, 5.5); c.lineTo(3, -1.5); c.lineTo(0, -1.5); c.closePath(); },
  search(c) { c.moveTo(3, -1); c.arc(-1, -1, 4, 0, Math.PI * 2); c.moveTo(2, 2); c.lineTo(5.5, 5.5); },
  plus(c) { c.moveTo(0, -5); c.lineTo(0, 5); c.moveTo(-5, 0); c.lineTo(5, 0); },
  minus(c) { c.moveTo(-5, 0); c.lineTo(5, 0); },
  // Four corners: fit everything in view.
  fit(c) {
    c.moveTo(-5, -2); c.lineTo(-5, -5); c.lineTo(-2, -5); c.moveTo(2, -5); c.lineTo(5, -5); c.lineTo(5, -2);
    c.moveTo(5, 2); c.lineTo(5, 5); c.lineTo(2, 5); c.moveTo(-2, 5); c.lineTo(-5, 5); c.lineTo(-5, 2);
  },
  more(c) { for (const x of [-4.5, 0, 4.5]) { c.moveTo(x, 0); c.lineTo(x + 0.01, 0); } },
  warning(c) {
    c.moveTo(0, -5.5); c.lineTo(6, 5); c.lineTo(-6, 5); c.closePath();
    c.moveTo(0, -1.2); c.lineTo(0, 1.8); c.moveTo(0, 3.3); c.lineTo(0, 3.4);
  },
};

export function drawIcon(context, name, x, y, color, width = 1.4, scale = 1) {
  context.save();
  context.translate(x, y);
  context.scale(scale, scale);
  context.beginPath();
  paths[name](context);
  context.strokeStyle = color;
  context.lineWidth = width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke();
  context.restore();
}
