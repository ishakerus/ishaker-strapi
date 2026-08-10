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
    : model === "shaker s" || model.endsWith(" shaker s")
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

module.exports = {
  beforeCreate: enforceUniqueSlot,
  beforeUpdate: enforceUniqueSlot,
};
