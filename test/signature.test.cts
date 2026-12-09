import { strict as assert } from 'assert';
import { createHmac } from 'crypto';
import { describe, it } from 'node:test';

import { computeSignature, parseSignatureHeader, verifySignature } from '../nodes/shared/signature';

const SECRET = 'whsec_test_secret';
const OLD_SECRET = 'whsec_old_secret';
const NOW = 1_795_000_000;
const BODY = '{"id":"evt_1","event":"call.ended","data":{"call":{"id":"c1"}}}';

const sign = (secret: string, ts: number, body: string) =>
	createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');

describe('parseSignatureHeader', () => {
	it('reads t and a single v1', () => {
		assert.deepEqual(parseSignatureHeader('t=123,v1=abcdef'), { timestamp: 123, signatures: ['abcdef'] });
	});

	it('keeps every v1 entry in order (rotation)', () => {
		assert.deepEqual(parseSignatureHeader('t=5, v1=aa ,v1=BB'), { timestamp: 5, signatures: ['aa', 'bb'] });
	});

	it('ignores junk and unknown schemes', () => {
		assert.deepEqual(parseSignatureHeader('t=abc,v0=ff,v1=zz,,=x'), { timestamp: null, signatures: [] });
		assert.deepEqual(parseSignatureHeader(undefined), { timestamp: null, signatures: [] });
	});
});

describe('computeSignature', () => {
	it('is HMAC-SHA256 over "<t>.<raw body>"', () => {
		assert.equal(computeSignature(SECRET, NOW, BODY), sign(SECRET, NOW, BODY));
		assert.equal(computeSignature(SECRET, NOW, Buffer.from(BODY)), sign(SECRET, NOW, BODY));
	});
});

describe('verifySignature', () => {
	const header = (ts: number, ...sigs: string[]) => [`t=${ts}`, ...sigs.map((s) => `v1=${s}`)].join(',');

	it('accepts a valid signature', () => {
		const result = verifySignature({ secret: SECRET, header: header(NOW, sign(SECRET, NOW, BODY)), rawBody: Buffer.from(BODY), nowSeconds: NOW + 10 });
		assert.deepEqual(result, { valid: true });
	});

	it('accepts either signature during a rotation', () => {
		const h = header(NOW, sign('whsec_new', NOW, BODY), sign(OLD_SECRET, NOW, BODY));
		assert.equal(verifySignature({ secret: OLD_SECRET, header: h, rawBody: BODY, nowSeconds: NOW }).valid, true);
		assert.equal(verifySignature({ secret: 'whsec_new', header: h, rawBody: BODY, nowSeconds: NOW }).valid, true);
	});

	it('rejects a tampered body', () => {
		const result = verifySignature({ secret: SECRET, header: header(NOW, sign(SECRET, NOW, BODY)), rawBody: BODY.replace('c1', 'c2'), nowSeconds: NOW });
		assert.deepEqual(result, { valid: false, reason: 'mismatch' });
	});

	it('rejects the wrong secret', () => {
		const result = verifySignature({ secret: 'whsec_other', header: header(NOW, sign(SECRET, NOW, BODY)), rawBody: BODY, nowSeconds: NOW });
		assert.equal(result.reason, 'mismatch');
	});

	it('rejects a signature whose t was changed', () => {
		const result = verifySignature({ secret: SECRET, header: header(NOW + 1, sign(SECRET, NOW, BODY)), rawBody: BODY, nowSeconds: NOW });
		assert.equal(result.reason, 'mismatch');
	});

	it('rejects timestamps older than five minutes', () => {
		const h = header(NOW, sign(SECRET, NOW, BODY));
		assert.equal(verifySignature({ secret: SECRET, header: h, rawBody: BODY, nowSeconds: NOW + 300 }).valid, true);
		assert.deepEqual(verifySignature({ secret: SECRET, header: h, rawBody: BODY, nowSeconds: NOW + 301 }), {
			valid: false,
			reason: 'timestamp_out_of_range',
		});
	});

	it('rejects timestamps far in the future', () => {
		const ts = NOW + 3600;
		assert.equal(verifySignature({ secret: SECRET, header: header(ts, sign(SECRET, ts, BODY)), rawBody: BODY, nowSeconds: NOW }).reason, 'timestamp_out_of_range');
	});

	it('reports missing pieces', () => {
		const h = header(NOW, sign(SECRET, NOW, BODY));
		assert.equal(verifySignature({ secret: '', header: h, rawBody: BODY, nowSeconds: NOW }).reason, 'missing_secret');
		assert.equal(verifySignature({ secret: SECRET, header: h, rawBody: undefined, nowSeconds: NOW }).reason, 'missing_body');
		assert.equal(verifySignature({ secret: SECRET, header: undefined, rawBody: BODY, nowSeconds: NOW }).reason, 'missing_header');
		assert.equal(verifySignature({ secret: SECRET, header: 'v1=abcd', rawBody: BODY, nowSeconds: NOW }).reason, 'malformed_header');
	});

	it('does not throw on a short or odd-length signature', () => {
		assert.equal(verifySignature({ secret: SECRET, header: `t=${NOW},v1=abc`, rawBody: BODY, nowSeconds: NOW }).reason, 'mismatch');
	});
});
