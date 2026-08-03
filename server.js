const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');

const PORT = 8080;

const server = http.createServer((req, res) => {
    // Enable CORS for all local requests
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
    
    // Log incoming requests
    console.log(`[${new Date().toISOString()}] ${req.method} ${parsedUrl.pathname}${parsedUrl.search}`);

    // PROXY ENDPOINT FOR GOOGLE SHEETS
    if (parsedUrl.pathname === '/api/sheet') {
        const sheetUrl = parsedUrl.searchParams.get('url');
        if (!sheetUrl) {
            console.error(`[${new Date().toISOString()}] Error: Parámetro URL faltante`);
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Falta el parámetro URL de la planilla' }));
            return;
        }

        // Helper to perform HTTP GET request supporting redirects and http/https protocol
        function fetchUrl(targetUrl, redirectCount = 0) {
            if (redirectCount > 5) {
                console.error(`[${new Date().toISOString()}] Error: Demasiados redireccionamientos`);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Demasiados redireccionamientos de Google Sheets' }));
                return;
            }

            const client = targetUrl.startsWith('https') ? https : http;
            
            client.get(targetUrl, (googleRes) => {
                // Handle redirection (e.g. 302, 301, 307)
                if (googleRes.statusCode >= 300 && googleRes.statusCode < 400 && googleRes.headers.location) {
                    try {
                        const resolvedUrl = new URL(googleRes.headers.location, targetUrl).toString();
                        console.log(`[${new Date().toISOString()}] Redireccionando a: ${resolvedUrl}`);
                        fetchUrl(resolvedUrl, redirectCount + 1);
                    } catch (urlErr) {
                        console.error(`[${new Date().toISOString()}] Error parseando redirección:`, urlErr);
                        res.writeHead(500, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: `Error en URL de redirección: ${urlErr.message}` }));
                    }
                    return;
                }

                if (googleRes.statusCode !== 200) {
                    console.error(`[${new Date().toISOString()}] Google Sheets retornó código: ${googleRes.statusCode}`);
                    res.writeHead(googleRes.statusCode, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: `Google Sheets retornó el código de error ${googleRes.statusCode}. Asegúrate de que la planilla sea pública ("Cualquier persona con el enlace puede ver").` }));
                    return;
                }

                // Send CSV to client
                res.writeHead(200, { 
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Cache-Control': 'no-cache'
                });
                googleRes.pipe(res);
            }).on('error', (err) => {
                console.error(`[${new Date().toISOString()}] Error de conexión proxy:`, err.message);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: `Error de conexión con Google Sheets: ${err.message}` }));
            });
        }

        console.log(`[${new Date().toISOString()}] Iniciando descarga de: ${sheetUrl}`);
        fetchUrl(sheetUrl);
        return;
    }
    
    // STATIC FILE SERVER
    let rawPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
    let filePath = path.join(__dirname, rawPath);
    
    // Security check: Prevent directory traversal
    const relative = path.relative(__dirname, filePath);
    const isSafe = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    
    if (rawPath !== '/index.html' && !isSafe) {
        console.warn(`[${new Date().toISOString()}] Acceso denegado a ruta no segura: ${rawPath}`);
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Access Denied');
        return;
    }
    
    fs.readFile(filePath, (err, content) => {
        if (err) {
            if (err.code === 'ENOENT') {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('404 Not Found');
            } else {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end(`Internal Server Error: ${err.code}`);
            }
        } else {
            let contentType = 'text/html';
            const ext = path.extname(filePath);
            if (ext === '.css') contentType = 'text/css';
            else if (ext === '.js') contentType = 'text/javascript';
            else if (ext === '.json') contentType = 'application/json';
            else if (ext === '.png') contentType = 'image/png';
            else if (ext === '.svg') contentType = 'image/svg+xml';
            
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(content);
        }
    });
});

server.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(`  TUXDI DASHBOARD SERVER RUNNING`);
    console.log(`  Local URL: http://localhost:${PORT}/`);
    console.log(`====================================================`);
});
