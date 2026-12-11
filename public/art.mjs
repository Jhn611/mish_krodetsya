const strokes = {
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="m12 12 7-7"/>',
  chart: '<path d="M3 3v17h18M7 16v-4m5 4V7m5 9v-6"/>',
  plug: '<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
  book: '<path d="M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14"/>',
  step: '<path d="m5 5 10 7-10 7zM18 5v14"/>',
  play: '<path fill="currentColor" stroke="none" d="M6 3.8a1 1 0 0 1 1.5-.85l13 8.2a1 1 0 0 1 0 1.7l-13 8.2A1 1 0 0 1 6 20z"/>',
  pause: '<path stroke-width="4" d="M8 5v14m8-14v14"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
  scan: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/><path d="m12 7 5 5-5 5-5-5z"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
  switch: '<path d="m7 10 5 5 5-5"/>',
  expand: '<path d="M14 3h7v7m0-7-7 7M10 21H3v-7m0 7 7-7"/>',
  timer: '<circle cx="12" cy="14" r="7.5"/><path d="M12 14V9M9 2h6m-3 0v3m6 2 2-2"/>',
  terminal: '<path d="m3 6 6 6-6 6m8 0h9"/>',
  sliders:
    '<path d="M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10"/><circle cx="12" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  pin: '<path d="M19 9c0 5-7 12-7 12S5 14 5 9a7 7 0 1 1 14 0z"/><circle cx="12" cy="9" r="2"/>',
  squad: '<circle cx="9" cy="8" r="3"/><path d="M2 20v-2a7 7 0 0 1 14 0v2m0-15a3 3 0 0 1 0 6m3 2q4 1 4 6"/>',
  shuffle: '<path d="M3 6h3q3 0 6 6t6 6h3m-4-4 4 4-4 4M3 18h3q2 0 4-3m4-6q2-3 4-3h3m-4-4 4 4-4 4"/>',
  reset: '<path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>',
  balanced: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  cautious: '<path d="m12 3 8 3v6q0 5-8 10-8-5-8-10V6z"/><path d="m8 12 3 3 5-6"/>',
  evacuate: '<path d="M12 4H4v16h8m2-13 5 5-5 5m-6-5h11"/>',
};
export const icon = (key) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
  (strokes[key] || '') +
  '</svg>';
export function hydrate(root = document) {
  root.querySelectorAll('i[data-i]').forEach((i) => {
    i.innerHTML = icon(i.dataset.i);
  });
}

export const patterns = {
  mouse: [
    '..........AA....',
    '.....AA..AAAA...',
    '....AAAA.AAAA...',
    '..A.AAAAAAAAAA..',
    'A..AAAAAAAA.BAA.',
    'A.AAAAAAAAAAAAAA',
    '.AAAAAAAAAAAAAA.',
    '....AA.....AA...',
  ],
  trophy: [
    '..AAAAAAAAAA..',
    'AAA.AAAAAA.AAA',
    'A.A.AAAAAA.A.A',
    'AA..AAAAAA..AA',
    '.AAA.AAAA.AAA.',
    '......AA......',
    '......AA......',
    '....AAAAAA....',
    '...AAAAAAAA...',
  ],
  bag: [
    '....AA.AA....',
    '....AAAAA....',
    '.....AAA.....',
    '....AAAAA....',
    '..AAAAAAAAA..',
    '.AAAAABAAAAA.',
    'AAAABBBBBAAAA',
    'AAAAAABAAAAAA',
    '.AAAAAAAAAAA.',
    '..AAAAAAAAA..',
  ],
  coins: [
    '.....AAAAAA...',
    '...AABBBBAA...',
    '..AABBBBAAAA..',
    '..AAAAAAAAAA..',
    '...ABBBBAAAAAA',
    'AAA.AAAAAAAAAA',
    'ABBAA.ABBBBBAA',
    'AAAAA.AAAAAAAA',
    'ABBBBAAAAAAAAA',
    'AAAAAAAAA.....',
  ],
  loss: [
    '....AAAAAA....',
    '..AAAAAAAAAA..',
    '.AAAAAAAAAAAA.',
    '.AABBAAAABBAA.',
    '.AABBAAAABBAA.',
    '.AAAAABBAAAAA.',
    '...AAAAAAAA...',
    '...AA.AA.AA...',
  ],
};
export function spriteSvg(pattern) {
  const p = patterns[pattern],
    w = Math.max(...p.map((row) => row.length));
  let blocks = '';
  for (let y = 0; y < p.length; y++)
    for (let x = 0; x < p[y].length; x++) if (p[y][x] === 'A') blocks += `M${x} ${y}h1v1h-1z`;
  return `<svg aria-hidden="true" viewBox="0 0 ${w} ${p.length}" fill="currentColor"><path d="${blocks}"/></svg>`;
}
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
