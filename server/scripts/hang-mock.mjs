// Test fixture: a fake CitrineOS API that issues a JWT but never answers command requests (simulates a timeout
// after the request left the backend). Usage: node hang-mock.mjs 4100
import http from 'node:http';
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = ['x', Buffer.from(JSON.stringify({ exp })).toString('base64url'), 'x'].join('.');
http
  .createServer((req, res) => {
    if (req.url?.startsWith('/dev/token')) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ accessToken: jwt }));
    }
    if (req.url?.startsWith('/health/ready')) return res.end('{"status":"pass"}');
    // everything else (the command endpoints): accept the request and never reply
    console.log('hung request:', req.method, req.url);
  })
  .listen(Number(process.argv[2] ?? 4100), '127.0.0.1');
