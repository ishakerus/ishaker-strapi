'use strict';

const {
  errors: { ApplicationError },
} = require('@strapi/utils');
const { normalizeMediaFilename } = require('../../utils/media-filename');

const KEY_MEDIA_TYPES = new Set([
  'api::brand.brand',
  'api::circle.circle',
  'api::cup.cup',
  'api::product.product',
  'api::splash.splash',
  'api::taste.taste',
]);

const isImage = (file) => String(file?.mime || file?.type || '').startsWith('image/');

const relatedType = (entity) =>
  entity?.__type || entity?.__typename || entity?.type || entity?.model || '';

module.exports = (plugin) => {
  const createUploadService = plugin.services.upload;

  plugin.services.upload = ({ strapi }) => {
    const service = createUploadService({ strapi });
    const originalFormatFileInfo = service.formatFileInfo.bind(service);
    const originalUpdateFileInfo = service.updateFileInfo.bind(service);
    const originalReplace = service.replace.bind(service);

    const findFileWithUsage = (id) =>
      strapi.db.query('plugin::upload.file').findOne({
        where: { id },
        populate: ['related'],
      });

    const assertRenameAllowed = async (id, requestedName) => {
      if (!requestedName) return;

      const file = await findFileWithUsage(id);
      if (!file || requestedName === file.name) return;

      const keyConsumers = (file.related || []).filter((entity) =>
        KEY_MEDIA_TYPES.has(relatedType(entity)),
      );
      if (!keyConsumers.length) return;

      throw new ApplicationError(
        `This filename is used as a machine media key by ${keyConsumers.length} linked record(s). ` +
          'Rename refused; ship and re-push the matching machine artwork first.'
      );
    };

    service.formatFileInfo = async (file, fileInfo, metas) => {
      if (!isImage(file)) {
        return originalFormatFileInfo(file, fileInfo, metas);
      }

      const normalizedName = normalizeMediaFilename(file.filename);
      return originalFormatFileInfo(
        { ...file, filename: normalizedName },
        { ...fileInfo, name: normalizedName },
        metas
      );
    };

    service.updateFileInfo = async (id, fileInfo, options) => {
      await assertRenameAllowed(id, fileInfo?.name);
      return originalUpdateFileInfo(id, fileInfo, options);
    };

    service.replace = async (id, replacement, options) => {
      const existing = await service.findOne(id);
      const incomingName =
        replacement?.data?.fileInfo?.name || replacement?.file?.name || existing?.name;
      const normalizedIncomingName = isImage(replacement?.file)
        ? normalizeMediaFilename(incomingName)
        : incomingName;
      await assertRenameAllowed(id, normalizedIncomingName);
      return originalReplace(id, replacement, options);
    };

    return service;
  };

  return plugin;
};
