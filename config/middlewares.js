module.exports = ({ env }) => {
  const maxFileSizeMb = env.int("STRAPI_UPLOAD_MAX_FILE_SIZE_MB", 256);
  const bodyLimit = `${maxFileSizeMb}mb`;
  const maxFileSize = maxFileSizeMb * 1024 * 1024;

  return [
    "strapi::errors",
    "strapi::security",
    "strapi::cors",
    "strapi::poweredBy",
    "strapi::logger",
    "strapi::query",
    {
      name: "strapi::body",
      config: {
        formLimit: bodyLimit,
        jsonLimit: bodyLimit,
        textLimit: bodyLimit,
        formidable: {
          maxFileSize,
        },
      },
    },
    "strapi::session",
    "strapi::favicon",
    "strapi::public",
  ];
};
