import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Kataven webhook signatures.
 *
 * Header: `X-Kataven-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`
 * During a signing-secret rotation there can be two `v1` entries (new first,
 * then old); a delivery is valid when any of them matches.
 *
 * `hex = HMAC-SHA256(signing_secret, "<t>.<raw body>")`
 */

export const SIGNATURE_TOLERANCE_SECONDS = 300;

export interface ParsedSignatureHeader {
	timestamp: number | null;
	signatures: string[];
}

export function parseSignatureHeader(header: string | string[] | undefined | null): ParsedSignatureHeader {
	const value = Array.isArray(header) ? header.join(',') : header;
	const result: ParsedSignatureHeader = { timestamp: null, signatures: [] };
	if (typeof value !== 'string' || value === '') return result;

	for (const part of value.split(',')) {
		const index = part.indexOf('=');
		if (index <= 0) continue;
		const key = part.slice(0, index).trim();
		const val = part.slice(index + 1).trim();
		if (key === 't' && /^\d+$/.test(val)) {
			result.timestamp = Number(val);
		} else if (key === 'v1' && /^[0-9a-fA-F]+$/.test(val)) {
			result.signatures.push(val.toLowerCase());
		}
	}
	return result;
}

export function computeSignature(secret: string, timestamp: number | string, rawBody: Buffer | string): string {
	const hmac = createHmac('sha256', secret);
	hmac.update(`${timestamp}.`);
	hmac.update(rawBody);
	return hmac.digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
	const left = Buffer.from(a, 'hex');
	const right = Buffer.from(b, 'hex');
	if (left.length === 0 || left.length !== right.length) return false;
	return timingSafeEqual(left, right);
}

export type SignatureFailure =
	| 'missing_secret'
	| 'missing_body'
	| 'missing_header'
	| 'malformed_header'
	| 'timestamp_out_of_range'
	| 'mismatch';

export interface VerifyResult {
	valid: boolean;
	reason?: SignatureFailure;
}

export interface VerifyOptions {
	secret: string | undefined | null;
	header: string | string[] | undefined | null;
	rawBody: Buffer | string | undefined | null;
	/** Current time in unix seconds; defaults to the wall clock. */
	nowSeconds?: number;
	toleranceSeconds?: number;
}

export function verifySignature(options: VerifyOptions): VerifyResult {
	const { secret, header, rawBody } = options;
	const tolerance = options.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS;
	const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);

	if (!secret) return { valid: false, reason: 'missing_secret' };
	if (rawBody === undefined || rawBody === null) return { valid: false, reason: 'missing_body' };
	if (!header || (Array.isArray(header) && header.length === 0)) return { valid: false, reason: 'missing_header' };

	const parsed = parseSignatureHeader(header);
	if (parsed.timestamp === null || parsed.signatures.length === 0) {
		return { valid: false, reason: 'malformed_header' };
	}
	// Reject stale deliveries (replays) and clocks that are far ahead.
	if (Math.abs(now - parsed.timestamp) > tolerance) {
		return { valid: false, reason: 'timestamp_out_of_range' };
	}

	const expected = computeSignature(secret, parsed.timestamp, rawBody);
	// Compare against every candidate without returning early, so timing
	// does not reveal which entry matched.
	let matched = false;
	for (const candidate of parsed.signatures) {
		if (safeEqualHex(candidate, expected)) matched = true;
	}
	return matched ? { valid: true } : { valid: false, reason: 'mismatch' };
}
