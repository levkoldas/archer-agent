import { access, cp } from "node:fs/promises";

const app = new URL("../", import.meta.url);
const standalone = new URL(".next/standalone/apps/web/", app);
await access(new URL("server.js", standalone));
await cp(new URL(".next/static/", app), new URL(".next/static/", standalone), { recursive: true });
