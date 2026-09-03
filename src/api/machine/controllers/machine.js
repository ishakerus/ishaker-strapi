'use strict';

/**
 * machine controller — custom action `catalog`.
 *
 * GET /api/machines/:serial/catalog  (Authorization: Bearer <CATALOG_TOKEN>)
 *
 * Serves the machine's product catalog in the EXACT telemetry
 * `baseIngredientRequestExportTopic` (Telemetry.DataBaseExport.DataBaseResponse)
 * JSON shape, consumed by the patched CommonCode.FleetCatalog through the
 * unchanged ProcessFullDataBaseResponse -> ConvertFullAnswerToDataBase path.
 *
 * Hard requirements of ConvertFullAnswerToDataBase (products silently skipped
 * otherwise): cellCategory.name in {Powder, Concentrate, Порошок, Концентрат};
 * view, taste, components non-null; dosages = 4 CustomFormField entries
 * (DrinkVolume/Water/Product/ConversionFactor) with STRING values.
 *
 * Scoping: serial -> machine -> machine.product_lines. Product lines must be
 * explicitly assigned; client ownership alone never deploys a catalog.
 *
 * Components table: quantities are recalculated PER CUP server-side
 * (qty * dosage.product / serving_qty, smart-rounded) and componentOnAmount is
 * set to dosage.product, so the kiosk's own scaling
 * (qty * Product / ComponentOnAmount) is the identity for a full cup and
 * scales the small cup proportionally.
 */

const crypto = require('crypto');
const { createCoreController } = require('@strapi/strapi').factories;

const CATEGORY = { powder: { id: 1, name: 'Powder' }, concentrate: { id: 2, name: 'Concentrate' } };
const PURPOSE = { milkshake: { id: 1, name: 'Milkshake' }, 'sport nutrition': { id: 2, name: 'Sport nutrition' } };

// Planogram-only: the container path compares cellCategory.name to the RUSSIAN
// "Порошок" to pick ProductCondition.Dry — anything else becomes Syrup. This is
// a DIFFERENT check from the English CATEGORY above, which feeds /catalog's
// database path. Do not merge the two.
const CELL_CATEGORY = {
  powder: { id: 1, name: 'Порошок' },
  concentrate: { id: 2, name: 'Концентрат' },
};


// Smart rounding (port of the portal's R()). strength 1..3; >=4 or bad input -> 0.
function R(amount, strength = 1) {
  if (!amount || typeof amount !== 'number' || !isFinite(amount) || strength >= 4) return 0;
  const s = 4 - strength;
  if (amount > 100 && s < 3) {
    const digits = amount.toFixed(0).length - 1;
    let res = +(+(amount / 10 ** digits).toFixed(6 - s) * 10 ** digits).toFixed(0);
    if (strength === 3) res = Math.ceil(amount / 10 ** digits) * 10 ** digits;         // 885 -> 1000
    if (strength === 2) res = Math.round(amount / 10 ** (digits - 1)) * 10 ** (digits - 1); // 885 -> 900
    return res;
  }
  const order = -Math.floor(Math.log10(amount / 10 ** s));
  return +amount.toFixed(order < 0 ? 0 : order);
}

const stem = (f) => String(f || '').replace(/\.[^.]+$/, '');
const slug = (n) => String(n || '').toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '');
const media = (rel) => (rel && rel.data ? rel.data.attributes || rel.data : rel) || null;

// Upload URLs are stored relative ("/uploads/x.png") by the local provider. A kiosk has
// no idea what host that is, so anything handed to a machine gets the public base
// (config server.url / PUBLIC_URL) glued on.
const mediaUrl = (u) => {
  if (!u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(strapi.config.get('server.url') || '').replace(/\/+$/, '');
  return base + (u.startsWith('/') ? u : '/' + u);
};

// Machine cup folder key, shipped as planogram sportPit.name and catalog cup name:
// explicit media_key wins, else the cup's own image stem minus a leading "cup-", else
// the splash frame prefix, else the name slug. MUST stay identical to cup_key() in
// load_product_media.py, which creates the folders this string points at.
//
// The splash prefix used to come first. That held while every cup owned an animation
// named after it (bcaa_splash_01.png), and broke when the shared "Color ..." splashes
// arrived: they are all cut from one source whose frames are sport-water_splash_NN.png,
// so 93 of 95 cups collapsed onto the key "sport-water" and no cup choice a client made
// could ever reach the screen. The pusher renames frames to <key>_splash_NN.png anyway,
// so reading the source frame names was deriving the key from something we discard.
// A key is only usable if it can be a folder name; the pusher applies the same test, and
// the two must reject the same strings or they stop pointing at each other.
const VALID_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function cupKey(cup) {
  if (!cup) return 'default';
  const explicit = (cup.media_key || '').trim();
  if (VALID_KEY.test(explicit)) return explicit;
  if (cup.image && cup.image.name) {
    const k = stem(cup.image.name).replace(/^cup-/, '');
    if (VALID_KEY.test(k)) return k;
  }
  const frames = cup.default_splash && cup.default_splash.images;
  const first = Array.isArray(frames) && frames[0];
  if (first && /_splash_\d+/.test(first.name)) {
    const k = first.name.split('_splash_')[0];
    if (VALID_KEY.test(k)) return k;
  }
  return slug(cup.name);
}

function brandKey(brand) {
  if (brand.logo && brand.logo.name) return stem(brand.logo.name).replace(/-logo$/, '');
  return slug(brand.name);
}

function productKey(p) {
  if (p.media_key) return p.media_key;
  if (p.custom_main && p.custom_main.name) return stem(p.custom_main.name);
  if (p.taste && p.taste.main && p.taste.main.name) return stem(p.taste.main.name);
  return slug(p.name);
}

// PLANOGRAM ONLY. The consuming C# drops this value straight into Taste's
// MediaKey slot, and MediaKey WINS over Name in every media accessor
// (Tastes/<key>/<key>.png, cicle-<key>.png, <key>_splash/taste-<key>_NN.png).
// A Strapi taste NAME is never a valid key: all 168 are Title Case, and 123 of
// them differ from the filename by more than case ("Apple Pie" -> apple-pie,
// "Banana Milkshake" -> banana_milkshake). The uploaded FILENAME stem is the
// convention the machine folders were built from, so derive from that — same
// rule productKey() already uses.
function tasteMediaKey(p) {
  if (p.taste && p.taste.main && p.taste.main.name) return stem(p.taste.main.name);
  return productKey(p);
}

// PLANOGRAM ONLY. The value the C# drops into Taste.Name. That field is BOTH the
// localization key ("Taste.<name>") and, when the key is missing, what the screen
// actually prints -- MissingKeyFallback() strips the "Taste." prefix and returns the
// rest. Media never uses it; media comes from `taste.name` (tasteMediaKey) below.
//
// So this must NOT be changed for tastes that have a Strapi taste relation:
// Localization/Taste.csv was generated from the same uploaded-filename convention
// tasteMediaKey() uses, and 123 of the 168 known tastes differ from their filename by
// more than case. Sending a real name for those would lose both the translated label
// and the TasteAnalog colour that Taste.color reads from the same row.
//
// A product created in the portal has no taste relation, so its key can never match a
// CSV row and the screen just prints the key. There, the product's own name beats a
// filename stem -- which is how a re-uploaded "mango-sherbet2.png" ended up on screen
// as "mango-sherbet2" instead of "Mango Sherbet" (machine 25011718, 2026-08-08).
function tasteDisplayKey(p) {
  if (p.taste && p.taste.main && p.taste.main.name) return tasteMediaKey(p);
  return p.name || tasteMediaKey(p);
}

function dosageFields(d) {
  const v = (x, fb) => String(x === null || x === undefined ? fb : x);
  const src = d || {};
  return [
    { description: 'Объём готового напитка', key: 'DrinkVolume', name: 'Объём напитка', type: 'NUMBER', value: v(src.full_drink_volume, 300) },
    { description: 'Вода', key: 'Water', name: 'Вода', type: 'NUMBER', value: v(src.water, 270) },
    { description: 'Продукт', key: 'Product', name: 'Продукт', type: 'NUMBER', value: v(src.product, 30) },
    { description: 'Фактор пересчёта', key: 'ConversionFactor', name: 'Фактор пересчёта', type: 'NUMBER', value: v(src.conversion_factor, 4) },
  ];
}


// Only prices the kiosk accepts survive: price > 0 AND volume >= 50. A product
// that ends up with zero usable prices aborts the ENTIRE cellStore answer
// downstream (TelemetryMessage.DataError), so such cells are dropped instead.
//
// Volumes ship as INTEGERS. The kiosk deserialises prices[].volume into an int, so a
// fractional serving size (12.5 g -> full_drink_volume 212.5) made it throw
// "Input string '212.5' is not a valid integer" and skip the ENTIRE planogram, which
// froze that machine on its last good one without anything looking wrong in Strapi
// (bone / 26041826, 2026-08-14..18). Rounding here keeps one bad cell from taking the
// whole planogram down; the millilitre lost is below what the dispenser can meter.
function pricesFor(cell, d) {
  const out = [];
  const full = cell.price != null ? Number(cell.price) : Number(d.full_drink_price);
  const fullVol = Math.round(Number(d.full_drink_volume) || 300);
  if (full > 0 && fullVol >= 50) out.push({ id: cell.id, volume: fullVol, price: full });
  const small = Number(d.small_drink_price);
  const smallVol = Math.round(Number(d.small_drink_volume));
  if (small > 0 && smallVol >= 50) out.push({ id: cell.id * 1000 + 1, volume: smallVol, price: small });
  return out;
}

// Physical powder containers per model. STOPGAP: this belongs on
// machine-type as a `container_count` field, but schema changes are dev-only and
// the dev instance is unreachable. Unknown model -> upper bound not enforced.
const CONTAINERS = { 'shaker s': 4, milkshaker: 4, 'shaker touch': 8 };

const CELL_POPULATE = {
  product: {
    populate: {
      brand: { populate: { logo: true } },
      taste: { populate: { main: true, default_splash: { populate: { images: true } } } },
      custom_main: true,
      custom_splash: true,
      cup: { populate: { image: true, default_splash: { populate: { images: true } } } },
      nutrition: true,
      dosage: true,
      product_line: {
        populate: {
          cups: { populate: { image: true, default_splash: { populate: { images: true } } } },
          brands: { populate: { logo: true } },
        },
      },
    },
  },
};

// THE single binding between a machine and what it sells. Both /catalog and
// /planogram derive from this one list, which is why they can no longer disagree:
// the catalog is literally built from the products sitting in the containers.
// Own cells win; a bound preset only fills in for a machine that has none
// (shipped, not yet registered to a client).
async function resolveCells(strapi, machine) {
  const own = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
    filters: { machine: { id: machine.id } },
    populate: CELL_POPULATE,
    limit: 100,
  });
  if (own && own.length) return { cells: own, source: 'machine' };

  const preset = machine.preset && machine.preset.isActive !== false ? machine.preset : null;
  if (!preset) return { cells: [], source: 'machine' };

  const pc = await strapi.entityService.findMany('api::preset-cell.preset-cell', {
    filters: { preset: { id: preset.id } },
    populate: CELL_POPULATE,
    limit: 100,
  });
  return { cells: pc || [], source: 'preset:' + preset.id };
}

