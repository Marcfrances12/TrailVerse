# Imagen de desarrollo del frontend Angular (ng serve con recarga en caliente).
# El código se monta desde el host con docker compose; aquí solo se instalan las dependencias para Linux.
FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

EXPOSE 4200

# --host 0.0.0.0: accesible desde fuera del contenedor (http://localhost:4200 en tu PC).
# --poll: en carpetas montadas desde Windows los cambios solo se detectan por sondeo.
CMD ["npx", "ng", "serve", "--host", "0.0.0.0", "--port", "4200", "--poll", "2000"]
