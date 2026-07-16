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
 * Scoping: serial -> machine -> machine.product_lines (explicit assignment);
 * fallback: all active lines authored by the machine's client's portal users.
 * Template lines (is_template, or authored by "root") are never exported
 * unless explicitly assigned to the machine.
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

module.exports = createCoreController('api::machine.machine', ({ strapi }) => ({
  async catalog(ctx) {
    const expected = process.env.CATALOG_TOKEN;
    if (expected) {
      const auth = ctx.request.header.authorization || '';
      if (auth !== `Bearer ${expected}`) return ctx.unauthorized('bad catalog token');
    }

    // --- resolve machine by serial: EXACT match first, digits-only fallback.
    // (A digits-only hit can collide with a stale duplicate record, e.g.
    // "MS-25081725" vs old record "25081725" — exact must always win.) ---
    const serial = ctx.params.serial;
    const digits = String(serial).replace(/\D/g, '');
    const mPopulate = { client: { fields: ['id', 'company'] }, product_lines: { fields: ['id'] } };
    let machines = await strapi.entityService.findMany('api::machine.machine', {
      filters: { serial_number: serial },
      populate: mPopulate,
      limit: 1,
    });
    if (!(machines && machines.length) && digits && digits !== serial) {
      machines = await strapi.entityService.findMany('api::machine.machine', {
        filters: { serial_number: digits },
        populate: mPopulate,
        limit: 1,
      });
    }
    const machine = machines && machines[0];
    if (!machine) return ctx.notFound(`no machine for serial ${serial}`);

    // --- pick product lines: explicit assignment wins; else client fallback ---
    const linePopulate = {
      cup: { populate: { image: true, default_splash: { populate: { images: true } } } },
      brands: { populate: { logo: true } },
      custom_splash: { populate: { images: true } },
      author: { populate: { client: { fields: ['id'] } } },
      products: {
        populate: {
          taste: { populate: { main: true, default_splash: { populate: { images: true } }, default_circle: { populate: { images: true } } } },
          custom_splash: { populate: { images: true } },
          custom_circle: { populate: { images: true } },
          custom_main: true,
          nutrition: true,
          dosage: true,
        },
      },
    };

    const assignedIds = (machine.product_lines || []).map((l) => l.id);
    let lines = [];
    if (assignedIds.length) {
      lines = await strapi.entityService.findMany('api::product-line.product-line', {
        filters: { id: { $in: assignedIds } },
        populate: linePopulate,
        limit: 500,
      });
    } else if (machine.client) {
      const all = await strapi.entityService.findMany('api::product-line.product-line', {
        populate: linePopulate,
        limit: 500,
      });
      lines = all.filter(
        (l) =>
          l.isActive !== false &&
          l.is_template !== true &&
          l.author && l.author.client && l.author.client.id === machine.client.id
      );
    }

    // --- build DataBaseResponse: brand -> ingredientLines -> ingredients ---
    const brands = new Map();
    for (const line of lines) {
      if (line.isActive === false) continue;
      const brand = (line.brands && line.brands[0]) || { id: 0, name: 'iShaker', logo: null };
      const view = { id: (line.cup && line.cup.id) || 0, name: cupKey(line.cup) };

      if (!brands.has(brand.id)) {
        brands.set(brand.id, { id: brand.id, name: brand.name, mediaKey: brandKey(brand), ingredientLines: [] });
      }
      const outLine = { id: line.id, name: line.name, ingredients: [] };
      brands.get(brand.id).ingredientLines.push(outLine);

      for (const p of line.products || []) {
        if (p.isActive === false) continue;
        const cat = CATEGORY[p.product_type];
        if (!cat) continue;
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
      if (!outLine.ingredients.length) brands.get(brand.id).ingredientLines.pop();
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
}));
