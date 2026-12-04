# Domo — servidor do dashboard (sem dependências npm)
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
# config/ do utilizador node: o servidor grava aqui config/settings.json
COPY --chown=node:node config ./config
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
USER node
CMD ["node", "server.js"]