const {
  bearer,
  authorized,
  findMachineBySerial,
  resolveMachineBySerial,
} = require('../../../utils/machine-identity');

// ===========================================================================
// FREE MODE — drinks poured for free, set from the portal OR from the kiosk's
// own service menu, per machine.
//
// Strapi stores INTENT (on/off + how long), never a running clock: machine
// clocks on this fleet drift by hours, so the countdown is run by the kiosk
// itself and Strapi hands it `remainingSeconds` recomputed from ITS clock on
// every poll. minutes = 0 means "until somebody turns it off" (forever), the
// same convention the portal input uses; the ceiling is 3600 minutes.
//
// Conflict rule is the one the cells already use, deliberately clock-free:
// every write bumps `free_mode_rev`, and a writer sends the rev it last saw as
// `base_rev`. A mismatch means somebody else moved first and the write is
// rejected with the authoritative state attached, so one round trip is always
// enough to converge.
// ===========================================================================
const FREE_MODE_MAX_MINUTES = 3600;

function freeModeState(machine) {
  const minutes = Math.max(0, Math.min(FREE_MODE_MAX_MINUTES, Number(machine.free_mode_minutes || 0)));
  const rev = Number(machine.free_mode_rev || 0);
  const startedAt = machine.free_mode_started_at ? new Date(machine.free_mode_started_at) : null;
  const stored = machine.free_mode === true;

  // A finite window that has run out reads as OFF even before anybody wrote that
  // back: the kiosk may have been unplugged when its own timer should have fired.
  let remainingSeconds = null;
  let expired = false;
  if (stored && minutes > 0) {
    const started = startedAt ? startedAt.getTime() : Date.now();
    const left = Math.round((started + minutes * 60000 - Date.now()) / 1000);
    remainingSeconds = left > 0 ? left : 0;
    expired = left <= 0;
  }

  return {
    enabled: stored && !expired,
    minutes,
    remainingSeconds,
    startedAt: startedAt ? startedAt.toISOString() : null,
    rev,
    source: machine.free_mode_source || null,
    expired,
  };
}

const FREE_MODE_FIELDS = [
  'id', 'secret', 'serial_number',
  'free_mode', 'free_mode_minutes', 'free_mode_started_at', 'free_mode_rev', 'free_mode_source',
];

function parseFreeModeInput(body) {
  if (!body || typeof body !== 'object') return { error: 'body must be an object' };
  if (typeof body.enabled !== 'boolean') return { error: 'enabled must be a boolean' };
  const raw = body.minutes === undefined || body.minutes === null ? 0 : body.minutes;
  const minutes = Number(raw);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > FREE_MODE_MAX_MINUTES) {
    return { error: `minutes must be an integer 0..${FREE_MODE_MAX_MINUTES} (0 = forever)` };
  }
  return { enabled: body.enabled, minutes };
}

// The write both writers share. `source` is who asked; `baseRev` is enforced only
// when the caller supplies one (the portal talks to a screen a human is looking
// at, the kiosk syncs unattended and must not clobber a newer portal edit).
async function applyFreeMode(strapi, machine, { enabled, minutes, source, baseRev }) {
  const current = freeModeState(machine);
  if (baseRev !== undefined && baseRev !== null && Number(baseRev) !== current.rev) {
    return {
      accepted: false,
      reason: 'stale_rev',
      detail: `sent base_rev ${Number(baseRev)}, machine is at rev ${current.rev}`,
      state: current,
    };
  }

  // Restart the clock whenever the window itself changes: turning it on, or
  // re-arming it with a different length while it is already running.
  const restart = enabled && (!current.enabled || minutes !== current.minutes);
  const data = {
    free_mode: enabled,
    free_mode_minutes: minutes,
    free_mode_rev: current.rev + 1,
    free_mode_source: source,
  };
  if (restart) data.free_mode_started_at = new Date().toISOString();
  if (!enabled) data.free_mode_started_at = null;

  const updated = await strapi.entityService.update('api::machine.machine', machine.id, {
    fields: FREE_MODE_FIELDS,
    data,
  });
  return { accepted: true, state: freeModeState(updated) };
}

// ===========================================================================
// WATER AND CUPS — the inventory the portal sets and the machine consumes.
//
// PATCH 41. `water_amount_liters`, `water_type` and `cups_amount` existed on the
// machine and were written by the portal's inventory dialog, but nothing ever carried
// them to a kiosk: /cell-state moved only the three per-cell values and /planogram sent
// a hardcoded `cellWaters: []`. So a technician set the bottle to 12 L, the portal
// showed 12 L, and the machine went on believing whatever its own counter said.
//
// They now ride the same channel as powder, with the same clock-free conflict rule:
// each side sends the rev it last synced as `base_rev`, and whoever writes last leaves
// a higher rev behind (the bump lives in the machine lifecycle).
//
// LITRES on the wire, millilitres inside the kiosk. The portal talks to a human filling
// a bottle; RemainsData.WaterBottle counts ml as an int. The conversion belongs here so
// only one side has to know about it.
//
// Mains water is NOT a level. A machine plumbed to the mains reports int.MaxValue for
// its bottle and there is nothing to fill, so `liters` goes out as null and the kiosk
// leaves its counter alone — sending 0 would read as "empty" and stop sales.
const MAINS = 'mains';

function inventoryState(machine) {
  const type = machine.water_type === MAINS ? MAINS : 'bottle';
  const liters = machine.water_amount_liters === null || machine.water_amount_liters === undefined
    ? null
    : Number(machine.water_amount_liters);
  const cups = machine.cups_amount === null || machine.cups_amount === undefined
    ? null
    : Number(machine.cups_amount);
  return {
    water: {
      type,
      liters: type === MAINS ? null : liters,
      ml: type === MAINS || liters === null ? null : Math.round(liters * 1000),
      rev: Number(machine.water_rev || 0),
    },
    cups: {
      amount: cups,
      rev: Number(machine.cups_rev || 0),
    },
  };
}

const INVENTORY_FIELDS = [
  'id', 'secret', 'serial_number',
  'water_type', 'water_amount_liters', 'water_rev', 'cups_amount', 'cups_rev',
];

// A machine write, judged by the same rule the cells use. Returns a result row rather
// than throwing so one rejected value never costs the caller the rest of the sync.
async function applyMachineInventory(strapi, machine, body) {
  const out = {};

  if (body.water && typeof body.water === 'object') {
    const baseRev = Number(body.water.base_rev ?? 0);
    const stored = Number(machine.water_rev || 0);
    if (baseRev !== stored) {
      out.water = { accepted: false, reason: 'stale_rev', detail: `machine sent base_rev ${baseRev}, water is at rev ${stored}` };
    } else if (machine.water_type === MAINS) {
      out.water = { accepted: false, reason: 'mains_has_no_level' };
    } else {
      // ml in, litres stored: the kiosk counts millilitres and the portal shows litres.
      const ml = Number(body.water.ml);
      if (!isFinite(ml) || ml < 0 || ml > 100000) {
        out.water = { accepted: false, reason: 'bad_amount', detail: String(body.water.ml) };
      } else {
        const liters = Number((ml / 1000).toFixed(2));
        if (Math.abs(liters - Number(machine.water_amount_liters ?? -1)) > 1e-9) {
          await strapi.entityService.update('api::machine.machine', machine.id, {
            data: { water_amount_liters: liters, water_rev: stored + 1 },
          });
          out.water = { accepted: true, liters, rev: stored + 1 };
        } else {
          out.water = { accepted: true, reason: 'unchanged', rev: stored };
        }
      }
    }
  }

  if (body.cups && typeof body.cups === 'object') {
    const baseRev = Number(body.cups.base_rev ?? 0);
    const stored = Number(machine.cups_rev || 0);
    if (baseRev !== stored) {
      out.cups = { accepted: false, reason: 'stale_rev', detail: `machine sent base_rev ${baseRev}, cups are at rev ${stored}` };
    } else {
      const amount = Number(body.cups.amount);
      if (!Number.isInteger(amount) || amount < 0 || amount > 10000) {
        out.cups = { accepted: false, reason: 'bad_amount', detail: String(body.cups.amount) };
      } else if (amount !== Number(machine.cups_amount ?? -1)) {
        await strapi.entityService.update('api::machine.machine', machine.id, {
          data: { cups_amount: amount, cups_rev: stored + 1 },
        });
        out.cups = { accepted: true, amount, rev: stored + 1 };
      } else {
        out.cups = { accepted: true, reason: 'unchanged', rev: stored };
      }
    }
  }

  return out;
}

