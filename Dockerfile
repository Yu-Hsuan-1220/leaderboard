FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/data/leaderboard.db \
    ALLOWED_ORIGINS=*

WORKDIR /app
COPY package.json ./
COPY src ./src

# uid/gid 1000 = "node" user in the base image; k8s uses fsGroup 1000 so the PVC is writable
RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
