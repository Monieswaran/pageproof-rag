FROM node:26.15-alpine AS base
RUN npm i -g pnpm@12.28.0
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @pageproof/api...
COPY apps/api apps/api
RUN pnpm --filter @pageproof/api build && pnpm deploy --filter @pageproof/api --prod --legacy /out

FROM node:26.15-alpine AS run
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules node_modules
COPY --from=build /repo/apps/api/dist dist
COPY --from=build /repo/apps/api/migrations migrations
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