// ===========================================================================
// DOSAGE SYNC — the recipe a technician can change standing at the machine.
//
// The kiosk's "Prices & Dosages" screen and its Tune modal set both pour volumes,
// both prices and the water / powder / conversion-factor recipe. Those values live
// on product.dosage, NOT on the cell, so they cannot ride machine-cell.rev: a
// portal edit to a recipe never touches the cell row and would never bump it, and
// a counter that cannot see the other side's writes decides nothing.
//
// So the rule here is compare-and-swap on the values themselves. The machine sends
// the recipe it last saw as `base`; the write is accepted only while the stored one
// still matches. Same convergence a rev gives, no column to keep in step, and it
// catches an edit made through the admin UI, the portal BFF or a script alike.
//
// A product can sit in more than one cell — 13 do today, and several of those span
// two different machines (snow/Peacock, istanbul/ankara, 002/generic). One machine's
// calibration must never rewrite another machine's recipe, so a shared product is
// reported read-only and its writes are refused.
// ===========================================================================

const DOSAGE_MAP = {
  full_volume: 'full_drink_volume',
  full_price: 'full_drink_price',
  small_volume: 'small_drink_volume',
  small_price: 'small_drink_price',
  water: 'water',
  product_g: 'product',
  conversion_factor: 'conversion_factor',
};

// Whether a small drink is on sale is its own fact, carried as `has_small`, and NOT
// inferred from the pair being null.
//
// It was inferred at first, and that was wrong twice over: an absent pair could equally
// mean "the operator unticked the box" or "the planogram never reached this container",
// and relying on a serialiser to omit rather than send nulls made the outcome depend on
// something invisible from here. An explicit tri-state settles it: true sets the pair,
// false clears it, absent means the machine has no opinion (an older build) and the
// stored pair is left alone. A null in any other field is still never a clear.
const DOSAGE_MACHINE_MAY_CLEAR = new Set();
const SMALL_FIELDS = ['small_drink_volume', 'small_drink_price'];

// Bounds a real recipe stays inside. They are here to stop a garbled push from making
// a cell unsellable: pricesFor() drops any volume under 50 ml, and a zero conversion
// factor divides the dispenser time by zero.
const DOSAGE_RANGE = {
  full_volume: [50, 2000],
  small_volume: [50, 2000],
  full_price: [0, 1000],
  small_price: [0, 1000],
  water: [0, 5000],
  product_g: [0, 500],
  conversion_factor: [0.1, 100],
};

// Volumes, water and powder are whole units on both sides; float noise below half a
// unit is not an edit and must not read as a conflict.
const DOSAGE_EPSILON = {
  full_volume: 0.5,
  small_volume: 0.5,
  water: 0.5,
  product_g: 0.05,
  full_price: 0.005,
  small_price: 0.005,
  conversion_factor: 0.005,
};

const dnum = (x) => (x === null || x === undefined || x === '' ? null : Number(x));

const dosageSame = (a, b, key) => {
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a === undefined ? null : a) === (b === undefined ? null : b);
  }
  return Math.abs(Number(a) - Number(b)) <= DOSAGE_EPSILON[key];
};

function dosageView(product, writable) {
  const d = (product && product.dosage) || null;
  if (!d) return null;
  const out = { writable: Boolean(writable) };
  for (const key of Object.keys(DOSAGE_MAP)) out[key] = dnum(d[DOSAGE_MAP[key]]);
  out.has_small = dnum(d.small_drink_volume) !== null && dnum(d.small_drink_price) !== null;
  return out;
}

// How many cells in the whole fleet point at each product — the sharing test.
async function productCellCounts(strapi, productIds) {
  const counts = new Map();
  for (const id of new Set(productIds.filter(Boolean))) {
    counts.set(
      id,
      await strapi.db.query('api::machine-cell.machine-cell').count({ where: { product: { id } } }),
    );
  }
  return counts;
}

async function applyCellDosage(strapi, cell, incoming) {
  const product = cell.product;
  if (!product) return { accepted: false, reason: 'no_product' };
  const stored = product.dosage || null;
  if (!stored) return { accepted: false, reason: 'no_recipe' };

  const used = await strapi.db.query('api::machine-cell.machine-cell').count({
    where: { product: { id: product.id } },
  });
  if (used > 1) {
    return { accepted: false, reason: 'product_shared', detail: `product ${product.id} sits in ${used} cells` };
  }

  // Compare-and-swap: everything the machine says it was looking at must still be there.
  const base = incoming.base && typeof incoming.base === 'object' ? incoming.base : {};
  for (const key of Object.keys(DOSAGE_MAP)) {
    if (!Object.prototype.hasOwnProperty.call(base, key)) continue;
    if (!dosageSame(dnum(base[key]), dnum(stored[DOSAGE_MAP[key]]), key)) {
      return {
        accepted: false,
        reason: 'stale_recipe',
        detail: `${key}: machine saw ${base[key]}, stored ${stored[DOSAGE_MAP[key]]}`,
      };
    }
  }

  // A component is written whole, so the merge starts from what is stored.
  const merged = {};
  for (const key of Object.keys(DOSAGE_MAP)) merged[DOSAGE_MAP[key]] = dnum(stored[DOSAGE_MAP[key]]);

  const changed = [];
  for (const key of Object.keys(DOSAGE_MAP)) {
    if (!Object.prototype.hasOwnProperty.call(incoming, key)) continue;
    const value = dnum(incoming[key]);
    if (value === null) {
      if (!DOSAGE_MACHINE_MAY_CLEAR.has(key)) continue;
    } else {
      const [lo, hi] = DOSAGE_RANGE[key];
      if (!isFinite(value) || value < lo || value > hi) {
        return { accepted: false, reason: 'bad_recipe', detail: `${key}=${incoming[key]} outside ${lo}..${hi}` };
      }
    }
    if (!dosageSame(value, dnum(stored[DOSAGE_MAP[key]]), key)) {
      merged[DOSAGE_MAP[key]] = value;
      changed.push(key);
    }
  }
  // The small-drink switch, stated rather than inferred. `false` is the one clear a
  // machine is allowed to make, because it is the operator saying so — not a pair of
  // missing numbers that could equally mean the planogram never arrived.
  if (incoming.has_small === false) {
    for (const field of SMALL_FIELDS) {
      if (dnum(stored[field]) !== null) {
        merged[field] = null;
        changed.push('has_small:off');
      }
    }
  } else if (incoming.has_small === true) {
    for (const field of SMALL_FIELDS) {
      if (dnum(merged[field]) === null) {
        return { accepted: false, reason: 'small_drink_needs_both', detail: `${field} missing` };
      }
    }
  }

  if (!changed.length) return { accepted: true, reason: 'unchanged' };

  await strapi.entityService.update('api::product.product', product.id, { data: { dosage: merged } });
  return { accepted: true, changed };
}

const CELL_STATE_POPULATE = { product: { fields: ['id', 'name'], populate: { dosage: true } } };

// Which product sits in a cell. Until now this was portal-only: the kiosk's assortment
// screen ("Change Drinks") could rebuild its containers locally, but the next planogram
// pull put the portal's assignment back, so the operator's change lasted minutes.
//
// A machine may only move a product it can already see — one that is in ITS OWN catalog,
// which /catalog derives from this machine's cells. That keeps a kiosk from reaching into
// another client's library by guessing ids, and it matches exactly what the screen can
// offer. Widen this the day /catalog starts serving the client's whole library.
async function assignableProductIds(strapi, machineId) {
  const rows = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
    filters: { machine: { id: machineId } },
    fields: ['id'],
    populate: { product: { fields: ['id'] } },
    limit: 100,
  });
  return new Set((rows || []).map((r) => r.product && r.product.id).filter(Boolean));
}

async function cellState(strapi, machineId) {
  const rows = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
    filters: { machine: { id: machineId } },
    fields: ['position', 'isActive', 'price', 'amount_kg', 'rev', 'local_source', 'local_synced_at'],
    populate: CELL_STATE_POPULATE,
    sort: { position: 'asc' },
    limit: 100,
  });
  const counts = await productCellCounts(strapi, rows.map((r) => r.product && r.product.id));
  return rows.map((r) => ({
    position: Number(r.position),
    isActive: r.isActive !== false,
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    amount_kg: r.amount_kg === null || r.amount_kg === undefined ? null : Number(r.amount_kg),
    rev: Number(r.rev || 0),
    local_source: r.local_source || 'portal',
    local_synced_at: r.local_synced_at || null,
    product_id: r.product ? r.product.id : null,
    dosage: dosageView(r.product, r.product ? counts.get(r.product.id) === 1 : false),
  }));
}

// ETag + 304 for the machine-facing localization payload. The body is ~40 KB and
// the kiosk polls it on the FleetCatalog cycle, so not re-sending an unchanged
// one is the difference between a few bytes and a few megabytes a day per machine.
const sendLocalization = (ctx, payload) => {
  const etag = '"' + crypto.createHash('md5').update(JSON.stringify(payload)).digest('hex') + '"';
  ctx.set('ETag', etag);
  if (ctx.request.header['if-none-match'] === etag) {
    ctx.status = 304;
    return;
  }
  ctx.type = 'application/json';
  return payload;
};

