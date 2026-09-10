'use strict';

// Portal-facing aggregation. Normal content-api auth: the Next BFF calls it with the
// service account and enforces ownership itself, exactly like every other portal read.
// Path is /sales-summary, NOT /sales/summary — the core router owns /sales/:id.
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/sales-summary',
      handler: 'sale.summary',
      config: { policies: [] },
    },
  ],
};
