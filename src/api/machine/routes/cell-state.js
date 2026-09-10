'use strict';

// Custom routes: the three cell values a MACHINE is allowed to own — on/off, price
// and how much powder is left. Everything else about a cell (product, taste, cup,
// recipe, media) stays one-way Strapi -> machine through /catalog + /planogram.
//
// auth:false — the controller checks the same Bearer credential as /catalog and
// /planogram (shared CATALOG_TOKEN or the machine's own secret) itself.
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/machines/:serial/cell-state',
      handler: 'machine.getCellState',
      config: { auth: false, policies: [] },
    },
    {
      method: 'POST',
      path: '/machines/:serial/cell-state',
      handler: 'machine.putCellState',
      config: { auth: false, policies: [] },
    },
  ],
};
