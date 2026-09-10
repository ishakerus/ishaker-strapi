
FROM node:18-bullseye
ENV NODE_ENV=production
ENV PUBLIC_URL=https://admin.ishaker.xyz
ENV STRAPI_ADMIN_BACKEND_URL=https://admin.ishaker.xyz
# ENV PATH /opt/node_modules/.bin:$PATH
WORKDIR /opt/app
COPY . .

# node:18-bullseye already ships python3, make, g++ and pkg-config. libvips-dev
# is deliberately not installed: bullseye-security is no longer resolvable
# (expired InRelease, and libheif-dev pins libheif1 1.11.0-1 while the base
# image now carries +deb11u2), and sharp uses its prebuilt binaries anyway.
RUN yarn config set network-timeout 550000 -g && yarn install
RUN yarn build
EXPOSE 1337
CMD ["yarn", "start"]
