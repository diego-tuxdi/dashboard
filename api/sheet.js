const https = require('https');
const http = require('http');

module.exports = (req, res) => {
    // Enable CORS for frontend fetches
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
    }

    // Get the URL parameter (Vercel parses query string into req.query)
    const sheetUrl = req.query.url;
    if (!sheetUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Falta el parámetro URL de la planilla' }));
        return;
    }

    // Helper to perform HTTP GET request supporting redirects and http/https protocol
    function fetchUrl(targetUrl, redirectCount = 0) {
        if (redirectCount > 5) {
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
                    fetchUrl(resolvedUrl, redirectCount + 1);
                } catch (urlErr) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: `Error en URL de redirección: ${urlErr.message}` }));
                }
                return;
            }

            if (googleRes.statusCode !== 200) {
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
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: `Error de conexión con Google Sheets: ${err.message}` }));
        });
    }

    fetchUrl(sheetUrl);
};
