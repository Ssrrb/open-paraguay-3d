import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataRoot = path.resolve(__dirname, "../../data/asuncion");
const dataPrefix = "/data/asuncion";

const MIME_TYPES: Record<string, string> = {
  ".bin": "application/octet-stream",
  ".geojson": "application/geo+json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gz": "application/gzip",
  ".json": "application/json; charset=utf-8",
  ".splat": "application/octet-stream",
};

function attachDataMiddleware(server: {
  middlewares: {
    use: (
      path: string,
      handler: (
        req: { url?: string },
        res: {
          statusCode: number;
          setHeader: (k: string, v: string) => void;
          end: (body?: string) => void;
        },
        next: () => void
      ) => void
    ) => void;
  };
}) {
  server.middlewares.use(dataPrefix, (req, res, next) => {
    const rawUrl = (req.url ?? "/").split("?")[0];
    let rel: string;
    try {
      rel = decodeURIComponent(rawUrl).replace(/^\/+/, "");
    } catch {
      res.statusCode = 400;
      res.end("Bad path");
      return;
    }
    const resolved = path.resolve(dataRoot, rel);
    if (resolved !== dataRoot && !resolved.startsWith(dataRoot + path.sep)) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }
    fs.stat(resolved, (err, stat) => {
      if (err || !stat.isFile()) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("Cache-Control", "no-cache");
      const stream = fs.createReadStream(resolved);
      stream.on("error", () => next());
      stream.pipe(res as unknown as NodeJS.WritableStream);
    });
  });
}

function asuncionDataPlugin(): Plugin {
  return {
    name: "asuncion-data-plugin",
    configureServer(server) {
      attachDataMiddleware(server);
    },
    configurePreviewServer(server) {
      attachDataMiddleware(server);
    },
    closeBundle() {
      const distData = path.resolve(__dirname, "dist/data/asuncion");
      const srcManifest = path.join(dataRoot, "manifest.json");
      const srcTour = path.join(dataRoot, "tour");
      if (!fs.existsSync(srcTour)) return;
      fs.mkdirSync(distData, { recursive: true });
      if (fs.existsSync(srcManifest)) {
        fs.copyFileSync(srcManifest, path.join(distData, "manifest.json"));
      }
      fs.cpSync(srcTour, path.join(distData, "tour"), { recursive: true });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react(), asuncionDataPlugin()],
  server: {
    port: 5173,
    strictPort: false,
  },
  preview: {
    port: 4173,
    strictPort: false,
  },
});
