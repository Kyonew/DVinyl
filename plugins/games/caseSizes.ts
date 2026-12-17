import type { Box3dGeometry } from './box3d';

/**
 * How big a game's box really is, per platform, in millimetres: what the 3D box and the
 * furniture are drawn from, so a PlayStation 3 case is as thin next to a Mega Drive one as
 * it is in a real shelf.
 *
 * Two things are measured. The box itself, and the paper ScreenScraper has a print of: in
 * a plastic case the sleeve is smaller than the case, by a lot on a Blu-ray one, whose top
 * is a band of bare plastic.
 */

export interface GameBox {
  // Front width, height, and thickness of the spine.
  width: number;
  height: number;
  depth: number;
  // The front's paper: its size, how far down it starts, and how far from the spine.
  paper: { width: number; height: number; top: number; left: number };
  // What shows around the paper, and on the sides nothing is printed on.
  color: string;
  shape: 'case' | 'jewel' | 'box';
  // Radius of the upright edges: a moulded case has none that is sharp.
  round: number;
}

const BLACK = '#17181b';
const CLEAR = '#c3c8ce';
const CARD = '#2b2b2e';

// A DVD case: the sleeve is 183 mm tall and leaves the opening edge bare.
const dvd = (color: string): GameBox => ({
  width: 135, height: 190, depth: 14, color, shape: 'case', round: 4,
  paper: { width: 129.5, height: 183, top: 3.5, left: 0 }
});

// A Blu-ray case: shorter, and the sleeve starts under a band of bare plastic.
const bluray = (color: string): GameBox => ({
  width: 135, height: 171.5, depth: 14, color, shape: 'case', round: 4,
  paper: { width: 128, height: 149, top: 18, left: 0 }
});

// Sega's hinged case, and the Mega Drive's sleeve.
const clamshell: GameBox = {
  width: 128, height: 178, depth: 26, color: BLACK, shape: 'case', round: 0,
  paper: { width: 123, height: 172, top: 3, left: 0 }
};

// Printed card: the picture is the box.
const card = (width: number, height: number, depth: number): GameBox => ({
  width, height, depth, color: CARD, shape: 'box', round: 0,
  paper: { width, height, top: 0, left: 0 }
});

const plastic = (width: number, height: number, depth: number, color: string, paperWidth: number, paperHeight: number): GameBox => ({
  width, height, depth, color, shape: 'case', round: 3,
  paper: { width: paperWidth, height: paperHeight, top: (height - paperHeight) / 2, left: 0 }
});

// A CD case: the booklet sits right of the hinge.
const jewel = (height: number, depth: number, color: string): GameBox => ({
  width: 142, height, depth, color, shape: 'jewel', round: 0,
  paper: { width: 122, height: 120, top: (height - 120) / 2, left: 16 }
});

const nintendoCard = card(181, 127, 31);
const handheldCard = card(126, 126, 23);
const longBox = card(145, 208, 22);

