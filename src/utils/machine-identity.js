'use strict';

// Machine identity, shared by every machine-facing endpoint.
//
// Extracted from src/api/machine/controllers/machine.js when POST /machines/:serial/sales
// was added in a DIFFERENT controller (api::sale) and needed the same two answers:
// "which machine is this serial" and "is this caller allowed to speak for it". Two copies
// of the tiered resolver is exactly the bug it exists to prevent — an ambiguous serial
// must resolve to NOTHING everywhere, not to a guess in one endpoint and a hit in another.

const { errors } = require('@strapi/utils');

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


// A machine identifies itself with hard_settings.MachineSerial, which is NOT always
// what the Strapi record holds. Three shapes live in the fleet today:
//   "26041830"         record and machine agree
//   "T2-25110041S"     machine carries a model prefix/suffix, record holds the digits
//   "260511736-r080b"  record carries a bootstrap retry suffix, machine holds the digits
//
// Resolution is TIERED, and the order is load-bearing. Exact must always win: a
// digits-only hit can land on a stale duplicate ("MS-25081725" against an old
// "25081725" record), and serving one machine another machine's catalog is the
// impersonation-shaped failure this fleet has already paid for once.
//
// The last tier compares the LONGEST DIGIT RUN on both sides. That is what lets
// "T2-25110041S" reach the record "25110041"; a plain \D strip does not, it yields
// "225110041" by gluing the 2 from "T2" onto the front. It also fixes the reverse
// case, a machine reporting "260511736" against a record "260511736-r080b".
//
// Checked against all 41 machines: no two serials normalise to the same key. An
// ambiguous match therefore resolves to NOTHING rather than to a guess.
const longestDigitRun = (value) => {
  const runs = String(value || '').match(/\d+/g);
  return runs && runs.length ? runs.reduce((a, b) => (b.length > a.length ? b : a)) : '';
};

const findMachineBySerial = async (strapi, serial, options = {}) => {
  const raw = String(serial || '');
  const digits = raw.replace(/\D/g, '');
  const norm = longestDigitRun(raw);
  const base = {
    fields: Array.from(new Set([...(options.fields || ['id', 'secret']), 'serial_number'])),
    ...(options.populate ? { populate: options.populate } : {}),
  };

  for (const form of [raw, digits].filter((v, i, a) => v && a.indexOf(v) === i)) {
    const hits = await strapi.entityService.findMany('api::machine.machine', {
      ...base,
      filters: { serial_number: form },
      limit: 2,
    });
    if (hits && hits.length === 1) return hits[0];
    if (hits && hits.length > 1) return null;
  }

  if (!norm) return null;
  const candidates = await strapi.entityService.findMany('api::machine.machine', {
    ...base,
    filters: { serial_number: { $contains: norm } },
    limit: 50,
  });
  const matched = (candidates || []).filter(
    (m) => longestDigitRun(m.serial_number) === norm
  );
  return matched.length === 1 ? matched[0] : null;
};

// Serial -> machine, sharing findMachineBySerial with the catalog, planogram,
// settings and localization actions so all five agree on what a serial means.
// Returns the ctx error to hand straight back, so callers stay one-liners.
async function resolveMachineBySerial(strapi, ctx, options = {}) {
  const serial = ctx.params.serial;
  // `options` reaches findMachineBySerial untouched: free mode needs its own
  // columns on the row, and re-fetching the same machine to get them would make
  // the tiered serial resolution run twice per request.
  const machine = await findMachineBySerial(strapi, serial, options);
  // THROWN, not returned. ctx.notFound/ctx.unauthorized set the response but return
  // undefined, so `return { error: ctx.notFound(...) }` handed callers a falsy `error`
  // and they carried on with `machine` undefined — a bad token on /free-mode answered
  // 500 (TypeError) instead of 401 until this was fixed. Throwing lets Strapi's error
  // middleware produce the right status whatever the caller does.
  if (!machine) throw new errors.NotFoundError(`no machine for serial ${serial}`);
  if (!authorized(ctx, machine)) throw new errors.UnauthorizedError('bad catalog token');
  return { machine };
}

module.exports = { bearer, authorized, longestDigitRun, findMachineBySerial, resolveMachineBySerial };
