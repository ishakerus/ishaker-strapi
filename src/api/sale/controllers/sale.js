'use strict';

/**
 * sale controller
 *
 * Two custom actions on top of the core one:
 *
 *   POST /api/machines/:serial/sales   — the machine pushes drinks it has made
 *                                        (Bearer CATALOG_TOKEN or machine.secret)
 *   GET  /api/sales-summary            — the portal asks "how many cups, how much
 *                                        money, how much powder and water"
 *
 * WHY A DRINK EVENT AND NOT A PAYMENT. Nayax is Max's cabinet, we have no token and
 * no API, and that has blocked sales reporting for months. But the kiosk already
 * knows everything that matters the moment the controller answers DrinkPreparingSuccess:
 * which product, which container, which cup, what it charged, what the recipe consumed.
 * That fact is ours, it needs no third party, and it is the honest denominator for
 * "how much does this location sell". Card settlement, refunds and fees stay a Nayax
 * fact and arrive later on separate rows (source=nayax) — never summed with these.
 */

const { createCoreController } = require('@strapi/strapi').factories;
const { resolveMachineBySerial, bearer } = require('../../../utils/machine-identity');

const MAX_BATCH = 200;
const MAX_SUMMARY_ROWS = 20000;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const int = (v) => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};

// --- local wall clock -> UTC -------------------------------------------------
// The machine sends the time it believes it is, plus the zone it is running in.
// It does NOT send UTC, and we do not let it: kiosk clocks here drift by hours
// (machine 25 was off by more than a working day after the 07-27 network flap),
// and a drifted clock that also claims to be UTC is undetectable. Local + zone
// at least stays right for the location owner reading "sold at 14:32", and a
// drifted one shows up as a sale in the future, which we can catch.
function tzOffsetMs(ts, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = {};
  for (const part of dtf.formatToParts(new Date(ts))) {
    if (part.type !== 'literal') p[part.type] = part.value;
  }
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - ts;
}

function localToUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(local || ''));
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (!tz) return new Date(naive);
  try {
    // Two passes: the offset depends on the instant, and the instant on the offset.
    // One refinement is enough everywhere except inside a DST jump, where either
    // answer is defensible.
    let t = naive - tzOffsetMs(naive, tz);
    t = naive - tzOffsetMs(t, tz);
    return new Date(t);
  } catch (e) {
    return new Date(naive); // unknown zone: treat as UTC rather than drop the sale
  }
}

const iso = (d) => (d instanceof Date && !isNaN(d) ? d.toISOString() : null);

// --- inventory: a drink that was made has already been drunk ---------------------
//
// Every dispensed drink takes powder out of a container, water out of the bottle and
// a cup off the stack. Until now Strapi only learned that from the machine's own
// /cell-state push, which means an UNPATCHED machine (24 of 36) had inventory that
// never moved, and a patched one moved only on its 5-minute tick. Doing it here makes
// the drink event itself the accounting entry — no Nayax, no second channel.
//
// TWO SOURCES, IN THIS ORDER:
//   measured — the sale carries `remains_after`, the machine's own counters snapshotted
//              AFTER RemainsController debited the pour. Adopt it wholesale: it already
//              includes every earlier drink in the batch and cannot drift.
//   recipe   — no snapshot (CSV harvest, older patch). Subtract what the recipe called
//              for. Nominal: powder is dosed by time, so this drifts on an uncalibrated
//              cell and is corrected the moment a real snapshot arrives.
//
// THE REV IS DELIBERATELY NOT BUMPED, AND THAT IS WHY THESE WRITES GO STRAIGHT TO THE
// TABLE. `rev` is the conflict token between portal and machine (patch 33/41): a bump
// means "a human moved this on the website, adopt it". A pour is not that. Bumping here
// would make every machine adopt Strapi's arithmetic over its own measured counter, and
// would reject the machine's next push as stale_rev on every single cup.
//
// The bump lives in the machine-cell lifecycle and fires on any amount_kg change, so the
// only way past it is not to go through it. A raw knex update is the honest way: teaching
// the lifecycle an "explicit rev wins" exception would ALSO disable the bump for the admin
// panel, whose content-manager posts the whole row — rev included — on every save, and a
// container refilled from the admin panel would then never reach the machine.
//
// The cost of the raw write is that it must set updated_at itself, and that this file now
// knows two column names. Both are checked by the round-trip test in the sales knowledge.
//
// STALE SALES DO NOT MOVE INVENTORY. A CSV backfill can carry ten months of drinks;
// replaying those against today's containers would zero the whole fleet. Only drinks
// from the last 24 hours touch inventory — the rest are recorded as sales and nothing more.
const INVENTORY_MAX_AGE_MS = 24 * 3600 * 1000;
const MAINS = 'mains';

