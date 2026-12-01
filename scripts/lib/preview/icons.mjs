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
