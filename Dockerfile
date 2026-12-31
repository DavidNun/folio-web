FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public

# Copy local PDF.js browser assets
RUN mkdir -p public/vendor/pdfjs data/pdfs data/previews data/covers \
 && cp node_modules/pdfjs-dist/build/pdf.mjs public/vendor/pdfjs/pdf.mjs \
 && cp node_modules/pdfjs-dist/build/pdf.worker.mjs public/vendor/pdfjs/pdf.worker.mjs

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data

EXPOSE 3000
VOLUME ["/app/data"]

CMD ["node", "src/server.js"]