const grams2kg = (g) => Math.round(g) / 1000;

// Strapi's sqlite stores datetimes as epoch-ms integers; a Date object handed to knex
// would land as a string this same Strapi then fails to read back.
const dbNow = (strapi) => {
  const client = String(strapi.db?.connection?.client?.config?.client || '');
  return /sqlite/i.test(client) ? Date.now() : new Date();
};

// What one sale took out of which container. `writeoffs` is authoritative when present:
// it is the only shape that carries both halves of a mix and the add-on container.
function consumptionByPosition(sale) {
  const out = new Map();
  const add = (pos, grams) => {
    const p = int(pos);
    const g = num(grams);
    if (p === null || g === null || !(g > 0)) return;
    out.set(p, (out.get(p) || 0) + g);
  };

  if (Array.isArray(sale.writeoffs) && sale.writeoffs.length) {
    for (const w of sale.writeoffs) {
      let g = num(w?.grams);
      if (g !== null && String(w?.unit || '').toLowerCase() === 'kg') g *= 1000;
      add(w?.position, g);
    }
    if (out.size) return out;
  }

  // Fallback for rows without writeoffs. A mix splits the recipe across both
  // containers the way RemainsController does — half each.
  const powder = num(sale.powder_g);
  if (powder !== null && powder > 0) {
    if (sale.cell_position_2 !== null && sale.cell_position_2 !== undefined) {
      add(sale.cell_position, powder / 2);
      add(sale.cell_position_2, powder / 2);
    } else {
      add(sale.cell_position, powder);
    }
  }
  add(sale.addon_position, sale.addon_g);
  return out;
}

