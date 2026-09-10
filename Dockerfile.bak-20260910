
FROM node:18-bullseye
ENV NODE_ENV=production
ENV PUBLIC_URL=https://admin.ishaker.xyz
ENV STRAPI_ADMIN_BACKEND_URL=https://admin.ishaker.xyz
# ENV PATH /opt/node_modules/.bin:$PATH
WORKDIR /opt/app
COPY . .

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ pkg-config libvips-dev \
  && rm -rf /var/lib/apt/lists/*

RUN yarn config set network-timeout 550000 -g && yarn install
RUN yarn build
EXPOSE 1337
CMD ["yarn", "start"]
