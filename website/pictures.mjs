// Draws the pictures for link previews into static/: node pictures.mjs
// Only needed after a change here or in lookout.svg and cinder.svg. The letters are drawn below, so no font is used.
import { readFileSync } from 'node:fs';
import sharp from 'sharp'; // comes with Next.js

const pictures = {
  og: ['Plugins for', 'Discord Phoenix'],
  'og-plugins': ['All the plugins', 'in one list'],
  'og-developers': ['Make your', 'own plugins'],
  'og-install': ['How to', 'install Cinder'],
};

// Seven rows down to the line, two below it.
const letters = Object.fromEntries(
  `
A .###. #...# #...# ##### #...# #...# #...#
C .###. #...# #.... #.... #.... #...# .###.
D ####. #...# #...# #...# #...# #...# ####.
H #...# #...# #...# ##### #...# #...# #...#
M #...# ##.## #.#.# #.#.# #...# #...# #...#
P ####. #...# #...# ####. #.... #.... #....
a ..... ..... .###. ....# .#### #...# .####
c .... .... .### #... #... #... .###
d ....# ....# .#### #...# #...# #...# .####
e ..... ..... .###. #...# ##### #.... .###.
f ..## .#.. ####. .#.. .#.. .#.. .#..
g ..... ..... .#### #...# #...# #...# .#### ....# .###.
h #.... #.... ####. #...# #...# #...# #...#
i # . # # # # #
k #... #... #..# #.#. ##.. #.#. #..#
l # # # # # # #
n ..... ..... ####. #...# #...# #...# #...#
o ..... ..... .###. #...# #...# #...# .###.
p ..... ..... ####. #...# #...# #...# ####. #.... #....
r .... .... #.## ##.. #... #... #...
s ..... ..... .#### #.... .###. ....# ####.
t .#. .#. ### .#. .#. .#. .##
u ..... ..... #...# #...# #...# #...# .####
w ..... ..... #...# #...# #.#.# #.#.# .#.#.
x ..... ..... #...# .#.#. ..#.. .#.#. #...#
y ..... ..... #...# #...# #...# #...# .#### ....# .###.
`
    .trim()
    .split('\n')
    .map((line) => [line[0], line.slice(2).split(' ')]),
);

function line(text, y) {
  let path = '';
  let x = 0;
  for (const letter of text) {
    if (letter === ' ') {
      x += 3;
      continue;
    }
    const rows = letters[letter];
    rows.forEach((row, down) =>
      [...row].forEach((dot, right) => {
        if (dot === '#') path += `M${x + right} ${y + down}h1v1h-1z`;
      }),
    );
    x += rows[0].length + 1;
  }
  return { path, width: x - 1 };
}

const inside = (svg) => svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '');
const scene = inside(readFileSync('static/lookout.svg', 'utf8'));
const logo = inside(readFileSync('static/cinder.svg', 'utf8'))
  .replaceAll('"letters"', '"logo"')
  .replaceAll('#letters', '#logo');

for (const [name, lines] of Object.entries(pictures)) {
  const dot = 7;
  const words = lines
    .map((text, at) => {
      const { path, width } = line(text, at * 10);
      const left = Math.round((1200 - width * dot) / 2);
      const draw = (down, color) =>
        `<path fill="${color}" d="${path}" transform="translate(${left} ${236 + down}) scale(${dot})"/>`;
      return draw(dot, '#1c1440') + draw(0, '#fff7eb');
    })
    .join('');
  // The scene is 600 x 284 dots, twice as large here, with more of its sky above.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" shape-rendering="crispEdges">
<path fill="#0b102b" d="M0 0h1200v63H0z"/><g transform="translate(0 62) scale(2)">${scene}</g>
<g transform="translate(${600 - 29.5 * 9} 38) scale(9)">${logo}</g>${words}</svg>`;
  const file = `static/${name}.png`;
  const { size } = await sharp(Buffer.from(svg)).png({ compressionLevel: 9, effort: 10 }).toFile(file);
  console.log(file, size);
}