async function applyInventory(strapi, machineId, events) {
  const report = { applied: false, cells: [], water: null, cups: null, skipped_stale: 0 };
  const now = Date.now();

  const fresh = events.filter(
    (e) =>
      e.outcome === 'dispensed' &&
      e.occurred_at instanceof Date &&
      now - e.occurred_at.getTime() <= INVENTORY_MAX_AGE_MS
  );
  report.skipped_stale = events.length - fresh.length;
  if (!fresh.length) return report;

  fresh.sort((a, b) => a.occurred_at - b.occurred_at);
  const snapshotSale = [...fresh].reverse().find((e) => e.remains_after) || null;
  const snapshot = snapshotSale?.remains_after || null;
  const containers =
    snapshot && snapshot.containers && typeof snapshot.containers === 'object' ? snapshot.containers : null;

  const gramsByPos = new Map();
  let waterMl = 0;
  let cupsUsed = 0;
  for (const e of fresh) {
    for (const [pos, g] of consumptionByPosition(e)) gramsByPos.set(pos, (gramsByPos.get(pos) || 0) + g);
    waterMl += num(e.water_ml) || 0;
    cupsUsed += int(e.cups_used) || 0;
  }

  // --- powder, per container -----------------------------------------------------
  const positions = new Set(gramsByPos.keys());
  if (containers) for (const k of Object.keys(containers)) positions.add(Number(k));

  if (positions.size) {
    const rows = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
      filters: { machine: { id: machineId } },
      fields: ['id', 'position', 'amount_kg', 'rev'],
      limit: 100,
    });
    for (const row of rows || []) {
      const pos = Number(row.position);
      if (!positions.has(pos)) continue;
      const current = Number(row.amount_kg);
      const have = isFinite(current) ? current : 0;

      let next = null;
      let mode = null;
      const measured = containers ? containers[String(pos)] : undefined;
      if (measured !== undefined && measured !== null && isFinite(Number(measured))) {
        const g = Number(measured);
        // The kiosk stores remains as an int and uses int.MaxValue for "not counted";
        // that sentinel must never land in the portal as a two-million-kilo container.
        if (g < 0 || g > 100000) continue;
        next = grams2kg(g);
        mode = 'measured';
      } else {
        const used = gramsByPos.get(pos) || 0;
        if (!(used > 0)) continue;
        next = Math.max(0, grams2kg(have * 1000 - used));
        mode = 'recipe';
      }

      if (Math.abs(next - have) < 1e-9) {
        report.cells.push({ position: pos, amount_kg: next, mode, changed: false });
        continue;
      }
      const stamp = dbNow(strapi);
      await strapi.db
        .connection('machine_cells')
        .where({ id: row.id })
        .update({ amount_kg: next, local_source: 'machine', local_synced_at: stamp, updated_at: stamp });
      report.cells.push({ position: pos, amount_kg: next, mode, changed: true });
      report.applied = true;
    }
  }

  // --- water and cups, on the machine row ----------------------------------------
  const m = await strapi.entityService.findOne('api::machine.machine', machineId, {
    fields: ['id', 'water_type', 'water_amount_liters', 'water_rev', 'cups_amount', 'cups_rev'],
  });
  const data = {};

  if (m?.water_type === MAINS) {
    // Plumbed to the mains: there is no bottle to empty and nothing to count.
    report.water = { skipped: 'mains' };
  } else {
    const measured = snapshot ? snapshot.water_ml : undefined;
    let next = null;
    let mode = null;
    if (measured !== undefined && measured !== null && isFinite(Number(measured)) && Number(measured) >= 0 && Number(measured) <= 100000) {
      next = Number((Number(measured) / 1000).toFixed(2));
      mode = 'measured';
    } else if (waterMl > 0) {
      next = Math.max(0, Number(((Number(m?.water_amount_liters) || 0) - waterMl / 1000).toFixed(2)));
      mode = 'recipe';
    }
    if (next !== null) {
      if (Math.abs(next - (Number(m?.water_amount_liters) || 0)) > 1e-9) {
        data.water_amount_liters = next; // water_rev untouched: see the note above
        report.water = { liters: next, mode, changed: true };
      } else {
        report.water = { liters: next, mode, changed: false };
      }
    }
  }

  {
    const measured = snapshot ? snapshot.cups : undefined;
    let next = null;
    let mode = null;
    if (measured !== undefined && measured !== null && Number.isInteger(Number(measured)) && Number(measured) >= 0 && Number(measured) <= 10000) {
      next = Number(measured);
      mode = 'measured';
    } else if (cupsUsed > 0) {
      next = Math.max(0, (int(m?.cups_amount) || 0) - cupsUsed);
      mode = 'recipe';
    }
    if (next !== null) {
      if (next !== (int(m?.cups_amount) || 0)) {
        data.cups_amount = next; // cups_rev untouched: see the note above
        report.cups = { amount: next, mode, changed: true };
      } else {
        report.cups = { amount: next, mode, changed: false };
      }
    }
  }

  if (Object.keys(data).length) {
    await strapi.db
      .connection('machines')
      .where({ id: machineId })
      .update({ ...data, updated_at: dbNow(strapi) });
    report.applied = true;
  }

  return report;
}

