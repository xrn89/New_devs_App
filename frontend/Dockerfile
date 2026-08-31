# Build stage
FROM node:18-alpine as build
WORKDIR /app

# Vite inlines import.meta.env values at build time, so VITE_BACKEND_URL must
# be supplied as a build ARG (via docker-compose.yml build.args). A runtime
# `environment:` entry on the container cannot affect an already-built static
# bundle.
ARG VITE_BACKEND_URL
ENV VITE_BACKEND_URL=$VITE_BACKEND_URL

COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

# Production stage
FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
