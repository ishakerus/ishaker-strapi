'use strict';

// Machine lifecycles.
//
// PATCH 41. Water and cups are the two inventory values a machine may own alongside
// the powder in its cells, and they need the same clock-free conflict rule those use:
// every write bumps a `rev`, the machine sends the rev it last synced as `base_rev`,
// and a mismatch means the portal moved first and the machine's write is refused.
//
// The bump lives HERE, in one place, exactly as it does for machine-cell: putting it in
// the endpoint would miss every edit made through the admin panel or the portal's BFF —
// and the portal's inventory dialog is the writer that matters most, since that is the
// edit a machine would otherwise overwrite from its own stale baseline.
//
// It must stay cheap: FleetPulse writes `health` on this row every few minutes for every
// machine in the fleet, and those updates carry none of these fields.

const UID = 'api::machine.machine';

// field -> the rev it bumps. water_type rides with the level: switching a machine to
// mains changes what the level MEANS, so the kiosk has to be told in the same round.
const OWNED = {
  water_amount_liters: 'water_rev',
  water_type: 'water_rev',
  cups_amount: 'cups_rev',
};

const differ = (a, b) => {
  if (a === null || a === undefined || b === null || b === undefined) return a !== b;
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) > 1e-9;
  return String(a) !== String(b);
};

async function bumpInventoryRev(event) {
  const data = event.params.data;
  const id = event.params.where && event.params.where.id;
  if (!id || !data) return;

  const touched = Object.keys(OWNED).filter((f) => Object.prototype.hasOwnProperty.call(data, f));
  if (!touched.length) return;

  const existing = await strapi.db.query(UID).findOne({ where: { id } });
  if (!existing) return;

  // The cell-state endpoint stamps its own revs when the MACHINE is the writer; a bump
  // here on top of that would leave the machine's freshly synced baseline already stale.
  const revs = new Set();
  for (const f of touched) {
    if (Object.prototype.hasOwnProperty.call(data, OWNED[f])) continue;
    if (differ(data[f], existing[f])) revs.add(OWNED[f]);
  }
  for (const rev of revs) {
    data[rev] = Number(existing[rev] || 0) + 1;
  }
}

module.exports = {
  beforeUpdate: bumpInventoryRev,
};