// ===========================================================================
// PROMO CODES — validated HERE, not by the telemetry cabinet.
//
// The kiosk used to ask manage.ishakerusa.com over its telemetry socket, so a code
// created in the client portal (which only ever wrote to Strapi) could never be
// redeemed. Promo codes now live in ONE place: `api::promo-code`, written by the
// portal, read by the machine through these two endpoints.
//
// `reason` values are not free text — the kiosk feeds them straight into the
// localisation key `PromoError.<reason>`, so only strings the shipped CSVs already
// carry may be returned: NOT_FOUND, EXPIRED, WRONG_TIME, USE_EXCEED, Inactive.
// An unknown reason renders as the raw key on the payment screen.
//
// Redemption is counted on the DRINK, not on the check: the kiosk calls
// /promo-redeem from SaleData.AddNewSale, i.e. once the machine has committed to
// pouring. Each call carries the sale uuid and is idempotent on it — a retry, or a
// second machine replaying the same sale, cannot spend the code twice.
// ===========================================================================
const PROMO_FIELDS = [
  'id', 'code', 'discount_type', 'amount', 'qty', 'used_count',
  'redemptions', 'start_at', 'end_at', 'status',
];

// Kept small on purpose: the kiosk shows one line of text, and every extra
// distinction is another key that has to exist in 24 languages.
function promoVerdict(promo, machine, now) {
  if (!promo) return { reason: 'NOT_FOUND' };

  // Scope. A promo bound to a machine is valid on THAT machine only; otherwise the
  // client's whole fleet may use it. A promo bound to neither belongs to nobody and
  // is treated as missing rather than as global — a code that leaked into the table
  // without an owner must not become fleet-wide free drinks.
  const promoMachineId = promo.machine && promo.machine.id;
  const promoClientId = promo.client && promo.client.id;
  const machineClientId = machine.client && machine.client.id;
  if (promoMachineId) {
    if (promoMachineId !== machine.id) return { reason: 'NOT_FOUND' };
  } else if (!promoClientId || !machineClientId || promoClientId !== machineClientId) {
    return { reason: 'NOT_FOUND' };
  }

  if (promo.status === 'cancelled') return { reason: 'Inactive' };

  const start = promo.start_at ? new Date(promo.start_at).getTime() : null;
  const end = promo.end_at ? new Date(promo.end_at).getTime() : null;
  if (start && now < start) return { reason: 'WRONG_TIME' };
  if (end && now > end) return { reason: 'EXPIRED' };

  // qty is the MAXIMUM number of redemptions. Null/0 would silently mean "unlimited"
  // to one reader and "none" to another, so an unset qty is read as unlimited only
  // because the portal always sends one and the field defaults to 100.
  const max = Number(promo.qty);
  const used = Number(promo.used_count || 0);
  if (Number.isFinite(max) && max > 0 && used >= max) return { reason: 'USE_EXCEED' };

  return { ok: true };
}

// The wire shape the kiosk already knows, byte for byte: PromocodeCheckResponse.Body.
function promoBody(promo, verdict) {
  if (!verdict.ok) {
    return { id: 0, success: false, type: null, amount: 0, reason: verdict.reason };
  }
  return {
    id: promo.id,
    success: true,
    type: promo.discount_type,
    amount: Number(promo.amount) || 0,
    reason: '',
  };
}

async function findPromoByCode(strapi, code, machine) {
  // Codes are stored uppercase (promo-code lifecycle) because the kiosk uppercases
  // whatever the customer types before it asks. Uppercase here too so a code written
  // straight into the DB by hand still resolves.
  const wanted = String(code || '').trim().toUpperCase();
  if (!wanted) return null;
  const hits = await strapi.entityService.findMany('api::promo-code.promo-code', {
    fields: PROMO_FIELDS,
    populate: { client: { fields: ['id'] }, machine: { fields: ['id'] } },
    filters: { code: wanted },
  });

  // Codes may be reused by different clients. Resolve them in the requesting
  // machine's scope, preferring an exact machine binding over a client-wide code.
  const machineId = machine && machine.id;
  const clientId = machine && machine.client && machine.client.id;
  const exactMachine = (hits || []).filter((promo) => promo.machine && promo.machine.id === machineId);
  if (exactMachine.length === 1) return exactMachine[0];
  if (exactMachine.length > 1) return null;

  const clientWide = (hits || []).filter((promo) => (
    !promo.machine && promo.client && promo.client.id === clientId
  ));
  return clientWide.length === 1 ? clientWide[0] : null;
}

