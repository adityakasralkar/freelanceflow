FROM node:24-alpine3.19

WORKDIR /app

# Install only production packages first, so this layer is reused when only
# the source code changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

ENV NODE_ENV=production
EXPOSE 5000
CMD ["node", "src/index.js"]
