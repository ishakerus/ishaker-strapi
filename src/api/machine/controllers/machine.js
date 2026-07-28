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

// Machine cup folder key: splash frame prefix before "_splash_NN" wins; else
// image stem minus a leading "cup-"; else name slug (matches load_strapi_media).
function cupKey(cup) {
  if (!cup) return 'default';
  const frames = cup.default_splash && cup.default_splash.images;
  const first = Array.isArray(frames) && frames[0];
  if (first && /_splash_\d+/.test(first.name)) return first.name.split('_splash_')[0];
  if (cup.image && cup.image.name) return stem(cup.image.name).replace(/^cup-/, '');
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
function pricesFor(cell, d) {
  const out = [];
  const full = cell.price != null ? Number(cell.price) : Number(d.full_drink_price);
  const fullVol = Number(d.full_drink_volume) || 300;
  if (full > 0 && fullVol >= 50) out.push({ id: cell.id, volume: fullVol, price: full });
  const small = Number(d.small_drink_price);
  const smallVol = Number(d.small_drink_volume);
  if (small > 0 && smallVol >= 50) out.push({ id: cell.id * 1000 + 1, volume: smallVol, price: small });
  return out;
}

// Physical powder containers per model. STOPGAP: this belongs on
// machine-type as a `container_count` field, but schema changes are dev-only and
// the dev instance is unreachable. Unknown model -> upper bound not enforced.
const CONTAINERS = { 'shaker s': 4, 'shaker touch': 8 };

const CELL_POPULATE = {
  product: {
    populate: {
      brand: { populate: { logo: true } },
      taste: { populate: { main: true, default_splash: { populate: { images: true } } } },
      custom_main: true,
      custom_splash: true,
      nutrition: true,
      dosage: true,
      product_line: {
        populate: {
          cup: { populate: { image: true, default_splash: { populate: { images: true } } } },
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

function bearer(ctx) {
  const h = ctx.request.header.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

// A machine may present EITHER the fleet-wide CATALOG_TOKEN or its OWN `secret`.
//
// The per-machine secret is what bootstrap already generates and stores at registration
// (machine.secret, 64 hex, private), so a freshly bootstrapped unit can write a working
// fleet.json with a credential it is holding anyway — no shared token to distribute, and
// nothing for an operator to paste per machine. It is also strictly better security: a
// leaked per-machine secret exposes one machine's catalog, not the whole fleet's.
//
// The shared token stays valid so machines provisioned before this keep working.
function authorized(ctx, machine) {
  const token = bearer(ctx);
  if (!token) return false;
  const shared = process.env.CATALOG_TOKEN;
  if (shared && token === shared) return true;
  return Boolean(machine && machine.secret && token === machine.secret);
}

module.exports = createCoreController('api::machine.machine', ({ strapi }) => ({
  async catalog(ctx) {
    // Auth is checked AFTER the machine is resolved: the accepted credential may be this
    // machine's own secret. Reject a request with no bearer at all up front so an
    // unauthenticated caller cannot probe which serials exist.
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');

    // --- resolve machine by serial: EXACT match first, digits-only fallback.
    // (A digits-only hit can collide with a stale duplicate record, e.g.
    // "MS-25081725" vs old record "25081725" — exact must always win.) ---
    const serial = ctx.params.serial;
    const digits = String(serial).replace(/\D/g, '');
    const mPopulate = {
      preset: { fields: ['id', 'isActive'] },
      machine_type: { fields: ['id', 'name'] },
    };
    const mFields = ['id', 'secret'];
    let machines = await strapi.entityService.findMany('api::machine.machine', {
      filters: { serial_number: serial },
      fields: mFields,
      populate: mPopulate,
      limit: 1,
    });
    if (!(machines && machines.length) && digits && digits !== serial) {
      machines = await strapi.entityService.findMany('api::machine.machine', {
        filters: { serial_number: digits },
        fields: mFields,
        populate: mPopulate,
        limit: 1,
      });
    }
    const machine = machines && machines[0];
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
      const view = { id: (line.cup && line.cup.id) || 0, name: cupKey(line.cup) };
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

        outLine.ingredients.push({
          id: p.id,
          name: productKey(p), // slug key: drives media lookup + DB dictionary key (telemetry convention)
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
    const digits = String(serial).replace(/\D/g, '');
    const machines = await strapi.entityService.findMany('api::machine.machine', {
      filters: { $or: [{ serial_number: serial }, ...(digits ? [{ serial_number: digits }] : [])] },
      fields: ['id', 'secret'],
      populate: {
        preset: { fields: ['id', 'isActive'] },
        machine_type: { fields: ['id', 'name'] },
      },
      limit: 1,
    });
    const machine = machines && machines[0];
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
      const cup = line && line.cup;
      const productAmt = Number(d.product) || 30;
      const servingQty = Number(p.serving_qty) || 100;
      const ratio = productAmt / servingQty;
      const configMachine = JSON.stringify(dosageFields(d));

      products.push({
        cellNumbers: [cellNumber],
        ingredientId: p.id,
        name: productKey(p),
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
}));
