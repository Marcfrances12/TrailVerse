# Imagen de desarrollo del backend (API REST).
# El código se monta desde el host con docker compose; aquí solo se instalan las dependencias
# para Linux (argon2 es un módulo nativo y no sirve el node_modules de Windows).
FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

EXPOSE 3000

# -L (legacy watch): en carpetas montadas desde Windows los cambios solo se detectan por sondeo.
CMD ["npx", "nodemon", "-L", "src/app.js"]
