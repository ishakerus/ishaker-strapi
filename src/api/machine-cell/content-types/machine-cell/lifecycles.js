"use strict";

const { errors } = require("@strapi/utils");

const { ApplicationError } = errors;
const UID = "api::machine-cell.machine-cell";

const relationId = (value) => {
  if (typeof value === "number" || typeof value === "string") return value;
  if (value?.id) return value.id;

  const related = value?.set?.[0] || value?.connect?.[0];
  if (typeof related === "number" || typeof related === "string") {
    return related;
  }
  return related?.id || null;
};

const existingCell = async (id) => {
  if (!id) return null;
  return strapi.db.query(UID).findOne({
    where: { id },
    populate: { machine: true },
  });
};

const enforceUniqueSlot = async (event) => {
  const data = event.params.data;
  const id = event.params.where?.id || null;
  const existing = await existingCell(id);
  const machineId = relationId(data.machine) || existing?.machine?.id;
  const position = Number(data.position ?? existing?.position);

  if (!machineId || !Number.isInteger(position) || position <= 0) {
    throw new ApplicationError(
      "A machine cell requires a machine and a positive integer position.",
    );
  }

  const machine = await strapi.db.query("api::machine.machine").findOne({
    where: { id: machineId },
    populate: { machine_type: true },
  });
  const configuredCount = Number(machine?.machine_type?.container_count);
  const model = String(machine?.machine_type?.name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
  const legacyCount = model.includes("touch")
    ? 8
    : model === "shaker s" ||
        model.endsWith(" shaker s") ||
        model === "milkshaker" ||
        model.endsWith(" milkshaker")
      ? 4
      : null;
  const containerCount = Number.isInteger(configuredCount) && configuredCount > 0
    ? configuredCount
    : legacyCount;
  if (!Number.isInteger(containerCount) || position > containerCount) {
    throw new ApplicationError(
      Number.isInteger(containerCount)
        ? `Machine ${machineId} only has container positions 1 through ${containerCount}.`
        : `Machine ${machineId} has no valid container count configured.`,
    );
  }

  const slotKey = `${machineId}:${position}`;
  const duplicate = await strapi.db.query(UID).findOne({
    where: {
      slot_key: slotKey,
      ...(id ? { id: { $ne: id } } : {}),
    },
  });

  // Legacy rows may predate slot_key, so also check their relation and position.
  const samePosition = await strapi.db.query(UID).findMany({
    where: {
      position,
      ...(id ? { id: { $ne: id } } : {}),
    },
    populate: { machine: true },
  });
  const legacyDuplicate = samePosition.some(
    (cell) => String(cell.machine?.id) === String(machineId),
  );

  if (duplicate || legacyDuplicate) {
    throw new ApplicationError(
      `Machine ${machineId} already has a container at position ${position}.`,
    );
  }

  // The unique column closes the race between two simultaneous create requests.
  data.slot_key = slotKey;
};

// The three values a machine is allowed to own. `rev` is bumped HERE, in one place,
// so a portal edit and a machine push are indistinguishable to the sync protocol:
// whoever writes last leaves a higher rev behind, and the other side notices.
//
// Putting the bump in the endpoint instead would miss every edit made through the
// admin UI or the portal's BFF — which is exactly the case that must not slip past,
// since that is the edit a machine would otherwise overwrite from its own baseline.
// `product` joined the list when the kiosk's assortment screen learned to push a
// reassignment back: the conflict rule is the rev, so a portal reassignment has to move it
// too, or a machine holding an older view would silently overwrite the portal's choice.
const OWNED = ['isActive', 'price', 'amount_kg', 'product'];

const numbersDiffer = (a, b) => {
  if (a === null || a === undefined || b === null || b === undefined) return a !== b;
  return Math.abs(Number(a) - Number(b)) > 1e-9;
};

const bumpRevOnOwnedChange = async (event) => {
  const data = event.params.data;
  const id = event.params.where?.id || null;
  if (!id || !data) return;

  const touched = OWNED.filter((f) => Object.prototype.hasOwnProperty.call(data, f));
  if (!touched.length) return;

  // The product is a relation, so it has to be asked for explicitly — a plain findOne
  // returns no relations at all, and comparing against `undefined` would read every write
  // as a change and bump the rev even when nothing moved.
  const existing = await strapi.db.query(UID).findOne({
    where: { id },
    populate: { product: true },
  });
  if (!existing) return;

  const changed = touched.some((f) => {
    if (f === 'isActive') return Boolean(data[f]) !== Boolean(existing[f]);
    if (f === 'product') {
      const before = existing.product ? existing.product.id : null;
      const after = relationId(data[f]);
      return String(before ?? '') !== String(after ?? '');
    }
    return numbersDiffer(data[f], existing[f]);
  });
  if (!changed) return;

  data.rev = Number(existing.rev || 0) + 1;
  // The cell-state endpoint stamps 'machine' itself; anything else is a portal edit.
  if (!data.local_source) data.local_source = 'portal';
};

module.exports = {
  beforeCreate: enforceUniqueSlot,
  beforeUpdate: async (event) => {
    await enforceUniqueSlot(event);
    await bumpRevOnOwnedChange(event);
  },
};
