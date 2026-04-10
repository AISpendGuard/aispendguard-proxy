# Multi-stage build for AISpendGuard Proxy
FROM node:20-alpine AS builder

WORKDIR /app
COPY package.json tsconfig.json ./
RUN npm install
COPY src/ src/
RUN npm run build

# Production image
FROM node:20-alpine

RUN addgroup -g 1001 -S asg && adduser -u 1001 -S asg -G asg
WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./

# No runtime dependencies — only Node.js built-ins
USER asg

ENV PORT=8787
ENV NODE_ENV=production

EXPOSE 8787

CMD ["node", "dist/server.js"]
