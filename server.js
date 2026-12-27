// Local server: npm start, then open http://localhost:3000

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { handleApi, readBody } from "./lib/http.js";
import { handleMcp } from "./lib/mcp.js";

const PUBLIC = fileURLToPath(new URL("./public/", import.meta.url));

const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json"
};

export function createServer() {

    return http.createServer(async (req, res) => {

        const path = req.url.split("?")[0];

        try {

            if (path === "/mcp") {
                return handleMcp(
                    req,
                    res,
                    req.method === "POST"
                        ? await readBody(req).catch(() => undefined)
                        : undefined
                );
            }

            if (path.startsWith("/api/")) {
                return handleApi(req, res);
            }

            const file = path === "/"
                ? "index.html"
                : normalize(path).replace(/^[/\\]+/, "");

            if (file.includes("..")) {
                res.statusCode = 404;
                return res.end("Not found");
            }

            const body = await readFile(join(PUBLIC, file));

            res.setHeader(
                "Content-Type",
                TYPES[extname(file)] || "application/octet-stream"
            );

            res.end(body);

        } catch (error) {

            console.error("Server error:", error);

            if (!res.headersSent) {
                res.statusCode = 404;
                res.end("Not found");
            }

        }

    });

}


// Windows-compatible server startup

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href
) {

    const port = Number(process.env.PORT) || 3000;

    createServer().listen(port, () => {

        console.log(
            `Twiggy Genie on http://localhost:${port} (MCP at /mcp)`
        );

    });

}