module.exports = createCoreController('api::machine.machine', ({ strapi }) => ({
  async catalog(ctx) {
    // Auth is checked AFTER the machine is resolved: the accepted credential may be this
    // machine's own secret. Reject a request with no bearer at all up front so an
    // unauthenticated caller cannot probe which serials exist.
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');

    // --- resolve machine by serial; see findMachineBySerial for the tier order ---
    const serial = ctx.params.serial;
    const machine = await findMachineBySerial(strapi, serial, {
      fields: ['id', 'secret'],
      populate: {
        preset: { fields: ['id', 'isActive'] },
        machine_type: { fields: ['id', 'name'] },
      },
    });
    if (!machine) return ctx.notFound(`no machine for serial ${serial}`);
    if (!authorized(ctx, machine)) return ctx.unauthorized('bad catalog token');

    // --- the catalog IS the contents of the containers ---
    // Previously this read machines.product_lines, a SECOND binding that had to be
    // kept in sync with the cells by hand. It never was: swapping a product inside a
    // line left the cells pointing at a product the catalog no longer carried, and the
    // drink silently vanished from the kiosk. Deriving from the cells removes the
    // failure mode instead of validating against it.
    const { cells: catCells } = await resolveCells(strapi, machine);

    const linesById = new Map();
    for (const cell of catCells) {
      if (cell.isActive === false) continue;
      const p = cell.product;
      if (!p || p.isActive === false) continue;
      const line = p.product_line;
      if (!line) continue; // reported by /planogram as no_product_line
      if (!linesById.has(line.id)) linesById.set(line.id, { ...line, products: [] });
      const bucket = linesById.get(line.id);
      if (!bucket.products.some((x) => x.id === p.id)) bucket.products.push(p);
    }
    const lines = [...linesById.values()];

    // --- build DataBaseResponse: brand -> ingredientLines -> ingredients ---
    const brands = new Map();
    for (const line of lines) {
      if (line.isActive === false) continue;
      const legacyBrand = (line.brands && line.brands[0]) || { id: 0, name: 'iShaker', logo: null };
      const lineByBrand = new Map();

      for (const p of line.products || []) {
        if (p.isActive === false) continue;
        const cat = CATEGORY[p.product_type];
        if (!cat) continue;
        const brand = p.brand || legacyBrand;
        if (!brands.has(brand.id)) {
          brands.set(brand.id, { id: brand.id, name: brand.name, mediaKey: brandKey(brand), ingredientLines: [] });
        }
        if (!lineByBrand.has(brand.id)) {
          const outLine = { id: line.id, name: line.name, ingredients: [] };
          lineByBrand.set(brand.id, outLine);
          brands.get(brand.id).ingredientLines.push(outLine);
        }
        const outLine = lineByBrand.get(brand.id);
        const d = p.dosage || {};
        const productAmt = Number(d.product) || 30;
        const servingQty = Number(p.serving_qty) || 100;
        const ratio = productAmt / servingQty;
        const splashColor =
          (p.custom_splash && p.custom_splash.color) ||
          (p.taste && p.taste.default_splash && p.taste.default_splash.color) || null;
        const selectedCup = p.cup || (line.cups && line.cups[0]);
        const view = {
          id: (selectedCup && selectedCup.id) || 0,
          name: cupKey(selectedCup),
        };

        outLine.ingredients.push({
          id: p.id,
          // The product's own name, because this is what the service menu's assortment
          // screen prints in its third column (DataBase.Taste.Name) and keys its
          // dictionary by. It used to be the slug, so the operator picked between
          // "chocolate-hazelnut" and "rasberry" instead of "Chocolate Hazelnut" and
          // "Blood Raz" — neither matching what the portal shows.
          //
          // Safe to change, unlike the planogram's twin: media comes from `mediaKey`
          // below (DataBase.Taste keeps the two apart and ContainerSelector passes
          // MediaKey when it builds a Taste), and nothing on the machine uses this
          // field as a localization key. /planogram's product.name must NOT follow —
          // there it IS the localization key, see tasteDisplayKey().
          name: p.name || productKey(p),
          mediaKey: productKey(p),
          hexColor: splashColor,
          dosages: dosageFields(d),
          purposeConfigMachine: null,
          isActive: true,
          componentOnAmount: productAmt, // per-cup basis: kiosk scaling becomes identity for full cup
          components: (p.nutrition || []).map((n) => ({
            id: n.id || 0,
            name: n.name,
            qty: R(Number(n.qty) * ratio),
            unit: String(n.unit || 'g').toUpperCase(),
          })),
          cellCategory: cat,
          cellPurpose: PURPOSE[p.product_purpose] || { id: 0, name: '' },
          view,
          taste: p.taste ? { id: p.taste.id, name: p.taste.name } : { id: p.id, name: p.name },
        });
      }
    }

    const body = [...brands.values()].filter((b) => b.ingredientLines.length);
    // Never serve an empty catalog: an empty brands array would WIPE the
    // machine's on-disk product database. No data -> 404, machine keeps its
    // last-known database.
    if (!body.length) return ctx.notFound(`no catalog content for serial ${serial}`);
    const payload = { type: 'baseIngredientRequestExportTopic', body };

    // ETag so the machine's periodic re-fetch is cheap (304 on no change).
    const etag = '"' + crypto.createHash('md5').update(JSON.stringify(payload)).digest('hex') + '"';
    ctx.set('ETag', etag);
    if (ctx.request.header['if-none-match'] === etag) {
      ctx.status = 304;
      return;
    }
    ctx.type = 'application/json';
    return payload;
  },

  /**
   * GET /api/machines/:serial/planogram  (Authorization: Bearer <CATALOG_TOKEN>)
   *
   * The machine's CELL ASSIGNMENT — which product sits in which container — in
   * the exact telemetry `cellStoreRequestExport` shape, so the patched
   * FleetCatalog can feed it to the unchanged ProcessCellStoreExportRequestAnswer
   * -> GetContainerListFromStoreExportResponse path. Same trick as /catalog.
   *
   * WHY: /catalog only replaces the product DATABASE. What the kiosk RENDERS is
   * ConfigurationData.Containers, which was assigned solely from telemetry's
   * cellStore topics — so portal edits could never reach the screen unless a
   * container already pointed at the edited product.
   *
   * Consumer requirements (violate these and the payload is dropped or aborts):
   *   - cellCups MUST be non-empty (the handler calls .First() on it)
   *   - every product needs a usable price (see pricesFor)
   *   - ingredientId != 0 and brand != null, else that cell is skipped
   *   - cells[].cellCategory.name must be "Порошок" for Dry (see CELL_CATEGORY)
   *   - categoryConfigMachine is a JSON *string* of a CustomFormField[]
   */
  async planogram(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');

    const serial = ctx.params.serial;
    const machine = await findMachineBySerial(strapi, serial, {
      fields: ['id', 'secret'],
      populate: {
        preset: { fields: ['id', 'isActive'] },
        machine_type: { fields: ['id', 'name'] },
      },
    });
    if (!machine) return ctx.notFound(`no machine for serial ${serial}`);
    if (!authorized(ctx, machine)) return ctx.unauthorized('bad catalog token');

    const { cells, source: cellSource } = await resolveCells(strapi, machine);
    const maxContainers = CONTAINERS[(machine.machine_type && machine.machine_type.name) || ''] || 0;

    const products = [];
    const outCells = [];

    // Every rejection is recorded and reported. A silently dropped cell is the worst
    // outcome: the drink just vanishes from the kiosk with nothing to look at.
    const problems = [];
    const skipped = [];
    const seenPositions = new Map();
    const skip = (cell, code, detail) =>
      skipped.push({ cell_id: cell.id, position: cell.position, product_id: (cell.product && cell.product.id) || null, code, detail });
    const reject = (cell, code, detail) =>
      problems.push({
        cell_id: cell.id,
        position: cell.position,
        product_id: (cell.product && cell.product.id) || null,
        product: (cell.product && cell.product.name) || null,
        code,
        detail,
      });

    for (const cell of cells || []) {
      if (cell.isActive === false) {
        skip(cell, 'cell_disabled', 'cell isActive=false — container switched off by the operator');
        continue;
      }
      const p = cell.product;
      if (!p) {
        reject(cell, 'no_product', 'cell has no product assigned');
        continue;
      }
      // Deactivating a product is the same kind of decision as switching the cell off,
      // so it must not 422 the whole payload — the container simply has nothing to sell.
      if (p.isActive === false) {
        skip(cell, 'product_disabled', `product ${p.id} "${p.name}" is isActive=false`);
        continue;
      }

      const line = p.product_line;
      const brand = p.brand || (line && line.brands && line.brands[0]);
      if (!brand) {
        reject(cell, 'no_brand', `product ${p.id} "${p.name}" has no brand, and its line has none either`);
        continue;
      }

      // The catalog is built from these same cells, so a cell can no longer point at
      // a product outside the catalog. What still matters: the LINE NAME is the drink
      // title on the kiosk card ("PROTEIN SHAKE"), so a product with no line has
      // nothing to render as.
      if (!line) {
        reject(cell, 'no_product_line', `product ${p.id} "${p.name}" belongs to no product-line — the line name is the drink title on screen`);
        continue;
      }

      const cellNumber = Number(cell.position) || 0;
      if (cellNumber <= 0) {
        reject(cell, 'bad_position', 'position must be the physical container number, an integer >= 1 (0/null is not a container)');
        continue;
      }
      if (maxContainers && cellNumber > maxContainers) {
        reject(cell, 'position_out_of_range', `position ${cellNumber} exceeds this model's ${maxContainers} containers (${machine.machine_type.name})`);
        continue;
      }
      if (seenPositions.has(cellNumber)) {
        reject(cell, 'duplicate_position', `position ${cellNumber} is already used by cell ${seenPositions.get(cellNumber)}`);
        continue;
      }
      seenPositions.set(cellNumber, cell.id);

      const d = p.dosage || {};
      const prices = pricesFor(cell, d);
      if (!prices.length) {
        reject(cell, 'no_usable_price', `needs a price > 0 with volume >= 50 (cell.price=${cell.price}, dosage.full_drink_price=${d.full_drink_price}, dosage.full_drink_volume=${d.full_drink_volume})`);
        continue;
      }

      const cat = CELL_CATEGORY[p.product_type] || CELL_CATEGORY.powder;
      const purpose = PURPOSE[p.product_purpose] || { id: 0, name: '' };
      // A product may override its line's single default cup. The override is validated by
      // the portal against the root line's cup catalog before it is saved.
      const cup = p.cup || (line && line.cups && line.cups[0]);
      const productAmt = Number(d.product) || 30;
      const servingQty = Number(p.serving_qty) || 100;
      const ratio = productAmt / servingQty;
      const configMachine = JSON.stringify(dosageFields(d));

      products.push({
        cellNumbers: [cellNumber],
        ingredientId: p.id,
        name: tasteDisplayKey(p),
        mediaKey: productKey(p),
        hexColor: (p.custom_splash && p.custom_splash.color) || null,
        isActive: true,
        brand: { id: brand.id, name: brand.name, mediaKey: brandKey(brand) },
        ingredientLine: line ? { id: line.id, name: line.name } : { id: p.id, name: p.name },
        componentOnAmount: productAmt,
        components: (p.nutrition || []).map((n) => ({
          id: n.id || 0,
          name: n.name,
          qty: R(Number(n.qty) * ratio),
          unit: String(n.unit || 'g').toUpperCase(),
        })),
        categoryConfigMachine: configMachine,
        cellCategory: cat,
        cellPurpose: purpose,
        sportPit: { id: (cup && cup.id) || 0, name: cupKey(cup) },
        sportPits: [{ id: (cup && cup.id) || 0, name: cupKey(cup) }],
        // `name` here is consumed as MediaKey, NOT as a display name — see tasteMediaKey().
        taste: { id: p.taste ? p.taste.id : p.id, name: tasteMediaKey(p) },
        prices,
      });

      outCells.push({
        id: cell.id,
        cellNumber,
        maxVolume: 1000,
        minVolume: 0,
        expirationTimer: new Date('2099-01-01T00:00:00Z').toISOString(),
        cellCategory: cat,
        cellPurpose: purpose,
        categoryConfigMachine: configMachine,
        purposeConfigMachine: null,
        isActive: cell.isActive !== false,
      });
    }

    // Fail loudly rather than shipping a partial planogram. The machine treats any
    // non-200 as "keep the planogram I already have", so erroring is SAFE: it never
    // blanks a live kiosk, it just refuses to publish a configuration we know is wrong.
    if (problems.length) {
      ctx.status = 422;
      ctx.type = 'application/json';
      return {
        error: 'invalid_planogram',
        serial,
        source: cellSource,
        message: `${problems.length} cell(s) rejected; planogram not published. The machine keeps its current planogram.`,
        skipped,
        accepted: products.map((pr) => ({ position: pr.cellNumbers[0], product_id: pr.ingredientId, product: pr.name })),
        problems,
      };
    }

    // Never blank a live machine's planogram from a half-configured portal —
    // same stance as /catalog's 404-on-empty.
    if (!products.length) return ctx.notFound(`no planogram content for serial ${serial}`);

    ctx.set('X-Planogram-Source', cellSource);
    if (skipped.length) ctx.set('X-Planogram-Skipped', String(skipped.length));
    const payload = {
      type: 'cellStoreRequestExport',
      body: {
        mixOfTastes: null,
        products,
        cells: outCells,
        cellCups: [{ id: 1, cellNumber: 0, isCount: false, cupVolume: 400, maxVolume: 200, minVolume: 0 }],
        cellWaters: [],
        cellDisposables: [],
      },
    };

    const etag = '"' + crypto.createHash('md5').update(JSON.stringify(payload)).digest('hex') + '"';
    ctx.set('ETag', etag);
    if (ctx.request.header['if-none-match'] === etag) {
      ctx.status = 304;
      return;
    }
    ctx.type = 'application/json';
    return payload;
  },

  /**
   * GET /api/machines/:serial/settings  (Authorization: Bearer <CATALOG_TOKEN | machine.secret>)
   *
   * Kiosk settings that are neither catalog nor planogram. Today that is exactly
   * one field: the interface language.
   *
   * Why a third endpoint instead of a field on the other two: /catalog and
   * /planogram both carry a TELEMETRY protocol shape (ProcessFullDataBaseResponse
   * and ProcessCellStoreExportRequestAnswer parse them in unpatched code). An
   * extra field there is either dropped on the floor or breaks the parse. This
   * payload is ours end to end, so it can grow (currency, presets) without
   * touching the vendor shapes.
   *
   * `name` is the SimpleLocalization COLUMN HEADER, not the language's English
   * name: LocalizationManager indexes Dictionary[MainLanguage.Name] and the
   * shipped CSVs head the French column "Français", not "French". language
   * .app_name overrides where the header differs; for every other language the
   * plain name already IS the header.
   *
   * A machine with no language bound (or an inactive one) gets body:null and the
   * kiosk keeps what it has. Never substitute a default here — overwriting a
   * working kiosk's language because a Strapi field is empty is worse than doing
   * nothing at all.
   */
  /**
   * GET /api/machines/:serial/localization
   *
   * The interface texts this kiosk should render, for its own language only.
   *
   * The kiosk does NOT rewrite its CSVs with this. It keeps the shipped
   * Localization/*.csv as the base and overlays these values onto
   * LocalizationManager.Dictionary[<language name>] after every read. That is
   * why the payload is a flat key -> value map and carries no other language:
   * anything we do not send (Taste.*, Cup.*, Component.*, every other column)
   * simply keeps whatever the CSVs already say.
   *
   * Resolution, in order:
   *   1. machine.translation_set                       - the client's own pack
   *   2. the root pack of machine.language             - the generic defaults
   *   3. body:null                                     - machine keeps its CSVs
   *
   * A client pack stores ONLY the keys it overrode, so its `based_on` root is
   * merged underneath it. That way fixing a typo in a root value still reaches
   * every client that never touched that key.
   */
  async localization(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');

    const serial = ctx.params.serial;
    const machine = await findMachineBySerial(strapi, serial, {
      fields: ['id', 'secret'],
      populate: {
        language: { fields: ['id', 'code', 'name', 'app_name', 'isActive'] },
        translation_set: {
          fields: ['id', 'name', 'is_root', 'isActive'],
          populate: {
            language: { fields: ['id', 'code', 'name', 'app_name', 'isActive'] },
            based_on: { fields: ['id', 'name', 'isActive'] },
          },
        },
      },
    });
    if (!machine) return ctx.notFound(`no machine for serial ${serial}`);
    if (!authorized(ctx, machine)) return ctx.unauthorized('bad catalog token');

    const empty = { type: 'machineLocalizationExport', body: null };

    let set = machine.translation_set;
    if (set && set.isActive === false) set = null;

    let lang = (set && set.language) || machine.language;
    if (!lang || lang.isActive === false) return sendLocalization(ctx, empty);

    if (!set) {
      const roots = await strapi.entityService.findMany('api::translation-set.translation-set', {
        filters: { is_root: true, isActive: true, language: { id: lang.id } },
        fields: ['id', 'name', 'is_root'],
        limit: 1,
      });
      set = roots && roots[0];
    }
    if (!set) return sendLocalization(ctx, empty);

    // Root underneath, client overrides on top. `based_on` is what the clone
    // declared; a clone that never declared one still inherits the root of its
    // own language, which is what the portal's "load root values" button means.
    const chain = [];
    if (!set.is_root) {
      const rootId = set.based_on && set.based_on.id;
      if (rootId) {
        chain.push(rootId);
      } else {
        const roots = await strapi.entityService.findMany('api::translation-set.translation-set', {
          filters: { is_root: true, isActive: true, language: { id: lang.id } },
          fields: ['id'],
          limit: 1,
        });
        if (roots && roots[0]) chain.push(roots[0].id);
      }
    }
    chain.push(set.id);

    const values = {};
    for (const setId of chain) {
      const entries = await strapi.entityService.findMany('api::translation-entry.translation-entry', {
        filters: { translation_set: { id: setId } },
        fields: ['id', 'value'],
        populate: { translation: { fields: ['id', 'key', 'isActive'] } },
        limit: -1,
      });
      for (const e of entries) {
        const t = e.translation;
        if (!t || !t.key || t.isActive === false) continue;
        if (e.value == null) continue;
        values[t.key] = e.value;
      }
    }

    return sendLocalization(ctx, {
      type: 'machineLocalizationExport',
      body: {
        set: { id: set.id, name: set.name, is_root: !!set.is_root },
        // `name` is the CSV COLUMN HEADER the kiosk indexes its dictionary by,
        // not an ISO name - the shipped French column is headed "Français".
        language: { name: lang.app_name || lang.name, abbreviation: lang.code },
        count: Object.keys(values).length,
        values,
      },
    });
  },

  async settings(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');

    const serial = ctx.params.serial;
    const machine = await findMachineBySerial(strapi, serial, {
      fields: [
        'id', 'secret',
        'free_mode', 'free_mode_minutes', 'free_mode_started_at', 'free_mode_rev', 'free_mode_source',
      ],
      populate: {
        language: { fields: ['id', 'code', 'name', 'app_name', 'isActive'] },
        currency: {
          fields: [
            'id', 'code', 'name', 'symbol', 'symbol_position', 'decimal_digits',
            'thousands_separator', 'decimal_separator', 'isActive',
          ],
        },
        payment_qr: { fields: ['name', 'url', 'hash', 'ext', 'mime', 'size', 'width', 'height', 'updatedAt'] },
      },
    });
    if (!machine) return ctx.notFound(`no machine for serial ${serial}`);
    if (!authorized(ctx, machine)) return ctx.unauthorized('bad catalog token');

    const body = {};

    const lang = machine.language;
    const usable = lang && lang.isActive !== false && lang.code && (lang.app_name || lang.name);
    if (usable) {
      // `name` is the COLUMN HEADER in Localization/*.csv, not an ISO name: the shipped
      // French column is headed "Français". app_name carries that when it differs.
      body.mainLanguage = { name: lang.app_name || lang.name, abbreviation: lang.code };
    }

    // Currency. The kiosk has no currency selector any more (it was ServiceMenu ->
    // Payment Devices -> Currency), so this payload is the only thing that sets it.
    //
    // `code` goes down lower-cased because that is the token the kiosk builds its
    // localisation keys from: CurrencyNew.<code>, Currency.<code>, CurrencyText.<code>
    // and Formatted.currency_format_<code>. Half of those keys are missing from the
    // shipped CSVs for half of our currencies (no CurrencyNew.gbp, nothing at all for
    // AUD/TRY/ARS), which is why symbol/position/digits travel with it: the patch
    // injects the four keys into LocalizationManager instead of trusting the CSVs.
    const cur = machine.currency;
    if (cur && cur.isActive !== false && cur.code) {
      const curDigits = Number.isFinite(cur.decimal_digits) ? cur.decimal_digits : 2;
      body.currency = {
        code: String(cur.code).toLowerCase(),
        name: cur.name || cur.code,
        symbol: cur.symbol || cur.code,
        symbolPosition: cur.symbol_position === 'after' ? 'after' : 'before',
        decimalDigits: curDigits,
        thousandsSeparator: cur.thousands_separator == null ? ',' : cur.thousands_separator,
        decimalSeparator: cur.decimal_separator == null ? '.' : cur.decimal_separator,
      };
    }

    // Payment QR - an image uploaded per machine (payment link, wallet, invoice QR).
    // The kiosk shows a dialog with it only when the field is set, so the key is simply
    // ABSENT when there is no image: no image, no dialog, no state to clear.
    // `hash` is the upload's own content hash and changes on every re-upload; that is
    // what the kiosk caches on, so it never re-downloads a QR it already has.
    const qr = media(machine.payment_qr);
    if (qr && qr.url) {
      body.paymentQr = {
        url: mediaUrl(qr.url),
        name: qr.name || null,
        hash: qr.hash || null,
        ext: qr.ext || null,
        mime: qr.mime || null,
        size: qr.size || null,
        width: qr.width || null,
        height: qr.height || null,
        updatedAt: qr.updatedAt || null,
      };
    }

    // Free mode always travels, on or off: the kiosk has to be able to learn that a
    // window was cancelled, and "no freeMode key" is indistinguishable from "old
    // Strapi" on the kiosk side.
    const fm = freeModeState(machine);
    body.freeMode = {
      enabled: fm.enabled,
      minutes: fm.minutes,
      remainingSeconds: fm.remainingSeconds,
      startedAt: fm.startedAt,
      rev: fm.rev,
      source: fm.source,
    };

    const payload = {
      type: 'machineSettingsExport',
      body: Object.keys(body).length ? body : null,
    };

    // remainingSeconds is left OUT of the ETag on purpose: it is recomputed from
    // the server clock on every request, so hashing it would break 304 for the
    // language/currency payload the kiosk polls every five minutes. Nothing is
    // lost — it is derived from startedAt + minutes, both of which are hashed.
    const etagPayload = JSON.parse(JSON.stringify(payload));
    if (etagPayload.body && etagPayload.body.freeMode) delete etagPayload.body.freeMode.remainingSeconds;
    const etag = '"' + crypto.createHash('md5').update(JSON.stringify(etagPayload)).digest('hex') + '"';
    ctx.set('ETag', etag);
    if (ctx.request.header['if-none-match'] === etag) {
      ctx.status = 304;
      return;
    }
    ctx.type = 'application/json';
    return payload;
  },

  /**
   * POST /api/machines/:id/apply-preset
   *
   * Materialise the machine's bound preset as the CLIENT's own catalog:
   * client-owned product lines -> client-owned products -> this machine's
   * machine-cell rows (position + price carried over from the preset cells).
   *
   * Registration binds the machine to a client and nothing else, so until this
   * runs the client's portal shows no product lines at all while the kiosk
   * happily sells the preset (resolveCells falls back to it). After it runs the
   * machine has its own cells, which means /catalog and /planogram switch to
   * the client's copies on the next 5-minute FleetCatalog pull — and the client
   * can rename, re-price and re-taste them without touching the shared template.
   *
   * Idempotent and never destructive:
   *   - a machine that already has cells is left alone (`applied:false`),
   *     unless `force:true`, which then only fills positions that are still free;
   *   - a line the client already cloned from the same template is reused
   *     (matched on `base_product_line`), likewise a product of the same name
   *     inside that line — so a re-run cannot duplicate the catalog.
   *
   * Deliberately NOT copied from the template product:
   *   - `media_key`  — it is `unique`; the clone gets its media key from
   *     taste/custom_main exactly like the original (see productKey()).
   *   - `components` — a oneToMany with no inverse, so re-pointing those rows
   *     would STEAL them from the template. The kiosk payloads read `nutrition`
   *     (an embedded component, copied by value), not this relation.
   */
  async applyPreset(ctx) {
    const id = Number(ctx.params.id);
    if (!Number.isInteger(id) || id < 1) return ctx.badRequest('machine id must be a positive integer');

    const machine = await strapi.entityService.findOne('api::machine.machine', id, {
      fields: ['id', 'serial_number', 'title'],
      populate: {
        client: { fields: ['id', 'company'] },
        preset: { fields: ['id', 'name', 'isActive'] },
      },
    });
    if (!machine) return ctx.notFound(`machine ${id} not found`);
    if (!machine.client) {
      return ctx.badRequest(`machine ${id} has no client — bind it to a client before applying the preset`);
    }
    const preset = machine.preset && machine.preset.isActive !== false ? machine.preset : null;
    if (!preset) {
      return ctx.badRequest(`machine ${id} has no active preset to copy from`);
    }
    const clientId = machine.client.id;

    // The portal scopes a client's library by `author -> user -> client`
    // (`filters[author][client][id][$eq]` in pages/product-lines and in
    // getMachineCatalogProducts), and `product` has no client relation at all —
    // so an authorless clone is invisible there and every container renders
    // "product is not in this library". Stamp the client's portal user on
    // everything we create.
    const clientUsers = await strapi.entityService.findMany('plugin::users-permissions.user', {
      filters: { client: { id: clientId } },
      fields: ['id', 'username'],
      sort: { id: 'asc' },
      limit: 1,
    });
    const authorId = clientUsers && clientUsers.length ? clientUsers[0].id : null;

    const body = ctx.request.body || {};
    const force = body.force === true || (body.data && body.data.force === true);

    const existing = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
      filters: { machine: { id } },
      fields: ['id', 'position'],
      limit: 100,
    });
    if (existing.length && !force) {
      return {
        applied: false,
        reason: 'machine already has its own cells — the client catalog is live, refusing to overwrite it',
        machine: id,
        client: clientId,
        cells: existing.length,
      };
    }
    const taken = new Set(existing.map((c) => Number(c.position)));

    const presetCells = await strapi.entityService.findMany('api::preset-cell.preset-cell', {
      filters: { preset: { id: preset.id } },
      sort: { position: 'asc' },
      limit: 100,
      populate: {
        product: {
          populate: {
            taste: { fields: ['id'] },
            brand: { fields: ['id'] },
            cup: { fields: ['id'] },
            custom_main: { fields: ['id'] },
            custom_splash: { fields: ['id'] },
            custom_circle: { fields: ['id'] },
            preview: { fields: ['id'] },
            video: { fields: ['id'] },
            nutrition: true,
            dosage: true,
            product_line: {
              populate: { cups: { fields: ['id'] }, custom_splash: { fields: ['id'] } },
            },
          },
        },
      },
    });

    const out = {
      applied: true,
      machine: id,
      serial: machine.serial_number,
      client: clientId,
      preset: { id: preset.id, name: preset.name },
      lines: { created: [], reused: [] },
      products: { created: [], reused: [] },
      cells: { created: [], skipped: [] },
      author: authorId,
    };
    if (!authorId) {
      // Not fatal: the kiosk reads cells, not authorship. But the client will
      // not see the catalog in the portal until a portal user exists.
      out.warning = `client ${clientId} has no portal user — the clones are authorless and will not appear in the portal library`;
    }
    const lineCache = new Map();
    const rel = (v) => (v && v.id ? v.id : null);
    // Strip ids off embedded components: an id belongs to the TEMPLATE's row,
    // and passing it back would move that row onto the clone.
    const noId = (o) => {
      if (!o) return null;
      const c = { ...o };
      delete c.id;
      return c;
    };

    for (const pc of presetCells) {
      const position = Number(pc.position);
      const src = pc.product;
      if (!src) {
        out.cells.skipped.push({ presetCell: pc.id, reason: 'no product on the preset cell' });
        continue;
      }
      if (!Number.isInteger(position) || position < 1) {
        out.cells.skipped.push({ presetCell: pc.id, reason: `bad position ${pc.position} (containers are 1-based)` });
        continue;
      }
      if (taken.has(position)) {
        out.cells.skipped.push({ presetCell: pc.id, position, reason: 'position already assigned on this machine' });
        continue;
      }
      const srcLine = src.product_line;
      if (!srcLine) {
        out.cells.skipped.push({ presetCell: pc.id, position, reason: `product ${src.id} "${src.name}" belongs to no product line` });
        continue;
      }

      // --- 1. the client's own copy of the template line ---
      let line = lineCache.get(srcLine.id);
      if (!line) {
        const found = await strapi.entityService.findMany('api::product-line.product-line', {
          filters: { client: { id: clientId }, base_product_line: { id: srcLine.id } },
          fields: ['id', 'name'],
          limit: 1,
        });
        if (found && found.length) {
          line = found[0];
          out.lines.reused.push({ id: line.id, name: line.name, from: srcLine.id });
        } else {
          line = await strapi.entityService.create('api::product-line.product-line', {
            fields: ['id', 'name'],
            data: {
              name: srcLine.name,
              client: clientId,
              base_product_line: srcLine.id,
              is_template: false,
              isActive: true,
              author: authorId,
              isPopular: srcLine.isPopular === true,
              cups: srcLine.cups && srcLine.cups[0] ? [rel(srcLine.cups[0])] : [],
              custom_splash: rel(srcLine.custom_splash),
            },
          });
          out.lines.created.push({ id: line.id, name: line.name, from: srcLine.id });
        }
        lineCache.set(srcLine.id, line);
      }

      // --- 2. the client's own copy of the product, inside that line ---
      const dupe = await strapi.entityService.findMany('api::product.product', {
        filters: { product_line: { id: line.id }, name: { $eqi: src.name } },
        fields: ['id', 'name'],
        limit: 1,
      });
      let product;
      if (dupe && dupe.length) {
        product = dupe[0];
        out.products.reused.push({ id: product.id, name: product.name, line: line.id });
      } else {
        product = await strapi.entityService.create('api::product.product', {
          fields: ['id', 'name'],
          data: {
            name: src.name,
            description: src.description,
            product_line: line.id,
            author: authorId,
            taste: rel(src.taste),
            brand: rel(src.brand),
            cup: rel(src.cup),
            custom_main: rel(src.custom_main),
            custom_splash: rel(src.custom_splash),
            custom_circle: rel(src.custom_circle),
            preview: rel(src.preview),
            video: rel(src.video),
            nutrition: (src.nutrition || []).map(noId),
            dosage: noId(src.dosage),
            serving_qty: src.serving_qty,
            serving_unit: src.serving_unit,
            product_type: src.product_type,
            product_purpose: src.product_purpose,
            isActive: src.isActive !== false,
            isPopular: src.isPopular === true,
          },
        });
        out.products.created.push({ id: product.id, name: product.name, line: line.id, from: src.id });
      }

      // --- 3. the physical container assignment ---
      const cell = await strapi.entityService.create('api::machine-cell.machine-cell', {
        fields: ['id', 'position', 'price'],
        data: {
          machine: id,
          product: product.id,
          position,
          price: pc.price,
          isActive: pc.isActive !== false,
          cell_category: pc.cell_category || 'powder',
        },
      });
      taken.add(position);
      out.cells.created.push({ id: cell.id, position, price: cell.price, product: product.id });
    }

    if (!out.cells.created.length) {
      out.applied = false;
      out.reason = 'no preset cell could be applied';
    }
    return out;
  },

  // ===========================================================================
  // CELL STATE — the only three values a machine may write back.
  //
  // on/off, price and remaining powder are physical facts a technician standing in
  // front of the machine knows better than the portal does, and they have to be
  // settable with the network down. Everything else about a cell (product, taste,
  // cup, recipe, media) stays strictly Strapi -> machine.
  //
  // Conflict rule, deliberately clock-free: every write to one of the three bumps
  // `rev` (see the machine-cell lifecycle). The machine sends the rev it last
  // synced as `base_rev`; if the stored rev has moved on, the portal edit is by
  // definition the newer one and the machine's write is REJECTED — the response
  // carries the authoritative values so the machine adopts them on the spot.
  // Machine clocks on this fleet drift by hours, so comparing timestamps would
  // decide these conflicts by coin flip.
  // ===========================================================================

  async getCellState(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, { fields: INVENTORY_FIELDS });
    if (error) return error;
    // PATCH 41. Water and cups ride the same poll as the cells: one request already on
    // a 5-minute cycle beats a second endpoint nobody remembers to call.
    return {
      serial: ctx.params.serial,
      cells: await cellState(strapi, machine.id),
      ...inventoryState(machine),
    };
  },

  async putCellState(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, { fields: INVENTORY_FIELDS });
    if (error) return error;

    const body = ctx.request.body || {};
    const incoming = Array.isArray(body.cells) ? body.cells : [];
    // PATCH 41. `cells` may now be absent: a machine whose only change is the water
    // bottle or the cup stack has nothing to say about its cells.
    if (!Array.isArray(body.cells) && !body.water && !body.cups) {
      return ctx.badRequest('body must carry cells, water or cups');
    }

    const rows = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
      filters: { machine: { id: machine.id } },
      fields: ['id', 'position', 'isActive', 'price', 'amount_kg', 'rev'],
      populate: CELL_STATE_POPULATE,
      limit: 100,
    });
    const byPosition = new Map(rows.map((r) => [Number(r.position), r]));

    const results = [];
    const dosageResults = [];
    // Resolved lazily: only a push that actually moves a product needs it.
    let assignable = null;
    for (const c of incoming) {
      const position = Number(c.position);
      const row = byPosition.get(position);
      if (!row) {
        results.push({ position, accepted: false, reason: 'no_cell_at_position' });
        continue;
      }

      // DOSAGE SYNC. Judged before, and independently of, the rev-gated three: the recipe
      // lives on the product and answers to its own compare-and-swap. A refused price must
      // not cost the cell its recipe update, nor the other way round.
      if (c.dosage && typeof c.dosage === 'object') {
        dosageResults.push({ position, ...(await applyCellDosage(strapi, row, c.dosage)) });
      }
      // A missing base_rev means the machine has never synced this cell. Treat it as
      // rev 0 rather than as a free pass: a fresh machine must not be able to wipe a
      // price the portal set while it was offline.
      const baseRev = Number(c.base_rev ?? 0);
      if (baseRev !== Number(row.rev || 0)) {
        results.push({
          position,
          accepted: false,
          reason: 'stale_rev',
          detail: `machine sent base_rev ${baseRev}, cell is at rev ${row.rev || 0}`,
        });
        continue;
      }

      const data = {};
      if (typeof c.isActive === 'boolean' && c.isActive !== Boolean(row.isActive)) {
        data.isActive = c.isActive;
      }
      if (c.price !== undefined && c.price !== null) {
        const price = Number(c.price);
        if (!isFinite(price) || price < 0 || price > 1000) {
          results.push({ position, accepted: false, reason: 'bad_price', detail: String(c.price) });
          continue;
        }
        if (Math.abs(price - Number(row.price ?? -1)) > 1e-9) data.price = price;
      }
      // Which product this container now holds, set from the assortment screen. Rides the
      // same base_rev check as the other three: the lifecycle bumps rev when the portal
      // reassigns a cell, so a machine that has not seen that edit is refused and adopts.
      if (c.product_id !== undefined && c.product_id !== null) {
        const wanted = Number(c.product_id);
        if (!Number.isInteger(wanted) || wanted <= 0) {
          results.push({ position, accepted: false, reason: 'bad_product', detail: String(c.product_id) });
          continue;
        }
        if (wanted !== (row.product && row.product.id)) {
          if (!assignable) assignable = await assignableProductIds(strapi, machine.id);
          if (!assignable.has(wanted)) {
            results.push({
              position,
              accepted: false,
              reason: 'product_not_in_catalog',
              detail: `product ${wanted} is not in this machine's catalog`,
            });
            continue;
          }
          data.product = wanted;
        }
      }
      if (c.amount_kg !== undefined && c.amount_kg !== null) {
        const kg = Number(c.amount_kg);
        // The machine stores remains as an int and uses int.MaxValue for "not
        // counted"; that sentinel divided by 1000 must never land in the portal as
        // a two-million-kilogram container.
        if (!isFinite(kg) || kg < 0 || kg > 100) {
          results.push({ position, accepted: false, reason: 'bad_amount', detail: String(c.amount_kg) });
          continue;
        }
        if (Math.abs(kg - Number(row.amount_kg ?? -1)) > 1e-9) data.amount_kg = kg;
      }

      if (!Object.keys(data).length) {
        results.push({ position, accepted: true, reason: 'unchanged' });
        continue;
      }

      data.local_source = 'machine';
      data.local_synced_at = new Date().toISOString();
      await strapi.entityService.update('api::machine-cell.machine-cell', row.id, { data });
      results.push({ position, accepted: true, changed: Object.keys(data).filter((k) => k !== 'local_source' && k !== 'local_synced_at') });
    }

    // Always answer with the full authoritative state, accepted or not: one round
    // trip has to be enough for the machine to end up in sync either way.
    // PATCH 41. Water and cups are judged after the cells and re-read afterwards, so the
    // answer always carries the state the machine must end up holding — including the
    // values that were just refused, which is how a stale machine converges in one trip.
    const inventory = await applyMachineInventory(strapi, machine, body);
    const rejected = results.filter((r) => !r.accepted).length
      + dosageResults.filter((r) => !r.accepted).length
      + Object.values(inventory).filter((r) => !r.accepted).length;
    ctx.set('X-Cell-State-Rejected', String(rejected));
    const fresh = await strapi.entityService.findOne('api::machine.machine', machine.id, {
      fields: INVENTORY_FIELDS,
    });
    return {
      serial: ctx.params.serial,
      results,
      // Kept out of `results` on purpose: a machine on patch 40/41 reads that array's
      // `accepted` as the verdict on its three fields, and a recipe refusal must not
      // read to it as a refused price.
      dosage_results: dosageResults,
      inventory,
      cells: await cellState(strapi, machine.id),
      ...inventoryState(fresh),
    };
  },

  // --- FREE MODE -----------------------------------------------------------

  // GET /api/machines/:serial/free-mode — machine-facing, same bearer as /settings.
  async getFreeMode(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, { fields: FREE_MODE_FIELDS });
    if (error) return error;
    return { serial: ctx.params.serial, freeMode: freeModeState(machine) };
  },

  // POST /api/machines/:serial/free-mode — the KIOSK writes back: the service-menu
  // toggle was used, or its own countdown ran out. base_rev is required here.
  async putFreeMode(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, { fields: FREE_MODE_FIELDS });
    if (error) return error;

    const parsed = parseFreeModeInput(ctx.request.body);
    if (parsed.error) return ctx.badRequest(parsed.error);

    const result = await applyFreeMode(strapi, machine, {
      enabled: parsed.enabled,
      minutes: parsed.minutes,
      source: 'machine',
      baseRev: ctx.request.body.base_rev ?? 0,
    });
    if (!result.accepted) ctx.set('X-Free-Mode-Rejected', result.reason);
    return { serial: ctx.params.serial, ...result };
  },

  // PUT /api/machines/:id/free-mode — the PORTAL writes: authenticated user, no
  // base_rev (a human is looking at the current state on screen).
  async setFreeMode(ctx) {
    const id = Number(ctx.params.id);
    if (!Number.isInteger(id) || id <= 0) return ctx.badRequest('bad machine id');

    const parsed = parseFreeModeInput(ctx.request.body);
    if (parsed.error) return ctx.badRequest(parsed.error);

    const machine = await strapi.entityService.findOne('api::machine.machine', id, {
      fields: FREE_MODE_FIELDS,
    });
    if (!machine) return ctx.notFound(`no machine ${id}`);

    const result = await applyFreeMode(strapi, machine, {
      enabled: parsed.enabled,
      minutes: parsed.minutes,
      source: 'portal',
      baseRev: ctx.request.body.base_rev,
    });
    return { id, ...result };
  },

  // --- PROMO CODES ---------------------------------------------------------

  // GET /api/machines/:serial/promo/:code — machine-facing, same bearer as /settings.
  // Read-only: checking a code must never consume it, the customer may still walk away.
  async checkPromo(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, {
      fields: ['id', 'secret', 'serial_number'],
      populate: { client: { fields: ['id'] } },
    });
    if (error) return error;

    const promo = await findPromoByCode(strapi, ctx.params.code, machine);
    const verdict = promoVerdict(promo, machine, Date.now());
    if (!verdict.ok) ctx.set('X-Promo-Reason', verdict.reason);
    return { type: 'promoCodeCheckRequestExport', body: promoBody(promo, verdict) };
  },

  // POST /api/machines/:serial/promo-redeem {id, uuid} — the drink is being poured.
  //
  // Idempotent on uuid: the kiosk sends the sale uuid it generated, and replaying it
  // returns the same counters instead of spending the code again. The re-check is not
  // ceremony — minutes can pass between the customer entering the code and the machine
  // committing to pour, and the last use may have gone to another machine meanwhile.
  async redeemPromo(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx, {
      fields: ['id', 'secret', 'serial_number'],
      populate: { client: { fields: ['id'] } },
    });
    if (error) return error;

    const body = ctx.request.body || {};
    const id = Number(body.id);
    const uuid = String(body.uuid || '').trim();
    if (!Number.isInteger(id) || id <= 0) return ctx.badRequest('id must be a promo-code id');
    if (!uuid) return ctx.badRequest('uuid is required (the sale uuid)');

    const promo = await strapi.entityService.findOne('api::promo-code.promo-code', id, {
      fields: PROMO_FIELDS,
      populate: { client: { fields: ['id'] }, machine: { fields: ['id'] } },
    });
    const verdict = promoVerdict(promo, machine, Date.now());
    if (!verdict.ok) {
      ctx.set('X-Promo-Reason', verdict.reason);
      return { accepted: false, reason: verdict.reason };
    }

    const log = Array.isArray(promo.redemptions) ? promo.redemptions : [];
    const already = log.find((r) => r && r.uuid === uuid);
    if (already) {
      return { accepted: true, duplicate: true, used_count: Number(promo.used_count || 0), qty: promo.qty };
    }

    const entry = { uuid, serial: machine.serial_number, at: new Date().toISOString() };
    const used = Number(promo.used_count || 0) + 1;
    const max = Number(promo.qty);
    await strapi.entityService.update('api::promo-code.promo-code', promo.id, {
      data: {
        used_count: used,
        redemptions: log.concat([entry]),
        // A code that has just run out stops being offered anywhere else, and the
        // portal shows why without anybody having to compare two numbers.
        ...(Number.isFinite(max) && max > 0 && used >= max ? { status: 'expired' } : {}),
      },
    });
    return { accepted: true, used_count: used, qty: promo.qty };
  },
}));
