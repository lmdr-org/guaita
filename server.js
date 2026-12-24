import { createServer } from 'node:http';
import { handler } from './build/handler.js';
import { attachExec } from './server/exec.js';

/**
 * Production entry point.
 *
 * `adapter-node`'s own `build/index.js` starts an HTTP server that never
 * handles an `upgrade` event, so the exec terminal cannot live in a route.
 * This wrapper keeps its request handler and adds the WebSocket path beside
 * it — same process, same credentials, one port.
 */

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const server = createServer(handler);
attachExec(server);

server.listen(port, host, () => {
	console.log(`guaita listening on http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		server.close(() => process.exit(0));
		// A terminal or a watch can hold the socket open indefinitely; the
		// container must still stop within its grace period.
		setTimeout(() => process.exit(0), 5000).unref();
	});
}
