# Imagen de desarrollo del agente IA.
# El código se monta desde el host con docker compose; aquí solo se instalan las dependencias para Linux.
FROM node:24-slim

WORKDIR /app

# .npmrc lleva legacy-peer-deps (openai declara zod@3 como peer opcional).
COPY package*.json .npmrc ./
RUN npm ci

COPY . .

EXPOSE 3001

# -L (legacy watch): en carpetas montadas desde Windows los cambios solo se detectan por sondeo.
CMD ["npx", "nodemon", "-L", "src/server.js"]
