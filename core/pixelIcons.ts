/**
 * The pixel icons of the parts of a copy (core/copyCondition.ts): a cartridge, its box, a
 * record, its sleeve. Each is a grid of letters, one per pixel, '.' left empty. The games'
 * and consoles' were drawn by mdemauroy (#271).
 *
 * The outline and the dark plastic would vanish on a dark background, so both are CSS
 * variables, lighter under `.dark` and wherever the icon is told it sits on a dark shade.
 */
const PALETTE: Record<string, string> = {
  k: 'var(--px-k)', D: 'var(--px-D)',
  w: '#f5f5f5', g: '#9ca3af', G: '#d1d5db', d: '#4b5563',
  r: '#ef4444', y: '#fde047', Y: '#ca8a04', b: '#60a5fa', B: '#1d4ed8', c: '#22d3ee',
  s: '#e5c49a', S: '#b08850', p: '#c084fc'
};

const SPRITES: Record<string, string[]> = {
  // Anything without a drawing of its own, such as a part a collection added.
  part: ['............', '.kkkkkkk....', '.kGGGGGGk...', '.kGkkGGGGk..', '.kGkkGGGGGk.', '.kGGGGGGGGGk',
    '.kGGGGGGGGGk', '.kGGGGGGGGk.', '.kGGGGGGGk..', '.kGGGGGGk...', '.kkkkkkk....', '............'],
  record: ['....kkkk....', '..kkDDDDkk..', '.kDDdddDDDk.', '.kDdDDDDDDk.', 'kDdDrrrrDDDk', 'kDDDrwwrDDDk',
    'kDDDrwwrDDDk', 'kDDDrrrrDdDk', '.kDDDDDDdDk.', '.kDDDdddDDk.', '..kkDDDDkk..', '....kkkk....'],
  sleeve: ['kkkkkkkkk...', 'kpppppppkk..', 'kppyyyppkDk.', 'kpyyyyypkDDk', 'kpyyyyypkDDk', 'kpyyyyypkrDk',
    'kppyyyppkrDk', 'kpppppppkDDk', 'kbbbbbbbkDDk', 'kbbbbbbbkDk.', 'kbbbbbbbkk..', 'kkkkkkkkk...'],
  disc: ['....kkkk....', '..kkggggkk..', '.kggwwwwggk.', '.kgwwggwwgk.', 'kgwwgkkgwwgk', 'kgwgk..kgwgk',
    'kgwgk..kgwgk', 'kgwwgkkgwwgk', '.kgwwggwwgk.', '.kggwwwwggk.', '..kkggggkk..', '....kkkk....'],
  cartridge: ['.kkkkkkkkkk.', '.kddddddddk.', '.kdwwwwwwdk.', '.kdwbbbbwdk.', '.kdwbBBbwdk.', '.kdwwwwwwdk.',
    '.kddddddddk.', '.kdgdgdgdgk.', '.kddddddddk.', '.kkdddddkkk.', '..kgkgkgk...', '..kkkkkkk...'],
  // A carton box, flap on top.
  box: ['.kkkkkkkkkk.', 'kssssssssssk', 'kkkkkkkkkkkk', 'krrrrrrrrrrk', 'krwwrrrrrrrk', 'krrrryyyrrrk',
    'krrryyyyyrrk', 'krrrryyyrrrk', 'krrrrrrrrrrk', 'kwwwwwwwwwwk', 'krrrrrrrrrrk', 'kkkkkkkkkkkk'],
  // The plastic case of a disc, spine on the left.
  case: ['kkkkkkkkkkkk', 'kDkbbbbbbbbk', 'kDkbccbbbbbk', 'kDkbccbbbbbk', 'kDkbbbbbbbbk', 'kDkbbBBBbbbk',
    'kDkbBBBBBbbk', 'kDkbbbbbbbbk', 'kDkwwwwwwwwk', 'kDkbbbbbbbbk', 'kDkbbbbbbbbk', 'kkkkkkkkkkkk'],
  // The case halfway out of its cardboard cover.
  slipcover: ['kkkkkkkk....', 'kYYYYYYkkkkk', 'kYyyyyYkbbbk', 'kYyyyyYkbcbk', 'kYyyyyYkbcbk', 'kYyyyyYkbbbk',
    'kYyyyyYkbBbk', 'kYyyyyYkbBbk', 'kYyyyyYkbbbk', 'kYyyyyYkwwwk', 'kYYYYYYkkkkk', 'kkkkkkkk....'],
  manual: ['.kkkkkkkkkk.', '.kwwwwwwwwkk', '.kwkkkkkkwkk', '.kwwwwwwwwkk', '.kwkkkkkwwkk', '.kwwwwwwwwkk',
    '.kwkkkkkkwkk', '.kwwwwwwwwkk', '.kwkkkwwwwkk', '.kwwwwwwwwkk', '.kkkkkkkkkkk', '..kkkkkkkkk.'],
  packaging: ['............', '..kkkkkkkk..', '.kSsSsSsSsk.', 'kkkkkkkkkkkk', 'ksssssSssssk', 'ksssssSssssk',
    'ksskkssSsssk', 'ksskkssSsssk', 'ksssssSssssk', 'ksssssSssssk', 'kkkkkkkkkkkk', '............'],
  // A flat 16-bit console, a cartridge in its slot.
  console: ['.....kkkkkk.....', '.....kggggk.....', '.....kgwwgk.....', '..kkkkggggkkkk..', '.kDDkkkkkkkkDDk.',
    'kDDDDDDDDDDDDDDk', 'kDkkkDDDDDDkkkDk', 'kDkrkDDDDDDkgkDk', 'kDkkkDDDDDDkkkDk', 'kDDDDDDDDDDDDDDk',
    'kkkkkkkkkkkkkkkk', '................'],
  cables: ['....kk......', '...kyyk.....', '...kyyk.....', '..kkkkkk....', '..kddddk....', '..kddddk....',
    '...kddk.....', '....kk......', '....kk...kk.', '....kkkkkkk.', '.........kk.', '.........kk.'],
  controllers: ['............', '..kkkkkkkk..', '.kddddddddk.', 'kddkddddrddk', 'kdkkkddrdrdk', 'kddkdddbdddk',
    'kddddddddddk', 'kdddkkkkdddk', 'kddk....kddk', '.kk......kk.', '............', '............'],
  accessories: ['....kkkk....', '...kppppk...', '...kppppk...', '.kkkppppkkk.', 'kppppppppppk', 'kppppppppppk',
    '.kkkppppkkk.', '...kppppk...', '..kppppppk..', '..kppppppk..', '...kkkkkk...', '............'],
  book: ['..kkkkkkkkk.', '.krrrrrrrrk.', 'krrrrrrrrrk.', 'krryyyyyrrk.', 'krrrrrrrrrk.', 'krrryyyrrrk.',
    'krrrrrrrrrk.', 'krrrrrrrrrk.', 'krkkkkkkkkk.', 'kkwwwwwwwwk.', '.kkwwwwwwwk.', '..kkkkkkkkk.'],
  // A dust jacket laid flat, its two flaps folded.
  jacket: ['............', 'kkkkkkkkkkkk', 'kBBkbbbbkBBk', 'kBBkbyybkBBk', 'kBBkbyybkBBk', 'kBBkbbbbkBBk',
    'kBBkbwwbkBBk', 'kBBkbbbbkBBk', 'kBBkbbbbkBBk', 'kkkkkkkkkkkk', '............', '............'],
  meeple: ['....kkkk....', '...kbbbbk...', '...kbbbbk...', '.kkkbbbbkkk.', 'kbbbbbbbbbbk', 'kbbbbbbbbbbk',
    '.kkkbbbbkkk.', '..kbbbbbbk..', '..kbbbbbbk..', '.kbbbkkbbbk.', '.kbbk..kbbk.', '.kkkk..kkkk.'],
  brick: ['............', '............', '.kkkk..kkkk.', '.kyyk..kyyk.', 'kkkkkkkkkkkk', 'kyyyyyyyyyyk',
    'kyyyyyyyyyyk', 'kYYYYYYYYYYk', 'kkkkkkkkkkkk', '............', '............', '............']
};

