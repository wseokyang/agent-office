FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig*.json ./
COPY apps/ apps/
COPY packages/ packages/
RUN npm ci --no-audit --no-fund && npm ci --workspace=agent-office --omit=dev --ignore-scripts --offline --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules/ node_modules/
COPY --from=build /app/apps/bridge/package.json apps/bridge/
COPY --from=build /app/apps/bridge/dist/ apps/bridge/dist/
COPY --from=build /app/apps/bridge/bin/ apps/bridge/bin/
COPY --from=build /app/apps/bridge/migration-data/ apps/bridge/migration-data/
COPY --from=build /app/apps/web/dist/ apps/web/dist/
COPY --from=build /app/packages/world/package.json packages/world/
COPY --from=build /app/packages/world/dist/ packages/world/dist/
COPY --from=build /app/packages/world/data/ packages/world/data/
COPY --from=build /app/packages/opencode-adapter/package.json packages/opencode-adapter/
COPY --from=build /app/packages/opencode-adapter/dist/ packages/opencode-adapter/dist/
COPY packages/opencode-adapter/plugin/ packages/opencode-adapter/plugin/
COPY assets/runtime/ assets/runtime/
COPY opencode/templates/default-team/ opencode/templates/default-team/
COPY opencode/templates/report-template.html opencode/templates/report-template.html
COPY opencode/demo/team.demo.json opencode/demo/team.demo.json
COPY scripts/run.sh scripts/run.sh
COPY integrations/ integrations/
USER node
RUN mkdir -p /home/node/.local/state/agent-office/engines
EXPOSE 8969
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "-e", "require('node:http').get({host: process.env.AGENT_OFFICE_HOST || '127.0.0.1', port: process.env.AGENT_OFFICE_PORT || 8969, path: '/api/snapshot'}, r => { r.resume(); process.exitCode = r.statusCode === 200 ? 0 : 1 }).on('error', () => { process.exitCode = 1 })"]
CMD ["./scripts/run.sh"]
