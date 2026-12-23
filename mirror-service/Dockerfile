FROM node:22-alpine@sha256:ab07539e0988b63558ff621f5fbe1077054c39d9809112974fb79993949d41cd

WORKDIR /app

RUN sed -i 's|dl-cdn.alpinelinux.org|mirrors.aliyun.com|g' /etc/apk/repositories

COPY package*.json ./
RUN npm install --omit=dev --registry=https://registry.npmmirror.com

COPY . .

EXPOSE 8090

CMD ["node", "server.js"]