export const PIXEL_ICONS = Object.keys(SPRITES);

const drawn = new Map<string, string>();

// One path per colour, each run of pixels a rectangle: a page of cards draws hundreds of
// icons, where an element per pixel would weigh it down.
function pathsOf(rows: string[]): string {
  const byColour = new Map<string, string>();
  rows.forEach((line, y) => {
    for (let x = 0; x < line.length;) {
      const letter = line[x]!;
      let end = x + 1;
      while (line[end] === letter) end++;
      if (PALETTE[letter]) byColour.set(letter, `${byColour.get(letter) || ''}M${x} ${y}h${end - x}v1H${x}z`);
      x = end;
    }
  });
  return [...byColour].map(([letter, d]) => `<path style="fill:${PALETTE[letter]}" d="${d}"/>`).join('');
}

/**
 * The markup of one icon, `px` the size of a pixel. Decorative: whoever shows it says in
 * words what it stands for. Only ever made of the grids above, so it is safe unescaped.
 */
export function pixelIcon(name: string, px = 1.25, onDark = false): string {
  const rows = SPRITES[name] || SPRITES.part!;
  const key = `${SPRITES[name] ? name : 'part'}:${Number(px)}:${onDark}`;
  let svg = drawn.get(key);
  if (!svg) {
    const width = Math.max(...rows.map(row => row.length));
    const tones = onDark ? '[--px-k:#a1a1aa] [--px-D:#52525b]'
      : '[--px-k:#111] [--px-D:#2b2f36] dark:[--px-k:#a1a1aa] dark:[--px-D:#52525b]';
    svg = `<svg class="flex-shrink-0 ${tones}" width="${width * Number(px)}" height="${rows.length * Number(px)}" `
      + `viewBox="0 0 ${width} ${rows.length}" shape-rendering="crispEdges" aria-hidden="true">${pathsOf(rows)}</svg>`;
    drawn.set(key, svg);
  }
  return svg;
}
