'use strict';

/**
 * Nayax transaction ingestion (SKELETON).
 *
 * Per-client model: each client pastes their own Nayax API token (client.nayax_token,
 * private). This module pulls that client's transactions from Nayax, maps each one to a
 * machine via machine.nayax_terminal_id, and upserts a `sale` row (idempotent on
 * nayax_transaction_id). Run it from a cron or an admin-triggered route once the real
 * Nayax API call in fetchTransactions() is filled in.
 *
 * BLOCKED ON: the concrete Nayax API (endpoint + auth shape) and a real token/sample.
 * Everything except fetchTransactions() is ready.
 */

// TODO: implement the real Nayax HTTP call. Return an array of normalized transactions:
//   { id, terminalId, amount, currencyCode, paymentMethod, cardBrand, productName,
//     status, occurredAt (ISO), raw }
async function fetchTransactions(_client, _sinceIso) {
  throw new Error('NAYAX_NOT_IMPLEMENTED: fill in fetchTransactions() with the real Nayax API call');
}

async function ingestForClient(strapi, client) {
  if (!client.nayax_token) return { skipped: 'no token' };

  const machines = await strapi.entityService.findMany('api::machine.machine', {
    filters: { client: client.id },
    fields: ['id', 'nayax_terminal_id'],
    limit: 1000,
  });
  const byTerminal = new Map(
    machines.filter((m) => m.nayax_terminal_id).map((m) => [String(m.nayax_terminal_id), m.id])
  );

  const since = client.nayax_last_sync_at || null;
  let txns;
  try {
    txns = await fetchTransactions(client, since);
  } catch (e) {
    await strapi.entityService.update('api::client.client', client.id, {
      data: { nayax_status: 'error', nayax_error: String(e && e.message ? e.message : e) },
    });
    return { error: String(e) };
  }

  let created = 0;
  for (const t of txns) {
    const existing = await strapi.entityService.findMany('api::sale.sale', {
      filters: { nayax_transaction_id: String(t.id) }, limit: 1,
    });
    if (existing && existing.length) continue;
    await strapi.entityService.create('api::sale.sale', {
      data: {
        nayax_transaction_id: String(t.id),
        nayax_terminal_id: t.terminalId != null ? String(t.terminalId) : null,
        machine: byTerminal.get(String(t.terminalId)) || null,
        client: client.id,
        amount: t.amount,
        currency_code: t.currencyCode,
        payment_method: t.paymentMethod,
        card_brand: t.cardBrand,
        product_name: t.productName,
        status: t.status || 'settled',
        occurred_at: t.occurredAt,
        raw: t.raw,
      },
    });
    created += 1;
  }

  await strapi.entityService.update('api::client.client', client.id, {
    data: { nayax_status: 'ok', nayax_error: null, nayax_last_sync_at: new Date().toISOString() },
  });
  return { created };
}

async function ingestAll(strapi) {
  const clients = await strapi.entityService.findMany('api::client.client', {
    filters: { nayax_token: { $notNull: true }, status: { $ne: 'blocked' } },
    fields: ['id', 'nayax_token', 'nayax_last_sync_at'],
    limit: 5000,
  });
  const results = {};
  for (const c of clients) results[c.id] = await ingestForClient(strapi, c);
  return results;
}

module.exports = { fetchTransactions, ingestForClient, ingestAll };