// The boxes each platform's games were sold in, the usual one first. Names are compacted
// (lower case, no punctuation); the ones a source may use are all listed.
const BOXES: [names: string[], boxes: GameBox[]][] = [
  // The European PlayStation case is nearly twice as thick as a CD's.
  [['playstation', 'playstation1', 'ps1', 'psx', 'psone'], [jewel(130, 17, BLACK), jewel(125, 10, BLACK), longBox]],
  [['playstation2', 'ps2'], [dvd(BLACK)]],
  [['playstation3', 'ps3'], [bluray(CLEAR)]],
  [['playstation4', 'ps4'], [bluray('#1c57b8')]],
  [['playstation5', 'ps5'], [bluray('#2a62bd')]],
  [['playstationportable', 'psp'], [plastic(104, 175, 14, CLEAR, 99, 168)]],
  [['playstationvita', 'psvita', 'vita'], [plastic(105, 135, 12, '#1f62b5', 100, 117)]],
  [['xbox'], [dvd('#4c8f3a')]],
  [['xbox360', 'x360'], [dvd('#86b93a')]],
  [['xboxone', 'xboxseries', 'xboxseriesx', 'xboxseriess', 'xboxseriesxs', 'xs'], [bluray('#2f8f3a')]],
  [['nintendoentertainmentsystem', 'nes', 'familycomputer', 'famicom'], [card(127, 180, 24)]],
  [['supernintendoentertainmentsystem', 'supernintendo', 'supernes', 'snes', 'superfamicom'], [nintendoCard, card(127, 181, 31)]],
  [['nintendo64', 'n64'], [nintendoCard, card(127, 181, 31)]],
  [['nintendogamecube', 'gamecube'], [dvd(BLACK)]],
  [['wii', 'nintendowii'], [dvd('#eceeef')]],
  [['wiiu', 'nintendowiiu'], [dvd('#1f9fcb')]],
  [['nintendoswitch', 'switch'], [plastic(104, 170, 10, CLEAR, 99, 161)]],
  [['nintendoswitch2', 'switch2'], [plastic(104, 170, 10, '#c8332f', 99, 161)]],
  [['gameboy', 'gb', 'gameboycolor', 'gbc', 'gameboyadvance', 'gba'], [handheldCard]],
  // Sold in Europe in a thicker case, with room for a Game Boy Advance cartridge.
  [['nintendods', 'ds', 'nds', 'nintendodsi', 'dsi'], [plastic(135, 122, 20, CLEAR, 130, 117), plastic(135, 122, 15, BLACK, 130, 117)]],
  [['nintendo3ds', '3ds', 'newnintendo3ds'], [plastic(135, 122, 12, '#eceeef', 130, 117)]],
  [['segamastersystem', 'mastersystem', 'segamastersystemmarkiii', 'segamarkiii'], [clamshell]],
  [['segamegadrive', 'megadrive', 'segagenesis', 'genesis', 'segamegadrivegenesis', 'megadrivegenesis'], [clamshell]],
  [['sega32x', '32x', 'segamegadrive32x', 'megadrive32x'], [card(128, 179, 26)]],
  [['gamegear', 'segagamegear'], [card(113, 159.5, 25)]],
  [['segacd', 'megacd', 'segamegacd'], [longBox, jewel(125, 10, BLACK)]],
  // The European case, then the American one, then the Japanese.
  [['segasaturn', 'saturn'], [card(132, 203, 17), longBox, jewel(125, 10, BLACK)]],
  [['neogeoaes', 'neogeo'], [card(172, 219, 43)]],
  [['dreamcast', 'segadreamcast'], [jewel(125, 10, CLEAR)]],
  [['atari2600', 'atari5200', 'atari7800'], [card(140, 194, 23)]],
  [['atarijaguar', 'jaguar'], [card(127, 181, 31)]],
  [['turbografx16', 'turbografx16pcengine', 'pcengine'], [card(151, 178, 16), jewel(125, 10, CLEAR)]],
  [['3do', '3dointeractivemultiplayer', 'panasonic3do'], [card(138, 266, 26)]]
];

const BY_NAME = new Map(BOXES.flatMap(([names, boxes]) => names.map(name => [name, boxes] as const)));

const compact = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The boxes of a platform, from any name it goes by ("Sega Mega Drive/Genesis"), or a plain case. */
function boxesOf(platform: unknown): GameBox[] {
  const name = String(platform || '');
  for (const candidate of [name, ...name.split(/[/|()]+/)]) {
    const boxes = BY_NAME.get(compact(candidate));
    if (boxes) return boxes;
  }
  return [dvd(BLACK)];
}

// How far a print may stray from a box's paper and still be that paper. Scans are cut by
// hand, a few percent off; another kind of box is further than this.
const SAME_SHAPE = 0.1;
// ScreenScraper lays many prints on one template per console, whose spine is only roughly
// right: a spine has to be this much thicker than the case to mean several discs.
const THICKER = 1.5;

// The sleeve alone is the rule: the whole front has to fit clearly better to be preferred.
const WHOLE_FRONT_HANDICAP = 0.02;

const offBy = (a: number, b: number) => Math.abs(Math.log(a / b));

/** The box to draw for an item, checked against the proportions of its print if it has one. */
export function boxFor(item: any, print?: Box3dGeometry | null): GameBox {
  const boxes = boxesOf(item?.platform);
  if (!print) return boxes[0]!;

  const ratio = print.front / print.height;
  // Some prints show the whole front, bare plastic included, rather than the sleeve alone.
  const readings = boxes.flatMap(box => [
    { box, off: offBy(ratio, box.paper.width / box.paper.height) },
    { box: { ...box, paper: { width: box.width, height: box.height, top: 0, left: 0 } }, off: offBy(ratio, box.width / box.height) + WHOLE_FRONT_HANDICAP }
  ]);
  const { box: closest, off } = readings.sort((a, b) => a.off - b.off)[0]!;
  if (off > SAME_SHAPE) {
    // Some other packaging: the print is all there is to go by, at the platform's size.
    const usual = boxes[0]!;
    const scale = Math.max(usual.width, usual.height) / Math.max(print.front, print.height);
    const [width, height, depth] = [print.front * scale, print.height * scale, print.spine * scale];
    return { ...card(width, height, depth), color: usual.color };
  }
  const measured = print.spine / print.height * closest.paper.height;
  return { ...closest, depth: measured > closest.depth * THICKER ? measured : closest.depth };
}