module.exports = createCoreController('api::sale.sale', ({ strapi }) => ({
  /**
   * POST /api/machines/:serial/sales
   *
   * Body: { sales: [ { ... }, ... ] }  (max 200)
   * Reply: { accepted: [uuid], duplicate: [uuid], rejected: [{uuid, reason}] }
   *
   * The machine keeps a row queued until it appears in accepted OR duplicate, so a
   * reply lost on the way back costs one retry and nothing else. sale_uuid is the
   * idempotency key and it is the SAME uuid fleetsales.py reads out of the SaleCache
   * CSVs — a machine can be harvested and patched at once without doubling its sales.
   */
  async ingest(ctx) {
    if (!bearer(ctx)) return ctx.unauthorized('missing bearer token');
    const { machine, error } = await resolveMachineBySerial(strapi, ctx);
    if (error) return error;

    const body = ctx.request.body || {};
    const rows = Array.isArray(body.sales) ? body.sales : Array.isArray(body) ? body : null;
    if (!rows) return ctx.badRequest('expected { sales: [...] }');
    if (rows.length > MAX_BATCH) return ctx.badRequest(`batch too large (${rows.length} > ${MAX_BATCH})`);
    if (!rows.length) return { accepted: [], duplicate: [], rejected: [] };

    // Machine context: client, currency and the cell map are the same for every row
    // in the batch, so they are resolved once.
    const full = await strapi.entityService.findOne('api::machine.machine', machine.id, {
      fields: ['id', 'serial_number'],
      populate: {
        client: { fields: ['id'] },
        currency: { fields: ['id', 'code'] },
      },
    });
    const clientId = full?.client?.id || null;
    const currencyId = full?.currency?.id || null;
    const currencyCode = full?.currency?.code || null;

    const cells = await strapi.entityService.findMany('api::machine-cell.machine-cell', {
      filters: { machine: { id: machine.id } },
      fields: ['id', 'position'],
      populate: {
        product: {
          fields: ['id'],
          populate: {
            product_line: { fields: ['id'] },
            taste: { fields: ['id'] },
            cup: { fields: ['id'] },
          },
        },
      },
      limit: 100,
    });
    const cellByPos = new Map((cells || []).map((c) => [Number(c.position), c]));

    const uuids = rows.map((r) => String(r.sale_uuid || '').trim()).filter(Boolean);
    const known = new Set();
    if (uuids.length) {
      const hits = await strapi.entityService.findMany('api::sale.sale', {
        fields: ['sale_uuid', 'nayax_transaction_id'],
        filters: {
          $or: [
            { sale_uuid: { $in: uuids } },
            { nayax_transaction_id: { $in: uuids.map((u) => 'sv:' + u) } },
          ],
        },
        limit: MAX_BATCH * 2,
      });
      for (const h of hits || []) {
        if (h.sale_uuid) known.add(h.sale_uuid);
        if (h.nayax_transaction_id && h.nayax_transaction_id.startsWith('sv:')) {
          known.add(h.nayax_transaction_id.slice(3));
        }
      }
    }

    const accepted = [];
    const duplicate = [];
    const rejected = [];
    const consumed = [];
    const now = new Date();

    for (const r of rows) {
      const uuid = String(r.sale_uuid || '').trim();
      if (!uuid) {
        rejected.push({ uuid: null, reason: 'missing sale_uuid' });
        continue;
      }
      if (known.has(uuid)) {
        duplicate.push(uuid);
        continue;
      }

      const tz = r.machine_tz ? String(r.machine_tz) : null;
      let occurred = localToUtc(r.occurred_at_local, tz);
      const raw = { ...(r.raw && typeof r.raw === 'object' ? r.raw : {}) };
      if (!occurred) {
        occurred = now;
        raw.clock_missing = true;
      } else if (occurred.getTime() - now.getTime() > 48 * 3600 * 1000) {
        // A sale two days in the future is a broken RTC, not a sale. Keep the number
        // the machine sent, but do not let it poison every "last 30 days" chart.
        raw.clock_suspect = occurred.toISOString();
        occurred = now;
      }

      const pos = int(r.cell_position);
      const cell = pos === null ? null : cellByPos.get(pos) || null;
      const cellProduct = cell?.product || null;
      const cell2 = int(r.cell_position_2) === null ? null : cellByPos.get(int(r.cell_position_2)) || null;
      const addonCell = int(r.addon_position) === null ? null : cellByPos.get(int(r.addon_position)) || null;

      // The cell is authoritative for WHAT was in the container. Ids the kiosk sends
      // are only a cross-check: on a machine that is not in catalog mode they belong
      // to the telemetry id space and mean nothing here.
      const productId = cellProduct?.id || null;
      if (r.product_id && productId && Number(r.product_id) !== Number(productId)) {
        raw.product_id_mismatch = { machine: Number(r.product_id), cell: Number(productId) };
      }
      if (!productId && r.product_id) raw.unresolved_product_id = Number(r.product_id);

      const amount = num(r.amount);
      const data = {
        sale_uuid: uuid,
        source: 'kiosk',
        outcome: ['dispensed', 'failed', 'refunded', 'unknown'].includes(r.outcome) ? r.outcome : 'dispensed',
        machine: machine.id,
        client: clientId,
        serial_number: ctx.params.serial,
        occurred_at: iso(occurred),
        occurred_at_local: r.occurred_at_local ? String(r.occurred_at_local) : null,
        machine_tz: tz,
        reported_at: iso(now),
        machine_cell: cell?.id || null,
        cell_position: pos,
        product: productId,
        product_line: cellProduct?.product_line?.id || null,
        taste: cellProduct?.taste?.id || null,
        cup: cellProduct?.cup?.id || null,
        product_name: r.product_name ? String(r.product_name) : null,
        cup_size: r.cup_size ? String(r.cup_size) : null,
        drink_volume_ml: int(r.drink_volume_ml),
        is_mix: Boolean(r.is_mix || cell2),
        product_2: cell2?.product?.id || null,
        taste_2: cell2?.product?.taste?.id || null,
        list_price: num(r.list_price),
        amount: amount === null ? 0 : amount,
        discount_amount: num(r.discount_amount) || 0,
        promo_code: r.promo_code ? String(r.promo_code) : null,
        is_free: Boolean(r.is_free) || amount === 0,
        currency: currencyId,
        currency_code: currencyCode,
        payment_method: r.payment_method ? String(r.payment_method) : null,
        powder_g: num(r.powder_g),
        water_ml: num(r.water_ml),
        cups_used: int(r.cups_used) === null ? 1 : int(r.cups_used),
        addon_product: addonCell?.product?.id || null,
        addon_g: num(r.addon_g),
        writeoffs: Array.isArray(r.writeoffs) ? r.writeoffs : null,
        remains_after: r.remains_after && typeof r.remains_after === 'object' ? r.remains_after : null,
        patch_slug: r.patch_slug ? String(r.patch_slug) : null,
        status: 'settled',
        raw: Object.keys(raw).length ? raw : null,
      };

      try {
        await strapi.entityService.create('api::sale.sale', { data });
        accepted.push(uuid);
        known.add(uuid);
        // Only a row that actually landed moves inventory — a duplicate must never
        // debit the same container twice.
        consumed.push({
          outcome: data.outcome,
          occurred_at: occurred,
          cell_position: pos,
          cell_position_2: int(r.cell_position_2),
          addon_position: int(r.addon_position),
          writeoffs: data.writeoffs,
          powder_g: data.powder_g,
          addon_g: data.addon_g,
          water_ml: data.water_ml,
          cups_used: data.cups_used,
          remains_after: data.remains_after,
        });
      } catch (e) {
        // A unique-constraint hit means a concurrent push already landed it: that is
        // a duplicate, not a failure, or the machine would retry it forever.
        const msg = String(e?.message || e);
        if (/unique/i.test(msg)) duplicate.push(uuid);
        else rejected.push({ uuid, reason: msg.slice(0, 200) });
      }
    }

    // `apply_inventory: false` is for a deliberate backfill: record the history,
    // leave today's containers alone.
    const inventory =
      body.apply_inventory === false
        ? { applied: false, skipped: 'apply_inventory=false' }
        : await applyInventory(strapi, machine.id, consumed);

    strapi.log.info(
      `[sales] ${ctx.params.serial}: +${accepted.length} accepted, ${duplicate.length} dup, ` +
        `${rejected.length} rejected, inventory ${inventory.applied ? 'moved' : 'unchanged'}`
    );
    return { accepted, duplicate, rejected, inventory };
  },

  /**
   * GET /api/sales-summary?machine=&client=&from=&to=&group=day|product|machine|cell
   *
   * Aggregation for the portal. Ownership is enforced by the Next BFF the same way it
   * is for every other portal read — this action trusts the client/machine filter it
   * is given, so it must never be reachable by a browser directly.
   *
   * Path is /sales-summary and not /sales/summary on purpose: the core router owns
   * /sales/:id, and "summary" would be matched as an id depending on route order.
   */
  async summary(ctx) {
    const q = ctx.query || {};
    const filters = { outcome: 'dispensed', source: { $in: ['kiosk', 'csv_harvest'] } };
    if (q.machine) filters.machine = { id: Number(q.machine) };
    if (q.client) filters.client = { id: Number(q.client) };
    if (q.source) filters.source = String(q.source);
    const from = q.from ? new Date(String(q.from)) : null;
    const to = q.to ? new Date(String(q.to)) : null;
    if (from && !isNaN(from)) filters.occurred_at = { ...(filters.occurred_at || {}), $gte: from.toISOString() };
    if (to && !isNaN(to)) filters.occurred_at = { ...(filters.occurred_at || {}), $lte: to.toISOString() };

    const rows = await strapi.entityService.findMany('api::sale.sale', {
      filters,
      fields: ['occurred_at', 'occurred_at_local', 'amount', 'powder_g', 'water_ml', 'cups_used',
               'addon_g', 'writeoffs', 'is_free', 'product_name', 'cell_position', 'currency_code'],
      populate: { machine: { fields: ['id', 'serial_number'] }, product: { fields: ['id', 'name'] } },
      sort: { occurred_at: 'asc' },
      limit: MAX_SUMMARY_ROWS,
    });

    const group = ['day', 'product', 'machine', 'cell'].includes(q.group) ? q.group : 'day';
    const keyOf = (r) => {
      if (group === 'day') return (r.occurred_at_local || r.occurred_at || '').slice(0, 10);
      if (group === 'product') return r.product?.name || r.product_name || '—';
      if (group === 'machine') return r.machine?.serial_number || '—';
      return r.cell_position === null || r.cell_position === undefined ? '—' : String(r.cell_position);
    };

    // Revenue is accumulated PER CURRENCY, never into one number.
    //
    // Every sale row knows its currency — `currency_code` is set on 100% of them, and
    // the `currency` relation agrees — so there was never any missing information here.
    // The bug was purely in this aggregation: one `revenue` counter plus
    // `currency = currency || r.currency_code` labelled the whole sum with whatever
    // the FIRST row happened to be. It stayed invisible while sales came from two
    // machines on one currency; the moment the fleet was collected (2026-09-01,
    // 15 machines, 4 currencies) the fleet-wide total read 7286.08 "USD" with 4530 ARS
    // and 294.01 EUR folded inside, and avg_check became meaningless.
    //
    // Per-client and per-machine queries are single-currency and are unaffected either
    // way; `by_currency` is what makes the fleet-wide view honest.
    const blank = () => ({ cups: 0, revenue: 0, free_cups: 0, powder_g: 0, water_ml: 0,
                           cups_used: 0, per_currency: new Map() });
    const totals = blank();
    const byKey = new Map();

    for (const r of rows) {
      // writeoffs is the newest, authoritative consumption shape: it contains
      // both halves of a mix and the separate add-on container. Older harvested
      // rows fall back to the scalar powder/add-on fields.
      const writeoffs = Array.isArray(r.writeoffs)
        ? r.writeoffs.reduce((byPosition, item) => {
            const position = int(item?.position);
            let grams = num(item?.grams);
            if (grams !== null && String(item?.unit || '').toLowerCase() === 'kg') grams *= 1000;
            if (position !== null && grams !== null && grams >= 0) {
              byPosition.set(position, (byPosition.get(position) || 0) + grams);
            }
            return byPosition;
          }, new Map())
        : new Map();
      const measuredRecipeGrams = writeoffs.size
        ? [...writeoffs.values()].reduce((sum, grams) => sum + grams, 0)
        : (Number(r.powder_g) || 0) + (Number(r.addon_g) || 0);
      const code = r.currency_code || 'UNKNOWN';
      const add = (t, ratio = 1, powderGrams = measuredRecipeGrams) => {
        const money = (Number(r.amount) || 0) * ratio;
        t.cups += 1;
        t.revenue += money;
        t.free_cups += r.is_free ? 1 : 0;
        t.powder_g += powderGrams;
        t.water_ml += (Number(r.water_ml) || 0) * ratio;
        t.cups_used += (Number(r.cups_used) || 0) * ratio;
        const bucket = t.per_currency.get(code) || { cups: 0, revenue: 0 };
        bucket.cups += 1;
        bucket.revenue += money;
        t.per_currency.set(code, bucket);
      };
      add(totals);
      if (group === 'cell' && writeoffs.size) {
        for (const [position, grams] of writeoffs) {
          const key = String(position);
          const g = byKey.get(key) || blank();
          add(g, measuredRecipeGrams > 0 ? grams / measuredRecipeGrams : 0, grams);
          byKey.set(key, g);
        }
      } else {
        const key = keyOf(r);
        const g = byKey.get(key) || blank();
        add(g);
        byKey.set(key, g);
      }
    }

    const R = (n) => Math.round(n * 100) / 100;
    const shape = (t) => {
      const codes = [...t.per_currency.keys()];
      const by_currency = {};
      for (const [c, b] of t.per_currency) {
        by_currency[c] = { cups: b.cups, revenue: R(b.revenue),
                           avg_check: b.cups ? R(b.revenue / b.cups) : 0 };
      }
      const { per_currency, ...rest } = t;
      // `revenue` and `avg_check` are only meaningful when one currency is in play.
      // When several are, they are null rather than a plausible-looking sum of
      // dollars and pesos — a consumer must read by_currency to get a real number.
      const single = codes.length === 1;
      return {
        ...rest,
        revenue: single ? R(t.revenue) : null,
        avg_check: single && t.cups ? R(t.revenue / t.cups) : null,
        powder_g: R(t.powder_g),
        water_ml: R(t.water_ml),
        currency: single ? codes[0] : null,
        mixed_currency: codes.length > 1,
        by_currency,
      };
    };

    return {
      range: { from: from && !isNaN(from) ? from.toISOString() : null, to: to && !isNaN(to) ? to.toISOString() : null },
      group,
      currency: shape(totals).currency,
      truncated: rows.length >= MAX_SUMMARY_ROWS,
      totals: shape(totals),
      groups: [...byKey.entries()]
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .map(([key, t]) => ({ key, ...shape(t) })),
    };
  },
}));
