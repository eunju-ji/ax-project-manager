FROM mcr.microsoft.com/playwright:v1.60.0-noble
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN npm install --no-audit --no-fund --ignore-scripts playwright@1.60.0
COPY server.cjs ./
USER pwuser
CMD ["node","server.cjs"]
