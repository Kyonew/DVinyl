import express from 'express';
import { db } from '../db';
import { isDuplicateError } from '../db/errors';
import { and, eq, idOf, isId, isIn, ne } from '../db/query';
import { requireAuth, requireCollectionRole } from '../../middleware/authMiddleware';
import { visibilityFilter } from '../../utils/visibilityHelper';
import { clearShelfItems, resolveShelfLocation } from '../shelfStore';
import {
  locationKey, normalizeLocationName, findDuplicateCellKey, fitGrid,
  MAX_FURNITURE_COLUMNS, MAX_FURNITURE_ROWS
} from '../../utils/shelfHelpers';

const router = express.Router();

// One move can only ever be as large as the page that selected the items, and the
// collection page caps itself at 200 per page.
const MAX_MOVE = 500;

// Long enough for "Bibliotheque du salon", short enough to stay readable on a cell.
const MAX_NAME = 60;

const cleanName = (value: unknown) => normalizeLocationName(value).slice(0, MAX_NAME);
const clamp = (value: any, min: number, max: number, fallback: number) => {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

/** The piece of furniture named by :id, if it belongs to the caller's own collection. */
async function ownFurniture(req: any, res: any) {
  const id = req.params.id;
  if (!isId(id)) return null;
  return db.furniture.findOne(and(eq('_id', id), eq('collection', idOf(res.locals.activeCollectionId))), { defaults: true });
}

/**
 * Puts items away, or takes them off their shelf.
 *
 * The one endpoint behind every "file this somewhere" gesture: the bulk action on the
 * collection page today, and a spine dragged onto a compartment later. Both hand it the
 * same thing, a list of items and the name of a place.
 */
router.post('/shelf/move', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) {
      return res.status(400).json({ success: false, error: 'no_active_collection' });
    }

    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const valid = ids
      .filter(isId)
      .slice(0, MAX_MOVE);

    if (valid.length === 0) {
      return res.status(400).json({ success: false, error: 'no_items' });
    }

    // An empty name is a legitimate destination: it is how something is taken back off
    // its shelf and into the reserve.
    const location = await resolveShelfLocation(activeCollectionId, req.body?.location);

    // Scoped to the active collection, like every other item mutation: an id belonging
    // to a collection the caller is merely a member of elsewhere moves nothing, nor does
    // an item hidden from them.
    const result = await db.items.updateMany(
      and(isIn('_id', valid), eq('collection', idOf(activeCollectionId)), visibilityFilter(res.locals.isCollectionAdmin, res.locals.settings)),
      { set: { location } }
    );

    res.json({ success: true, moved: result.modified, matched: result.matched, location });
  } catch (err: any) {
    console.error('Shelf move error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

/**
 * Builds a new, empty piece of furniture for the collection.
 */
router.post('/shelf/furniture', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) return res.status(400).json({ success: false, error: 'no_active_collection' });

    const name = cleanName(req.body?.name);
    if (!name) return res.status(400).json({ success: false, error: 'name_required' });

    const count = await db.furniture.count(eq('collection', idOf(activeCollectionId)));
    const { columns, rows } = fitGrid(4);

    const created = await db.furniture.create({
      collection: activeCollectionId,
      name,
      layout: req.body?.layout === 'rows' ? 'rows' : 'cubes',
      columns,
      rows,
      order: 100 + count,
      cells: [],
      createdBy: req.user._id
    });

    res.json({ success: true, id: String(created._id) });
  } catch (err: any) {
    console.error('Furniture create error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

/**
 * Saves a piece of furniture whole: its shape, and the shelves in it.
 *
 * Cells arrive in reading order and carry no coordinates; the grid is derived from the
 * order and the column count, so a compartment cannot be placed outside its own
 * furniture and changing the width simply reflows it.
 *
 * `from` on a cell is the key it had before, which is what tells a rename apart from a
 * shelf being removed and another created. A renamed shelf takes its items with it.
 */
router.post('/shelf/furniture/:id', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const furniture = await ownFurniture(req, res);
    if (!furniture) return res.status(404).json({ success: false, error: 'not_found' });

    const name = cleanName(req.body?.name);
    if (!name) return res.status(400).json({ success: false, error: 'name_required' });

    const columns = clamp(req.body?.columns, 1, MAX_FURNITURE_COLUMNS, furniture.columns);
    const incoming = Array.isArray(req.body?.cells) ? req.body.cells : [];

    const cells: any[] = [];
    for (const raw of incoming) {
      const cellName = cleanName(raw?.name);
      const key = locationKey(cellName);
      // A shelf with no name is not a shelf. Dropped rather than refused, so an empty
      // row left in the form does not cost the user the whole save.
      if (!key) continue;

      cells.push({
        name: cellName,
        key,
        row: Math.floor(cells.length / columns),
        column: cells.length % columns,
        capacity: clamp(raw?.capacity, 0, 100000, 0),
        from: typeof raw?.from === 'string' ? raw.from : null
      });
    }

    const duplicate = findDuplicateCellKey(cells);
    if (duplicate) return res.status(409).json({ success: false, error: 'duplicate_shelf', shelf: duplicate });

    // The unique index would catch this too, but only as a write failure with nothing to
    // tell the user. Named here, before anything is touched.
    const elsewhere = await db.furniture.findOne(and(
      eq('collection', idOf(res.locals.activeCollectionId)),
      ne('_id', idOf(furniture._id)),
      isIn('cells.key', cells.map(c => c.key))
    ), { fields: ['name', 'cells.key'] });
    if (elsewhere) {
      return res.status(409).json({ success: false, error: 'shelf_elsewhere', furniture: (elsewhere as any).name });
    }

    // Read off the stored cells before they are replaced: a shelf that changed name has
    // to take the items standing on it along, and they only know the old name.
    const storedByKey = new Map((furniture.cells as any[]).map((cell: any) => [cell.key, cell]));
    const renames = cells
      .map(cell => ({ before: cell.from ? storedByKey.get(cell.from) : null, after: cell.name }))
      .filter(entry => entry.before && entry.before.name !== entry.after) as { before: any; after: string }[];

    furniture.name = name;
    furniture.layout = req.body?.layout === 'rows' ? 'rows' : 'cubes';
    furniture.columns = columns;
    // Tall enough to hold what it was given, whatever the form asked for: a compartment
    // must never end up below its own furniture's floor.
    furniture.rows = Math.min(
      MAX_FURNITURE_ROWS,
      Math.max(clamp(req.body?.rows, 1, MAX_FURNITURE_ROWS, furniture.rows), Math.ceil(cells.length / columns) || 1)
    );
    furniture.cells = cells.map(({ from, ...cell }) => cell) as any;
    await db.furniture.updateOne(eq('_id', idOf(furniture._id)), {
      set: { name: furniture.name, layout: furniture.layout, columns: furniture.columns, rows: furniture.rows, cells: furniture.cells }
    }, { validate: true });

    // A shelf removed from the list is only taken off the furniture, unless the caller
    // asked for what stood on it to be taken off as well. Either way the items end up in
    // the reserve; asked, they also stop naming a place nobody builds again.
    let cleared = 0;
    const clearRemoved = req.body?.clearRemoved === true;
    if (clearRemoved) {
      const kept = new Set(cells.flatMap(cell => [cell.key, cell.from].filter(Boolean)));
      const removed = [...storedByKey.keys()].filter(key => !kept.has(key));
      cleared = await clearShelfItems(res.locals.activeCollectionId, removed);
    }

    // One pass, so a pair of shelves swapping names cannot see each other's work: run in
    // sequence, "A becomes B" then "B becomes A" would land everything on A.
    let moved = 0;
    if (renames.length > 0) {
      moved = await db.items.remapValues(
        eq('collection', idOf(res.locals.activeCollectionId)),
        'location',
        renames.map(r => [r.before.name, r.after])
      );
    }

    res.json({ success: true, renamed: renames.length, moved, ...(clearRemoved ? { cleared } : {}) });
  } catch (err: any) {
    if (isDuplicateError(err)) {
      return res.status(409).json({ success: false, error: 'duplicate_shelf' });
    }
    console.error('Furniture save error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

/**
 * Takes a piece of furniture away. By default the items that stood in it are left alone:
 * nothing points at them any more, so they show up in the reserve, still saying where
 * they used to be, and building the same shelf again puts them straight back on it.
 * With `clearItems` they are taken off it too, and the place is forgotten.
 */
router.post('/shelf/furniture/:id/delete', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const furniture = await ownFurniture(req, res);
    if (!furniture) return res.status(404).json({ success: false, error: 'not_found' });

    await db.furniture.deleteOne(eq('_id', idOf(furniture._id)));

    if (req.body?.clearItems === true) {
      const keys = (furniture.cells as any[]).map((cell: any) => cell.key);
      const cleared = await clearShelfItems(res.locals.activeCollectionId, keys);
      return res.json({ success: true, cleared });
    }
    res.json({ success: true });
  } catch (err: any) {
    console.error('Furniture delete error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

/**
 * Forgets a place no furniture holds: the items still naming it lose their location and
 * stay in the reserve. Refused for a shelf that exists, which is emptied by moving its
 * items or removing it from its furniture instead.
 */
router.post('/shelf/forget', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    if (!activeCollectionId) return res.status(400).json({ success: false, error: 'no_active_collection' });

    const key = locationKey(req.body?.key);
    if (!key) return res.status(400).json({ success: false, error: 'bad_request' });

    if (await db.furniture.exists(and(eq('collection', idOf(activeCollectionId)), eq('cells.key', key)))) {
      return res.status(409).json({ success: false, error: 'shelf_exists' });
    }

    const cleared = await clearShelfItems(activeCollectionId, [key]);
    res.json({ success: true, cleared });
  } catch (err: any) {
    console.error('Shelf forget error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

/**
 * Carries one shelf, with everything on it, to another piece of furniture.
 *
 * Its own endpoint rather than two saves: the shelf must never exist in both pieces at
 * once, nor in neither. The items are not touched at all, since the shelf keeps its
 * name and they only ever refer to it by that.
 */
router.post('/shelf/cell/move', requireAuth, requireCollectionRole('editor'), async (req: any, res: any) => {
  try {
    const activeCollectionId = res.locals.activeCollectionId;
    const key = locationKey(req.body?.key);
    const targetId = req.body?.to;

    if (!key || !isId(targetId)) {
      return res.status(400).json({ success: false, error: 'bad_request' });
    }

    const [source, target] = await Promise.all([
      db.furniture.findOne(and(eq('collection', idOf(activeCollectionId)), eq('cells.key', key)), { defaults: true }),
      db.furniture.findOne(and(eq('_id', targetId), eq('collection', idOf(activeCollectionId))), { defaults: true })
    ]);
    if (!source || !target) return res.status(404).json({ success: false, error: 'not_found' });
    if (String(source._id) === String(target._id)) return res.json({ success: true, moved: false });

    const cell = (source.cells as any[]).find((c: any) => c.key === key);
    source.cells = (source.cells as any[]).filter((c: any) => c.key !== key) as any;
    // Repacked, so removing a shelf from the middle does not leave a gap behind it.
    (source.cells as any[]).forEach((c: any, index: number) => {
      c.row = Math.floor(index / source.columns);
      c.column = index % source.columns;
    });

    const at = (target.cells as any[]).length;
    (target.cells as any[]).push({
      name: cell.name,
      key: cell.key,
      capacity: cell.capacity,
      row: Math.floor(at / target.columns),
      column: at % target.columns
    });
    if (Math.floor(at / target.columns) + 1 > target.rows) {
      target.rows = Math.min(MAX_FURNITURE_ROWS, Math.floor(at / target.columns) + 1);
    }

    // The source first: while both hold the shelf, the unique index would refuse the
    // second write and leave the move half done.
    await db.furniture.updateOne(eq('_id', idOf(source._id)), { set: { cells: source.cells } }, { validate: true });
    await db.furniture.updateOne(eq('_id', idOf(target._id)), { set: { cells: target.cells, rows: target.rows } }, { validate: true });

    res.json({ success: true, moved: true });
  } catch (err: any) {
    console.error('Shelf move between furniture error:', err.message);
    res.status(500).json({ success: false, error: 'server_error' });
  }
});

export default router;
