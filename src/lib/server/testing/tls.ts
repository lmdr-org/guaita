import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A throwaway self-signed certificate, or undefined without the openssl CLI. */
export function selfSigned(commonName = '127.0.0.1'): { key: string; cert: string } | undefined {
	const dir = mkdtempSync(join(tmpdir(), 'guaita-tls-test-'));
	const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
	try {
		execFileSync(
			'openssl',
			[
				...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
				...['-keyout', key, '-out', cert],
				...['-subj', `/CN=${commonName}`, '-addext', 'subjectAltName=IP:127.0.0.1']
			],
			{ stdio: 'ignore' }
		);
		return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
	} catch {
		return undefined;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
